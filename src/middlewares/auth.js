import crypto from 'node:crypto';

export const sessions = new Map();

export function getAdminAuthFingerprint() {
    const secret = process.env.ADMIN_PASSWORD || '';
    return secret ? crypto.createHash('sha256').update(secret, 'utf8').digest('hex') : null;
}

function readAdminSession(req) {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([a-f0-9]{64})$/i);
    if (!match) return null;

    const token = match[1];
    const session = sessions.get(token);
    const currentFingerprint = getAdminAuthFingerprint();

    if (!session || !currentFingerprint ||
        session.role !== 'superadmin' ||
        session.authFingerprint !== currentFingerprint ||
        !Number.isFinite(session.expiry) || session.expiry <= Date.now()) {
        if (session) sessions.delete(token);
        return null;
    }

    return { token, session };
}

setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) {
        if (!session || session.expiry <= now ||
            session.role !== 'superadmin' ||
            session.authFingerprint !== getAdminAuthFingerprint()) {
            sessions.delete(token);
        }
    }
}, 300000).unref?.();

export function getAdminSession(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) return null;
    const session = sessions.get(token);
    const currentFingerprint = getAdminAuthFingerprint();

    if (!session || !currentFingerprint ||
        session.role !== 'superadmin' ||
        session.authFingerprint !== currentFingerprint ||
        !Number.isFinite(session.expiry) || session.expiry <= Date.now()) {
        if (session) sessions.delete(token);
        return null;
    }

    session.expiry = Date.now() + 3600000;
    sessions.set(token, session);
    return session;
}

export const requireAuth = (req, res, next) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\\s+([a-f0-9]{64})$/i);
    const session = match ? getAdminSession(match[1]) : null;
    if (!session) {
        return res.status(401).json({ success: false, error: 'No autorizado' });
    }

    req.admin = Object.freeze({ role: 'superadmin' });
    return next();
};
