import crypto from 'crypto';
import { sessions } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';

const LOGIN_ATTEMPT_ACTION = 'admin_login_failed';
const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

// El registro persistente conserva los límites tras reinicios del servidor.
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
        const submitted = Buffer.from(typeof req.body?.password === 'string' ? req.body.password : '');
        const expected = Buffer.from(process.env.ADMIN_PASSWORD || '');
        const valid = expected.length > 0 && submitted.length === expected.length &&
            crypto.timingSafeEqual(submitted, expected);

        // PostgreSQL serializa el control por IP y el límite global en una sola
        // transacción, incluso cuando hay varias instancias o peticiones simultáneas.
        const { data, error } = await supabase.rpc('record_admin_login_attempt', {
            p_ip: ip,
            p_password_valid: valid,
            p_details: { route: '/api/admin/login' }
        });

        if (error) {
            console.error('[security] Control de intentos de login:', error.code || 'DB_ERROR');
            return res.status(503).json({
                success: false,
                error: 'Servicio de autenticación temporalmente no disponible.'
            });
        }

        const decision = Array.isArray(data) ? data[0] : data;
        if (!decision || typeof decision.allowed !== 'boolean') {
            console.error('[security] Respuesta inválida del control de login');
            return res.status(503).json({
                success: false,
                error: 'Servicio de autenticación temporalmente no disponible.'
            });
        }

        if (!decision.allowed) {
            const retryAfter = Math.max(1, Number.parseInt(decision.retry_after_seconds, 10) || 60);
            res.setHeader('Retry-After', String(retryAfter));
            return res.status(429).json({
                success: false,
                error: 'Demasiados intentos. Intenta más tarde.'
            });
        }

        if (!valid) {
            return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });
        }

        const token = crypto.randomBytes(32).toString('hex');
        const expiry = Date.now() + 3600000;
        sessions.set(token, { expiry, ip });
        return res.json({ success: true, token, expires: expiry });
    } catch (error) {
        console.error('[security] Error inesperado en login:', error?.message || 'UNKNOWN_ERROR');
        if (!res.headersSent) {
            return res.status(503).json({
                success: false,
                error: 'Servicio de autenticación temporalmente no disponible.'
            });
        }
    }
};

export const verifySession = (req, res) => {
    const token = req.headers.authorization?.replace(/^Bearer\\s+/i, '');
    const session = token && sessions.get(token);
    if (!session || session.expiry < Date.now()) return res.status(401).json({ valid: false });
    session.expiry = Date.now() + 3600000;
    res.json({ valid: true });
};

export const logout = (req, res) => {
    const token = req.headers.authorization?.replace(/^Bearer\\s+/i, '');
    if (token) sessions.delete(token);
    res.json({ success: true });
};
