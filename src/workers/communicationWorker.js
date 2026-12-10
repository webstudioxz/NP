// Consumidor interno de la cola persistente de comunicaciones.
// Valida la existencia del pedido y su tienda. No contacta WhatsApp ni otros proveedores.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { supabase } from '../config/supabase.js';

const POLL_INTERVAL_MS = 2000;
const LEASE_SECONDS = 120;
const WORKER_ID = [hostname(), process.pid, randomUUID().slice(0, 8)].join('-');
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const WORKER_STARTED_AT = new Date().toISOString();
let heartbeatQueue = Promise.resolve();

function writeHeartbeat(status) {
  heartbeatQueue = heartbeatQueue.then(async () => {
    const now = new Date().toISOString();
    const { error } = await supabase.from('communication_worker_heartbeats').upsert({
      worker_id: WORKER_ID,
      status,
      started_at: WORKER_STARTED_AT,
      last_seen_at: now,
      stopped_at: status === 'stopped' ? now : null,
      updated_at: now
    }, { onConflict: 'worker_id' });
    if (error) console.error('[communication-worker] heartbeat no disponible', error.code || 'HEARTBEAT_WRITE_FAILED');
  }).catch(error => {
    console.error('[communication-worker] heartbeat no disponible', error?.code || 'HEARTBEAT_WRITE_FAILED');
  });
  return heartbeatQueue;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
  return /^[A-Z0-9_]{1,48}$/.test(code) ? code : 'PROCESSING_FAILED';
}

async function failClaim(event, errorCode, retryable) {
  const { data, error } = await supabase.rpc('fail_communication_outbox_event', {
    p_event_id: event.id,
    p_worker_id: WORKER_ID,
    p_error_code: errorCode,
    p_retryable: retryable
  });
  if (error) {
    console.error('[communication-worker] no se pudo liberar evento; se recuperará al vencer la reserva', error.code || 'FAIL_RPC_ERROR');
    return;
  }
  console.warn('[communication-worker] evento finalizado con error', {
    eventId: event.id, storeId: event.store_id, status: data || 'lease_not_owned', errorCode
  });
}

async function processNextEvent() {
  const { data, error } = await supabase.rpc('claim_communication_outbox_event', {
    p_worker_id: WORKER_ID, p_lease_seconds: LEASE_SECONDS
  });
  if (error) {
    console.error('[communication-worker] no se pudo reclamar evento', error.code || 'CLAIM_RPC_ERROR');
    return false;
  }

  const event = Array.isArray(data) ? data[0] : data;
  if (!event) return false;

  if (event.event_type !== 'order.created') {
    await failClaim(event, 'UNSUPPORTED_EVENT_TYPE', false);
    return true;
  }
  if (!STORE_ID_RE.test(String(event.store_id || '')) ||
      !Number.isSafeInteger(Number(event.order_id)) || Number(event.order_id) <= 0) {
    await failClaim(event, 'INVALID_EVENT_REFERENCE', false);
    return true;
  }

  try {
    // Solo se consultan la referencia del pedido y su tienda; no se leen datos del cliente.
    const { data: order, error: orderError } = await supabase.from('orders')
      .select('id,tienda').eq('id', Number(event.order_id)).eq('tienda', event.store_id).maybeSingle();
    if (orderError) throw orderError;
    if (!order) {
      await failClaim(event, 'ORDER_NOT_FOUND_OR_STORE_MISMATCH', false);
      return true;
    }

    const { data: completed, error: completeError } = await supabase.rpc('complete_communication_outbox_event', {
      p_event_id: event.id, p_worker_id: WORKER_ID
    });
    if (completeError) throw completeError;
    if (completed !== true) {
      console.warn('[communication-worker] reserva vencida antes de confirmar', { eventId: event.id, storeId: event.store_id });
      return true;
    }
    console.info('[communication-worker] evento validado y procesado internamente', {
      eventId: event.id, storeId: event.store_id, orderId: event.order_id
    });
    return true;
  } catch (error) {
    await failClaim(event, safeErrorCode(error), true);
    return true;
  }
}

export function startCommunicationWorker() {
  let stopping = false;
  void writeHeartbeat('active');
  const heartbeatTimer = setInterval(() => {
    if (!stopping) void writeHeartbeat('active');
  }, 15000);
  heartbeatTimer.unref?.();

  const loop = async () => {
    console.info('[communication-worker] iniciado', { workerId: WORKER_ID });
    while (!stopping) {
      const worked = await processNextEvent();
      if (!worked && !stopping) await sleep(POLL_INTERVAL_MS);
    }
    console.info('[communication-worker] detenido', { workerId: WORKER_ID });
  };
  const loopPromise = loop().catch(error => {
    console.error('[communication-worker] ciclo detenido por error inesperado', error?.code || 'WORKER_LOOP_ERROR');
  });
  return async function stopCommunicationWorker() {
    stopping = true;
    clearInterval(heartbeatTimer);
    await loopPromise;
    await writeHeartbeat('stopped');
  };
}
