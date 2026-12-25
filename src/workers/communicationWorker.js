// Orquestador de comunicaciones: valida el pedido y despacha el aviso push del propietario.
// WhatsApp permanece manual; nunca se declara como enviado desde este trabajador.
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { supabase } from '../config/supabase.js';
import { sendPushToAll } from '../utils/pushNotifications.js';
import { deliverBuyerOrderStatus } from './orderStatusDelivery.js';
import { buildSubscriptionReminderNotification } from './subscriptionReminder.js';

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

  const isOrderEvent = event.event_type === 'order.created';
  const isBuyerOrderStatusEvent = event.event_type === 'order.status_changed';
  const isAgentMessageEvent = event.event_type === 'agent.message.received';
  const isSubscriptionReminder = event.event_type === 'subscription.renewal.reminder';
  const isNotificationTest = isAgentMessageEvent && event.payload?.notification_test === true;
  if (!isOrderEvent && !isBuyerOrderStatusEvent && !isAgentMessageEvent && !isSubscriptionReminder) {
    await failClaim(event, 'UNSUPPORTED_EVENT_TYPE', false);
    return true;
  }
  if (!STORE_ID_RE.test(String(event.store_id || '')) ||
      ((isOrderEvent || isBuyerOrderStatusEvent) && (!Number.isSafeInteger(Number(event.order_id)) || Number(event.order_id) <= 0)) ||
      ((isAgentMessageEvent || isSubscriptionReminder) && event.order_id !== null) ||
      (isBuyerOrderStatusEvent && !['confirmado', 'enviado', 'entregado'].includes(String(event.payload?.status || '')))) {
    await failClaim(event, 'INVALID_EVENT_REFERENCE', false);
    return true;
  }

  try {
    let order = null;
    if (isOrderEvent || isBuyerOrderStatusEvent) {
      // Datos mínimos: nunca se leen ni se envían nombre, teléfono o dirección del cliente.
      const orderFields = isBuyerOrderStatusEvent ? 'id,tienda,store_order_number,estado' : 'id,tienda,total,moneda';
      const { data, error: orderError } = await supabase.from('orders')
        .select(orderFields).eq('id', Number(event.order_id)).eq('tienda', event.store_id).maybeSingle();
      if (orderError) throw orderError;
      order = data;
      if (!order) {
        await failClaim(event, 'ORDER_NOT_FOUND_OR_STORE_MISMATCH', false);
        return true;
      }
    }

    const { data: store, error: storeError } = await supabase.from('stores')
      .select('id,configuracion,fecha_vencimiento').eq('id', event.store_id).maybeSingle();
    if (storeError) throw storeError;
    if (!store) {
      await failClaim(event, 'STORE_NOT_FOUND', false);
      return true;
    }

    const subscriptionNotification = isSubscriptionReminder
      ? buildSubscriptionReminderNotification(event, store)
      : null;
    if (isSubscriptionReminder && !subscriptionNotification) {
      const { data: completed, error: completeError } = await supabase.rpc('complete_communication_outbox_event', {
        p_event_id: event.id, p_worker_id: WORKER_ID
      });
      if (completeError) throw completeError;
      if (completed !== true) console.warn('[communication-worker] recordatorio obsoleto sin completar', { eventId: event.id, storeId: event.store_id });
      else console.info('[communication-worker] recordatorio omitido porque el vencimiento cambió o la fecha ya pasó', { eventId: event.id, storeId: event.store_id });
      return true;
    }

    if (isBuyerOrderStatusEvent) {
      const result = await deliverBuyerOrderStatus(event, order);
      if (result.status === 'failed') {
        throw Object.assign(new Error(result.errorCode || 'BUYER_PUSH_DELIVERY_FAILED'), { code: result.errorCode || 'BUYER_PUSH_DELIVERY_FAILED' });
      }
      // Otro intento puede seguir procesando la entrega: dejar vencer la reserva del outbox.
      if (result.status === 'processing') return true;
      const { data: completed, error: completeError } = await supabase.rpc('complete_communication_outbox_event', {
        p_event_id: event.id, p_worker_id: WORKER_ID
      });
      if (completeError) throw completeError;
      if (completed !== true) {
        console.warn('[communication-worker] reserva vencida antes de confirmar aviso al comprador', { eventId: event.id, storeId: event.store_id });
        return true;
      }
      console.info('[communication-worker] aviso de estado al comprador procesado', {
        eventId: event.id, storeId: event.store_id, status: result.status, targets: result.targetCount || 0
      });
      return true;
    }

    const configuredMode = store.configuracion?.notificaciones_modo;
    const notificationMode = ['admin', 'whatsapp', 'ambos'].includes(configuredMode) ? configuredMode : 'admin';
    // Los avisos de facturación son esenciales y no dependen del modo de avisos de pedidos.
    const shouldPush = isSubscriptionReminder || notificationMode === 'admin' || notificationMode === 'ambos';

    const deliveryKey = `outbox:${event.id}:owner_push`;
    let deliveryAlreadyExisted = false;
    let { data: delivery, error: deliveryError } = await supabase.from('communication_deliveries')
      .insert({
        outbox_id: event.id, store_id: event.store_id, order_id: isOrderEvent ? Number(event.order_id) : null,
        channel: 'owner_push', status: shouldPush ? 'processing' : 'skipped',
        idempotency_key: deliveryKey, attempt_count: shouldPush ? 1 : 0,
        started_at: shouldPush ? new Date().toISOString() : null,
        completed_at: shouldPush ? null : new Date().toISOString(),
        error_code: shouldPush ? null : 'NOTIFICATION_MODE_EXCLUDES_PUSH'
      }).select().maybeSingle();

    if (deliveryError?.code === '23505') {
      deliveryAlreadyExisted = true;
      const existing = await supabase.from('communication_deliveries').select('*')
        .eq('idempotency_key', deliveryKey).maybeSingle();
      if (existing.error) throw existing.error;
      delivery = existing.data;
      deliveryError = null;
    }
    if (deliveryError) throw deliveryError;
    if (!delivery) throw Object.assign(new Error('DELIVERY_RECORD_MISSING'), { code: 'DELIVERY_RECORD_MISSING' });

    if (shouldPush && deliveryAlreadyExisted && delivery.status === 'processing') {
      const processingAge = Date.now() - Date.parse(delivery.started_at || 0);
      if (!Number.isFinite(processingAge) || processingAge < LEASE_SECONDS * 1000) return true;

      // La llamada externa pudo haberse aceptado antes de una caída o un timeout.
      // No se reenvía: se marca como incierta para priorizar evitar notificaciones duplicadas.
      const { data: uncertain, error: uncertainError } = await supabase.from('communication_deliveries')
        .update({
          status: 'uncertain',
          error_code: 'PUSH_RESULT_UNKNOWN',
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }).eq('id', delivery.id).eq('status', 'processing').select().maybeSingle();
      if (uncertainError) throw uncertainError;
      if (!uncertain) {
        const latest = await supabase.from('communication_deliveries').select('*')
          .eq('id', delivery.id).maybeSingle();
        if (latest.error) throw latest.error;
        delivery = latest.data;
      } else {
        delivery = uncertain;
      }
    }

    if (shouldPush && ['pending', 'failed'].includes(delivery.status)) {
      const { data: claimed, error: claimError } = await supabase.from('communication_deliveries')
        .update({
          status: 'processing', attempt_count: Number(delivery.attempt_count || 0) + 1,
          started_at: new Date().toISOString(), completed_at: null, error_code: null, updated_at: new Date().toISOString()
        }).eq('id', delivery.id).in('status', ['pending', 'failed']).select().maybeSingle();
      if (claimError) throw claimError;
      if (claimed) delivery = claimed;
      else {
        const latest = await supabase.from('communication_deliveries').select('status')
          .eq('id', delivery.id).maybeSingle();
        if (latest.error) throw latest.error;
        if (latest.data?.status === 'processing') return true;
      }
    }

    if (shouldPush && !['sent', 'partial', 'skipped', 'uncertain'].includes(delivery.status)) {
      const result = await sendPushToAll({
        title: isSubscriptionReminder ? subscriptionNotification.title : isNotificationTest
          ? 'Prueba de notificaciones'
          : isOrderEvent ? 'Nuevo pedido recibido' : 'Nuevo mensaje para tu agente',
        body: isSubscriptionReminder ? subscriptionNotification.body : isNotificationTest
          ? 'La conexión de avisos de esta tienda funciona correctamente.'
          : isOrderEvent
            ? `Pedido #${order.id} · Total: ${Number(order.total || 0).toFixed(2)} ${String(order.moneda || 'CUP').slice(0, 3)}`
            : 'Un cliente ha enviado un mensaje a la atención de tu tienda.',
        url: isSubscriptionReminder ? subscriptionNotification.url : `/admin-cliente?tienda=${event.store_id}`,
        tienda: event.store_id
      });

      const { error: saveDeliveryError } = await supabase.from('communication_deliveries')
        .update({
          status: result.status,
          target_count: result.targetCount,
          success_count: result.successCount,
          failed_count: result.failedCount,
          error_code: result.errorCode,
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }).eq('id', delivery.id).eq('status', 'processing');
      if (saveDeliveryError) throw saveDeliveryError;
      if (result.status === 'failed') {
        throw Object.assign(new Error(result.errorCode || 'PUSH_DELIVERY_FAILED'), { code: result.errorCode || 'PUSH_DELIVERY_FAILED' });
      }
      console.info('[communication-worker] entrega push registrada', {
        eventId: event.id, storeId: event.store_id, status: result.status,
        targets: result.targetCount, delivered: result.successCount, failed: result.failedCount
      });
    } else if (shouldPush && delivery.status === 'uncertain') {
      console.warn('[communication-worker] entrega push incierta; no se reenvía para evitar duplicados', {
        eventId: event.id, storeId: event.store_id, errorCode: delivery.error_code || 'PUSH_RESULT_UNKNOWN'
      });
    } else if (!shouldPush) {
      console.info('[communication-worker] push omitido por configuración de tienda', {
        eventId: event.id, storeId: event.store_id, notificationMode
      });
    }

    const { data: completed, error: completeError } = await supabase.rpc('complete_communication_outbox_event', {
      p_event_id: event.id, p_worker_id: WORKER_ID
    });
    if (completeError) throw completeError;
    if (completed !== true) {
      console.warn('[communication-worker] reserva vencida antes de confirmar', { eventId: event.id, storeId: event.store_id });
      return true;
    }
    console.info('[communication-worker] evento procesado por el orquestador', {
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
