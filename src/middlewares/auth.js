import crypto from 'node:crypto';
import { supabase } from '../config/supabase.js';
import { runtimeConfig } from '../config/runtime.js';
import { recordSentinelaStage } from '../services/sentinelaTracing.js';

function getSigningKey() {
    const secret = runtimeConfig.adminSessionSecret || runtimeConfig.adminPassword;
    return secret ? crypto.createHash('sha256').update('tienda-fg:admin-session:v1:' + secret, 'utf8').digest() : null;
}

export function getAdminAuthFingerprint(auth = {}) {
    if (auth.authMethod === 'google') {
        const email = String(auth.email || '').trim().toLowerCase();
        return email ? crypto.createHash('sha256').update('google:' + email, 'utf8').digest('hex') : null;
    }
    const secret = runtimeConfig.adminPassword;
    return secret ? crypto.createHash('sha256').update(secret, 'utf8').digest('hex') : null;
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

const ADMIN_SESSION_COOKIE = 'tienda_admin_session';

export function getAdminSessionToken(req) {
    const cookieHeader = String(req.headers.cookie || '');
    const entry = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(ADMIN_SESSION_COOKIE + '='));
    if (!entry) return null;
    const token = entry.slice(ADMIN_SESSION_COOKIE.length + 1);
    return /^[A-Za-z0-9._-]{40,1024}$/.test(token) ? token : null;
}

export function setAdminSessionCookieValue(res, token, expiry, req) {
    const maxAge = Math.max(0, Math.min(30 * 24 * 60 * 60 * 1000, Number(expiry) - Date.now()));
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' || runtimeConfig.nodeEnv === 'production';
    const attributes = `Path=/; Max-Age=${Math.floor(maxAge / 1000)}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
    res.setHeader('Set-Cookie', `${ADMIN_SESSION_COOKIE}=${token}; ${attributes}`);
}

export function clearAdminSessionCookie(res, req) {
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' || runtimeConfig.nodeEnv === 'production';
    res.setHeader('Set-Cookie', `${ADMIN_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
}

export function isTrustedAdminOrigin(req) {
    const origin = req.get('origin');
    if (!origin) return false;
    try {
        const receivedOrigin = new URL(origin).origin;
        const configuredOrigin = new URL(runtimeConfig.appUrl).origin;

        // En Render, APP_URL puede no coincidir con el dominio público efectivo.
        // Para peticiones del propio sitio, validar también contra el origen
        // que Express recibe detrás del proxy confiable (trust proxy = 1).
        const requestHost = req.get('host');
        if (!requestHost) return false;
        const requestOrigin = new URL(`${req.protocol}://${requestHost}`).origin;

        return receivedOrigin === configuredOrigin || receivedOrigin === requestOrigin;
    } catch {
        return false;
    }
}

export function createAdminSessionToken(auth = {}) {
    const key = getSigningKey();
    const authMethod = auth.authMethod === 'google' ? 'google' : 'password';
    const email = authMethod === 'google' ? String(auth.email || '').trim().toLowerCase() : null;
    const authFingerprint = getAdminAuthFingerprint({ authMethod, email });
    if (!key || !authFingerprint || (authMethod === 'google' && !email)) return null;
    const issuedAt = Date.now();
    const expiry = issuedAt + (30 * 24 * 60 * 60 * 1000);
    const payload = Buffer.from(JSON.stringify({
        role: 'superadmin', authMethod, ...(email ? { email } : {}),
        authFingerprint, issuedAt, expiry,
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
    if (!key) return null;
    const expected = crypto.createHmac('sha256', key).update(parts[0]).digest();
    let supplied;
    try { supplied = Buffer.from(parts[1], 'base64url'); } catch (_) { return null; }
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;

    let session;
    try { session = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch (_) { return null; }
    const authMethod = session.authMethod === 'google' ? 'google' : 'password';
    if (authMethod === 'google' && !runtimeConfig.superadminEmails.includes(String(session.email || '').trim().toLowerCase())) return null;
    const fingerprint = getAdminAuthFingerprint({ authMethod, email: session.email });
    if (session.role !== 'superadmin' || !fingerprint || session.authFingerprint !== fingerprint ||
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
    const token = getAdminSessionToken(req);
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (isMutation && !isTrustedAdminOrigin(req)) {
        return res.status(403).json({ success: false, error: 'Origen no autorizado.', code: 'ADMIN_CSRF_BLOCKED' });
    }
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
        req.admin = Object.freeze({
            role: 'superadmin',
            authMethod: session.authMethod === 'google' ? 'google' : 'password',
            ...(session.email ? { email: session.email } : {})
        });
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
