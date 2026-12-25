import { supabase } from '../config/supabase.js';
import { sendPushToOrderSubscribers } from '../utils/pushNotifications.js';
import { buildOrderStatusNotification } from './orderStatusNotification.js';

const DELIVERY_LEASE_MS = 120_000;

export async function deliverBuyerOrderStatus(event, order) {
  const notification = buildOrderStatusNotification(event, order);
  if (!notification) return { status: 'skipped', errorCode: 'INVALID_ORDER_STATUS_NOTIFICATION' };

  // Evita avisos atrasados si otro cambio de estado ocurrió antes de procesar el evento.
  if (String(order.estado || '') !== notification.status) {
    return { status: 'skipped', errorCode: 'ORDER_STATUS_SUPERSEDED' };
  }

  const idempotencyKey = `outbox:${event.id}:buyer_push`;
  let deliveryCreated = false;
  let { data: delivery, error: deliveryError } = await supabase.from('communication_deliveries')
    .insert({
      outbox_id: event.id,
      store_id: event.store_id,
      order_id: Number(event.order_id),
      channel: 'buyer_push',
      status: 'processing',
      idempotency_key: idempotencyKey,
      attempt_count: 1,
      started_at: new Date().toISOString()
    }).select('id,status,started_at,attempt_count').maybeSingle();

  if (deliveryError?.code === '23505') {
    const existing = await supabase.from('communication_deliveries')
      .select('id,status,started_at,attempt_count')
      .eq('idempotency_key', idempotencyKey).maybeSingle();
    if (existing.error) throw existing.error;
    delivery = existing.data;
    deliveryError = null;
  } else if (!deliveryError && delivery) {
    // El registro recién insertado ya pertenece a este trabajador: puede enviar ahora.
    deliveryCreated = true;
  }
  if (deliveryError) throw deliveryError;
  if (!delivery) {
    throw Object.assign(new Error('BUYER_DELIVERY_RECORD_MISSING'), { code: 'BUYER_DELIVERY_RECORD_MISSING' });
  }

  if (!deliveryCreated && delivery.status === 'processing') {
    const processingAge = Date.now() - Date.parse(delivery.started_at || 0);
    if (!Number.isFinite(processingAge) || processingAge < DELIVERY_LEASE_MS) {
      return { status: 'processing', targetCount: 0, successCount: 0, failedCount: 0, errorCode: null };
    }

    // La llamada externa pudo haberse aceptado antes de una caída o timeout.
    // No repetir una llamada externa cuyo resultado pudo haberse aceptado: nunca se reenvía automáticamente.
    const { data: uncertain, error: uncertainError } = await supabase.from('communication_deliveries')
      .update({
        status: 'uncertain',
        error_code: 'PUSH_RESULT_UNKNOWN',
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }).eq('id', delivery.id).eq('status', 'processing').select('id,status,error_code').maybeSingle();
    if (uncertainError) throw uncertainError;
    if (!uncertain) {
      const latest = await supabase.from('communication_deliveries')
        .select('status,error_code').eq('id', delivery.id).maybeSingle();
      if (latest.error) throw latest.error;
      delivery = latest.data;
    } else {
      delivery = uncertain;
    }
  }

  if (['sent', 'partial', 'skipped', 'uncertain'].includes(delivery.status)) {
    return {
      status: 'skipped',
      targetCount: 0,
      successCount: 0,
      failedCount: 0,
      errorCode: `BUYER_DELIVERY_ALREADY_${String(delivery.status).toUpperCase()}`
    };
  }

  if (!deliveryCreated && ['pending', 'failed'].includes(delivery.status)) {
    const { data: claimed, error: claimError } = await supabase.from('communication_deliveries')
      .update({
        status: 'processing',
        attempt_count: Number(delivery.attempt_count || 0) + 1,
        started_at: new Date().toISOString(),
        completed_at: null,
        error_code: null,
        updated_at: new Date().toISOString()
      }).eq('id', delivery.id).in('status', ['pending', 'failed'])
      .select('id,status,started_at,attempt_count').maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) {
      const latest = await supabase.from('communication_deliveries')
        .select('status').eq('id', delivery.id).maybeSingle();
      if (latest.error) throw latest.error;
      if (latest.data?.status === 'processing') {
        return { status: 'processing', targetCount: 0, successCount: 0, failedCount: 0, errorCode: null };
      }
      return { status: 'skipped', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'BUYER_DELIVERY_STATE_CHANGED' };
    }
    delivery = claimed;
  } else if (!deliveryCreated) {
    return { status: 'skipped', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'BUYER_DELIVERY_STATE_UNSUPPORTED' };
  }

  const result = await sendPushToOrderSubscribers({
    orderId: Number(event.order_id),
    tienda: event.store_id,
    title: notification.title,
    body: notification.body,
    url: notification.url,
    status: notification.status
  });

  const { error: updateError } = await supabase.from('communication_deliveries')
    .update({
      status: result.status,
      target_count: result.targetCount,
      success_count: result.successCount,
      failed_count: result.failedCount,
      error_code: result.errorCode,
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }).eq('id', delivery.id).eq('status', 'processing');
  if (updateError) throw updateError;

  return result;
}
