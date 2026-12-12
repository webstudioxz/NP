import crypto from 'node:crypto';
import { supabase } from '../config/supabase.js';
import { recordSentinelaStage } from '../services/sentinelaTracing.js';

function getSigningKey() {
    const secret = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || '';
    return secret ? crypto.createHash('sha256').update('tienda-fg:admin-session:v1:' + secret, 'utf8').digest() : null;
}

export function getAdminAuthFingerprint() {
    const secret = process.env.ADMIN_PASSWORD || '';
    return secret ? crypto.createHash('sha256').update(secret, 'utf8').digest('hex') : null;
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createAdminSessionToken() {
    const key = getSigningKey();
    const authFingerprint = getAdminAuthFingerprint();
    if (!key || !authFingerprint) return null;
    const issuedAt = Date.now();
    const expiry = issuedAt + (30 * 24 * 60 * 60 * 1000);
    const payload = Buffer.from(JSON.stringify({
        role: 'superadmin', authFingerprint, issuedAt, expiry,
        nonce: crypto.randomBytes(16).toString('hex')
    })).toString('base64url');
    const signature = crypto.createHmac('sha256', key).update(payload).digest('base64url');
    return { token: payload + '.' + signature, expiry };
}

export async function persistAdminSession(token, expiry, ip) {
    const { error } = await supabase.from('admin_sessions').insert({
        token: hashToken(token),
        expiry: new Date(expiry).toISOString(),
        ip: String(ip || 'unknown').slice(0, 64)
    });
    if (error) throw error;
}

export async function getAdminSession(token) {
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

    const { data, error } = await supabase
        .from('admin_sessions')
        .select('expiry')
        .eq('token', hashToken(token))
        .gt('expiry', new Date().toISOString())
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return session;
}

export async function revokeAdminSession(token) {
    if (typeof token !== 'string' || token.length > 1024) return;
    const { error } = await supabase.from('admin_sessions').delete().eq('token', hashToken(token));
    if (error) throw error;
}

export const requireAuth = (req, res, next) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([A-Za-z0-9._-]{40,1024})$/i);
    const token = match ? match[1] : null;
    getAdminSession(token).then(async session => {
        if (!session) {
            await recordSentinelaStage({
                stage: 'admin_session_rejected',
                state: 'rejected',
                department: 'identity',
                errorCode: token ? 'ADMIN_SESSION_INVALID_OR_REVOKED' : 'ADMIN_SESSION_MISSING',
                terminal: true
            });
            return res.status(401).json({ success: false, error: 'No autorizado' });
        }
        req.admin = Object.freeze({ role: 'superadmin' });
        // La consulta periódica del panel Sentinela ya verifica esta sesión.
        // No persistir una fila por cada lectura correcta; los rechazos y fallos
        // de autenticación continúan registrándose en recordSentinelaStage.
        if (req.method === 'GET' && String(req.originalUrl || '').split('?')[0] === '/api/admin/sentinela/overview') return next();
        await recordSentinelaStage({
            stage: 'admin_session_verified',
            state: 'completed',
            department: 'identity'
        });
        return next();
    }).catch(async error => {
        console.error('[security] No se pudo validar la sesión administrativa:', error?.code || 'SESSION_DB_ERROR');
        await recordSentinelaStage({
            stage: 'admin_session_validation_failed',
            state: 'failed',
            department: 'identity',
            errorCode: 'ADMIN_SESSION_VALIDATION_FAILED',
            terminal: true
        });
        if (!res.headersSent) return res.status(503).json({ success: false, error: 'No se pudo verificar la sesión. Intenta nuevamente.' });
    });
};
