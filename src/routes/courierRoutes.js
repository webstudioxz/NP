import express from 'express';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { supabase } from '../config/supabase.js';
import { requireSupabaseAuth } from '../middlewares/supabaseAuth.js';
import { getStorePlanEntitlements } from '../services/planEntitlements.js';
import { runtimeConfig } from '../config/runtime.js';
import { getClientIp } from '../../security.js';

const router = express.Router();

const COURIER_COOKIE = 'np_courier_session';
const COURIER_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ACCESS_LINK_TTL_MS = 10 * 60 * 1000;
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function sha256(value) {
    return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function getCookie(req, name) {
    const entry = String(req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='));
    if (!entry) return null;
    const token = entry.slice(name.length + 1);
    return TOKEN_RE.test(token) ? token : null;
}

function setCourierCookie(res, req, token, maxAgeSeconds) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' || runtimeConfig.nodeEnv === 'production';
    res.setHeader('Set-Cookie', `${COURIER_COOKIE}=${token}; Path=/api/courier; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
}

function clearCourierCookie(res, req) {
    setCourierCookie(res, req, '', 0);
}

function isSameOrigin(req) {
    const origin = req.get('origin');
    const host = req.get('host');
    if (!origin || !host) return false;
    try {
        const received = new URL(origin).origin;
        const configured = new URL(runtimeConfig.appUrl).origin;
        const requestOrigin = new URL(`${req.protocol}://${host}`).origin;
        return received === configured || received === requestOrigin;
    } catch {
        return false;
    }
}

function requireSameOrigin(req, res, next) {
    if (!isSameOrigin(req)) return res.status(403).json({ success: false, error: 'Origen no autorizado.' });
    return next();
}

async function getGpsOwnerStore(req, storeId) {
    if (!STORE_ID_RE.test(String(storeId || '')) || !req.user?.id) return null;
    const entitlements = await getStorePlanEntitlements(supabase, storeId, req.user.id);
    if (!entitlements.exists || entitlements.features?.courier_gps !== true) return null;
    const { data, error } = await supabase.from('stores')
        .select('id,nombre,owner_id')
        .eq('id', storeId)
        .eq('owner_id', req.user.id)
        .maybeSingle();
    if (error) throw error;
    return data || null;
}

async function applyRedeemRateLimit(req) {
    const secret = runtimeConfig.sentinelaVisitorSecret || '';
    const ip = getClientIp(req);
    if (!/^[a-f0-9]{64}$/i.test(secret) || !ip || ip === 'unknown') throw new Error('COURIER_RATE_LIMIT_UNAVAILABLE');
    const bucketHash = createHmac('sha256', secret)
        .update('sentinela-rate-limit:courier-link-redeem:ip:' + ip)
        .digest('hex');
    const { data, error } = await supabase.rpc('consume_security_rate_limit', {
        p_bucket_hash: bucketHash,
        p_action: 'courier-link-redeem:ip',
        p_window_seconds: 900,
        p_max_requests: 10
    });
    if (error) throw error;
    const result = Array.isArray(data) ? data[0] : data;
    if (!result || typeof result.allowed !== 'boolean') throw new Error('COURIER_RATE_LIMIT_INVALID_RESPONSE');
    return result;
}

async function loadCourierSession(req) {
    const token = getCookie(req, COURIER_COOKIE);
    if (!token) return null;
    const now = new Date().toISOString();
    const { data: session, error } = await supabase.from('courier_sessions')
        .select('id,store_id,courier_id,expires_at')
        .eq('token_hash', sha256(token))
        .is('revoked_at', null)
        .gt('expires_at', now)
        .maybeSingle();
    if (error) throw error;
    if (!session) return null;

    const [{ data: courier, error: courierError }, entitlements] = await Promise.all([
        supabase.from('store_couriers')
            .select('id,store_id,display_name,status,is_active,archived_at')
            .eq('id', session.courier_id)
            .eq('store_id', session.store_id)
            .maybeSingle(),
        getStorePlanEntitlements(supabase, session.store_id)
    ]);
    if (courierError) throw courierError;
    if (!courier || courier.archived_at || courier.is_active !== true || courier.status === 'suspended' ||
        entitlements.features?.courier_gps !== true) {
        const { error: revokeError } = await supabase.from('courier_sessions').update({ revoked_at: now })
            .eq('id', session.id).is('revoked_at', null);
        if (revokeError) throw revokeError;
        return null;
    }
    const { error: heartbeatError } = await supabase.from('courier_sessions').update({ last_seen_at: now })
        .eq('id', session.id).is('revoked_at', null);
    if (heartbeatError) throw heartbeatError;
    return { session, courier };
}

// Owner-only courier directory and lifecycle. Every query is scoped to the verified store.
router.get('/stores/:storeId/couriers', requireSupabaseAuth, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        const { data, error } = await supabase.from('store_couriers')
            .select('id,display_name,phone,status,is_active,archived_at,created_at,updated_at')
            .eq('store_id', store.id)
            .is('archived_at', null)
            .order('created_at', { ascending: true });
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, couriers: data || [] });
    } catch (error) {
        console.error('[Courier] No se pudo listar repartidores:', error?.code || 'COURIER_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar la lista de repartidores.' });
    }
});


// Owner operations view: active queue, assigned deliveries and latest GPS positions.
router.get('/stores/:storeId/operations', requireSupabaseAuth, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        const [{ data: queueRows, error: queueError }, { data: deliveryRows, error: deliveryError }, { data: courierRows, error: courierError }] = await Promise.all([
            supabase.from('courier_queue').select('id,courier_id,status,entered_at,assigned_at').eq('store_id', store.id).in('status', ['waiting', 'assigned']).order('entered_at', { ascending: true }).limit(100),
            supabase.from('courier_deliveries').select('id,order_id,courier_id,status,assigned_at,picked_up_at,started_at,updated_at').eq('store_id', store.id).in('status', ['assigned', 'picked_up', 'in_transit']).order('assigned_at', { ascending: false }).limit(100),
            supabase.from('store_couriers').select('id,display_name,status,is_active').eq('store_id', store.id).is('archived_at', null)
        ]);
        if (queueError) throw queueError;
        if (deliveryError) throw deliveryError;
        if (courierError) throw courierError;
        const courierById = new Map((courierRows || []).map(item => [item.id, item]));
        const activeDeliveries = Array.isArray(deliveryRows) ? deliveryRows : [];
        const transitIds = activeDeliveries.filter(item => item.status === 'in_transit').map(item => item.id);
        let pointsByDelivery = new Map();
        if (transitIds.length) {
            const { data: points, error: pointsError } = await supabase.from('courier_location_points')
                .select('delivery_id,latitude,longitude,accuracy_m,recorded_at')
                .eq('store_id', store.id).in('delivery_id', transitIds)
                .order('recorded_at', { ascending: false }).limit(Math.min(500, transitIds.length * 120));
            if (pointsError) throw pointsError;
            for (const point of points || []) {
                if (!pointsByDelivery.has(point.delivery_id)) pointsByDelivery.set(point.delivery_id, []);
                const list = pointsByDelivery.get(point.delivery_id);
                if (list.length < 120 && Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude))) {
                    list.push({ latitude: Number(point.latitude), longitude: Number(point.longitude), accuracy: Number(point.accuracy_m), recorded_at: point.recorded_at });
                }
            }
        }
        const queue = (queueRows || []).map(item => ({
            id: item.id, status: item.status, entered_at: item.entered_at,
            courier: courierById.get(item.courier_id)?.display_name || 'Repartidor'
        }));
        const deliveries = activeDeliveries.map(item => ({
            id: item.id, order_id: item.order_id, status: item.status,
            assigned_at: item.assigned_at, picked_up_at: item.picked_up_at, started_at: item.started_at,
            courier: courierById.get(item.courier_id)?.display_name || 'Repartidor',
            recorrido: (pointsByDelivery.get(item.id) || []).reverse()
        }));
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return res.json({ success: true, queue, deliveries });
    } catch (error) {
        console.error('[Courier] No se pudo cargar la operación:', error?.code || 'COURIER_OPERATIONS_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar el estado de las entregas.' });
    }
});

router.post('/stores/:storeId/couriers', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name.trim() : '';
        const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
        if (displayName.length < 2 || displayName.length > 120 || /[\u0000-\u001f\u007f]/.test(displayName)) {
            return res.status(400).json({ success: false, error: 'El nombre debe tener entre 2 y 120 caracteres.' });
        }
        if (phone.length > 32 || /[\u0000-\u001f\u007f]/.test(phone)) {
            return res.status(400).json({ success: false, error: 'El teléfono no es válido.' });
        }
        const { data, error } = await supabase.from('store_couriers')
            .insert({ store_id: store.id, display_name: displayName, phone: phone || null, status: 'offline', is_active: true })
            .select('id,display_name,phone,status,is_active,created_at,updated_at')
            .single();
        if (error) throw error;
        const { error: eventError } = await supabase.from('courier_events').insert({
            store_id: store.id, courier_id: data.id, event_type: 'courier_created',
            metadata: { actor_user_id: req.user.id }
        });
        if (eventError) throw eventError;
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, courier: data });
    } catch (error) {
        console.error('[Courier] No se pudo crear repartidor:', error?.code || 'COURIER_CREATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo registrar el repartidor.' });
    }
});

router.patch('/stores/:storeId/couriers/:courierId', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.courierId)) return res.status(400).json({ success: false, error: 'Repartidor inválido.' });
        const patch = {};
        if (Object.hasOwn(req.body || {}, 'display_name')) {
            if (typeof req.body.display_name !== 'string' || req.body.display_name.trim().length < 2 || req.body.display_name.trim().length > 120 ||
                /[\u0000-\u001f\u007f]/.test(req.body.display_name)) {
                return res.status(400).json({ success: false, error: 'El nombre debe tener entre 2 y 120 caracteres.' });
            }
            patch.display_name = req.body.display_name.trim();
        }
        if (Object.hasOwn(req.body || {}, 'phone')) {
            if (req.body.phone !== null && typeof req.body.phone !== 'string') return res.status(400).json({ success: false, error: 'El teléfono no es válido.' });
            const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
            if (phone.length > 32 || /[\u0000-\u001f\u007f]/.test(phone)) return res.status(400).json({ success: false, error: 'El teléfono no es válido.' });
            patch.phone = phone || null;
        }
        if (!Object.keys(patch).length) return res.status(400).json({ success: false, error: 'No hay cambios válidos.' });
        patch.updated_at = new Date().toISOString();
        const { data, error } = await supabase.from('store_couriers')
            .update(patch).eq('id', req.params.courierId).eq('store_id', store.id).is('archived_at', null)
            .select('id,display_name,phone,status,is_active,created_at,updated_at').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Repartidor no encontrado.' });
        const { error: eventError } = await supabase.from('courier_events').insert({
            store_id: store.id, courier_id: data.id, event_type: 'courier_updated',
            metadata: { actor_user_id: req.user.id, fields: Object.keys(patch).filter(key => key !== 'updated_at') }
        });
        if (eventError) throw eventError;
        return res.json({ success: true, courier: data });
    } catch (error) {
        console.error('[Courier] No se pudo editar repartidor:', error?.code || 'COURIER_UPDATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo actualizar el repartidor.' });
    }
});

router.post('/stores/:storeId/couriers/:courierId/suspend', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.courierId)) return res.status(400).json({ success: false, error: 'Repartidor inválido.' });
        const { data: activeDelivery, error: deliveryError } = await supabase.from('courier_deliveries')
            .select('id').eq('store_id', store.id).eq('courier_id', req.params.courierId)
            .in('status', ['assigned', 'picked_up', 'in_transit']).limit(1).maybeSingle();
        if (deliveryError) throw deliveryError;
        if (activeDelivery) return res.status(409).json({ success: false, error: 'No se puede suspender mientras tenga una entrega activa.' });

        const { error: queueError } = await supabase.rpc('courier_leave_queue', { p_store_id: store.id, p_courier_id: req.params.courierId });
        if (queueError) throw queueError;
        const now = new Date().toISOString();
        const { data, error } = await supabase.from('store_couriers')
            .update({ is_active: false, status: 'suspended', updated_at: now })
            .eq('id', req.params.courierId).eq('store_id', store.id).is('archived_at', null)
            .select('id').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Repartidor no encontrado.' });
        const [{ error: sessionsError }, { error: linksError }, { error: eventError }] = await Promise.all([
            supabase.from('courier_sessions').update({ revoked_at: now }).eq('store_id', store.id).eq('courier_id', data.id).is('revoked_at', null),
            supabase.from('courier_access_links').update({ revoked_at: now }).eq('store_id', store.id).eq('courier_id', data.id).is('used_at', null).is('revoked_at', null),
            supabase.from('courier_events').insert({ store_id: store.id, courier_id: data.id, event_type: 'courier_suspended', metadata: { actor_user_id: req.user.id } })
        ]);
        if (sessionsError) throw sessionsError;
        if (linksError) throw linksError;
        if (eventError) throw eventError;
        return res.json({ success: true, suspended: true });
    } catch (error) {
        console.error('[Courier] No se pudo suspender repartidor:', error?.code || 'COURIER_SUSPEND_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo suspender el repartidor.' });
    }
});

router.post('/stores/:storeId/couriers/:courierId/reactivate', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.courierId)) return res.status(400).json({ success: false, error: 'Repartidor inválido.' });
        const now = new Date().toISOString();
        const { data, error } = await supabase.from('store_couriers')
            .update({ is_active: true, status: 'offline', updated_at: now })
            .eq('id', req.params.courierId).eq('store_id', store.id).eq('is_active', false)
            .is('archived_at', null).select('id').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Repartidor suspendido no encontrado.' });
        const { error: eventError } = await supabase.from('courier_events').insert({
            store_id: store.id, courier_id: data.id, event_type: 'courier_reactivated',
            metadata: { actor_user_id: req.user.id }
        });
        if (eventError) throw eventError;
        return res.json({ success: true, reactivated: true });
    } catch (error) {
        console.error('[Courier] No se pudo reactivar repartidor:', error?.code || 'COURIER_REACTIVATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo reactivar el repartidor.' });
    }
});

// Archive instead of hard-delete so deliveries and audit history remain linked.
router.delete('/stores/:storeId/couriers/:courierId', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.courierId)) return res.status(400).json({ success: false, error: 'Repartidor inválido.' });
        const { data: activeDelivery, error: deliveryError } = await supabase.from('courier_deliveries')
            .select('id').eq('store_id', store.id).eq('courier_id', req.params.courierId)
            .in('status', ['assigned', 'picked_up', 'in_transit']).limit(1).maybeSingle();
        if (deliveryError) throw deliveryError;
        if (activeDelivery) return res.status(409).json({ success: false, error: 'No se puede eliminar mientras tenga una entrega activa.' });

        const { error: queueError } = await supabase.rpc('courier_leave_queue', { p_store_id: store.id, p_courier_id: req.params.courierId });
        if (queueError) throw queueError;
        const now = new Date().toISOString();
        const { data, error } = await supabase.from('store_couriers')
            .update({ is_active: false, status: 'offline', archived_at: now, updated_at: now })
            .eq('id', req.params.courierId).eq('store_id', store.id).is('archived_at', null)
            .select('id').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Repartidor no encontrado.' });
        const [{ error: sessionsError }, { error: linksError }, { error: eventError }] = await Promise.all([
            supabase.from('courier_sessions').update({ revoked_at: now }).eq('store_id', store.id).eq('courier_id', data.id).is('revoked_at', null),
            supabase.from('courier_access_links').update({ revoked_at: now }).eq('store_id', store.id).eq('courier_id', data.id).is('used_at', null).is('revoked_at', null),
            supabase.from('courier_events').insert({ store_id: store.id, courier_id: data.id, event_type: 'courier_deleted', metadata: { actor_user_id: req.user.id, archived: true } })
        ]);
        if (sessionsError) throw sessionsError;
        if (linksError) throw linksError;
        if (eventError) throw eventError;
        return res.json({ success: true, archived: true });
    } catch (error) {
        console.error('[Courier] No se pudo archivar repartidor:', error?.code || 'COURIER_ARCHIVE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo eliminar el repartidor.' });
    }
});

// The owner can issue short-lived access links for a courier.
router.post('/stores/:storeId/couriers/:courierId/access-link', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.courierId)) return res.status(400).json({ success: false, error: 'Repartidor inválido.' });

        const { data: courier, error: courierError } = await supabase.from('store_couriers')
            .select('id,status,is_active,archived_at')
            .eq('id', req.params.courierId)
            .eq('store_id', store.id)
            .maybeSingle();
        if (courierError) throw courierError;
        if (!courier || courier.archived_at || courier.is_active !== true || courier.status === 'suspended') {
            return res.status(404).json({ success: false, error: 'Repartidor no encontrado o inactivo.' });
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + ACCESS_LINK_TTL_MS).toISOString();
        const rawToken = randomBytes(32).toString('base64url');
        const { data: link, error: insertError } = await supabase.from('courier_access_links')
            .insert({
                store_id: store.id,
                courier_id: courier.id,
                token_hash: sha256(rawToken),
                created_by: req.user.id,
                created_at: now.toISOString(),
                expires_at: expiresAt
            })
            .select('id,expires_at')
            .single();
        if (insertError) throw insertError;

        const accessUrl = new URL('/repartidor/acceso.html', runtimeConfig.appUrl);
        accessUrl.hash = new URLSearchParams({ token: rawToken }).toString();
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        return res.status(201).json({
            success: true,
            link: { id: link.id, url: accessUrl.href, expiresAt: link.expires_at, expiresInSeconds: 600 }
        });
    } catch (error) {
        console.error('[Courier] No se pudo emitir enlace:', error?.code || 'COURIER_LINK_CREATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo generar el enlace de acceso.' });
    }
});

// Revocation is scoped to both the authenticated owner and the requested store.
router.delete('/stores/:storeId/access-links/:linkId', requireSupabaseAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getGpsOwnerStore(req, req.params.storeId);
        if (!store) return res.status(403).json({ success: false, error: 'GPS no contratado o tienda no autorizada.' });
        if (!UUID_RE.test(req.params.linkId)) return res.status(400).json({ success: false, error: 'Enlace inválido.' });
        const { data, error } = await supabase.from('courier_access_links')
            .update({ revoked_at: new Date().toISOString() })
            .eq('id', req.params.linkId)
            .eq('store_id', store.id)
            .is('used_at', null)
            .is('revoked_at', null)
            .select('id')
            .maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Enlace no encontrado, usado o ya revocado.' });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, revoked: true });
    } catch (error) {
        console.error('[Courier] No se pudo revocar enlace:', error?.code || 'COURIER_LINK_REVOKE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo revocar el enlace.' });
    }
});

// The token is submitted in the POST body after the browser reads it from the URL fragment.
// Fragments are not sent in HTTP requests, access logs, or Referer headers.
router.post('/access/redeem', requireSameOrigin, async (req, res) => {
    try {
        const rateLimit = await applyRedeemRateLimit(req);
        if (!rateLimit.allowed) {
            const retryAfter = Math.max(1, Number.parseInt(rateLimit.retry_after_seconds, 10) || 1);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({ success: false, error: 'Demasiados intentos. Espera antes de volver a intentarlo.' });
        }
        const linkToken = typeof req.body?.token === 'string' ? req.body.token : '';
        if (!TOKEN_RE.test(linkToken)) return res.status(400).json({ success: false, error: 'Enlace inválido o expirado.' });

        const sessionToken = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + COURIER_SESSION_TTL_MS).toISOString();
        const { data, error } = await supabase.rpc('redeem_courier_access_link', {
            p_link_token_hash: sha256(linkToken),
            p_session_token_hash: sha256(sessionToken),
            p_session_expires_at: expiresAt
        });
        if (error) {
            if (['42501', '22023'].includes(error.code)) return res.status(401).json({ success: false, error: 'Enlace inválido, vencido o ya utilizado.' });
            throw error;
        }
        const session = Array.isArray(data) ? data[0] : data;
        if (!session?.session_id || !session?.store_id || !session?.courier_id) throw new Error('COURIER_SESSION_REDEEM_INVALID_RESPONSE');

        setCourierCookie(res, req, sessionToken, COURIER_SESSION_TTL_MS / 1000);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        return res.status(201).json({ success: true, expiresAt: session.session_expires_at });
    } catch (error) {
        console.error('[Courier] No se pudo canjear enlace:', error?.code || 'COURIER_LINK_REDEEM_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo validar el enlace. Intenta nuevamente.' });
    }
});

router.get('/session', async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, authenticated: false });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true,
            authenticated: true,
            courier: { id: active.courier.id, displayName: active.courier.display_name, status: active.courier.status },
            storeId: active.session.store_id,
            expiresAt: active.session.expires_at
        });
    } catch (error) {
        console.error('[Courier] No se pudo validar sesión:', error?.code || 'COURIER_SESSION_CHECK_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo validar la sesión.' });
    }
});

// Courier self-service. Identity always comes from the HttpOnly session cookie.
router.get('/me', async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, authenticated: false });
        const { session, courier } = active;
        const [{ data: queue, error: queueError }, { data: delivery, error: deliveryError }] = await Promise.all([
            supabase.from('courier_queue')
                .select('id,status,entered_at,assigned_at')
                .eq('store_id', session.store_id)
                .eq('courier_id', courier.id)
                .in('status', ['waiting', 'assigned'])
                .maybeSingle(),
            supabase.from('courier_deliveries')
                .select('id,order_id,status,assigned_at,picked_up_at,started_at')
                .eq('store_id', session.store_id)
                .eq('courier_id', courier.id)
                .in('status', ['assigned', 'picked_up', 'in_transit'])
                .maybeSingle()
        ]);
        if (queueError) throw queueError;
        if (deliveryError) throw deliveryError;

        let order = null;
        if (delivery?.order_id) {
            const { data: orderData, error: orderError } = await supabase.from('orders')
                .select('id,codigo_cliente,nombre,telefono,direccion,items,total,moneda')
                .eq('id', delivery.order_id)
                .eq('tienda', session.store_id)
                .maybeSingle();
            if (orderError) throw orderError;
            if (orderData) {
                order = {
                    id: orderData.id,
                    code: orderData.codigo_cliente || null,
                    customerName: orderData.nombre || null,
                    phone: orderData.telefono || null,
                    address: orderData.direccion || null,
                    items: (Array.isArray(orderData.items) ? orderData.items : []).slice(0, 50).map(item => ({
                        name: typeof item?.nombre === 'string' ? item.nombre.slice(0, 160) : 'Producto',
                        quantity: Number.isSafeInteger(Number(item?.qty)) && Number(item.qty) > 0 ? Number(item.qty) : 1
                    })),
                    total: Number.isFinite(Number(orderData.total)) ? Number(orderData.total) : null,
                    currency: typeof orderData.moneda === 'string' ? orderData.moneda.slice(0, 12) : null
                };
            }
        }

        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true,
            courier: { id: courier.id, displayName: courier.display_name, status: courier.status },
            queue: queue ? { id: queue.id, status: queue.status, enteredAt: queue.entered_at, assignedAt: queue.assigned_at } : null,
            delivery: delivery ? {
                id: delivery.id, orderId: delivery.order_id, order,
                status: delivery.status, assignedAt: delivery.assigned_at,
                pickedUpAt: delivery.picked_up_at, startedAt: delivery.started_at
            } : null
        });
    } catch (error) {
        console.error('[Courier] No se pudo cargar el panel:', error?.code || 'COURIER_ME_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar el estado del repartidor.' });
    }
});

router.post('/queue/join', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        const { data, error } = await supabase.rpc('courier_join_queue', {
            p_store_id: active.session.store_id,
            p_courier_id: active.courier.id
        });
        if (error) {
            if (['42501', '23505', '23514'].includes(error.code)) {
                return res.status(409).json({ success: false, error: 'No puedes entrar en la cola mientras estés asignado, ocupado o inactivo.' });
            }
            throw error;
        }
        const entry = Array.isArray(data) ? data[0] : data;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, queue: entry ? { id: entry.queue_entry_id, enteredAt: entry.entered_at } : null });
    } catch (error) {
        console.error('[Courier] No se pudo entrar en cola:', error?.code || 'COURIER_QUEUE_JOIN_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo entrar en la cola.' });
    }
});

router.post('/queue/leave', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        const { data, error } = await supabase.rpc('courier_leave_queue', {
            p_store_id: active.session.store_id,
            p_courier_id: active.courier.id
        });
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, left: data === true });
    } catch (error) {
        console.error('[Courier] No se pudo salir de cola:', error?.code || 'COURIER_QUEUE_LEAVE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo salir de la cola.' });
    }
});

async function getCourierDeliveryForSession(active, deliveryId) {
    if (!UUID_RE.test(String(deliveryId || ''))) return null;
    const { data, error } = await supabase.from('courier_deliveries')
        .select('id,status,started_at')
        .eq('id', deliveryId)
        .eq('store_id', active.session.store_id)
        .eq('courier_id', active.courier.id)
        .in('status', ['assigned', 'picked_up', 'in_transit'])
        .maybeSingle();
    if (error) throw error;
    return data || null;
}

router.post('/deliveries/:deliveryId/pickup', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        const delivery = await getCourierDeliveryForSession(active, req.params.deliveryId);
        if (!delivery) return res.status(404).json({ success: false, error: 'No tienes esa entrega asignada.' });
        if (delivery.status !== 'assigned') return res.status(409).json({ success: false, error: 'La entrega no está esperando recogida.' });
        const { data, error } = await supabase.rpc('courier_confirm_pickup', {
            p_store_id: active.session.store_id,
            p_delivery_id: delivery.id
        });
        if (error) {
            if (['42501', '23514', 'P0002'].includes(error.code)) return res.status(409).json({ success: false, error: 'No se pudo confirmar la recogida de esta entrega.' });
            throw error;
        }
        const result = Array.isArray(data) ? data[0] : data;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, pickedUpAt: result?.picked_up_at || null, gpsStarted: false });
    } catch (error) {
        console.error('[Courier] No se pudo confirmar recogida:', error?.code || 'COURIER_PICKUP_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo confirmar la recogida.' });
    }
});

router.post('/deliveries/:deliveryId/start', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        const delivery = await getCourierDeliveryForSession(active, req.params.deliveryId);
        if (!delivery) return res.status(404).json({ success: false, error: 'No tienes esa entrega asignada.' });
        if (delivery.status !== 'picked_up') return res.status(409).json({ success: false, error: 'Primero debes confirmar que recogiste el pedido.' });
        const { data, error } = await supabase.rpc('courier_start_delivery', {
            p_store_id: active.session.store_id,
            p_delivery_id: delivery.id
        });
        if (error) {
            if (['42501', '23514', 'P0002'].includes(error.code)) return res.status(409).json({ success: false, error: 'La entrega todavía no está lista para iniciar.' });
            throw error;
        }
        const result = Array.isArray(data) ? data[0] : data;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, startedAt: result?.started_at || null, gpsAllowed: true });
    } catch (error) {
        console.error('[Courier] No se pudo iniciar entrega:', error?.code || 'COURIER_DELIVERY_START_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo iniciar la entrega.' });
    }
});

// Complete only the authenticated courier's active delivery.
router.post('/deliveries/:deliveryId/complete', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        if (!UUID_RE.test(String(req.params.deliveryId || ''))) {
            return res.status(400).json({ success: false, error: 'Entrega inválida.' });
        }
        const delivery = await getCourierDeliveryForSession(active, req.params.deliveryId);
        if (!delivery) return res.status(404).json({ success: false, error: 'No tienes esa entrega asignada.' });
        if (delivery.status !== 'in_transit' || !delivery.started_at) {
            return res.status(409).json({ success: false, error: 'Solo puedes finalizar una entrega que esté en curso.' });
        }
        const { data, error } = await supabase.rpc('complete_courier_delivery_and_requeue', {
            p_store_id: active.session.store_id,
            p_delivery_id: delivery.id
        });
        if (error) {
            if (['42501', '23514', 'P0002'].includes(error.code)) {
                return res.status(409).json({ success: false, error: 'La entrega ya no está disponible para finalizar.' });
            }
            throw error;
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, delivered: true });
    } catch (error) {
        console.error('[Courier] No se pudo finalizar entrega:', error?.code || 'COURIER_DELIVERY_COMPLETE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo finalizar la entrega.' });
    }
});

// Accept GPS coordinates only for the authenticated courier's active in-transit delivery.
router.post('/deliveries/:deliveryId/location', requireSameOrigin, async (req, res) => {
    try {
        const active = await loadCourierSession(req);
        if (!active) return res.status(401).json({ success: false, error: 'Sesión de repartidor no válida.' });
        const delivery = await getCourierDeliveryForSession(active, req.params.deliveryId);
        if (!delivery || delivery.status !== 'in_transit') {
            return res.status(409).json({ success: false, error: 'El seguimiento solo está disponible durante una entrega iniciada.' });
        }

        const latitude = req.body?.latitude;
        const longitude = req.body?.longitude;
        const accuracy = req.body?.accuracy;
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
            typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
            typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 200) {
            return res.status(422).json({ success: false, error: 'La ubicación no es válida o su precisión es insuficiente.' });
        }

        const { data, error } = await supabase.rpc('record_courier_location', {
            p_store_id: active.session.store_id,
            p_courier_id: active.courier.id,
            p_delivery_id: delivery.id,
            p_latitude: latitude,
            p_longitude: longitude,
            p_accuracy_m: accuracy
        });
        if (error) {
            if (['42501', '23514', 'P0002'].includes(error.code)) {
                return res.status(409).json({ success: false, error: 'La entrega ya no está activa para seguimiento.' });
            }
            if (error.code === 'P0001') return res.status(429).json({ success: false, error: 'Ubicación recibida demasiado pronto.' });
            throw error;
        }
        const result = Array.isArray(data) ? data[0] : data;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, recordedAt: result?.recorded_at || null });
    } catch (error) {
        console.error('[Courier] No se pudo registrar ubicación:', error?.code || 'COURIER_LOCATION_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo enviar la ubicación.' });
    }
});

router.post('/logout', requireSameOrigin, async (req, res) => {
    try {
        const token = getCookie(req, COURIER_COOKIE);
        if (token) {
            const { error } = await supabase.from('courier_sessions')
                .update({ revoked_at: new Date().toISOString() })
                .eq('token_hash', sha256(token))
                .is('revoked_at', null);
            if (error) throw error;
        }
        clearCourierCookie(res, req);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true });
    } catch (error) {
        console.error('[Courier] No se pudo cerrar sesión:', error?.code || 'COURIER_LOGOUT_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cerrar la sesión.' });
    }
});

export default router;
