import crypto from 'node:crypto';
import { sessions, getAdminAuthFingerprint } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';

const LOGIN_ATTEMPT_ACTION = 'admin_login_failed';
const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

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

export const login = async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);

    try {
        const configuredPassword = process.env.ADMIN_PASSWORD || '';
        if (!configuredPassword) {
            console.error('[security] ADMIN_PASSWORD no está configurada en el entorno del servidor.');
            return res.status(503).json({ success: false, error: 'Autenticación administrativa no configurada.' });
        }

        const submitted = Buffer.from(typeof req.body?.password === 'string' ? req.body.password : '');
        const expected = Buffer.from(configuredPassword);
        const valid = submitted.length === expected.length && crypto.timingSafeEqual(submitted, expected);

        const { data, error } = await supabase.rpc('record_admin_login_attempt', {
            p_ip: ip,
            p_password_valid: valid,
            p_details: { route: '/api/admin/login' }
        });

        if (error) {
            console.error('[security] Control de intentos de login:', error.code || 'DB_ERROR');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }

        const decision = Array.isArray(data) ? data[0] : data;
        if (!decision || typeof decision.allowed !== 'boolean') {
            console.error('[security] Respuesta inválida del control de login');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }

        if (!decision.allowed) {
            const retryAfter = Math.max(1, Number.parseInt(decision.retry_after_seconds, 10) || 60);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({ success: false, error: 'Demasiados intentos. Intenta más tarde.' });
        }

        if (!valid) return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });

        const token = crypto.randomBytes(32).toString('hex');
        const expiry = Date.now() + 3600000;
        const authFingerprint = getAdminAuthFingerprint();
        if (!authFingerprint) {
            return res.status(503).json({ success: false, error: 'Autenticación administrativa no configurada.' });
        }

        sessions.set(token, {
            role: 'superadmin',
            authMethod: 'render_environment_password',
            authFingerprint,
            expiry,
            ip
        });

        return res.setHeader('Cache-Control', 'no-store').json({ success: true, token, expires: expiry });
    } catch (error) {
        console.error('[security] Error inesperado en login:', error?.message || 'UNKNOWN_ERROR');
        if (!res.headersSent) {
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }
    }
};

export const verifySession = (req, res) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([a-f0-9]{64})$/i);
    const token = match?.[1];
    const session = token && sessions.get(token);
    const fingerprint = getAdminAuthFingerprint();

    if (!session || !fingerprint || session.role !== 'superadmin' ||
        session.authFingerprint !== fingerprint || session.expiry <= Date.now()) {
        if (token) sessions.delete(token);
        return res.status(401).json({ valid: false });
    }

    session.expiry = Date.now() + 3600000;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ valid: true, role: 'superadmin' });
};

export const logout = (req, res) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([a-f0-9]{64})$/i);
    if (match) sessions.delete(match[1]);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true });
};
