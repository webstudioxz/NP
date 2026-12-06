import crypto from 'crypto';
import { sessions } from '../middlewares/auth.js';

const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_LOGIN_IPS = 10000;

setInterval(() => {
    const now = Date.now();
    for (const [ip, attempt] of loginAttempts) {
        if (attempt.resetAt <= now) loginAttempts.delete(ip);
    }
}, 5 * 60 * 1000).unref?.();

export const login = (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let attempt = loginAttempts.get(ip);
    if (!attempt || attempt.resetAt <= now) {
        if (loginAttempts.size >= MAX_TRACKED_LOGIN_IPS) {
            for (const [trackedIp, trackedAttempt] of loginAttempts) {
                if (trackedAttempt.resetAt <= now) loginAttempts.delete(trackedIp);
            }
            // Mantiene acotada la memoria si llegan solicitudes desde muchas IP distintas.
            if (loginAttempts.size >= MAX_TRACKED_LOGIN_IPS) {
                const oldestIp = loginAttempts.keys().next().value;
                if (oldestIp !== undefined) loginAttempts.delete(oldestIp);
            }
        }
        attempt = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        loginAttempts.set(ip, attempt);
    }
    if (attempt.count >= MAX_LOGIN_ATTEMPTS) {
        const retryAfter = Math.max(1, Math.ceil((attempt.resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ success: false, error: 'Demasiados intentos. Intenta más tarde.' });
    }

    const submitted = Buffer.from(typeof req.body?.password === 'string' ? req.body.password : '');
    const expected = Buffer.from(process.env.ADMIN_PASSWORD || '');
    const valid = expected.length > 0 && submitted.length === expected.length &&
        crypto.timingSafeEqual(submitted, expected);

    if (valid) {
        loginAttempts.delete(ip);
        const token = crypto.randomBytes(32).toString('hex');
        const expiry = now + 3600000;
        sessions.set(token, { expiry, ip });
        return res.json({ success: true, token, expires: expiry });
    }

    attempt.count++;
    loginAttempts.set(ip, attempt);
    return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });
};

export const verifySession = (req, res) => {
    const token = req.headers.authorization?.replace('Bearer ', '');
    const session = sessions.get(token);
    if (!session || session.expiry < Date.now()) return res.status(401).json({ valid: false });
    session.expiry = Date.now() + 3600000;
    res.json({ valid: true });
};

export const logout = (req, res) => {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (token) sessions.delete(token);
    res.json({ success: true });
};