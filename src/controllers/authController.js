import crypto from 'crypto';
import { sessions } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';

const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_ACTION = 'admin_login_failed';
const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

// El contador vive en Supabase para que todos los workers compartan el mismo límite.
// La limpieza solo elimina registros de este control que ya superaron su retención.
setInterval(async () => {
    const cutoff = new Date(Date.now() - LOGIN_ATTEMPT_RETENTION_MS).toISOString();
    const { error } = await supabase
        .from('failed_attempts')
        .delete()
        .eq('action', LOGIN_ATTEMPT_ACTION)
        .lt('created_at', cutoff);

    if (error) console.error('[security] No se pudieron limpiar intentos antiguos:', error.code || 'DB_ERROR');
}, 60 * 60 * 1000).unref?.();

export const login = async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
    const now = Date.now();
    const cutoff = new Date(now - LOGIN_WINDOW_MS).toISOString();

    // Consultar el historial compartido antes de comprobar la contraseña.
    // Si Supabase no está disponible, se falla de forma cerrada: no se concede acceso.
    const { data: recentAttempts, error: readError } = await supabase
        .from('failed_attempts')
        .select('created_at')
        .eq('ip', ip)
        .eq('action', LOGIN_ATTEMPT_ACTION)
        .gte('created_at', cutoff)
        .order('created_at', { ascending: true })
        .limit(MAX_LOGIN_ATTEMPTS);

    if (readError) {
        console.error('[security] No se pudo consultar el límite de inicio de sesión:', readError.code || 'DB_ERROR');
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
        // Una autenticación correcta limpia únicamente los fallos de esta IP.
        const { error: clearError } = await supabase
            .from('failed_attempts')
            .delete()
            .eq('ip', ip)
            .eq('action', LOGIN_ATTEMPT_ACTION);

        if (clearError) {
            console.error('[security] No se pudieron limpiar intentos tras autenticación:', clearError.code || 'DB_ERROR');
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
        console.error('[security] No se pudo registrar intento fallido:', insertError.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'Servicio de autenticación temporalmente no disponible.' });
    }

    return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });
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
