import webpush from 'web-push';
import { supabase } from '../config/supabase.js';

function configurarVapid() {
    try {
        const publicKey = process.env.VAPID_PUBLIC_KEY?.trim().replace(/\s/g, '');
        const privateKey = process.env.VAPID_PRIVATE_KEY?.trim().replace(/\s/g, '');
        const subject = process.env.VAPID_SUBJECT || 'mailto:webstudioxz@gmail.com';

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
