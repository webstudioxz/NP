import webpush from 'web-push';
import { supabase } from '../config/supabase.js';
import { runtimeConfig } from '../config/runtime.js';

function configurarVapid() {
    try {
        const publicKey = runtimeConfig.vapid.publicKey.trim().replace(/\s/g, '');
        const privateKey = runtimeConfig.vapid.privateKey.trim().replace(/\s/g, '');
        const subject = runtimeConfig.vapid.subject;

        if (!publicKey || !privateKey) return false;
        webpush.setVapidDetails(subject, publicKey, privateKey);
        return true;
    } catch {
        return false;
    }
}

export async function sendPushToAll(payload) {
    if (!configurarVapid()) {
        return { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'VAPID_NOT_CONFIGURED' };
    }

    let query = supabase.from('push_subscriptions').select('endpoint,p256dh,auth');
    query = payload.tienda ? query.eq('tienda_id', payload.tienda) : query.is('tienda_id', null);
    const { data: subscriptions, error } = await query;

    if (error) {
        return { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'SUBSCRIPTIONS_QUERY_FAILED' };
    }

    const subs = subscriptions || [];
    if (!subs.length) {
        return { status: 'skipped', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'NO_SUBSCRIPTIONS' };
    }

    const notification = JSON.stringify({
        title: payload.title || 'Nueva notificación',
        body: payload.body || 'Tienes una nueva alerta',
        url: payload.url || '/admin',
        tienda: payload.tienda || null
    });

    let successCount = 0;
    let failedCount = 0;
    for (const sub of subs) {
        try {
            await webpush.sendNotification(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                notification
            );
            successCount++;
        } catch (error) {
            failedCount++;
            if (error?.statusCode === 410 || error?.statusCode === 404) {
                // Un endpoint vencido deja de servir para todas las tiendas asociadas
                // al mismo navegador; retirar todas sus asociaciones evita reusarlo.
                const { error: deleteError } = await supabase.from('push_subscriptions')
                    .delete().eq('endpoint', sub.endpoint);
                if (deleteError) {
                    console.error('[PUSH] No se pudo limpiar una suscripción expirada', deleteError.code || 'SUBSCRIPTION_CLEANUP_FAILED');
                }
            }
            console.warn('[PUSH] Falló una entrega', { statusCode: Number(error?.statusCode) || null });
        }
    }

    return {
        status: successCount === subs.length ? 'sent' : successCount > 0 ? 'partial' : 'failed',
        targetCount: subs.length,
        successCount,
        failedCount,
        errorCode: failedCount ? 'ONE_OR_MORE_PUSH_DELIVERIES_FAILED' : null
    };
}

// Canal independiente para compradores: nunca consulta push_subscriptions del propietario.
export async function sendPushToOrderSubscribers(payload) {
    const orderId = Number(payload?.orderId);
    const storeId = typeof payload?.tienda === 'string' ? payload.tienda : '';
    if (!Number.isSafeInteger(orderId) || orderId <= 0 || !/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
        return { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'INVALID_ORDER_PUSH_TARGET' };
    }
    if (!configurarVapid()) {
        return { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'VAPID_NOT_CONFIGURED' };
    }

    const { data: subscriptions, error } = await supabase.from('order_push_subscriptions')
        .select('id,endpoint,p256dh,auth')
        .eq('order_id', orderId)
        .eq('store_id', storeId);
    if (error) {
        return { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'ORDER_SUBSCRIPTIONS_QUERY_FAILED' };
    }

    const subs = subscriptions || [];
    if (!subs.length) {
        return { status: 'skipped', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'NO_ORDER_SUBSCRIPTIONS' };
    }

    const notification = JSON.stringify({
        title: String(payload.title || 'Actualización de tu pedido').slice(0, 100),
        body: String(payload.body || 'El estado de tu pedido ha cambiado.').slice(0, 240),
        url: String(payload.url || `/?tienda=${encodeURIComponent(storeId)}`).slice(0, 500),
        tienda: storeId,
        orderId,
        status: String(payload.status || '').slice(0, 24)
    });

    let successCount = 0;
    let failedCount = 0;
    for (const sub of subs) {
        try {
            await webpush.sendNotification(
                { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
                notification
            );
            successCount++;
        } catch (error) {
            failedCount++;
            if (error?.statusCode === 410 || error?.statusCode === 404) {
                const { error: deleteError } = await supabase.from('order_push_subscriptions')
                    .delete().eq('id', sub.id).eq('order_id', orderId).eq('store_id', storeId);
                if (deleteError) {
                    console.error('[PUSH] No se pudo limpiar una suscripción de comprador expirada', deleteError.code || 'ORDER_SUBSCRIPTION_CLEANUP_FAILED');
                }
            }
            console.warn('[PUSH] Falló aviso de comprador', { statusCode: Number(error?.statusCode) || null });
        }
    }

    return {
        status: successCount === subs.length ? 'sent' : successCount > 0 ? 'partial' : 'failed',
        targetCount: subs.length,
        successCount,
        failedCount,
        errorCode: failedCount ? 'ONE_OR_MORE_ORDER_PUSH_DELIVERIES_FAILED' : null
    };
}
