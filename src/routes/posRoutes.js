import express from 'express';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { supabase } from '../config/supabase.js';
import { requireSupabaseAuth } from '../middlewares/supabaseAuth.js';
import { requireAuth } from '../middlewares/auth.js';
import { getStorePlanEntitlements } from '../services/planEntitlements.js';
import { runtimeConfig } from '../config/runtime.js';

const router = express.Router();
const scrypt = promisify(scryptCallback);
const DEVICE_COOKIE = 'np_pos_device';
const SESSION_COOKIE = 'np_pos_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function sha256(value) {
    return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function getCookie(req, name) {
    const entry = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='));
    if (!entry) return null;
    const value = entry.slice(name.length + 1);
    return /^[A-Za-z0-9_-]{40,128}$/.test(value) ? value : null;
}

function setCookie(res, req, name, value, maxAgeSeconds) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' || runtimeConfig.nodeEnv === 'production';
    const attributes = `Path=/api/pos; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
    const current = res.getHeader('Set-Cookie');
    const values = Array.isArray(current) ? current : current ? [current] : [];
    values.push(`${name}=${value}; ${attributes}`);
    res.setHeader('Set-Cookie', values);
}

function clearCookie(res, req, name) {
    setCookie(res, req, name, '', 0);
}

function isSameOrigin(req) {
    const origin = req.get('origin');
    if (!origin) return false;
    try {
        const expected = new URL(runtimeConfig.appUrl).origin;
        return new URL(origin).origin === expected;
    } catch {
        return false;
    }
}

function validStoreId(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}

async function hasPosEntitlement(storeId) {
    const entitlements = await getStorePlanEntitlements(supabase, storeId);
    return entitlements.exists && entitlements.features.pos === true;
}

async function getOwnedSalesStore(req, storeId) {
    if (!validStoreId(storeId)) return null;
    const isCentralAdmin = req.admin?.role === 'superadmin' || req.isCentralAdmin === true;
    if (!isCentralAdmin && !req.user?.id) return null;
    let query = supabase.from('stores')
        .select('id,nombre,owner_id,tipo,configuracion')
        .eq('id', storeId);
    if (!isCentralAdmin) query = query.eq('owner_id', req.user.id);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    if (!data || (data.configuracion?.tipo || data.tipo) === 'reserva') return null;
    if (!await hasPosEntitlement(storeId)) return null;
    return data;
}

function requirePosManagementAuth(req, res, next) {
    const authorization = String(req.headers.authorization || '');
    if (/^Bearer\s+[^\s]{1,8192}$/i.test(authorization)) {
        return requireSupabaseAuth(req, res, next);
    }
    return requireAuth(req, res, next);
}

function requireSameOrigin(req, res, next) {
    if (!isSameOrigin(req)) return res.status(403).json({ success: false, error: 'Origen no autorizado.' });
    return next();
}

function getIpBucket(req, storeId) {
    const secret = runtimeConfig.posRateLimitSecret || runtimeConfig.supabase.serviceRoleKey;
    if (!secret) throw new Error('POS_RATE_LIMIT_SECRET_MISSING');
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    return createHmac('sha256', secret).update(`${storeId}:${ip}`).digest('hex');
}

async function writeAudit(entry) {
    const { error } = await supabase.from('pos_audit_log').insert(entry);
    if (error) throw error;
}

async function getActiveDevice(req, storeId = null) {
    const token = getCookie(req, DEVICE_COOKIE);
    if (!token) return null;
    let query = supabase.from('pos_devices')
        .select('id,store_id,device_name,status,device_token_hash')
        .eq('device_token_hash', sha256(token))
        .eq('status', 'active');
    if (storeId) query = query.eq('store_id', storeId);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data || null;
}

async function getActivePosSession(req, storeId = null) {
    const token = getCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const now = new Date().toISOString();
    let query = supabase.from('pos_sessions')
        .select('id,store_id,device_id,worker_id,expires_at')
        .eq('token_hash', sha256(token))
        .is('revoked_at', null)
        .gt('expires_at', now);
    if (storeId) query = query.eq('store_id', storeId);
    const { data: session, error } = await query.maybeSingle();
    if (error) throw error;
    if (!session) return null;

    const [deviceResult, workerResult, storeResult] = await Promise.all([
        supabase.from('pos_devices').select('id,device_name,status,device_token_hash').eq('id', session.device_id).eq('store_id', session.store_id).maybeSingle(),
        supabase.from('pos_workers').select('id,store_id,username,display_name,role,status,deleted_at').eq('id', session.worker_id).eq('store_id', session.store_id).maybeSingle(),
        supabase.from('stores').select('id,nombre,configuracion,tipo').eq('id', session.store_id).maybeSingle()
    ]);
    if (deviceResult.error) throw deviceResult.error;
    if (workerResult.error) throw workerResult.error;
    if (storeResult.error) throw storeResult.error;
    const device = deviceResult.data;
    const worker = workerResult.data;
    const store = storeResult.data;
    const deviceToken = getCookie(req, DEVICE_COOKIE);
    if (!device || device.status !== 'active' || !deviceToken || device.device_token_hash !== sha256(deviceToken)) return null;
    if (!worker || worker.status !== 'active' || worker.deleted_at || worker.store_id !== session.store_id) return null;
    if (!store || (store.configuracion?.tipo || store.tipo) === 'reserva') return null;
    if (!await hasPosEntitlement(store.id)) {
        await supabase.from('pos_sessions').update({ revoked_at: new Date().toISOString() }).eq('id', session.id).is('revoked_at', null);
        return null;
    }
    if (worker.store_id && session.store_id !== store.id) return null;
    return { session, device, worker, store };
}

async function hashPassword(password) {
    const salt = randomBytes(16);
    const derived = await scrypt(password, salt, 64);
    return `scrypt$${salt.toString('hex')}$${Buffer.from(derived).toString('hex')}`;
}

async function verifyPassword(password, encoded) {
    if (typeof encoded !== 'string') return false;
    const [algorithm, saltHex, hashHex, extra] = encoded.split('$');
    if (algorithm !== 'scrypt' || extra !== undefined || !/^[a-f0-9]{32}$/.test(saltHex || '') || !/^[a-f0-9]{128}$/.test(hashHex || '')) return false;
    const actual = Buffer.from(await scrypt(password, Buffer.from(saltHex, 'hex'), 64));
    const expected = Buffer.from(hashHex, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Owner management: activation codes, devices and cashier accounts.
router.post('/activation-codes', requirePosManagementAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.body?.storeId);
        if (!store) return res.status(404).json({ success: false, error: 'Tienda de ventas no encontrada.' });
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const code = Array.from({ length: 8 }, () => alphabet[randomInt(0, alphabet.length)]).join('');
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        const { data, error } = await supabase.from('pos_activation_codes').insert({
            store_id: store.id,
            owner_user_id: store.owner_id,
            code_hash: sha256(code),
            expires_at: expiresAt
        }).select('id,expires_at').single();
        if (error) throw error;
        await writeAudit({ store_id: store.id, actor_owner_id: req.user?.id || null, event_type: 'activation_code_created', details: { activation_id: data.id, expires_at: data.expires_at, actor_role: req.admin?.role || (req.isCentralAdmin ? 'superadmin' : 'owner') } });
        return res.status(201).json({ success: true, code, expiresAt: data.expires_at, expiresInSeconds: 600 });
    } catch (error) {
        console.error('[POS] No se pudo generar código:', error?.code || 'POS_CODE_CREATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo generar el código. Intenta nuevamente.' });
    }
});

router.get('/devices', requirePosManagementAuth, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.query.storeId);
        if (!store) return res.status(404).json({ success: false, error: 'Tienda de ventas no encontrada.' });
        const { data, error } = await supabase.from('pos_devices')
            .select('id,device_name,status,activated_at,last_seen_at,revoked_at')
            .eq('store_id', store.id).order('created_at', { ascending: false }).limit(100);
        if (error) throw error;
        return res.json({ success: true, devices: data || [] });
    } catch (error) {
        console.error('[POS] No se pudieron listar dispositivos:', error?.code || 'POS_DEVICE_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron consultar los dispositivos.' });
    }
});

router.delete('/devices/:deviceId', requirePosManagementAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.body?.storeId);
        if (!store || !/^[0-9a-f-]{36}$/i.test(req.params.deviceId)) return res.status(404).json({ success: false, error: 'Dispositivo no encontrado.' });
        const now = new Date().toISOString();
        const { data, error } = await supabase.from('pos_devices').update({ status: 'revoked', revoked_at: now, revoked_by: req.user?.id || null, updated_at: now })
            .eq('id', req.params.deviceId).eq('store_id', store.id).eq('status', 'active').select('id').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'El dispositivo no existe o ya estaba revocado.' });
        const { error: sessionsError } = await supabase.from('pos_sessions').update({ revoked_at: now })
            .eq('device_id', data.id).eq('store_id', store.id).is('revoked_at', null);
        if (sessionsError) throw sessionsError;
        await writeAudit({ store_id: store.id, device_id: data.id, actor_owner_id: req.user?.id || null, event_type: 'device_revoked', details: { actor_role: req.admin?.role || (req.isCentralAdmin ? 'superadmin' : 'owner') } });
        return res.json({ success: true });
    } catch (error) {
        console.error('[POS] No se pudo revocar dispositivo:', error?.code || 'POS_DEVICE_REVOKE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo revocar el dispositivo.' });
    }
});

router.get('/workers', requirePosManagementAuth, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.query.storeId);
        if (!store) return res.status(404).json({ success: false, error: 'Tienda de ventas no encontrada.' });
        const { data, error } = await supabase.from('pos_workers')
            .select('id,username,display_name,role,status,deleted_at,created_at,last_login_at')
            .eq('store_id', store.id).order('created_at', { ascending: false });
        if (error) throw error;
        return res.json({ success: true, workers: data || [] });
    } catch (error) {
        console.error('[POS] No se pudieron listar trabajadores:', error?.code || 'POS_WORKER_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron consultar los trabajadores.' });
    }
});

// A worker creates their own account only after this device has been authorized by the owner.
router.post('/workers', requireSameOrigin, async (req, res) => {
    try {
        const storeId = req.body?.storeId;
        if (!validStoreId(storeId)) return res.status(400).json({ success: false, error: 'Tienda inválida.' });
        if (!await hasPosEntitlement(storeId)) return res.status(403).json({ success: false, error: 'El POS no está incluido o autorizado para esta tienda.', code: 'POS_NOT_ENTITLED' });
        const device = await getActiveDevice(req, storeId);
        if (!device) return res.status(403).json({ success: false, error: 'Este dispositivo no está autorizado.' });
        const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (!/^[a-z0-9._-]{3,40}$/.test(username) || displayName.length < 2 || displayName.length > 120 || password.length < 12 || password.length > 128) {
            return res.status(400).json({ success: false, error: 'Completa el nombre, un usuario válido y una contraseña de 12 a 128 caracteres.' });
        }
        const passwordHash = await hashPassword(password);
        const { data, error } = await supabase.from('pos_workers').insert({
            store_id: storeId, username, display_name: displayName, password_hash: passwordHash,
            role: 'cashier', status: 'active', created_by: null
        }).select('id,username,display_name,role,status').single();
        if (error) {
            if (error.code === '23505') return res.status(409).json({ success: false, error: 'Ese nombre de usuario ya existe en esta tienda.' });
            throw error;
        }
        await writeAudit({ store_id: storeId, device_id: device.id, worker_id: data.id, event_type: 'worker_registered', details: { username, role: 'cashier' } });
        return res.status(201).json({ success: true, worker: { id: data.id, username: data.username, displayName: data.display_name, role: data.role } });
    } catch (error) {
        console.error('[POS] No se pudo registrar trabajador:', error?.code || 'POS_WORKER_REGISTER_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo crear la cuenta. Intenta nuevamente.' });
    }
});

router.patch('/workers/:workerId', requirePosManagementAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.body?.storeId);
        if (!store || !/^[0-9a-f-]{36}$/i.test(req.params.workerId)) return res.status(404).json({ success: false, error: 'Trabajador no encontrado.' });
        const updates = {};
        if (req.body?.status === 'active' || req.body?.status === 'suspended') updates.status = req.body.status;
        if (req.body?.role === 'cashier' || req.body?.role === 'supervisor') updates.role = req.body.role;
        if (req.body?.password !== undefined) {
            if (typeof req.body.password !== 'string' || req.body.password.length < 12 || req.body.password.length > 128) return res.status(400).json({ success: false, error: 'La contraseña debe tener entre 12 y 128 caracteres.' });
            updates.password_hash = await hashPassword(req.body.password);
            updates.password_changed_at = new Date().toISOString();
        }
        if (!Object.keys(updates).length) return res.status(400).json({ success: false, error: 'No hay cambios válidos.' });
        const { data, error } = await supabase.from('pos_workers').update(updates).eq('id', req.params.workerId).eq('store_id', store.id)
            .select('id,username,display_name,role,status,deleted_at').is('deleted_at', null).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Trabajador no encontrado.' });
        if (updates.status === 'suspended' || updates.password_hash || updates.role) {
            const { error: sessionError } = await supabase.from('pos_sessions').update({ revoked_at: new Date().toISOString() })
                .eq('worker_id', data.id).eq('store_id', store.id).is('revoked_at', null);
            if (sessionError) throw sessionError;
        }
        await writeAudit({ store_id: store.id, worker_id: data.id, actor_owner_id: req.user?.id || null, event_type: updates.status === 'suspended' ? 'worker_suspended' : updates.password_hash ? 'worker_password_reset' : updates.role ? 'worker_role_changed' : 'worker_updated', details: { actor_role: req.admin?.role || (req.isCentralAdmin ? 'superadmin' : 'owner') } });
        return res.json({ success: true, worker: data });
    } catch (error) {
        console.error('[POS] No se pudo actualizar trabajador:', error?.code || 'POS_WORKER_UPDATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo actualizar el trabajador.' });
    }
});


router.delete('/workers/:workerId', requirePosManagementAuth, requireSameOrigin, async (req, res) => {
    try {
        const store = await getOwnedSalesStore(req, req.body?.storeId);
        if (!store || !/^[0-9a-f-]{36}$/i.test(req.params.workerId)) return res.status(404).json({ success: false, error: 'Trabajador no encontrado.' });
        const now = new Date().toISOString();
        const { data, error } = await supabase.from('pos_workers').update({ status: 'suspended', deleted_at: now, updated_at: now })
            .eq('id', req.params.workerId).eq('store_id', store.id).is('deleted_at', null)
            .select('id').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Trabajador no encontrado o ya eliminado.' });
        const { error: sessionError } = await supabase.from('pos_sessions').update({ revoked_at: now })
            .eq('worker_id', data.id).eq('store_id', store.id).is('revoked_at', null);
        if (sessionError) throw sessionError;
        await writeAudit({ store_id: store.id, worker_id: data.id, actor_owner_id: req.user?.id || null, event_type: 'worker_deleted', details: { actor_role: req.admin?.role || (req.isCentralAdmin ? 'superadmin' : 'owner') } });
        return res.json({ success: true });
    } catch (error) {
        console.error('[POS] No se pudo eliminar trabajador:', error?.code || 'POS_WORKER_DELETE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo eliminar el trabajador.' });
    }
});

router.get('/device', async (req, res) => {
    try {
        const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : null;
        if (!validStoreId(storeId)) return res.status(400).json({ success: false, error: 'Tienda inválida.' });
        if (!await hasPosEntitlement(storeId)) return res.status(403).json({ success: false, error: 'El POS no está incluido o autorizado para esta tienda.', code: 'POS_NOT_ENTITLED' });
        const device = await getActiveDevice(req, storeId);
        let hasWorkers = false;
        if (device) {
            const { count, error: countError } = await supabase.from('pos_workers').select('id', { count: 'exact', head: true }).eq('store_id', storeId).is('deleted_at', null);
            if (countError) throw countError;
            hasWorkers = (count || 0) > 0;
        }
        return res.json({ success: true, authorized: Boolean(device), hasWorkers, device: device ? { id: device.id, name: device.device_name } : null });
    } catch (error) {
        console.error('[POS] No se pudo validar dispositivo:', error?.code || 'POS_DEVICE_CHECK_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo validar el dispositivo.' });
    }
});

// First-time device activation: the code is consumed in one database transaction.
router.post('/activate', requireSameOrigin, async (req, res) => {
    try {
        const storeId = req.body?.storeId;
        const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
        const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName.trim().slice(0, 120) : 'Dispositivo POS';
        if (!validStoreId(storeId) || !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return res.status(400).json({ success: false, error: 'El código debe tener 8 caracteres alfanuméricos.' });
        if (!await hasPosEntitlement(storeId)) return res.status(403).json({ success: false, error: 'El POS no está incluido o autorizado para esta tienda.', code: 'POS_NOT_ENTITLED' });
        const bucketHash = getIpBucket(req, `activation:${storeId}`);
        const { data: allowed, error: limitError } = await supabase.rpc('consume_pos_activation_attempt', { p_bucket_hash: bucketHash, p_now: new Date().toISOString() });
        if (limitError) throw limitError;
        if (allowed !== true) return res.status(429).json({ success: false, error: 'Demasiados intentos. Solicita un nuevo código al propietario más tarde.' });
        const deviceToken = randomBytes(32).toString('base64url');
        const { data: deviceId, error } = await supabase.rpc('redeem_pos_activation_code', {
            p_store_id: storeId,
            p_code_hash: sha256(code),
            p_device_name: deviceName,
            p_device_token_hash: sha256(deviceToken)
        });
        if (error) throw error;
        if (!deviceId) return res.status(400).json({ success: false, error: 'El código no es válido, venció o ya fue utilizado.' });
        setCookie(res, req, DEVICE_COOKIE, deviceToken, 365 * 24 * 60 * 60);
        return res.json({ success: true, deviceAuthorized: true, next: 'worker_login' });
    } catch (error) {
        console.error('[POS] Falló activación:', error?.code || 'POS_ACTIVATION_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo completar la activación. Intenta nuevamente.' });
    }
});

router.post('/login', requireSameOrigin, async (req, res) => {
    try {
        const storeId = req.body?.storeId;
        const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (!validStoreId(storeId) || !await hasPosEntitlement(storeId)) return res.status(403).json({ success: false, error: 'El POS no está incluido o autorizado para esta tienda.', code: 'POS_NOT_ENTITLED' });
        const device = await getActiveDevice(req, storeId);
        if (!device) return res.status(401).json({ success: false, error: 'Este dispositivo no está autorizado. Solicita un código al propietario.' });
        if (!validStoreId(storeId) || !/^[a-z0-9._-]{3,40}$/.test(username) || password.length > 128) return res.status(401).json({ success: false, error: 'Usuario o contraseña incorrectos.' });
        const { data: worker, error } = await supabase.from('pos_workers')
            .select('id,username,display_name,password_hash,role,status,deleted_at')
            .eq('store_id', storeId).eq('username', username).maybeSingle();
        if (error) throw error;
        const valid = worker && worker.status === 'active' && !worker.deleted_at && await verifyPassword(password, worker.password_hash);
        if (!valid) {
            const loginBucket = getIpBucket(req, `login:${storeId}`);
            const { data: loginAllowed, error: loginLimitError } = await supabase.rpc('consume_pos_activation_attempt', { p_bucket_hash: loginBucket, p_now: new Date().toISOString() });
            if (loginLimitError) throw loginLimitError;
            if (loginAllowed !== true) return res.status(429).json({ success: false, error: 'Demasiados intentos de acceso. Espera 15 minutos.' });
            return res.status(401).json({ success: false, error: 'Usuario o contraseña incorrectos.' });
        }
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        const { error: sessionError } = await supabase.from('pos_sessions').insert({
            store_id: storeId, device_id: device.id, worker_id: worker.id,
            token_hash: sha256(token), expires_at: expiresAt
        });
        if (sessionError) throw sessionError;
        await supabase.from('pos_workers').update({ last_login_at: new Date().toISOString() }).eq('id', worker.id).eq('store_id', storeId);
        await supabase.from('pos_devices').update({ last_seen_at: new Date().toISOString() }).eq('id', device.id);
        await writeAudit({ store_id: storeId, device_id: device.id, worker_id: worker.id, event_type: 'worker_login', details: { role: worker.role } });
        setCookie(res, req, SESSION_COOKIE, token, SESSION_TTL_MS / 1000);
        return res.json({ success: true, worker: { id: worker.id, username: worker.username, displayName: worker.display_name, role: worker.role } });
    } catch (error) {
        console.error('[POS] Falló inicio de sesión:', error?.code || 'POS_LOGIN_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo iniciar sesión. Intenta nuevamente.' });
    }
});

router.get('/session', async (req, res) => {
    try {
        const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : null;
        if (!validStoreId(storeId)) return res.status(400).json({ success: false, authenticated: false });
        const active = await getActivePosSession(req, storeId);
        if (!active) return res.status(401).json({ success: false, authenticated: false });
        await supabase.from('pos_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', active.session.id);
        await supabase.from('pos_devices').update({ last_seen_at: new Date().toISOString() }).eq('id', active.device.id);
        return res.json({ success: true, authenticated: true, store: { id: active.store.id, name: active.store.nombre }, worker: { id: active.worker.id, username: active.worker.username, displayName: active.worker.display_name, role: active.worker.role } });
    } catch (error) {
        console.error('[POS] No se pudo validar sesión:', error?.code || 'POS_SESSION_CHECK_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo validar la sesión.' });
    }
});

// Read-only catalog for an authenticated POS worker. Stock is deliberately omitted
// until physical and online inventory are separated and initialized.
router.get('/catalog', async (req, res) => {
    try {
        const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : null;
        if (!validStoreId(storeId)) return res.status(400).json({ success: false, error: 'Tienda inválida.' });

        const active = await getActivePosSession(req, storeId);
        if (!active) return res.status(401).json({ success: false, error: 'La sesión del POS no está autorizada.' });

        const { data: products, error: productsError } = await supabase.from('products')
            .select('id,tienda,nombre,descripcion,precio,descuento,imagen,images,categoria,disponible,has_variants')
            .eq('tienda', active.store.id)
            .order('created_at', { ascending: false })
            .limit(500);
        if (productsError) throw productsError;

        const productIds = (products || []).map(product => product.id);
        let variants = [];
        if (productIds.length) {
            const { data, error: variantsError } = await supabase.from('inventory')
                .select('id,product_id,variant_name,sku,price_adjustment,is_default')
                .in('product_id', productIds)
                .order('id', { ascending: true })
                .limit(2000);
            if (variantsError) throw variantsError;
            variants = data || [];
        }

        const variantsByProduct = new Map();
        for (const variant of variants) {
            const list = variantsByProduct.get(variant.product_id) || [];
            list.push(variant);
            variantsByProduct.set(variant.product_id, list);
        }

        const catalog = (products || []).map(product => ({
            id: product.id,
            name: product.nombre,
            description: product.descripcion || '',
            price: Number(product.precio),
            discount: Number(product.descuento || 0),
            image: [
                ...(Array.isArray(product.imagen) ? product.imagen : [product.imagen]),
                ...(Array.isArray(product.images) ? product.images : [product.images])
            ].find(value => typeof value === 'string' && value.trim()) || null,
            category: product.categoria || 'otros',
            available: product.disponible === true,
            hasVariants: product.has_variants === true,
            variants: variantsByProduct.get(product.id) || []
        }));

        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true,
            store: { id: active.store.id, name: active.store.nombre },
            products: catalog,
            inventorySetupRequired: true
        });
    } catch (error) {
        console.error('[POS] No se pudo cargar el catálogo:', error?.code || 'POS_CATALOG_LOAD_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar el catálogo de productos.' });
    }
});

router.post('/logout', requireSameOrigin, async (req, res) => {
    try {
        const active = await getActivePosSession(req);
        if (active) {
            await supabase.from('pos_sessions').update({ revoked_at: new Date().toISOString() }).eq('id', active.session.id);
            await writeAudit({ store_id: active.session.store_id, device_id: active.device.id, worker_id: active.worker.id, event_type: 'worker_logout', details: {} });
        }
        clearCookie(res, req, SESSION_COOKIE);
        return res.json({ success: true });
    } catch (error) {
        console.error('[POS] No se pudo cerrar sesión:', error?.code || 'POS_LOGOUT_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cerrar la sesión.' });
    }
});

export default router;
