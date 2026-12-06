import crypto from 'crypto';
import { sessions } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';

const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_ACTION = 'admin_login_failed';
const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_LOGIN_QUEUE_PER_IP = 5;
const MAX_CONCURRENT_LOGIN_IPS = 1000;
const loginQueues = new Map();

// El contador persistente permite conservar el límite tras reinicios del servidor.
setInterval(async () => {
    try {
        const cutoff = new Date(Date.now() - LOGIN_ATTEMPT_RETENTION_MS).toISOString();
        const { error } = await supabase
            .from('failed_attempts')
            .delete()
            .eq('action', LOGIN_ATTEMPT_ACTION)
            .lt('created_at', cutoff);

        if (error) console.error('[security] Limpieza de intentos fallidos:', error.code || 'DB_ERROR');
    } catch (error) {
        console.error('[security] Falló la limpieza de intentos antiguos:', error?.message || 'UNKNOWN_ERROR');
    }
}, 60 * 60 * 1000).unref?.();

const processLogin = async (req, res, ip) => {
    const now = Date.now();
    const cutoff = new Date(now - LOGIN_WINDOW_MS).toISOString();

    // Si Supabase no responde, se falla de forma cerrada y no se concede acceso.
    const { data: recentAttempts, error: readError } = await supabase
        .from('failed_attempts')
        .select('created_at')
        .eq('ip', ip)
        .eq('action', LOGIN_ATTEMPT_ACTION)
        .gte('created_at', cutoff)
        .order('created_at', { ascending: true })
        .limit(MAX_LOGIN_ATTEMPTS);

    if (readError) {
        console.error('[security] Consulta del límite de login:', readError.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
    }

    if ((recentAttempts || []).length >= MAX_LOGIN_ATTEMPTS) {
        const firstAttemptAt = Date.parse(recentAttempts[0].created_at);
        const retryAfter = Number.isFinite(firstAttemptAt)
            ? Math.max(1, Math.ceil((firstAttemptAt + LOGIN_WINDOW_MS - now) / 1000))
            : 60;
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ success: false, error: 'Demasiados intentos. Intenta más tarde.' });
    }

    const submitted = Buffer.from(typeof req.body?.password === 'string' ? req.body.password : '');
    const expected = Buffer.from(process.env.ADMIN_PASSWORD || '');
    const valid = expected.length > 0 && submitted.length === expected.length &&
        crypto.timingSafeEqual(submitted, expected);

    if (valid) {
        const { error: clearError } = await supabase
            .from('failed_attempts')
            .delete()
            .eq('ip', ip)
            .eq('action', LOGIN_ATTEMPT_ACTION);

        if (clearError) {
            console.error('[security] Limpieza tras login correcto:', clearError.code || 'DB_ERROR');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }

        const token = crypto.randomBytes(32).toString('hex');
        const expiry = now + 3600000;
        sessions.set(token, { expiry, ip });
        return res.json({ success: true, token, expires: expiry });
    }

    const { error: insertError } = await supabase.from('failed_attempts').insert({
        ip,
        action: LOGIN_ATTEMPT_ACTION,
        details: { route: '/api/admin/login' }
    });

    if (insertError) {
        console.error('[security] Registro de intento fallido:', insertError.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
    }

    return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });
};

export const login = async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
    let queue = loginQueues.get(ip);

    if (!queue) {
        if (loginQueues.size >= MAX_CONCURRENT_LOGIN_IPS) {
            res.setHeader('Retry-After', '10');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación ocupado. Intenta más tarde.' });
        }
        queue = { pending: 0, tail: Promise.resolve() };
        loginQueues.set(ip, queue);
    }

    if (queue.pending >= MAX_LOGIN_QUEUE_PER_IP) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ success: false, error: 'Demasiadas solicitudes simultáneas. Intenta más tarde.' });
    }

    queue.pending += 1;
    const previous = queue.tail;
    let release;
    queue.tail = new Promise(resolve => { release = resolve; });

    await previous;
    try {
        return await processLogin(req, res, ip);
    } catch (error) {
        console.error('[security] Error inesperado en login:', error?.message || 'UNKNOWN_ERROR');
        if (!res.headersSent) {
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }
    } finally {
        queue.pending -= 1;
        release();
        if (queue.pending === 0 && loginQueues.get(ip) === queue) loginQueues.delete(ip);
    }
};

export const verifySession = (req, res) => {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const session = token && sessions.get(token);
    if (!session || session.expiry < Date.now()) return res.status(401).json({ valid: false });
    session.expiry = Date.now() + 3600000;
    res.json({ valid: true });
};

export const logout = (req, res) => {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (token) sessions.delete(token);
    res.json({ success: true });
};
