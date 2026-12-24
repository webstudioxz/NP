import crypto from 'node:crypto';
import { createAdminSessionToken, getAdminSession, persistAdminSession, revokeAdminSession, getAdminSessionToken, setAdminSessionCookieValue, clearAdminSessionCookie, isTrustedAdminOrigin } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';
import { runtimeConfig } from '../config/runtime.js';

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
        if (!isTrustedAdminOrigin(req)) {
            return res.status(403).json({ success: false, error: 'Origen no autorizado.', code: 'ADMIN_CSRF_BLOCKED' });
        }
        const configuredPassword = runtimeConfig.adminPassword;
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

        const session = createAdminSessionToken();
        if (!session) return res.status(503).json({ success: false, error: 'Autenticación administrativa no configurada.' });
        try {
            await persistAdminSession(session.token, session.expiry, ip);
        } catch (sessionError) {
            console.error('[security] No se pudo persistir la sesión administrativa:', sessionError?.code || 'SESSION_STORE_ERROR');
            return res.status(503).json({ success: false, error: 'No se pudo iniciar una sesión segura. Intenta nuevamente.' });
        }
        setAdminSessionCookieValue(res, session.token, session.expiry, req);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, expires: session.expiry });
    } catch (error) {
        console.error('[security] Error inesperado en login:', error?.message || 'UNKNOWN_ERROR');
        if (!res.headersSent) {
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }
    }
};

export const googleLogin = async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);

    try {
        if (!isTrustedAdminOrigin(req)) {
            return res.status(403).json({ success: false, error: 'Origen no autorizado.', code: 'ADMIN_CSRF_BLOCKED' });
        }

        const accessToken = typeof req.body?.access_token === 'string' ? req.body.access_token : '';
        let user = null;
        if (accessToken.length >= 20 && accessToken.length <= 8192) {
            const { data, error } = await supabase.auth.getUser(accessToken);
            if (!error && data?.user?.id) user = data.user;
        }

        const email = String(user?.email || '').trim().toLowerCase();
        const providers = new Set([
            user?.app_metadata?.provider,
            ...(Array.isArray(user?.identities) ? user.identities.map(identity => identity?.provider) : [])
        ].filter(Boolean));
        const emailConfirmed = Boolean(user?.email_confirmed_at || user?.confirmed_at);
        const authorized = Boolean(
            user && email && emailConfirmed && providers.has('google') &&
            runtimeConfig.superadminEmails.includes(email)
        );

        const { data, error } = await supabase.rpc('record_admin_login_attempt', {
            p_ip: ip,
            p_password_valid: authorized,
            p_details: { route: '/api/admin/google-login', method: 'google' }
        });
        if (error) {
            console.error('[security] Control de intentos de Google Admin:', error.code || 'DB_ERROR');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }

        const decision = Array.isArray(data) ? data[0] : data;
        if (!decision || typeof decision.allowed !== 'boolean') {
            console.error('[security] Respuesta inválida del control de Google Admin');
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }
        if (!decision.allowed) {
            const retryAfter = Math.max(1, Number.parseInt(decision.retry_after_seconds, 10) || 60);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({ success: false, error: 'Demasiados intentos. Intenta más tarde.' });
        }
        if (!authorized) {
            return res.status(403).json({ success: false, error: 'Esta cuenta de Google no está autorizada para Administración Central.' });
        }

        const session = createAdminSessionToken({ authMethod: 'google', email });
        if (!session) return res.status(503).json({ success: false, error: 'No se pudo preparar una sesión administrativa segura.' });
        try {
            await persistAdminSession(session.token, session.expiry, ip);
        } catch (sessionError) {
            console.error('[security] No se pudo persistir la sesión Google:', sessionError?.code || 'SESSION_STORE_ERROR');
            return res.status(503).json({ success: false, error: 'No se pudo iniciar una sesión segura. Intenta nuevamente.' });
        }

        setAdminSessionCookieValue(res, session.token, session.expiry, req);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, expires: session.expiry });
    } catch (error) {
        console.error('[security] Error inesperado en Google Admin:', error?.code || 'GOOGLE_ADMIN_LOGIN_ERROR');
        if (!res.headersSent) {
            return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
        }
    }
};

export const verifySession = async (req, res) => {
    const cookieHeader = String(req.headers.cookie || '');
    const cookiePresent = cookieHeader.split(';').some(part => part.trim().startsWith('tienda_admin_session='));
    const token = getAdminSessionToken(req);
    try {
        const session = token ? await getAdminSession(token) : null;
        if (!session) {
            res.setHeader('Cache-Control', 'no-store');
            return res.status(401).json({ valid: false, cookiePresent, cookieAccepted: Boolean(token) });
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ valid: true, role: 'superadmin', expires: session.expiry });
    } catch (error) {
        console.error('[security] Error verificando sesión:', error?.code || 'SESSION_DB_ERROR');
        return res.status(503).json({ valid: false, error: 'No se pudo verificar la sesión.' });
    }
};

export const logout = async (req, res) => {
    const token = getAdminSessionToken(req);
    try {
        if (!isTrustedAdminOrigin(req)) {
            return res.status(403).json({ success: false, error: 'Origen no autorizado.', code: 'ADMIN_CSRF_BLOCKED' });
        }
        if (token) await revokeAdminSession(token);
        clearAdminSessionCookie(res, req);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true });
    } catch (error) {
        console.error('[security] No se pudo revocar la sesión:', error?.code || 'SESSION_REVOKE_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo cerrar la sesión de forma segura.' });
    }
};
