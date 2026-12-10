import crypto from 'node:crypto';

function getSigningKey() {
    const secret = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || '';
    return secret ? crypto.createHash('sha256').update('tienda-fg:admin-session:v1:' + secret, 'utf8').digest() : null;
}

export function getAdminAuthFingerprint() {
    const secret = process.env.ADMIN_PASSWORD || '';
    return secret ? crypto.createHash('sha256').update(secret, 'utf8').digest('hex') : null;
}

export function createAdminSessionToken() {
    const key = getSigningKey();
    const authFingerprint = getAdminAuthFingerprint();
    if (!key || !authFingerprint) return null;
    const expiry = Date.now() + 3600000;
    const payload = Buffer.from(JSON.stringify({
        role: 'superadmin', authFingerprint, issuedAt: Date.now(),
        expiry, nonce: crypto.randomBytes(16).toString('hex')
    })).toString('base64url');
    const signature = crypto.createHmac('sha256', key).update(payload).digest('base64url');
    return { token: payload + '.' + signature, expiry };
}

export function getAdminSession(token) {
    if (typeof token !== 'string' || token.length > 1024) return null;
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
    const key = getSigningKey();
    const fingerprint = getAdminAuthFingerprint();
    if (!key || !fingerprint) return null;
    const expected = crypto.createHmac('sha256', key).update(parts[0]).digest();
    let supplied;
    try { supplied = Buffer.from(parts[1], 'base64url'); } catch (_) { return null; }
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
    let session;
    try { session = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch (_) { return null; }
    if (session.role !== 'superadmin' || session.authFingerprint !== fingerprint ||
        !Number.isFinite(session.expiry) || session.expiry <= Date.now() ||
        !Number.isFinite(session.issuedAt) || session.issuedAt > Date.now() + 30000 ||
        typeof session.nonce !== 'string') return null;
    return session;
}

export const requireAuth = (req, res, next) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\\s+([A-Za-z0-9._-]{40,1024})$/i);
    const session = match ? getAdminSession(match[1]) : null;
    if (!session) return res.status(401).json({ success: false, error: 'No autorizado' });
    req.admin = Object.freeze({ role: 'superadmin' });
    return next();
};
