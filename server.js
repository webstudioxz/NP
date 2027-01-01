// ============================================================
// server.js — Tienda-FG (v6 FINAL CON VARIABLE DE ENTORNO)
// ============================================================

import express from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';

import apiRoutes from './src/routes/apiRoutes.js';
import posRoutes from './src/routes/posRoutes.js';
import courierRoutes from './src/routes/courierRoutes.js';
import adminRoutes from './src/routes/adminRoutes.js';
import { requireAuth, getAdminSession, getAdminSessionToken, isTrustedAdminOrigin } from './src/middlewares/auth.js';
import { requireSupabaseAuth } from './src/middlewares/supabaseAuth.js';
import { uploadDataImage, deleteFromSupabase } from './src/utils/upload.js';
import { isBanned, setSupabaseClient, scanObject, logSecurityEvent, validateImagesInBody, getClientIp, isPublicClientIp } from './security.js';
import { recordSentinelaStoreEvent } from './src/services/sentinela.js';
import { instrumentSupabaseClient, sentinelaRequestContext, getSentinelaTraceContext, recordSentinelaStage, blockSentinelaAnonymousVisitor } from './src/services/sentinelaTracing.js';
import { getStorePlanEntitlements } from './src/services/planEntitlements.js';
import { isHighConfidenceSecretProbe, SENTINELA_RULE_VERSION } from './src/services/sentinelaThreatRules.js';
import { validatePlanCommercialConditions, calculatePlanCheckout, calculateModularPlanCheckout, validatePaymentSnapshotForStore, getPublicPlanCommercialConditions, getContractedProductLimit } from './src/services/planCommercialConfig.js';
import { addCalendarMonths, calculateSubscriptionExpiry, getSubscriptionDaysRemaining, isExpiredSubscription, isPermanentExpiry, PERMANENT_EXPIRY, isStorePubliclyAvailable } from './src/utils/subscription.js';
import { startCommunicationWorker } from './src/workers/communicationWorker.js';
import { runtimeConfig } from './src/config/runtime.js';

const __filename = fileURLToPath(import.meta.url);
let __dirname = path.dirname(__filename);

let PROJECT_ROOT = __dirname;
if (__dirname.endsWith('/src') || __dirname.endsWith('\src')) PROJECT_ROOT = path.dirname(__dirname);
let PUBLIC_PATH = path.join(PROJECT_ROOT, 'public');
if (!fs.existsSync(PUBLIC_PATH)) {
    const fallback = path.join(process.cwd(), 'public');
    if (fs.existsSync(fallback)) PUBLIC_PATH = fallback;
}

const app = express();
// Evita exponer la firma de Express en las respuestas HTTP.
app.disable('x-powered-by');
const PORT = runtimeConfig.port;

// 🚨 NUEVA VARIABLE DE ENTORNO: URL Base (Configurable desde Render)
const APP_URL = runtimeConfig.appUrl;

// 🚨 Decirle a Express que confíe en el proxy (necesario para Render)
app.set('trust proxy', 1);

// Cabeceras defensivas para todas las respuestas HTTP.
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const courierPanelPath = req.path === '/repartidor' || req.path === '/repartidor/';
    res.setHeader(
        'Permissions-Policy',
        courierPanelPath
            ? 'camera=(), microphone=(), geolocation=(self)'
            : 'camera=(), microphone=(), geolocation=()'
    );
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

const supabase = instrumentSupabaseClient(createClient(
    runtimeConfig.supabase.url || 'https://placeholder.supabase.co',
    runtimeConfig.supabase.serviceRoleKey || 'placeholder'
));
setSupabaseClient(supabase);

const SUPERADMIN_EMAILS = runtimeConfig.superadminEmails;

async function logStoreFlowEvent(input) {
    try {
        await recordSentinelaStoreEvent(supabase, input);
    } catch (error) {
        console.error('[Sentinela] No se pudo registrar el flujo de tienda:', error.code || 'STORE_FLOW_LOG_FAILED');
    }
}

// Autenticación para operaciones de tienda: conserva el acceso del admin central
// y valida con Supabase la identidad de los propietarios.
const requireOwnerOrAdmin = async (req, res, next) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([A-Za-z0-9._-]{40,4096})$/i);
    const adminToken = getAdminSessionToken(req);
    const isPushAuthRoute = ['/api/push/check', '/api/push/subscribe', '/api/push/test'].includes(req.path);
    const pushAuthDiagnostic = (stage, extra = {}) => {
        if (!isPushAuthRoute) return;
        // Diagnóstico limitado: nunca registrar cookies, tokens, endpoints ni datos del usuario.
        console.info('[security][push-auth]', {
            stage,
            method: req.method,
            path: req.path,
            cookiePresent: Boolean(adminToken),
            originPresent: Boolean(req.get('origin')),
            originTrusted: isTrustedAdminOrigin(req),
            bearerPresent: Boolean(match),
            ...extra
        });
    };
    let adminSession = null;
    try {
        if (adminToken && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isTrustedAdminOrigin(req)) {
            pushAuthDiagnostic('origin_rejected');
            return res.status(403).json({ success: false, error: 'Origen no autorizado.', code: 'ADMIN_CSRF_BLOCKED' });
        }
        adminSession = adminToken ? await getAdminSession(adminToken) : null;
    } catch (error) {
        pushAuthDiagnostic('session_validation_error', { errorCode: error?.code || 'SESSION_DB_ERROR' });
        console.error('[security] No se pudo validar la sesión administrativa:', error?.code || 'SESSION_DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo verificar la sesión. Intenta nuevamente.' });
    }
    if (adminSession) {
        pushAuthDiagnostic('admin_session_accepted');
        req.isAdminSession = true;
        req.admin = Object.freeze({ role: 'superadmin' });
        return next();
    }
    pushAuthDiagnostic(adminToken ? 'admin_cookie_rejected_fallback' : 'admin_cookie_missing_fallback');
    return requireSupabaseAuth(req, res, () => {
        req.isAdminSession = req.isCentralAdmin === true;
        if (req.isAdminSession) req.admin = Object.freeze({ role: 'superadmin' });
        pushAuthDiagnostic('supabase_auth_accepted', { centralAdmin: req.isAdminSession });
        return next();
    });
};



// Convierte imágenes Base64 de los paneles a archivos validados por Sharp
// y las almacena en Supabase Storage. Las URLs existentes se conservan.
async function storeProductImage(image, uploadedImages = []) {
    if (typeof image !== 'string') throw new Error('Imagen inválida');
    const value = image.trim();
    if (!value.startsWith('data:')) return value;
    const publicUrl = await uploadDataImage(value);
    uploadedImages.push(publicUrl);
    return publicUrl;
}

async function storeOptionalImage(image, uploadedImages = []) {
    if (image === undefined || image === null || image === '') return image ?? null;
    return storeProductImage(String(image), uploadedImages);
}

async function storeServiceImages(images, uploadedImages = []) {
    if (images === undefined || images === null) return images;
    if (!Array.isArray(images) || images.length > 6 ||
        images.some(image => typeof image !== 'string' || image.length > 5 * 1024 * 1024)) {
        throw new Error('Galería de imágenes inválida');
    }
    const normalized = [];
    for (const image of images) {
        const value = image.trim();
        if (!value) continue;
        normalized.push(await storeProductImage(value, uploadedImages));
    }
    return normalized;
}

async function cleanupUploadedImages(images = []) {
    await Promise.allSettled(images.map(image => deleteFromSupabase(image)));
}

async function getAccessibleStore(req, slug, columns = 'id') {
    if (!slug) return { data: null, error: null };
    let query = supabase.from('stores').select(columns).eq('id', slug);
    if (!req.isAdminSession) query = query.eq('owner_id', req.user.id);
    return query.maybeSingle();
}

function contarImagenesProducto(producto = {}) {
    const urls = [producto.imagen, producto.imagen_proveedor,
        ...(Array.isArray(producto.imagenes_servicio) ? producto.imagenes_servicio : [])];
    return urls.filter(value => typeof value === 'string' && value.trim() &&
        !value.includes('via.placeholder.com')).length;
}

async function validarCuotaImagenesTienda(storeId, ownerId, cambios = {}, productId = null) {
    const entitlements = await getStorePlanEntitlements(supabase, storeId, ownerId);
    const limiteImagenes = entitlements.limiteImagenes;
    // Solo contratos históricos sin el nuevo identificador conservan la cuota ilimitada anterior.
    if (limiteImagenes === null) return { allowed: true, unlimitedLegacy: true };
    if (!Number.isSafeInteger(limiteImagenes) || limiteImagenes < 1) {
        return { allowed: false, total: 0, limite: 0, error: 'La cuota de imágenes de esta suscripción no es válida. Contacta con Administración Central.' };
    }

    const { data: products, error } = await supabase.from('products')
        .select('id,imagen,imagen_proveedor,imagenes_servicio').eq('tienda', storeId);
    if (error) throw error;
    let total = (products || []).reduce((sum, product) => sum + contarImagenesProducto(product), 0);
    if (productId) {
        const current = (products || []).find(product => String(product.id) === String(productId));
        if (!current) return { allowed: false, error: 'Producto no encontrado.' };
        total -= contarImagenesProducto(current);
        total += contarImagenesProducto({ ...current, ...cambios });
    } else {
        total += contarImagenesProducto(cambios);
    }
    return { allowed: total <= limiteImagenes, total, limite: limiteImagenes,
        error: total > limiteImagenes ? `Has alcanzado el límite de ${limiteImagenes} imágenes contratadas para toda la tienda. Actualmente tienes ${total} imágenes. Amplía tu capacidad desde tu plan.` : null };
}

function scopeStoreQuery(req, query) {
    return req.isAdminSession ? query : query.eq('owner_id', req.user.id);
}

// Límites persistentes de Centinela: el reloj y la ventana se calculan en PostgreSQL.
// Se aplican dos buckets independientes cuando hay identidad firmada: visitante e IP.
// Solo se guardan hashes HMAC; nunca la IP ni el identificador del visitante en claro.
const persistentRateLimit = (action, windowSeconds, maxRequests, errorMessage) => {
    return async (req, res, next) => {
        const secret = runtimeConfig.sentinelaVisitorSecret || '';
        if (!/^[a-f0-9]{64}$/i.test(secret)) {
            console.error('[Sentinela] Falta una clave válida para los límites persistentes.');
            return res.status(503).json({ success: false, error: 'Protección temporalmente no disponible. Intenta nuevamente.' });
        }

        const trace = getSentinelaTraceContext();
        const visitorHash = typeof trace?.anonymousVisitorHash === 'string' &&
            /^[a-f0-9]{64}$/i.test(trace.anonymousVisitorHash)
            ? trace.anonymousVisitorHash.toLowerCase() : null;
        const ip = getClientIp(req);
        const identities = [];
        if (visitorHash) identities.push(['visitor', visitorHash]);
        if (ip && ip !== 'unknown') identities.push(['ip', ip]);

        if (!identities.length) {
            return res.status(503).json({ success: false, error: 'No se pudo verificar el origen de la solicitud. Intenta nuevamente.' });
        }

        try {
            for (const [kind, value] of identities) {
                const bucketHash = crypto.createHmac('sha256', secret)
                    .update('sentinela-rate-limit:' + action + ':' + kind + ':' + value)
                    .digest('hex');
                const { data, error } = await supabase.rpc('consume_security_rate_limit', {
                    p_bucket_hash: bucketHash,
                    p_action: action + ':' + kind,
                    p_window_seconds: windowSeconds,
                    p_max_requests: maxRequests
                });
                if (error) throw error;
                const result = Array.isArray(data) ? data[0] : data;
                if (!result || typeof result.allowed !== 'boolean') {
                    throw new Error('INVALID_RATE_LIMIT_RESPONSE');
                }
                if (!result.allowed) {
                    const retryAfter = Math.max(1, Number.parseInt(result.retry_after_seconds, 10) || 1);
                    res.setHeader('Retry-After', String(retryAfter));
                    return res.status(429).json({
                        success: false,
                        error: errorMessage,
                        retry_after: retryAfter
                    });
                }
            }
            return next();
        } catch (error) {
            console.error('[Sentinela] No se pudo aplicar el límite persistente:', error?.code || 'PERSISTENT_RATE_LIMIT_FAILED');
            return res.status(503).json({ success: false, error: 'No se pudo verificar el límite de seguridad. Intenta nuevamente.' });
        }
    };
};

const checkAvailabilityRateLimit = persistentRateLimit(
    'availability', 60, 60, 'Demasiadas consultas de horarios. Intenta más tarde.'
);
const checkReservationRateLimit = persistentRateLimit(
    'reservation', 15 * 60, 5, 'Demasiadas reservas. Intenta más tarde.'
);

function getStoreLocalClock(timeZone, date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return {
        date: `${values.year}-${values.month}-${values.day}`,
        minutes: Number(values.hour) * 60 + Number(values.minute)
    };
}

// El endpoint público de pedidos solo necesita un JSON pequeño.
// Aplicar este límite antes del parser global evita cuerpos enormes contra la API.
app.use('/api/pedidos', express.json({ limit: '128kb' }), express.urlencoded({ extended: true, limit: '128kb' }));
app.use(express.json({ limit: '7mb', strict: true }));
app.use(express.urlencoded({ extended: true, limit: '256kb', parameterLimit: 200 }));

// Contexto único por petición: URL, API y consultas de BD comparten correlación.
app.use(sentinelaRequestContext(supabase, runtimeConfig.sentinelaVisitorSecret));

// SENTINELA_API_ACTIVITY_CAPTURE
// Captura entrada y salida de cada solicitud API con un identificador de correlación.
// No almacena cuerpos, tokens, IP, user-agent ni datos personales.
app.use((req, res, next) => {
    const pathname = req.path || '/';
    if (!pathname.startsWith('/api/') ||
        pathname === '/api/health' ||
        pathname === '/api/sentinela/event' ||
        (req.method === 'GET' && pathname.startsWith('/api/admin/sentinela/threats/'))) return next();

    // El overview se consulta periódicamente para mantener vivo el panel.
    // Las lecturas correctas no se guardan una por una en security_log:
    // solo se conserva un evento si la respuesta termina en error/rechazo.
    if (req.method === 'GET' && pathname === '/api/admin/sentinela/overview') {
        const startedAt = Date.now();
        const traceContext = getSentinelaTraceContext();
        res.once('finish', () => {
            if (res.statusCode < 400) return;
            const statusCode = res.statusCode;
            void supabase.from('security_log').insert({
                timestamp: new Date().toISOString(),
                ip: null,
                user_agent: null,
                action: 'api_request',
                type: 'sentinela_navigation',
                severity: statusCode >= 500 ? 'high' : 'medium',
                details: JSON.stringify({
                    origin: 'server',
                    flowId: traceContext?.flowId || crypto.randomUUID(),
                    anonymousVisitorHash: traceContext?.anonymousVisitorHash || null,
                    department: 'security',
                    route: pathname,
                    method: req.method,
                    requestClass: 'read',
                    flowStage: 'response_sent',
                    flowState: statusCode >= 500 ? 'failed' : 'rejected',
                    httpStatus: statusCode,
                    durationMs: Math.max(0, Date.now() - startedAt),
                    identityStatus: req.admin?.role === 'superadmin' ? 'verified_admin_session' : 'unverified'
                }),
                user_id: null,
                blocked: [401, 403, 429].includes(statusCode)
            }).then(({ error }) => {
                if (error) console.error('[Sentinela] No se pudo registrar fallo del overview:', error.code || 'OVERVIEW_FAILURE_LOG_FAILED');
            }).catch(error => {
                console.error('[Sentinela] Error registrando fallo del overview:', error?.code || 'OVERVIEW_FAILURE_LOG_FAILED');
            });
        });
        return next();
    }

    const startedAt = Date.now();
    const traceContext = getSentinelaTraceContext();
    const flowId = traceContext?.flowId || crypto.randomUUID();
    const department = /\/security|\/sentinela|\/dispositivos/i.test(pathname) ? 'security'
        : /\/pedido|\/order|\/checkout/i.test(pathname) ? 'orders'
        : /\/producto|\/product|\/catalog/i.test(pathname) ? 'products'
        : /\/tienda|\/store/i.test(pathname) ? 'store'
        : /\/auth|\/login|\/oauth/i.test(pathname) ? 'identity'
        : /\/admin|\/superadmin/i.test(pathname) ? 'admin'
        : /\/notificacion|\/communication|\/outbox/i.test(pathname) ? 'communications'
        : 'server';
    const requestClass = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? 'mutation' : 'read';
    const baseDetails = {
        origin: 'server',
        flowId,
        department,
        route: pathname.slice(0, 140),
        method: req.method,
        requestClass,
        correlationSession: traceContext?.visitorSession || null,
        anonymousVisitorHash: traceContext?.anonymousVisitorHash || null,
        clientRequestId: traceContext?.clientRequestId || null,
        clientActionId: traceContext?.clientActionId || null
    };

    // Las lecturas quedan registradas una vez, al completar la respuesta.
    // Las mutaciones conservan entrada + salida para mostrar su ciclo completo en vivo.
    const startWrite = requestClass === 'mutation'
        ? Promise.resolve(supabase.from('security_log').insert({
            timestamp: new Date(startedAt).toISOString(),
            ip: null,
            user_agent: null,
            action: 'api_request_started',
            type: 'sentinela_navigation',
            severity: 'info',
            details: JSON.stringify({ ...baseDetails, flowStage: 'request_received', flowState: 'processing', identityStatus: 'pending_verification' }),
            user_id: null,
            blocked: false
        }))
        : null;
    if (startWrite) {
        startWrite.then(({ error }) => {
            if (error) console.error('[Sentinela] No se pudo registrar entrada API:', error.code || 'API_FLOW_START_FAILED');
        }).catch(error => {
            console.error('[Sentinela] Error registrando entrada API:', error?.code || 'API_FLOW_START_FAILED');
        });
    }

    res.once('finish', () => {
        void (async () => {
            if (startWrite) await startWrite;
            // La identidad se verifica al cerrar la respuesta; nunca se infiere
            // desde parámetros o cabeceras no validadas.
            const actor = await resolveSentinelaActor(req);
            const actorUserId = actor.verified && typeof actor.id === 'string' ? actor.id : null;
            const isAdmin = actor.verified && actor.role === 'superadmin';
            const sessionId = actor.verified && typeof actor.sessionId === 'string' ? actor.sessionId : null;
            const storeContext = await resolveSentinelaStoreContext(req, actorUserId, isAdmin);
            const statusCode = res.statusCode;
            const details = {
                ...baseDetails,
                flowStage: 'response_sent',
                correlationSession: traceContext?.visitorSession || null,
                flowState: statusCode >= 500 ? 'failed' : statusCode >= 400 ? 'rejected' : 'completed',
                httpStatus: statusCode,
                durationMs: Math.max(0, Date.now() - startedAt),
                actorUserId,
                identityVerified: Boolean(actorUserId) || isAdmin,
                identityStatus: isAdmin && !actorUserId ? 'verified_admin_session' : (actorUserId ? 'verified_user' : 'visitor_or_anonymous'),
                actorRole: isAdmin ? 'superadmin' : (actorUserId ? (storeContext?.ownerVerified ? 'store_owner' : 'authenticated_user') : 'visitor_or_anonymous'),
                session: sessionId,
                store: storeContext?.id || null,
                storeName: storeContext?.name || null,
                storeVerified: storeContext?.verified === true
            };
            const { error } = await supabase.from('security_log').insert({
                timestamp: new Date().toISOString(),
                ip: null,
                user_agent: null,
                action: 'api_request',
                type: 'sentinela_navigation',
                severity: statusCode >= 500 ? 'high' : (statusCode >= 400 ? 'medium' : 'info'),
                details: JSON.stringify(details),
                user_id: actorUserId || (sessionId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) ? sessionId : null),
                blocked: [401, 403, 429].includes(statusCode)
            });
            if (error) console.error('[Sentinela] No se pudo persistir salida API:', error.code || 'API_ACTIVITY_WRITE_FAILED');
        })().catch(error => {
            console.error('[Sentinela] Error guardando flujo API:', error?.code || 'API_ACTIVITY_WRITE_FAILED');
        });
    });
    next();
});

// Sentinela Shield — inspección activa de ruta, query y cuerpos.
const SENTINELA_CRITICAL_TYPES = new Set(['sql_injection', 'nosql_injection', 'xss', 'path_traversal', 'shell_injection', 'secret_probe', 'database_schema_probe']);

function prepareSentinelaScan(value, fieldPath = '', depth = 0, budget = { nodes: 0 }) {
    if (depth > 12 || ++budget.nodes > 5000) {
        const error = new Error('Límite de complejidad excedido');
        error.code = 'SENTINELA_INPUT_LIMIT';
        error.limitReason = depth > 12 ? 'max_depth' : 'max_nodes';
        error.limitValue = depth > 12 ? 12 : 5000;
        throw error;
    }
    if (typeof value === 'string') {
        const imageContext = /^body\.(?:image|imagen|imagen_proveedor|heroImageDataUrl|qr|qr_tarjeta|urlQrTarjeta|imagenes_servicio)(?:\.|$)/.test(fieldPath);
        if (imageContext && /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(value)) return '[IMAGE_PAYLOAD_VALIDATED_BY_UPLOAD_PIPELINE]';
        if (value.length > 10000) {
            const error = new Error('Campo de texto demasiado grande');
            error.code = 'SENTINELA_INPUT_LIMIT';
            error.limitReason = 'max_string_length';
            error.limitValue = 10000;
            error.limitField = fieldPath.slice(0, 120);
            throw error;
        }
        return value;
    }
    if (Array.isArray(value)) {
        if (value.length > 1000) {
            const error = new Error('Lista demasiado grande');
            error.code = 'SENTINELA_INPUT_LIMIT';
            error.limitReason = 'max_array_length';
            error.limitValue = 1000;
            throw error;
        }
        return value.map((item, index) => prepareSentinelaScan(item, fieldPath ? fieldPath + '.' + index : String(index), depth + 1, budget));
    }
    if (value && typeof value === 'object') {
        const keys = Object.keys(value);
        if (keys.length > 500) {
            const error = new Error('Demasiados campos');
            error.code = 'SENTINELA_INPUT_LIMIT';
            error.limitReason = 'max_object_keys';
            error.limitValue = 500;
            throw error;
        }
        const safe = Object.create(null);
        for (const key of keys) {
            if (['__proto__', 'prototype', 'constructor'].includes(key)) {
                const error = new Error('Clave de objeto no permitida');
                error.code = 'SENTINELA_DANGEROUS_KEY';
                error.limitReason = 'dangerous_object_key';
                throw error;
            }
            safe[key] = prepareSentinelaScan(value[key], fieldPath ? fieldPath + '.' + key : key, depth + 1, budget);
        }
        return safe;
    }
    return value;
}

async function resolveSentinelaActor(req) {
    const authorization = String(req.headers.authorization || '');
    const token = getAdminSessionToken(req) || (authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '');
    if (!token) return { verified: false, id: null, email: null, role: 'anonymous' };
    if (/^[A-Za-z0-9._-]{40,1024}$/i.test(token)) {
        const adminSession = await getAdminSession(token);
        if (adminSession) {
            // nonce es identificador opaco de correlación; nunca se guarda el token.
            const digest = crypto.createHash('sha256').update('sentinela-admin-session:' + adminSession.nonce).digest('hex').slice(0, 32);
            const sessionId = digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-4' + digest.slice(13, 16) + '-a' + digest.slice(17, 20) + '-' + digest.slice(20);
            return { verified: true, id: null, email: null, role: 'superadmin', sessionId };
        }
    }
    try {
        const { data, error } = await supabase.auth.getUser(token);
        if (error || !data?.user?.id) return { verified: false, id: null, email: null, role: 'invalid_token', sessionId: null };
        const email = typeof data.user.email === 'string' ? data.user.email.slice(0, 254) : null;
        const isSuperadmin = SUPERADMIN_EMAILS.includes(String(email || '').trim().toLowerCase());
        let sessionId = null;
        try {
            const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
            if (typeof payload.session_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.session_id)) sessionId = payload.session_id;
        } catch { /* Sesión no disponible: conservar identidad verificada sin correlación. */ }
        return { verified: true, id: data.user.id, email, role: isSuperadmin ? 'superadmin' : 'authenticated_user', sessionId };
    } catch { return { verified: false, id: null, email: null, role: 'identity_check_unavailable', sessionId: null }; }
}

async function resolveSentinelaStoreContext(req, actorUserId, isAdmin) {
    const path = String(req.originalUrl || req.path || '').split('?')[0];
    // Solo extraer slugs de rutas cuyo contrato identifica explícitamente una tienda.
    // No buscar cualquier segmento: "admin", "tiendas" o "sentinela" podrían
    // coincidir accidentalmente con un slug real y contaminar la atribución.
    const pathStoreMatch = path.match(/^\/api\/(?:admin|superadmin)\/(?:tiendas|stores)\/([a-zA-Z0-9_-]{1,80})(?:\/|$)/i)
        || path.match(/^\/api\/(?:tienda|store)\/([a-zA-Z0-9_-]{1,80})(?:\/|$)/i)
        || path.match(/^\/api\/agente\/public\/([a-zA-Z0-9_-]{1,80})(?:\/|$)/i);
    const candidates = [
        req.body?.tienda, req.body?.store, req.body?.storeId, req.body?.store_id,
        req.query?.tienda, req.query?.store, req.query?.storeId, req.query?.store_id,
        pathStoreMatch?.[1],
        ...Object.values(req.params || {})
    ];
    const storeIds = [...new Set(candidates.filter(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value)))];
    if (!storeIds.length) return null;
    try {
        const { data, error } = await supabase.from('stores')
            .select('id,nombre,owner_id')
            .in('id', storeIds);
        if (error || !Array.isArray(data) || !data.length) return null;
        const store = storeIds.map(id => data.find(row => row.id === id)).find(Boolean);
        if (!store) return null;
        return {
            id: store.id,
            name: String(store.nombre || store.id).slice(0, 100),
            verified: true,
            ownerVerified: Boolean(actorUserId && store.owner_id === actorUserId)
        };
    } catch { return null; }
}
app.use(async (req, res, next) => {
    const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    try {
        const scanInput = {
            path: req.path || '/',
            query: prepareSentinelaScan(req.query || {}, 'query')
        };
        if (mutating && req.body !== undefined) {
            const imageViolations = validateImagesInBody(req.body);
            if (imageViolations.length) {
                const actor = await resolveSentinelaActor(req);
                const ip = getClientIp(req);
                // Una carga inválida puede ser un error legítimo del cliente.
                // Se rechaza esta solicitud, pero no se sanciona una IP compartida.
                await logSecurityEvent({
                    ip, userAgent: req.headers['user-agent'], action: req.path,
                    type: 'image_payload', severity: 'critical', blocked: true, userId: actor.id,
                    details: { method: req.method, violations: imageViolations.map(item => ({ field: item.field, reason: item.reason })),
                        requestBlocked: true, responseStatus: 403, blockScope: 'single_request',
                        ipBanApplied: false, ipBanPersisted: false, accountSuspended: false,
                        actorUserId: actor.id, actorEmail: actor.email, actorRole: actor.role, identityVerified: actor.verified,
                        identityStatus: actor.verified ? actor.role : 'anonymous_or_unverified',
                        learningStatus: 'rule_based_no_adaptive_learning', ruleVersion: SENTINELA_RULE_VERSION }
                });
                return res.status(403).json({ success: false, error: 'Carga bloqueada por validación de seguridad.', code: 'SENTINELA_IMAGE_BLOCK', blocked: true });
            }
            scanInput.body = prepareSentinelaScan(req.body, 'body');
        }

        const violations = scanObject(scanInput);
        const secretProbe = /(?:\/\.env\b|\/\.git\b|\/proc\/self\/environ\b|\/etc\/passwd\b|\/api\/(?:env|secrets?|debug)\b|process\.env\b|SUPABASE_(?:SERVICE_ROLE_KEY|ANON_KEY|ACCESS_TOKEN)|SERVICE_ROLE_KEY|ADMIN_PASSWORD|SUPERADMIN_EMAILS|OCR_SERVICE_TOKEN|SIGHTENGINE_SECRET|ALLOWED_ORIGINS|DATABASE_URL|JWT_SECRET|VAPID_PRIVATE_KEY)/i.test(JSON.stringify(scanInput));
        if (secretProbe) violations.push({ type: 'secret_probe', field: 'request', sample: 'sensitive_resource_probe' });
        // Reconocimiento explícito de catálogos/metadatos internos de PostgreSQL.
        // Se inspeccionan ruta y query, no el texto libre de formularios de clientes.
        const schemaProbeInput = String(scanInput.path || '') + ' ' + JSON.stringify(scanInput.query || {});
        const schemaProbe = /(?:^|[\/?&="])(?:pg_catalog|information_schema|pg_policies|pg_tables|pg_class|pg_roles|pg_authid|pg_stat_activity|pg_settings|pg_proc|pg_namespace|pg_attribute|pg_indexes)(?:[\/?&="]|$)/i.test(schemaProbeInput);
        if (schemaProbe) violations.push({ type: 'database_schema_probe', field: 'path_or_query', sample: 'postgres_metadata_enumeration' });
        const criticalViolations = violations.filter(item => {
            if (!SENTINELA_CRITICAL_TYPES.has(item.type)) return false;
            if (item.type !== 'sql_injection') return true;
            return /(union\s+select|or\s+1\s*=\s*1|and\s+1\s*=\s*1|drop\s+(table|database|schema)|truncate\s+table|insert\s+into|delete\s+from|update\s+\w+\s+set|alter\s+(table|database)|exec(ute)?\s*[([]|xp_cmdshell|sp_executesql|waitfor\s+delay|sleep\s*\(|benchmark\s*\(|load_file\s*\(|into\s+outfile|--\s*[a-z]|\/\*[\s\S]*?\*\/)/i.test(String(item.sample || ''));
        });
        if (!criticalViolations.length) return next();

        const ip = getClientIp(req);
        const detections = [...new Set(criticalViolations.map(item => item.type))];
        const fields = [...new Set(criticalViolations.map(item => String(item.field || '').slice(0, 80)))];
        const suppliedSession = scanInput.body?.sessionId || scanInput.body?.session_id || req.headers['x-sentinela-session'];
        const session = typeof suppliedSession === 'string' && /^[0-9a-f-]{36}$/i.test(suppliedSession) ? suppliedSession : null;
        const actor = await resolveSentinelaActor(req);
        const storeContext = await resolveSentinelaStoreContext(req, actor.id, actor.role === 'superadmin');
        const serializedInput = JSON.stringify(scanInput);
        const hasNoSqlOperator = ['$where', '$ne', '$gt', '$gte', '$lt', '$lte', '$regex', '$or', '$and', '$function']
            .some(operator => serializedInput.includes('"' + operator + '"'));
        const hasShellExecution = /[|;&`]/.test(serializedInput) ||
            serializedInput.includes('$(') || serializedInput.includes('${') ||
            serializedInput.includes('/bin/bash') || serializedInput.includes('/bin/sh') ||
            serializedInput.includes('/bin/zsh') ||
            ['cat /etc/', 'wget http', 'curl http', 'nc -e'].some(marker => serializedInput.toLowerCase().includes(marker));
        const hasSensitiveTraversal = serializedInput.includes('../..') ||
            serializedInput.toLowerCase().includes('%2e%2e') ||
            serializedInput.includes('/etc/passwd') ||
            serializedInput.includes('/etc/shadow') ||
            serializedInput.includes('/proc/self/environ') ||
            serializedInput.includes('\\\\windows\system32');
        const lowerSerializedInput = serializedInput.toLowerCase();
        const hasScriptExecution = lowerSerializedInput.includes('<script') ||
            lowerSerializedInput.includes('javascript:') ||
            /onerror\s*=|onload\s*=/i.test(lowerSerializedInput);
        const highConfidenceSecretProbe = isHighConfidenceSecretProbe(scanInput.path, scanInput.query);
        const highConfidence = highConfidenceSecretProbe || schemaProbe || hasScriptExecution ||
            criticalViolations.some(item => item.type === 'sql_injection') ||
            (criticalViolations.some(item => item.type === 'nosql_injection') && hasNoSqlOperator) ||
            (criticalViolations.some(item => item.type === 'shell_injection') && hasShellExecution) ||
            (criticalViolations.some(item => item.type === 'path_traversal') && hasSensitiveTraversal);
        // Contener amenazas confirmadas por identidad firmada o cuenta verificada.
        // La IP solo queda como evidencia; no es una identidad de sanción automática.
        const traceContext = getSentinelaTraceContext();
        const anonymousVisitorHash = traceContext?.securityVisitorHash || traceContext?.anonymousVisitorHash || null;
        const anonymousVisitorBlockRequired = highConfidence && !actor.verified &&
            typeof anonymousVisitorHash === 'string' && /^[a-f0-9]{64}$/i.test(anonymousVisitorHash);
        let anonymousVisitorBlockPersisted = false;
        if (anonymousVisitorBlockRequired) {
            try {
                anonymousVisitorBlockPersisted = await blockSentinelaAnonymousVisitor(
                    supabase, anonymousVisitorHash, 'Sentinela: ' + detections.join(', ')
                );
            } catch (blockError) {
                console.error('[Sentinela] No se pudo bloquear la identidad anónima:', blockError?.code || 'ANONYMOUS_VISITOR_BLOCK_FAILED');
            }
        }
        // La IP es un dato de red compartible, no una identidad de sanción.
        // Las amenazas confirmadas se contienen por visitante firmado o cuenta verificada.
        const initialDetails = {
            method: req.method, detections, fields, session,
            actorUserId: actor.id, actorEmail: actor.email, actorRole: actor.role,
            identityVerified: actor.verified,
            identityStatus: actor.verified ? actor.role : 'anonymous_or_unverified',
            anonymousVisitorHash: anonymousVisitorHash || null,
            store: storeContext ? { id: storeContext.id, name: storeContext.name, verified: true } : null,
            requestBlocked: true, responseStatus: 403,
            highConfidenceEvidence: highConfidence,
            blockScope: anonymousVisitorBlockPersisted
                ? 'request_and_anonymous_visitor_identity' : 'request_only',
            ipBanApplied: false, ipBanPersisted: false,
            anonymousVisitorBlockRequired,
            anonymousVisitorBlockPersisted,
            anonymousSourceBan: false,
            anonymousSourceBanPermanent: false,
            accountSuspended: false,
            learningStatus: 'rule_based_high_confidence_gate',
            ruleVersion: SENTINELA_RULE_VERSION
        };
        const { data: securityEvent, error: securityEventError } = await supabase
            .from('security_log')
            .insert({
                timestamp: new Date().toISOString(),
                ip: ip || 'unknown',
                user_agent: String(req.headers['user-agent'] || '').slice(0, 500),
                action: req.path,
                type: 'sentinela_attack_probe',
                severity: 'critical',
                details: JSON.stringify(initialDetails),
                user_id: actor.id || session,
                blocked: true
            })
            .select('id')
            .single();

        let accountSuspended = false;
        const trustedAdmin = actor.role === 'superadmin' ||
            SUPERADMIN_EMAILS.includes(String(actor.email || '').trim().toLowerCase());
        if (!securityEventError && highConfidence && actor.verified && actor.id && !trustedAdmin) {
            const reason = 'Ataque de alta confianza detectado por Sentinela: ' + detections.join(', ');
            const { error: accountBanError } = await supabase.from('security_account_bans').upsert({
                user_id: actor.id,
                reason: reason.slice(0, 500),
                detection_types: detections,
                evidence_log_id: securityEvent.id,
                banned_by: 'sentinela-auto',
                active: true,
                revoked_at: null,
                revoked_by: null
            }, { onConflict: 'user_id' });
            if (!accountBanError) {
                accountSuspended = true;
                const { error: authBanError } = await supabase.auth.admin.updateUserById(actor.id, { ban_duration: '876000h' });
                if (authBanError) console.error('[Sentinela] Bloqueo persistente de aplicación activo; Auth no confirmó el ban extendido:', authBanError.code || 'AUTH_BAN_FAILED');
            } else {
                console.error('[Sentinela] No se pudo persistir el bloqueo permanente de cuenta:', accountBanError.code || 'ACCOUNT_BAN_WRITE_FAILED');
            }
        }
        if (securityEventError) {
            console.error('[Sentinela] No se pudo persistir evidencia del ataque:', securityEventError.code || 'SECURITY_EVENT_WRITE_FAILED');
        } else {
            const finalDetails = {
                ...initialDetails,
                accountSuspended,
                blockScope: accountSuspended ? 'request_and_permanent_account_ban' :
                    (anonymousVisitorBlockPersisted ? 'request_and_anonymous_visitor_identity' : 'request_only'),
                anonymousVisitorBlockRequired,
                anonymousVisitorBlockPersisted,
                anonymousSourceBan: false,
                anonymousSourceBanPermanent: false,
                accountBanPersisted: accountSuspended
            };
            const { error: updateError } = await supabase.from('security_log')
                .update({ details: JSON.stringify(finalDetails) }).eq('id', securityEvent.id);
            if (updateError) console.error('[Sentinela] No se pudo actualizar el resultado de contención:', updateError.code || 'SECURITY_EVENT_UPDATE_FAILED');
        }

        console.warn('[Sentinela] Solicitud crítica rechazada:', detections.join(','), 'anonymousIdentityBlocked=' + anonymousVisitorBlockPersisted, 'accountSuspended=' + accountSuspended);
        return res.status(403).json({
            success: false, error: 'Solicitud bloqueada por el sistema de seguridad.',
            code: 'SENTINELA_SECURITY_BLOCK', blocked: true
        });
    } catch (error) {
        const ip = getClientIp(req);
        const actor = await resolveSentinelaActor(req);
        const tooLarge = error?.code === 'SENTINELA_INPUT_LIMIT';
        let storeContext = null;
        if (req.path === '/api/pedidos' && typeof req.body?.tienda === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(req.body.tienda)) {
            try {
                const { data: store } = await supabase.from('stores').select('id,nombre').eq('id', req.body.tienda).maybeSingle();
                if (store) storeContext = { id: store.id, name: String(store.nombre || 'Tienda').slice(0, 100), verified: true };
            } catch { /* La evidencia de tienda queda como no verificada si Supabase no responde. */ }
        }
        const responseStatus = tooLarge ? 413 : 403;
        const orderFlowDiagnostic = tooLarge && req.path === '/api/pedidos';
        const suppliedSession = req.body?._sentinelaSessionId;
        const sessionId = typeof suppliedSession === 'string' && /^[0-9a-f-]{36}$/i.test(suppliedSession) ? suppliedSession : null;
        await logSecurityEvent({
            ip, userAgent: req.headers['user-agent'],
            action: orderFlowDiagnostic ? 'checkout_error' : req.path,
            type: orderFlowDiagnostic ? 'sentinela_navigation' : (tooLarge ? 'sentinela_input_limit' : 'sentinela_scan_rejected'),
            severity: orderFlowDiagnostic ? 'medium' : 'high',
            blocked: !orderFlowDiagnostic,
            userId: orderFlowDiagnostic ? sessionId : actor.id,
            details: {
                method: req.method,
                origin: orderFlowDiagnostic ? 'server' : undefined,
                route: req.path,
                session: sessionId,
                store: orderFlowDiagnostic ? (storeContext?.id || req.body?.tienda || null) : storeContext,
                storeName: storeContext?.name || null,
                actorUserId: actor.id, actorEmail: actor.email, actorRole: actor.role,
                identityVerified: actor.verified,
                identityStatus: actor.verified ? actor.role : 'anonymous_or_unverified',
                reason: error?.code || 'SCAN_ERROR',
                errorCode: orderFlowDiagnostic ? 'SENTINELA_INPUT_LIMIT' : null,
                httpStatus: responseStatus,
                limitReason: error?.limitReason || null,
                limitField: error?.limitField || null,
                limitValue: Number.isFinite(error?.limitValue) ? error.limitValue : null,
                diagnosis: orderFlowDiagnostic && error?.limitReason === 'max_string_length'
                    ? 'Un campo del pedido supera el límite permitido; revisar el nombre del campo indicado.'
                    : null,
                requestBlocked: true,
                responseStatus,
                blockScope: 'single_request',
                ipBanApplied: false,
                ipBanPersisted: false,
                accountSuspended: false,
                learningStatus: 'rule_based_no_adaptive_learning',
                ruleVersion: SENTINELA_RULE_VERSION
            }
        });
        console.error('[Sentinela] Solicitud rechazada por inspección:', error?.code || 'SCAN_ERROR');
        return res.status(tooLarge ? 413 : 403).json({
            success: false,
            error: tooLarge ? 'La solicitud supera los límites de seguridad.' : 'Solicitud rechazada por validación de seguridad.',
            code: tooLarge ? 'SENTINELA_INPUT_LIMIT' : 'SENTINELA_SECURITY_REJECTED',
            blocked: true
        });
    }
});

// Ejecuta únicamente los bloqueos administrativos persistentes.
// Caché negativa breve para no consultar Supabase en cada recurso estático.
const ipBanCheckCache = new Map();
app.use(async (req, res, next) => {
    const ip = getClientIp(req);
    // Las IP privadas vistas entre proxies no identifican al visitante y pueden
    // ser compartidas por todos. Nunca aplicar bloqueos globales sobre ellas.
    if (!isPublicClientIp(ip)) return next();
    const now = Date.now();
    let cached = ipBanCheckCache.get(ip);
    if (!cached || cached.expiresAt <= now) {
        const pending = isBanned(ip).then(ban => {
            const result = { ban: ban || false, expiresAt: Date.now() + 30000 };
            ipBanCheckCache.set(ip, result);
            return result;
        }).catch(error => {
            ipBanCheckCache.delete(ip);
            throw error;
        });
        cached = { pending, expiresAt: Number.POSITIVE_INFINITY };
        ipBanCheckCache.set(ip, cached);
    }
    if (cached.pending) {
        try {
            cached = await cached.pending;
        } catch (error) {
            console.error('[Sentinela] No se pudo verificar la lista de bloqueos:', error?.code || 'SECURITY_DB_UNAVAILABLE');
            if (req.path.startsWith('/api/')) {
                return res.status(503).json({ success: false, error: 'El control de seguridad no está disponible. Intenta nuevamente.', code: 'SECURITY_CHECK_UNAVAILABLE' });
            }
            return next();
        }
    }
    if (cached.ban) {
        return res.status(403).json({ success: false, error: 'Acceso temporalmente bloqueado.', banned: true });
    }
    return next();
});

// Proteger operaciones administrativas declaradas directamente en server.js.
// El login y la gestión de sesión deben permanecer accesibles sin token.
app.use('/api/superadmin', requireAuth);
app.use('/api/admin', (req, res, next) => {
    const publicSessionRoutes = new Set(['/login', '/google-login', '/verify-session', '/logout']);
    if (publicSessionRoutes.has(req.path)) return next();
    return requireAuth(req, res, next);
});

// Política central de escritura: denegación por defecto. Las rutas autorizadas
// deben conservar además sus propios middlewares de autenticación y propiedad.
app.use(async (req, res, next) => {
    if (!req.path.startsWith('/api/') || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const pathname = (req.path || '').replace(/\/+$/, '') || '/';
    const publicPurchase = req.method === 'POST' && pathname === '/api/pagos/generar';
    // Telemetría anónima estrictamente limitada: evento y sesión validados en el router.
    const publicSentinelaTelemetry = req.method === 'POST' && pathname === '/api/sentinela/event';
    // Consultas públicas al asistente institucional: respuesta determinista, limitada y sin datos de tiendas.
    const publicPlatformAssistant = req.method === 'POST' && pathname === '/api/platform-assistant';
    // Chat público: solo crear sesión y enviar mensajes. El router valida origen,
    // token HttpOnly, plan Premium, tienda, agente, tamaño y cuota de mensajes.
    const publicAgentConversation = req.method === 'POST' &&
        /^\/api\/agente\/public\/[a-zA-Z0-9_-]{1,80}\/(?:session|messages)$/.test(pathname);
    const customerOperations = req.method === 'POST' &&
        (['/api/pedidos', '/api/reservas', '/api/product-ratings'].includes(pathname) ||
         /^\/api\/pedidos\/[0-9]{1,12}\/push-subscription$/.test(pathname));
    const ownerOrAdminOperations = /^\/api\/(?:mi-tienda|mis-productos|mis-pedidos|reservas)(?:\/|$)/.test(pathname);
    const ownerUpgradeRequest = req.method === 'POST' && pathname === '/api/solicitar-upgrade-plan';
    const ownerRenewalRequest = req.method === 'POST' && pathname === '/api/renovar-plan';
    const ownerImagePackageRequest = req.method === 'POST' && pathname === '/api/paquetes-imagenes';
    const ownerRenewalReceiptUpload = req.method === 'POST' && /^\/api\/renovaciones\/[0-9]{1,12}\/comprobante$/.test(pathname);
    const servicePurchaseOperations = req.method === 'POST' && (
        pathname === '/api/servicios-adicionales/solicitudes' ||
        /^\/api\/servicios-adicionales\/solicitudes\/[0-9]{1,12}\/comprobante$/.test(pathname)
    );
    const pushOperations = (req.method === 'POST' && ['/api/push/subscribe', '/api/push/test'].includes(pathname)) ||
        (req.method === 'DELETE' && pathname === '/api/push/subscribe');
    const createStore = req.method === 'POST' && pathname === '/api/crear-tienda-cliente';
    // POS: permitir solo las rutas declaradas; cada una valida su propia sesión,
    // dispositivo autorizado, propiedad de tienda y permisos en posRoutes.
    const posOperations = (
        req.method === 'POST' && ['/api/pos/activate', '/api/pos/login', '/api/pos/logout', '/api/pos/workers', '/api/pos/activation-codes'].includes(pathname)
    ) || (
        ['PATCH', 'DELETE'].includes(req.method) &&
        /^\/api\/pos\/(?:workers|devices)\/[0-9a-f-]{36}$/i.test(pathname)
    );
    const adminOperation = /^\/api\/(?:admin|superadmin)(?:\/|$)/.test(pathname);
    // GPS: solo se permiten las rutas declaradas; cada ruta conserva sus
    // controles propios de sesión, origen, propiedad de tienda o sesión courier.
    const courierOperations = (
        (req.method === 'POST' && (
            /^\/api\/courier\/stores\/[a-zA-Z0-9_-]{1,80}\/couriers(?:\/[0-9a-f-]{36}\/(?:suspend|reactivate|access-link))?$/.test(pathname) ||
            ['/api/courier/access/redeem', '/api/courier/queue/join', '/api/courier/queue/leave', '/api/courier/logout'].includes(pathname) ||
            /^\/api\/courier\/deliveries\/[0-9a-f-]{36}\/(?:pickup|start|complete|location)$/.test(pathname)
        )) ||
        (req.method === 'PATCH' && /^\/api\/courier\/stores\/[a-zA-Z0-9_-]{1,80}\/couriers\/[0-9a-f-]{36}$/.test(pathname)) ||
        (req.method === 'DELETE' && (
            /^\/api\/courier\/stores\/[a-zA-Z0-9_-]{1,80}\/couriers\/[0-9a-f-]{36}$/.test(pathname) ||
            /^\/api\/courier\/stores\/[a-zA-Z0-9_-]{1,80}\/access-links\/[0-9a-f-]{36}$/.test(pathname)
        ))
    );

    if (publicPurchase || publicSentinelaTelemetry || publicPlatformAssistant || publicAgentConversation || customerOperations || ownerOrAdminOperations || ownerUpgradeRequest || ownerRenewalRequest || ownerImagePackageRequest || ownerRenewalReceiptUpload || servicePurchaseOperations || pushOperations || createStore || posOperations || adminOperation || courierOperations) return next();

    const ip = getClientIp(req);
    await logSecurityEvent({
        ip, userAgent: req.headers['user-agent'],
        action: pathname, type: 'unauthorized_mutation', severity: 'high', blocked: true,
        details: { method: req.method, policy: 'deny_by_default', enforcement: 'single_request_rejection' }
    });
    // La ruta no autorizada queda rechazada y auditada. No se bloquea la IP:
    // una ruta nueva o mal configurada no demuestra que todo su origen sea malicioso.
    return res.status(403).json({
        success: false, error: 'Operación no permitida por la política de seguridad.',
        code: 'MUTATION_NOT_ALLOWED', blocked: true
    });
});

// Política de caché: nunca reutilizar HTML, API ni el Service Worker;
 // los recursos estáticos deben revalidarse para evitar versiones obsoletas.
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
    const pathname = req.path || '/';
    if (pathname.startsWith('/api/') || pathname === '/sw.js' ||
        pathname === '/' || pathname.endsWith('.html') ||
        pathname === '/admin' || pathname === '/admin-cliente') {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('Surrogate-Control', 'no-store');
    } else if (typeof req.query.v === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(req.query.v)) {
        // CSS/JS versionados por URL: el cambio de versión invalida la caché,
        // por lo que pueden servirse durante un año sin riesgo de assets viejos.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    }
    next();
});

// Enlaces públicos con metadatos sociales renderizados en servidor.
// Los rastreadores de WhatsApp/Facebook no ejecutan el JavaScript de la tienda.
function escapeHtmlAttribute(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

async function getPublicShareStore(slug) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(slug || ''))) return null;
    const { data, error } = await supabase
        .from('stores')
        .select('id,nombre,descripcion,icono,configuracion,activa,pausada,estado_pago,fecha_vencimiento')
        .eq('id', slug)
        .maybeSingle();
    if (error || !isStorePubliclyAvailable(data)) return null;
    const branding = data.configuracion?.branding || {};
    const publicImage = candidates => {
        for (const candidate of candidates) {
            if (typeof candidate !== 'string' || candidate.length > 2048) continue;
            try {
                const parsed = new URL(candidate);
                if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed.href;
            } catch { /* Ignorar imagen no pública o inválida. */ }
        }
        return '';
    };
    // La portada es la imagen principal; el endpoint PWA la ajusta completa
    // a un lienzo cuadrado sin recortarla.
    const image = publicImage([branding.booking_hero_image, branding.booking_banner_image, branding.owner_image_url, branding.logo_url, data.icono]) || new URL('/icons/store-default.png', APP_URL).href;
    const adminIcon = image;
    return {
        id: data.id,
        name: (String(branding.pwa_name || '').trim() || String(data.nombre || 'Negocio').trim()).slice(0, 100),
        storeTitle: String(data.nombre || 'Negocio').trim().slice(0, 100),
        description: String(data.descripcion || branding.booking_description || 'Conoce nuestros productos y servicios.').trim().slice(0, 200),
        image,
        adminIcon,
        storeType: data.configuracion?.tipo === 'reserva' ? 'reserva' : 'venta',
        storeBackground: ['ivory', 'white', 'black'].includes(data.configuracion?.appearance?.store_background)
            ? data.configuracion.appearance.store_background
            : 'ivory',
        // El color del navegador y de la barra inferior debe coincidir con
        // la superficie inferior visible de cada plantilla.
        themeColor: data.configuracion?.tipo === 'reserva'
            ? '#FBF8F2'
            : (data.configuracion?.appearance?.store_background === 'black'
                ? '#191D21'
                : (data.configuracion?.appearance?.store_background === 'ivory' || !data.configuracion?.appearance?.store_background
                    ? '#FFFEFA'
                    : '#FFFFFF')),
        pageBackground: data.configuracion?.tipo === 'reserva'
            ? '#FBF5F1'
            : (data.configuracion?.appearance?.store_background === 'black' ? '#111315' : (data.configuracion?.appearance?.store_background === 'white' ? '#FFFFFF' : '#F5F1E8'))
    };
}

async function getOwnerPanelPwaStore(slug) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(slug || ''))) return null;
    const { data, error } = await supabase.from('stores')
        .select('id,nombre,icono,configuracion').eq('id', slug).maybeSingle();
    if (error || !data) return null;
    const branding = data.configuracion?.branding || {};
    const candidates = [branding.booking_hero_image, branding.booking_banner_image, branding.owner_image_url, branding.logo_url, data.icono];
    let adminIcon = new URL('/icons/store-default.png', APP_URL).href;
    for (const candidate of candidates) {
        if (typeof candidate !== 'string' || candidate.length > 2048) continue;
        try {
            const parsed = new URL(candidate);
            if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
                adminIcon = parsed.href;
                break;
            }
        } catch { /* Ignorar icono no público o inválido. */ }
    }
    return { id: data.id, storeTitle: String(data.nombre || 'Negocio').trim().slice(0, 100), adminIcon };
}

app.get('/compartir/:slug', (req, res) => {
    const slug = typeof req.params.slug === 'string' ? req.params.slug.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
        return res.status(400).send('Identificador de tienda inválido.');
    }
    // Compatibilidad con enlaces antiguos: redirigir en el servidor,
    // sin renderizar una página intermedia ni ejecutar JavaScript.
    return res.redirect(302, '/?tienda=' + encodeURIComponent(slug));
});

app.get('/store-app-icon/:file', async (req, res) => {
    const match = String(req.params.file || '').match(/^(admin-)?([a-zA-Z0-9_-]{1,80})-(180|192|512)\.png$/);
    if (!match) return res.status(400).end();
    const [, isAdminIcon, slug, sizeText] = match;
    const size = Number(sizeText);
    try {
        const store = isAdminIcon ? await getOwnerPanelPwaStore(slug) : await getPublicShareStore(slug);
        if (!store) return res.status(404).end();
        const imageUrl = new URL(isAdminIcon ? store.adminIcon : store.image);
        const supabaseHost = new URL(runtimeConfig.supabase.url).host;
        const appHost = new URL(APP_URL).host;
        let imageBuffer;
        if (imageUrl.protocol === 'https:' && [supabaseHost, appHost].includes(imageUrl.host)) {
            const response = await fetch(imageUrl, { redirect: 'error', signal: AbortSignal.timeout(8000) });
            const contentType = response.headers.get('content-type') || '';
            const contentLength = Number(response.headers.get('content-length') || 0);
            if (!response.ok || !contentType.startsWith('image/') || contentLength > 5 * 1024 * 1024) throw new Error('STORE_ICON_SOURCE_INVALID');
            const bytes = Buffer.from(await response.arrayBuffer());
            if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new Error('STORE_ICON_SOURCE_INVALID');
            imageBuffer = await sharp(bytes, { limitInputPixels: 20_000_000 }).rotate().resize(size, size, {
                fit: 'cover', position: 'centre'
            }).png().toBuffer();
        } else {
            imageBuffer = await sharp(path.join(PUBLIC_PATH, 'icons/store-default.png')).resize(size, size, { fit: 'cover', position: 'centre' }).png().toBuffer();
        }
        res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
        res.type('image/png').send(imageBuffer);
    } catch (error) {
        // Un fallo de la imagen personalizada nunca debe dejar el manifiesto
        // sin iconos válidos: usar el icono local como respaldo instalable.
        console.warn('[PWA] Se usará el icono predeterminado:', error?.code || 'STORE_ICON_FALLBACK');
        try {
            const fallbackPath = path.join(PUBLIC_PATH, 'icons/store-default.png');
            const fallbackBuffer = await sharp(fallbackPath)
                .resize(size, size, { fit: 'cover', position: 'centre' })
                .png()
                .toBuffer();
            res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            return res.type('png').send(fallbackBuffer);
        } catch (fallbackError) {
            console.error('[PWA] Falló también el icono predeterminado:', fallbackError?.code || 'STORE_ICON_FALLBACK_FAILED');
            return res.status(500).end();
        }
    }
});

// Iconos PNG del manifiesto general: generar ambos tamaños desde el recurso local.
app.get('/pwa-default-icon/:size.png', async (req, res) => {
    const size = Number(req.params.size);
    if (![192, 512].includes(size)) return res.status(404).end();
    try {
        const iconPath = path.join(PUBLIC_PATH, 'icons/store-default.png');
        const imageBuffer = await sharp(iconPath)
            .resize(size, size, { fit: 'cover', position: 'centre' })
            .png()
            .toBuffer();
        res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.type('png').send(imageBuffer);
    } catch (error) {
        console.error('[PWA] No se pudo generar el icono predeterminado:', error?.code || 'DEFAULT_ICON_ERROR');
        return res.status(500).end();
    }
});

app.get('/manifest/:slug.webmanifest', async (req, res) => {
    try {
        const store = await getPublicShareStore(req.params.slug);
        if (!store) return res.status(404).json({ error: 'Tienda no disponible' });
        // Mantener manifiesto, inicio e iconos en el mismo origen que la página
        // que lo solicita. APP_URL puede apuntar a otro host en despliegues con
        // dominios alternativos y Chrome rechaza instalaciones PWA cross-origin.
        const startUrl = '/?tienda=' + encodeURIComponent(store.id);
        const icon192 = `/store-app-icon/${encodeURIComponent(store.id)}-192.png`;
        const icon512 = `/store-app-icon/${encodeURIComponent(store.id)}-512.png`;
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.type('application/manifest+json').json({
            id: startUrl,
            name: store.name,
            short_name: store.name.slice(0, 24),
            description: store.description,
            start_url: startUrl,
            scope: '/',
            display: 'standalone',
            background_color: store.pageBackground,
            theme_color: store.themeColor,
            lang: 'es',
            icons: [
                { src: icon192, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
                { src: icon512, sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
            ]
        });
    } catch (error) {
        console.error('[PWA] No se pudo generar el manifest:', error?.code || 'STORE_MANIFEST_ERROR');
        res.status(500).json({ error: 'No se pudo generar la instalación' });
    }
});

app.get('/manifest-admin-cliente/:slug.webmanifest', async (req, res) => {
    try {
        const store = await getOwnerPanelPwaStore(req.params.slug);
        if (!store) return res.status(404).json({ error: 'Tienda no disponible' });
        const panelUrl = `/admin-cliente?tienda=${encodeURIComponent(store.id)}`;
        const appStartUrl = `${panelUrl}&app=admin`;
        const appName = `${store.storeTitle} Admin`.slice(0, 100);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.type('application/manifest+json').json({
            id: appStartUrl,
            name: appName,
            short_name: `${store.storeTitle.slice(0, 16)} Admin`.slice(0, 24),
            description: `Panel de administración de ${store.storeTitle}`,
            start_url: appStartUrl,
            scope: '/admin-cliente',
            display: 'standalone',
            orientation: 'portrait',
            background_color: '#F4F7FE',
            theme_color: '#F4F7FE',
            lang: 'es',
            categories: ['business', 'productivity'],
            icons: [
                { src: `/store-app-icon/admin-${encodeURIComponent(store.id)}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
                { src: `/store-app-icon/admin-${encodeURIComponent(store.id)}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
            ],
            shortcuts: [{ name: 'Abrir panel Admin', url: panelUrl, description: `Administrar ${store.storeTitle}` }]
        });
    } catch (error) {
        console.error('[PWA] No se pudo generar el manifest del panel:', error?.code || 'OWNER_MANIFEST_ERROR');
        return res.status(500).json({ error: 'No se pudo preparar la instalación del panel' });
    }
});

// La portada de tienda se sirve con metadatos del dominio configurado.
app.get('/index.html', (req, res) => sendHtml(res, 'index.html'));

// El panel del repartidor tiene una ruta explícita porque el servidor desactiva
// el index automático de express.static. No debe caer en el fallback offline.
app.get(['/repartidor', '/repartidor/'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return sendHtml(res, 'repartidor/index.html');
});

// Desactivar el index automático para que la ruta raíz decida entre portada institucional y tienda.
app.use(express.static(PUBLIC_PATH, { index: false }));

function sendHtml(res, filename) {
    const posiblesRutas = [path.join(PUBLIC_PATH, filename), path.join(PROJECT_ROOT, 'public', filename), path.join(process.cwd(), 'public', filename)];
    let foundPath = null;
    for (const p of posiblesRutas) { if (fs.existsSync(p)) { foundPath = p; break; } }
    if (!foundPath) return res.status(500).send(`<h1>Error 500</h1><p>No encontrado: ${filename}</p>`);
    if (filename === 'index.html') {
        const html = fs.readFileSync(foundPath, 'utf8').replace('content="__APP_URL__/"', `content="${APP_URL}/"`);
        return res.type('html').send(html);
    }
    res.sendFile(foundPath, (err) => { if (err && !res.headersSent) res.status(500).send('Error'); });
}

// ============================================================
// HELPERS
// ============================================================
function deepMerge(target = {}, source = {}) {
    const output = { ...target };
    Object.keys(source || {}).forEach(key => {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') return;
        const sv = source[key];
        const tv = target[key];
        if (sv && typeof sv === 'object' && !Array.isArray(sv) &&
            tv && typeof tv === 'object' && !Array.isArray(tv)) {
            output[key] = deepMerge(tv, sv);
        } else {
            output[key] = sv;
        }
    });
    return output;
}

function normalizeDias(dias) {
    if (!Array.isArray(dias)) return [1, 2, 3, 4, 5, 6];
    const mapa = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, 'miércoles': 3, jueves: 4, viernes: 5, sabado: 6, 'sábado': 6, dom: 0, lun: 1, mar: 2, mie: 3, mié: 3, jue: 4, vie: 5, sab: 6, sáb: 6 };
    const out = new Set();
    dias.forEach(d => {
        if (typeof d === 'number' && d >= 0 && d <= 6) out.add(d);
        else if (typeof d === 'string') {
            const k = d.trim().toLowerCase();
            if (/^\d$/.test(k)) out.add(parseInt(k));
            else if (mapa[k] !== undefined) out.add(mapa[k]);
        }
    });
    return out.size ? [...out].sort() : [1, 2, 3, 4, 5, 6];
}

// ============ PUBLIC CONFIG ============
app.get('/api/public-config', (req, res) => {
    if (!runtimeConfig.supabase.url) return res.status(500).json({ error: "Faltan credenciales" });
    res.json({
        supabaseUrl: runtimeConfig.supabase.url,
        supabaseAnonKey: runtimeConfig.supabase.anonKey,
        appUrl: APP_URL
    });
});

// ============ PAYMENT METHODS (Datos de Pago del Admin) ============
// FIX: Se guarda dentro del JSON 'tasas' (que sí existe) como tasas._payment_settings,
// porque la columna 'payment_settings' podría no existir en la base de datos.
// Si la columna sí existe, se usa también como respaldo.
app.get('/api/payment-methods', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        // Leer únicamente el campo que contiene los métodos que el checkout necesita.
        let { data, error } = await supabase.from('config').select('tasas, payment_settings').eq('id', 1).maybeSingle();
        if (error) {
            // Compatibilidad con esquemas donde payment_settings no existe como columna.
            const fallback = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
            data = fallback.data;
            error = fallback.error;
        }
        if (error) throw error;
        const raw = data?.payment_settings && typeof data.payment_settings === 'object'
            ? data.payment_settings
            : data?.tasas?._payment_settings;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res.json({});
        const result = {};
        for (const key of ['bank', 'qr', 'whatsapp']) {
            if (typeof raw[key] === 'string' && raw[key].length <= 2048) result[key] = raw[key];
        }
        return res.json(result);
    } catch (e) {
        return res.status(503).json({ error: 'No se pudieron cargar los métodos de pago' });
    }
});

// ============ SISTEMA DE PAGOS (TICKETS) ============
// Genera un ticket de pago cuando el cliente elige un plan de pago.
const paymentAttempts = new Map();
const paymentCheckAttempts = new Map();

function allowRequest(map, ip, limit, windowMs) {
    const now = Date.now();
    let attempt = map.get(ip);
    if (!attempt || attempt.resetAt <= now) {
        attempt = { count: 0, resetAt: now + windowMs };
        map.set(ip, attempt);
    }
    if (attempt.count >= limit) return false;
    attempt.count++;
    map.set(ip, attempt);
    return true;
}

setInterval(() => {
    const now = Date.now();
    for (const map of [paymentAttempts, paymentCheckAttempts]) {
        for (const [ip, attempt] of map) {
            if (attempt.resetAt <= now) map.delete(ip);
        }
    }
}, 5 * 60 * 1000);

app.post('/api/pagos/generar', requireSupabaseAuth, async (req, res) => {
    try {
        await recordSentinelaStage({ stage: 'payment_ticket_request_received', state: 'processing', department: 'plans' });
        const ip = getClientIp(req);
        if (!allowRequest(paymentAttempts, ip, 5, 15 * 60 * 1000)) {
            return res.status(429).json({ success: false, error: 'Demasiadas solicitudes de pago. Intenta más tarde.' });
        }

        const nombre = String(req.body?.nombre || '').trim();
        const telefono = String(req.body?.telefono || '').trim();
        const plan = String(req.body?.plan || '').trim();
        const meses = Number(req.body?.meses);
        const modalidad = String(req.body?.modalidad || '');
        const complementoIds = req.body?.complemento_ids === undefined ? [] : req.body.complemento_ids;
        const seleccionComercial = req.body?.seleccion_comercial;
        const usaConfiguracionModular = seleccionComercial !== undefined;
        const mesesPermitidos = [1, 3, 6, 12];

        if (req.body?._website_url) return res.status(400).json({ success: false, error: 'Solicitud inválida' });
        if (!nombre || nombre.length > 60 || telefono.length > 20 ||
            telefono.replace(/\D/g, '').length < 7 || telefono.replace(/\D/g, '').length > 15) {
            return res.status(400).json({ success: false, error: 'Nombre o teléfono inválido' });
        }
        if (plan !== 'basico' || !mesesPermitidos.includes(meses) ||
            !['tienda', 'reserva'].includes(modalidad) || !Array.isArray(complementoIds) ||
            complementoIds.length > 50 || complementoIds.some(id => typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id)) ||
            new Set(complementoIds).size !== complementoIds.length) {
            return res.status(400).json({ success: false, error: 'Plan, modalidad, complementos o duración inválidos.' });
        }

        const { data: planData, error: planError } = await supabase.from('plans')
            .select('id,nombre,precio,max_productos,duracion_dias,caracteristicas,features,condiciones_comerciales,activo,requiere_pago,estado_publicacion')
            .eq('id', plan)
            .maybeSingle();
        if (planError) throw planError;
        if (!planData || planData.activo !== true || planData.estado_publicacion !== 'publicado') {
            return res.status(400).json({ success: false, error: 'El plan no está disponible para pago.' });
        }
        const maxProductos = 5; // Base oficial de Pago: 5 imágenes equivalen a 5 productos.
        if (!Number.isSafeInteger(maxProductos) || maxProductos < 1 || maxProductos > 1000000) {
            return res.status(400).json({ success: false, error: 'El límite de productos del plan no es válido.' });
        }

        if (!usaConfiguracionModular) {
            return res.status(400).json({ success: false, error: 'Actualiza la página y utiliza el configurador comercial vigente para contratar Pago.' });
        }
        if (complementoIds.length) {
            return res.status(400).json({ success: false, error: 'Las nuevas contrataciones deben utilizar únicamente capacidades y servicios del configurador modular.' });
        }
        const checkoutModular = usaConfiguracionModular
            ? calculateModularPlanCheckout(planData, modalidad, seleccionComercial, meses)
            : null;
        if (checkoutModular?.error) {
            return res.status(400).json({ success: false, error: checkoutModular.error });
        }
        const checkoutLegacy = usaConfiguracionModular ? null : calculatePlanCheckout(planData, modalidad, complementoIds, meses);
        if (checkoutLegacy?.error) {
            return res.status(400).json({ success: false, error: checkoutLegacy.error });
        }
        const checkout = usaConfiguracionModular ? {
            ...checkoutModular,
            complementos_mensuales: 0,
            modulos: [...checkoutModular.servicios]
        } : checkoutLegacy;
        if (!Number.isFinite(checkout.total_mensual) || checkout.total_mensual < 0 || checkout.total_mensual > 100000000 ||
            !Number.isFinite(checkout.total) || checkout.total < 0 || checkout.total > Number.MAX_SAFE_INTEGER) {
            return res.status(400).json({ success: false, error: 'El importe combinado de la configuración no es válido.' });
        }
        if (checkout.total <= 0) {
            return res.status(400).json({ success: false, error: 'Esta configuración no requiere generar un ticket de pago.' });
        }
        const {
            precio_base_mensual: precioBaseMensual,
            complementos_mensuales: complementosMensuales,
            total_mensual: totalMensual,
            total,
            modulos
        } = checkout;

        // La fotografía conserva la configuración contratada aunque el catálogo cambie después.
        // Los campos superiores mantienen compatibilidad con la función SQL de aprobación.
        const limiteProductosContratado = getContractedProductLimit(maxProductos, checkoutModular?.capacidades || []);
        if (!limiteProductosContratado) return res.status(400).json({ success: false, error: 'La capacidad de productos seleccionada no tiene un límite válido.' });
        const configuracionSnapshot = {
            version: 2,
            origen: 'configurador_comercial',
            sistema_comercial: usaConfiguracionModular ? 'modular' : 'legacy',
            plan_id: planData.id,
            max_productos_base: maxProductos,
            max_productos: limiteProductosContratado,
            modelo_imagenes: 'contracted_packages',
            imagenes_incluidas: 0,
            paquetes_imagenes: [],
            modalidad,
            complemento_ids: usaConfiguracionModular ? [] : [...complementoIds],
            modulos,
            precio_base_mensual: precioBaseMensual,
            complementos_mensuales: complementosMensuales,
            capacidades_mensuales: checkout.capacidades_mensuales || 0,
            capacidades_periodo: checkout.capacidades_periodo || 0,
            servicios_mensuales: checkout.servicios_mensuales || 0,
            capacidades: checkout.capacidades || [],
            servicios: checkout.servicios || [],
            total_mensual: totalMensual,
            total_periodo: total,
            plan: {
                id: planData.id,
                nombre: planData.nombre || planData.id,
                precio_unitario: precioBaseMensual,
                precio_catalogo_legacy: Number(planData.precio || 0),
                max_productos: planData.max_productos ?? null,
                duracion_dias_catalogo: planData.duracion_dias ?? null,
                caracteristicas: planData.caracteristicas ?? [],
                permisos: usaConfiguracionModular ? {} : (planData.features && typeof planData.features === 'object' ? planData.features : {})
            },
            duracion_meses: meses,
            moneda: 'CUP',
            total,
            creado_at: new Date().toISOString()
        };

        await recordSentinelaStage({ stage: 'payment_configuration_priced', state: 'completed', department: 'plans' });
        // Ejecuta la caducidad antes de consultar tickets activos: un ticket vencido
        // no debe bloquear una nueva contratación mientras espera el cron horario.
        const { error: expiryError } = await supabase.rpc('expire_unpaid_payment_tickets');
        if (expiryError) throw expiryError;

        const { data: existingTickets, error: existingTicketsError } = await supabase.from('pagos_planes')
            .select('id,codigo,total,comprobante_estado,comprobante_storage_path')
            .eq('owner_id', req.user.id)
            .is('store_id', null)
            .eq('estado', 'pendiente')
            .order('created_at', { ascending: false })
            .limit(1);
        if (existingTicketsError) throw existingTicketsError;
        const existingTicket = existingTickets?.[0];
        if (existingTicket) {
            if (!existingTicket.comprobante_storage_path &&
                [null, 'pendiente_envio'].includes(existingTicket.comprobante_estado)) {
                return res.json({ success: true, codigo: existingTicket.codigo, total: Number(existingTicket.total), reused: true });
            }
            return res.status(409).json({
                success: false,
                code: 'PAYMENT_TICKET_ALREADY_UNDER_REVIEW',
                error: 'Ya existe un ticket inicial enviado o en revisión. Espera la respuesta de Administración.'
            });
        }

        // Modo temporal de pruebas: solo omite el límite por cuenta; el límite por IP sigue activo.
        const { data: testingConfig, error: testingConfigError } = await supabase.from('config')
            .select('tasas').eq('id', 1).maybeSingle();
        if (testingConfigError) throw testingConfigError;
        const testingModeEnabled = testingConfig?.tasas?._testing_mode?.skip_account_ticket_limit === true;
        if (!testingModeEnabled) {
            // Límite persistente por cuenta: como máximo 3 tickets iniciales en 24 horas.
            const accountSecret = runtimeConfig.sentinelaVisitorSecret || '';
            if (!/^[a-f0-9]{64}$/i.test(accountSecret)) {
                return res.status(503).json({ success: false, error: 'Protección temporalmente no disponible. Intenta nuevamente.' });
            }
            const accountBucketHash = crypto.createHmac('sha256', accountSecret)
                .update('sentinela-rate-limit:payment-ticket:account:' + req.user.id)
                .digest('hex');
            const { data: accountLimitData, error: accountLimitError } = await supabase.rpc('consume_security_rate_limit', {
                p_bucket_hash: accountBucketHash,
                p_action: 'payment-ticket:account',
                p_window_seconds: 86400,
                p_max_requests: 3
            });
            if (accountLimitError) throw accountLimitError;
            const accountLimit = Array.isArray(accountLimitData) ? accountLimitData[0] : accountLimitData;
            if (!accountLimit || typeof accountLimit.allowed !== 'boolean') throw new Error('INVALID_PAYMENT_ACCOUNT_LIMIT_RESPONSE');
            if (!accountLimit.allowed) {
                const retryAfter = Math.max(1, Number.parseInt(accountLimit.retry_after_seconds, 10) || 1);
                res.setHeader('Retry-After', String(retryAfter));
                return res.status(429).json({ success: false, error: 'Has alcanzado el límite de 3 tickets en 24 horas. Intenta más tarde.', retry_after: retryAfter });
            }
        }

        const codigo = 'PAY-' + crypto.randomBytes(8).toString('hex').toUpperCase();
        await recordSentinelaStage({ stage: 'payment_ticket_persist_started', state: 'processing', department: 'plans', table: 'pagos_planes', operation: 'insert' });
        const { data: paymentTicket, error } = await supabase.from('pagos_planes').insert({
            codigo, owner_id: req.user.id, nombre_cliente: nombre, telefono, plan, meses, total,
            configuracion_snapshot: configuracionSnapshot,
            estado: 'pendiente',
            comprobante_estado: 'pendiente_envio'
        }).select('id').single();
        if (error) throw error;
        await recordSentinelaStage({ stage: 'payment_ticket_created', state: 'completed', department: 'plans', paymentId: paymentTicket?.id, table: 'pagos_planes', operation: 'insert', terminal: true });
        res.json({ success: true, codigo, total });
    } catch (error) {
        await recordSentinelaStage({ stage: 'payment_ticket_generation_failed', state: 'failed', department: 'plans', errorCode: /^[A-Z0-9_]{1,48}$/.test(String(error?.code || '')) ? error.code : 'PAYMENT_TICKET_GENERATION_FAILED', terminal: true });
        console.error('Error generando ticket de pago:', error);
        res.status(500).json({ success: false, error: 'No se pudo generar el ticket de pago' });
    }
});

// Verifica si un ticket sigue pendiente (lo usa el index.html al recargar la página).
// Solo devuelve valido:true si el ticket existe y está en estado 'pendiente'.
app.get('/api/pagos/check/:codigo', requireSupabaseAuth, async (req, res) => {
    try {
        const { error: expiryError } = await supabase.rpc('expire_unpaid_payment_tickets');
        if (expiryError) throw expiryError;
        const ip = getClientIp(req);
        if (!allowRequest(paymentCheckAttempts, ip, 30, 5 * 60 * 1000)) {
            return res.status(429).json({ valido: false });
        }
        const codigo = String(req.params.codigo || '').toUpperCase();
        if (!/^PAY-(?:[A-F0-9]{16}|[A-Z0-9]{8})$/.test(codigo)) return res.json({ valido: false });
        const { data, error } = await supabase.from('pagos_planes')
            .select('estado').eq('codigo', codigo).eq('owner_id', req.user.id).maybeSingle();
        if (error || !data) return res.json({ valido: false });
        res.json({ valido: data.estado === 'pendiente' });
    } catch (error) {
        res.json({ valido: false });
    }
});

// ============ VERIFICACIÓN DE DISPOSITIVO (una tienda por dispositivo) ============
// FIX: Busca device_id DENTRO del JSON 'configuracion' (como _device_id),
// no como columna separada, porque la columna podría no existir.
app.get('/api/check-device', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(410).json({ success: false, error: 'Endpoint retirado. Usa el flujo de registro autenticado.' });
});

// ============ PUSH ============
app.get('/api/push/public-key', (req, res) => res.json({ publicKey: runtimeConfig.vapid.publicKey }));

app.get('/api/push/check', requireOwnerOrAdmin, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const tienda = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
        const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
        if (!endpoint || endpoint.length > 2048) return res.status(400).json({ subscribed: false });
        let parsedEndpoint;
        try { parsedEndpoint = new URL(endpoint); } catch (_) { return res.status(400).json({ subscribed: false }); }
        if (parsedEndpoint.protocol !== 'https:' || parsedEndpoint.username || parsedEndpoint.password) {
            return res.status(400).json({ subscribed: false });
        }
        if (tienda) {
            if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) return res.status(400).json({ subscribed: false });
            const { data: store, error: storeError } = await getAccessibleStore(req, tienda, 'id');
            if (storeError) throw storeError;
            if (!store) return res.status(403).json({ subscribed: false });
        } else if (!req.isAdminSession) {
            return res.status(400).json({ subscribed: false });
        }
        let scopedQuery = supabase.from('push_subscriptions').select('id').eq('endpoint', endpoint);
        scopedQuery = tienda ? scopedQuery.eq('tienda_id', tienda) : scopedQuery.is('tienda_id', null);
        const [{ data: scoped, error: scopedError }, { data: known, error: knownError }] = await Promise.all([
            scopedQuery.limit(1),
            supabase.from('push_subscriptions').select('id').eq('endpoint', endpoint).limit(1)
        ]);
        if (scopedError) throw scopedError;
        if (knownError) throw knownError;
        return res.json({ subscribed: !!(scoped && scoped.length > 0), known: !!(known && known.length > 0) });
    } catch (error) {
        console.error('[PUSH] No se pudo comprobar la suscripción:', error.code || 'SUBSCRIPTION_CHECK_FAILED');
        return res.status(503).json({ subscribed: false, checkFailed: true });
    }
});

app.post('/api/push/subscribe', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { endpoint, keys, tienda_id } = req.body || {};
        if (typeof endpoint !== 'string' || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
            return res.status(400).json({ success: false, error: 'Datos de suscripción inválidos' });
        }
        let endpointUrl;
        try { endpointUrl = new URL(endpoint); } catch { return res.status(400).json({ success: false, error: 'Endpoint inválido' }); }
        if (endpointUrl.protocol !== 'https:' || endpoint.length > 2048 || keys.p256dh.length > 512 || keys.auth.length > 256) {
            return res.status(400).json({ success: false, error: 'Datos de suscripción inválidos' });
        }

        let targetStore = null;
        if (tienda_id) {
            if (typeof tienda_id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda_id)) {
                return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
            }
            const { data: store, error: storeError } = await getAccessibleStore(req, tienda_id, 'id');
            if (storeError) throw storeError;
            if (!store) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
            targetStore = store.id;
        } else if (!req.isAdminSession) {
            return res.status(400).json({ success: false, error: 'Falta la tienda del propietario' });
        }

        const { error } = await supabase.from('push_subscriptions').upsert({
            endpoint,
            p256dh: keys.p256dh,
            auth: keys.auth,
            tienda_id: targetStore
        }, { onConflict: 'endpoint,tienda_id' });
        if (error) throw error;
        return res.json({ success: true, tienda_id: targetStore });
    } catch (error) {
        console.error('[PUSH] No se pudo registrar la suscripción:', error.code || 'SUBSCRIPTION_SAVE_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo registrar la suscripción' });
    }
});

app.delete('/api/push/subscribe', requireOwnerOrAdmin, async (req, res) => {
    try {
        const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
        const tiendaId = typeof req.body?.tienda_id === 'string' ? req.body.tienda_id.trim() : '';
        if (!endpoint || endpoint.length > 2048) return res.status(400).json({ success: false, error: 'Suscripción inválida' });
        let parsedEndpoint;
        try { parsedEndpoint = new URL(endpoint); } catch { return res.status(400).json({ success: false, error: 'Suscripción inválida' }); }
        if (parsedEndpoint.protocol !== 'https:' || parsedEndpoint.username || parsedEndpoint.password) {
            return res.status(400).json({ success: false, error: 'Suscripción inválida' });
        }
        let query = supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
        if (tiendaId) {
            if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tiendaId)) return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
            const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId, 'id');
            if (storeError) throw storeError;
            if (!store) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
            query = query.eq('tienda_id', tiendaId);
        } else if (req.isAdminSession) {
            query = query.is('tienda_id', null);
        } else {
            return res.status(400).json({ success: false, error: 'Falta la tienda del propietario' });
        }
        const { error } = await query;
        if (error) throw error;
        return res.json({ success: true });
    } catch (error) {
        console.error('[PUSH] No se pudo desactivar la suscripción:', error.code || 'SUBSCRIPTION_DELETE_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo desactivar la suscripción' });
    }
});

app.post('/api/push/test', requireOwnerOrAdmin, async (req, res) => {
    try {
        const tienda = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
        if (tienda) {
            if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
                return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
            }
            const { data: store, error: storeError } = await getAccessibleStore(req, tienda, 'id');
            if (storeError) throw storeError;
            if (!store) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
        } else if (!req.isAdminSession) {
            return res.status(400).json({ success: false, error: 'Selecciona una tienda para probar sus notificaciones' });
        }

        const { sendPushToAll } = await import('./src/utils/pushNotifications.js');
        const result = await sendPushToAll({
            title: 'Prueba de notificaciones',
            body: tienda ? 'La conexión de avisos de esta tienda funciona correctamente.' : 'La conexión de avisos del administrador central funciona correctamente.',
            url: tienda ? `${APP_URL}/admin-cliente?tienda=${encodeURIComponent(tienda)}` : `${APP_URL}/admin`,
            tienda: tienda || null
        });
        const success = result.status === 'sent';
        const partial = result.status === 'partial';
        const statusCode = success ? 200 : partial ? 207 : result.status === 'skipped' ? 409 : 503;
        console.info('[PUSH] Resultado de prueba', {
            scope: tienda || 'central', status: result.status,
            targets: result.targetCount, delivered: result.successCount, failed: result.failedCount,
            errorCode: result.errorCode || null
        });
        return res.status(statusCode).json({ success, partial, delivery: result });
    } catch (error) {
        console.error('[PUSH] Falló la prueba de notificaciones:', error.code || 'PUSH_TEST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo ejecutar la prueba de notificaciones' });
    }
});

// ============ SEGURIDAD DE SESIONES DEL PROPIETARIO ============
// El JWT se valida primero con requireSupabaseAuth. Solo entonces leemos
// session_id para correlacionar la sesión autenticada con auth.sessions.
function getVerifiedOwnerSession(req) {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+([A-Za-z0-9._-]{40,4096})$/i);
    if (!match) return null;
    try {
        const parts = match[1].split('.');
        if (parts.length !== 3) return null;
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (claims.sub !== req.user?.id || typeof claims.session_id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.session_id)) {
            return null;
        }
        return { accessToken: match[1], sessionId: claims.session_id };
    } catch {
        return null;
    }
}

app.get('/api/mi-tienda/sesiones', requireSupabaseAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const current = getVerifiedOwnerSession(req);
    if (!current) return res.status(401).json({ success: false, error: 'No se pudo identificar la sesión actual.' });
    try {
        const { data, error } = await supabase.rpc('owner_list_auth_sessions', { p_user_id: req.user.id });
        if (error) throw error;
        const sessions = (data || []).map(item => ({
            id: item.session_id,
            created_at: item.created_at,
            last_active_at: item.updated_at,
            user_agent: item.user_agent || null,
            ip: item.ip || null,
            tag: item.tag || null,
            not_after: item.not_after || null,
            assurance_level: item.aal || null,
            current: item.session_id === current.sessionId
        }));
        return res.json({ success: true, current_session_id: current.sessionId, sessions });
    } catch (error) {
        console.error('[OwnerSessions] No se pudieron listar las sesiones:', error?.code || 'SESSION_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron consultar los dispositivos. Intenta nuevamente.' });
    }
});

app.post('/api/mi-tienda/sesiones/revocar-otras', requireSupabaseAuth, async (req, res) => {
    const current = getVerifiedOwnerSession(req);
    if (!current) return res.status(401).json({ success: false, error: 'No se pudo identificar la sesión actual.' });
    try {
        const { error } = await supabase.auth.admin.signOut(current.accessToken, 'others');
        if (error) throw error;
        return res.json({ success: true, message: 'Se solicitó cerrar las demás sesiones. La sesión actual permanece abierta.' });
    } catch (error) {
        console.error('[OwnerSessions] No se pudieron revocar las otras sesiones:', error?.status || error?.code || 'SESSION_REVOKE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron cerrar las otras sesiones. Intenta nuevamente.' });
    }
});

app.post('/api/mi-tienda/sesiones/revocar-todas', requireSupabaseAuth, async (req, res) => {
    const current = getVerifiedOwnerSession(req);
    if (!current) return res.status(401).json({ success: false, error: 'No se pudo identificar la sesión actual.' });
    try {
        const { error } = await supabase.auth.admin.signOut(current.accessToken, 'global');
        if (error) throw error;
        return res.json({ success: true, message: 'Todas las sesiones fueron enviadas a revocación. Vuelve a iniciar sesión.' });
    } catch (error) {
        console.error('[OwnerSessions] No se pudieron revocar todas las sesiones:', error?.status || error?.code || 'GLOBAL_SESSION_REVOKE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron cerrar todas las sesiones. Intenta nuevamente.' });
    }
});

// ============ MI-TIENDA ============
app.get('/api/mi-tienda', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { slug } = req.query;
        if (req.isAdminSession && !slug) return res.status(400).json({ success: false, error: 'Selecciona una tienda para administrar.' });
        const { data, error } = slug
            ? await getAccessibleStore(req, slug, '*')
            : await supabase.from('stores').select('*').eq('owner_id', req.user.id).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'No encontrada' });
        const diasRestantes = getSubscriptionDaysRemaining(data.fecha_vencimiento);
        return res.json({ success: true, store: { ...data, dias_restantes: diasRestantes, suscripcion_permanente: isPermanentExpiry(data.fecha_vencimiento) } });
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudo cargar la tienda' });
    }
});

// Devuelve exclusivamente las tiendas vinculadas a la identidad autenticada.
// Se usa en Perfil para que el propietario pueda elegir entre sus negocios
// comerciales y de reservas sin mezclar sus administraciones.
app.get('/api/mis-tiendas', requireOwnerOrAdmin, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        let stores = [];
        if (req.isAdminSession === true) {
            // La sesión central puede seleccionar tiendas propias y tiendas creadas
            // desde el panel central. La autorización de cada operación se vuelve
            // a comprobar con getAccessibleStore y el mismo token administrativo.
            const { data, error } = await supabase.from('stores')
                .select('id, nombre, configuracion, owner_id');
            if (error) throw error;
            stores = (data || []).map(({ owner_id, ...store }) => ({
                ...store,
                admin_managed: owner_id == null
            }));
        } else {
            const { data: ownedStores, error } = await supabase.from('stores')
                .select('id, nombre, configuracion')
                .eq('owner_id', req.user.id);
            if (error) throw error;
            stores = (ownedStores || []).map(store => ({ ...store, admin_managed: false }));
            if (req.isCentralAdmin === true) {
                const { data: centralStores, error: centralError } = await supabase.from('stores')
                    .select('id, nombre, configuracion')
                    .is('owner_id', null);
                if (centralError) throw centralError;
                stores = stores.concat((centralStores || []).map(store => ({ ...store, admin_managed: true })));
            }
        }
        const uniqueStores = new Map();
        for (const store of stores) {
            if (store && typeof store.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(store.id)) {
                uniqueStores.set(store.id, store);
            }
        }
        stores = [...uniqueStores.values()];
        stores.sort((a, b) => String(a.nombre || a.id).localeCompare(String(b.nombre || b.id), 'es'));
        return res.json({ success: true, stores });
    } catch (error) {
        console.error('[MiTiendas] No se pudieron consultar las tiendas autorizadas:', error?.code || 'AUTHORIZED_STORES_QUERY_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron consultar tus tiendas.' });
    }
});

app.post('/api/mi-tienda/pausar', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { slug, pausar, mensaje } = req.body;
        if (!slug || typeof pausar !== 'boolean') return res.status(400).json({ success: false, error: 'Datos inválidos' });
        const { data: tienda, error: lookupError } = await getAccessibleStore(req, slug, 'id, configuracion');
        if (lookupError) throw lookupError;
        if (!tienda) return res.status(403).json({ success: false, error: 'No autorizado' });

        const cfg = tienda.configuracion || {};
        cfg._pausada_por = pausar ? (req.isAdminSession ? 'admin' : 'owner') : null;
        cfg._pausa_mensaje = pausar ? (mensaje || 'Volvemos mañana').toString().slice(0, 200) : null;
        const updateBase = { pausada: pausar, updated_at: new Date(), configuracion: cfg };

        let { error } = await scopeStoreQuery(req, supabase.from('stores').update({
            ...updateBase,
            pausada_por: pausar ? (req.isAdminSession ? 'admin' : 'owner') : null,
            pausada_mensaje: pausar ? (mensaje || 'Volvemos mañana').toString().slice(0, 200) : null
        }).eq('id', slug));

        if (error && /pausada_por|pausada_mensaje|column/i.test(error.message || '')) {
            const retry = await scopeStoreQuery(req, supabase.from('stores').update(updateBase).eq('id', slug));
            error = retry.error;
        }
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudo actualizar el estado de la tienda' });
    }
});

app.delete('/api/mi-tienda/:slug', requireSupabaseAuth, async (req, res) => {
    return res.status(410).json({
        success: false,
        error: 'La eliminación manual de tiendas está deshabilitada. Las tiendas vencidas siguen el proceso automático de pausa y plazo de gracia.'
    });
});

app.put('/api/mi-tienda/branding-image', requireOwnerOrAdmin, async (req, res) => {
    let uploadedUrl = null;
    try {
        const slug = String(req.body?.slug || '').trim();
        const dataUrl = req.body?.image;
        if (!slug || typeof dataUrl !== 'string' || dataUrl.length > 5 * 1024 * 1024) {
            return res.status(400).json({ success: false, error: 'Imagen o tienda no válida.' });
        }
        const { data: store, error: readError } = await getAccessibleStore(req, slug, 'id, configuracion');
        if (readError || !store) return res.status(404).json({ success: false, error: 'No se encontró tu tienda.' });
        uploadedUrl = await uploadDataImage(dataUrl);
        if (!uploadedUrl) {
            return res.status(422).json({
                success: false,
                error: 'La imagen no pudo validarse o publicarse. Comprueba que sea JPG, PNG o WebP y vuelve a intentarlo.'
            });
        }
        const current = store.configuracion || {};
        const currentBranding = current.branding && typeof current.branding === 'object' ? current.branding : {};
        const previousUrl = currentBranding.owner_image_url || '';
        const configuracion = { ...current, branding: { ...currentBranding, owner_image_url: uploadedUrl } };
        const { error: updateError } = await scopeStoreQuery(req, supabase.from('stores').update({ configuracion, updated_at: new Date() }).eq('id', slug));
        if (updateError) throw updateError;
        if (previousUrl && previousUrl !== uploadedUrl) await deleteFromSupabase(previousUrl);
        return res.json({ success: true, image_url: uploadedUrl, configuracion });
    } catch (error) {
        if (uploadedUrl) { try { await deleteFromSupabase(uploadedUrl); } catch (_) {} }
        console.error('[Branding] Error guardando imagen del propietario:', error.message);
        return res.status(500).json({ success: false, error: 'No se pudo guardar la imagen del propietario.' });
    }
});


app.delete('/api/mi-tienda/branding-image', requireOwnerOrAdmin, async (req, res) => {
    try {
        const slug = String(req.body?.slug || '').trim();
        if (!slug) return res.status(400).json({ success: false, error: 'Tienda no válida.' });
        const { data: store, error: readError } = await getAccessibleStore(req, slug, 'id, configuracion');
        if (readError || !store) return res.status(404).json({ success: false, error: 'No se encontró tu tienda.' });
        const current = store.configuracion || {};
        const currentBranding = current.branding && typeof current.branding === 'object' ? current.branding : {};
        const previousUrl = currentBranding.owner_image_url || '';
        const configuracion = { ...current, branding: { ...currentBranding, owner_image_url: '' } };
        const { error: updateError } = await scopeStoreQuery(req, supabase.from('stores').update({ configuracion, updated_at: new Date() }).eq('id', slug));
        if (updateError) throw updateError;
        if (previousUrl) await deleteFromSupabase(previousUrl);
        return res.json({ success: true, configuracion });
    } catch (error) {
        console.error('[Branding] Error eliminando imagen del propietario:', error.message);
        return res.status(500).json({ success: false, error: 'No se pudo eliminar la fotografía.' });
    }
});

app.put('/api/mi-tienda/config', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { slug, configuracion } = req.body;
        if (!slug) return res.status(400).json({ success: false, error: 'Falta slug' });

        // La identidad procede del JWT validado por Supabase, nunca del body.
        const { data: current, error: lookupError } = await getAccessibleStore(req, slug, 'configuracion');
        if (lookupError) throw lookupError;
        if (!current) return res.status(403).json({ success: false, error: 'No autorizado' });

        const incoming = { ...(configuracion || {}) };
        // Solo Admin Central puede cambiar la modalidad de la tienda.
        // El propietario puede editar sus ajustes, pero no convertir ventas/reservas.
        delete incoming.tipo;
        if (incoming.horario && incoming.horario.dias !== undefined) {
            incoming.horario.dias = normalizeDias(incoming.horario.dias);
        }
        const merged = deepMerge(current.configuracion || {}, incoming);
        if (!merged.horario) merged.horario = {};
        if (!Array.isArray(merged.horario.dias)) merged.horario.dias = [1, 2, 3, 4, 5, 6];

        const { error } = await scopeStoreQuery(req, supabase.from('stores').update({
            configuracion: merged,
            updated_at: new Date()
        }).eq('id', slug));

        if (error) throw error;
        res.json({ success: true, configuracion: merged });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.get('/api/mi-tienda/entitlements', requireOwnerOrAdmin, async (req, res) => {
    const slug = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
        return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
    }
    try {
        const entitlements = await getStorePlanEntitlements(supabase, slug, req.isAdminSession ? null : req.user.id);
        if (!entitlements.exists) return res.status(403).json({ success: false, error: 'No autorizado' });
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        return res.json({ success: true, ...entitlements });
    } catch (error) {
        console.error('[PlanEntitlements] No se pudieron consultar los permisos:', error.code || 'ENTITLEMENTS_QUERY_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron verificar los permisos del plan' });
    }
});

app.put('/api/mi-tienda/categorias', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { slug, categorias } = req.body;
        if (!slug || !Array.isArray(categorias)) return res.status(400).json({ success: false, error: 'Datos inválidos' });
        const { data: tienda, error: lookupError } = await getAccessibleStore(req, slug, 'id, categorias');
        if (lookupError) throw lookupError;
        if (!tienda) return res.status(403).json({ success: false, error: 'No autorizado' });
        const cleanCategories = [...new Set(categorias.map(c => String(c).trim().toLowerCase()).filter(Boolean))];
        if (!cleanCategories.includes('otros')) cleanCategories.push('otros');

        // Al retirar una categoría, reasignar sus productos a "otros" desde el servidor.
        const removedCategories = (tienda.categorias || []).filter(category => !cleanCategories.includes(category));
        for (const category of removedCategories) {
            const { error: productsError } = await supabase.from('products').update({ categoria: 'otros' })
                .eq('tienda', slug).eq('categoria', category);
            if (productsError) throw productsError;
        }

        const { error } = await scopeStoreQuery(req, supabase.from('stores').update({ categorias: cleanCategories }).eq('id', slug));
        if (error) throw error;
        res.json({ success: true, categorias: cleanCategories });
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudieron actualizar las categorías' });
    }
});

// ============ PRODUCTOS ============
app.get('/api/mis-productos', requireOwnerOrAdmin, async (req, res) => {
    try {
        const tiendaId = req.query.tienda;
        const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId);
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const { data, error } = await supabase.from('products').select('*')
            .eq('tienda', tiendaId).order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (error) {
        res.status(500).json({ error: 'No se pudieron cargar los productos' });
    }
});

app.put('/api/mis-productos/:id', requireOwnerOrAdmin, async (req, res) => {
    const uploadedImages = [];
    try {
        const { id } = req.params;
        const { tienda, ...data } = req.body || {};
        if (!tienda) return res.status(400).json({ error: 'Falta tienda' });
        const { data: store, error: storeError } = await getAccessibleStore(req, tienda, 'id, categorias, configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        delete data.created_at;
        delete data.id;
        delete data.tienda;
        delete data.owner_id;

        if (data.nombre !== undefined) {
            data.nombre = String(data.nombre).trim();
            if (!data.nombre || data.nombre.length > 100) return res.status(400).json({ error: 'Nombre inválido' });
        }
        if (data.descripcion !== undefined) {
            data.descripcion = String(data.descripcion);
            if (data.descripcion.length > 2000) return res.status(400).json({ error: 'Descripción demasiado larga' });
        }
        if (data.precio !== undefined) {
            data.precio = Number(data.precio);
            if (!Number.isFinite(data.precio) || data.precio < 0 || data.precio > 100000000) return res.status(400).json({ error: 'Precio inválido' });
        }
        if (data.descuento !== undefined) {
            data.descuento = Number.parseInt(data.descuento, 10);
            if (!Number.isInteger(data.descuento) || data.descuento < 0 || data.descuento > 100) return res.status(400).json({ error: 'Descuento inválido' });
        }
        if (data.categoria !== undefined) {
            data.categoria = String(data.categoria).trim().toLowerCase();
            const allowed = [...new Set([...(Array.isArray(store.categorias) ? store.categorias : []), 'otros'])];
            if (!allowed.includes(data.categoria)) return res.status(400).json({ error: 'Categoría no válida' });
        }
        if (data.imagen !== undefined && (typeof data.imagen !== 'string' || data.imagen.length > 5 * 1024 * 1024)) {
            return res.status(400).json({ error: 'Imagen inválida o demasiado grande' });
        }
        if (data.imagen_proveedor !== undefined) {
            if (data.imagen_proveedor !== null &&
                (typeof data.imagen_proveedor !== 'string' || data.imagen_proveedor.length > 5 * 1024 * 1024)) {
                return res.status(400).json({ error: 'Imagen de proveedor inválida' });
            }
            data.imagen_proveedor = typeof data.imagen_proveedor === 'string'
                ? data.imagen_proveedor.trim() || null
                : null;
        }
        if (data.requiere_carnet !== undefined) {
            if (![true, false, 'true', 'false'].includes(data.requiere_carnet)) return res.status(400).json({ error: 'Valor de carnet inválido' });
            data.requiere_carnet = data.requiere_carnet === true || data.requiere_carnet === 'true';
        }
        if (data.tamanio !== undefined) {
            data.tamanio = String(data.tamanio).trim();
            if (data.tamanio.length > 20) return res.status(400).json({ error: 'Tamaño inválido' });
        }
        if (data.disponible !== undefined) {
            if (![true, false, 'true', 'false'].includes(data.disponible)) return res.status(400).json({ error: 'Disponibilidad inválida' });
            data.disponible = data.disponible === true || data.disponible === 'true';
        }
        if (data.duracion_minutos !== undefined) {
            const duration = Number(data.duracion_minutos);
            if (store.configuracion?.tipo !== 'reserva' || !Number.isInteger(duration) || duration < 5 || duration > 1440) {
                return res.status(400).json({ error: 'La duración del servicio debe estar entre 5 y 1440 minutos.' });
            }
            data.duracion_minutos = duration;
        }
        if (data.whatsapp_proveedor !== undefined) {
            const phone = String(data.whatsapp_proveedor || '').replace(/\D/g, '');
            if (phone && (phone.length < 7 || phone.length > 15)) return res.status(400).json({ error: 'WhatsApp inválido' });
            data.whatsapp_proveedor = phone || null;
        }
        if (data.contacto_nombre !== undefined) {
            data.contacto_nombre = String(data.contacto_nombre || '').trim().slice(0, 60) || null;
        }
        if (data.imagenes_servicio !== undefined) {
            if (!Array.isArray(data.imagenes_servicio) || data.imagenes_servicio.length > 6 ||
                data.imagenes_servicio.some(image => typeof image !== 'string' || image.length > 5 * 1024 * 1024)) {
                return res.status(400).json({ error: 'Galería de imágenes inválida' });
            }
        }
        if (['imagen', 'imagen_proveedor', 'imagenes_servicio'].some(key => data[key] !== undefined)) {
            const quota = await validarCuotaImagenesTienda(tienda, req.isAdminSession ? null : req.user.id, data, id);
            if (!quota.allowed) return res.status(409).json({ success: false, codigo: 'LIMITE_IMAGENES', error: quota.error, limite: quota.limite, total: quota.total });
        }
        if (data.imagen !== undefined) {
            try { data.imagen = await storeProductImage(data.imagen, uploadedImages); }
            catch (imageError) { return res.status(400).json({ error: imageError.message }); }
        }
        if (data.imagen_proveedor !== undefined) {
            try { data.imagen_proveedor = await storeOptionalImage(data.imagen_proveedor, uploadedImages); }
            catch (imageError) { await cleanupUploadedImages(uploadedImages); return res.status(400).json({ error: imageError.message }); }
        }
        if (data.imagenes_servicio !== undefined) {
            try { data.imagenes_servicio = await storeServiceImages(data.imagenes_servicio, uploadedImages); }
            catch (imageError) { await cleanupUploadedImages(uploadedImages); return res.status(400).json({ error: imageError.message }); }
        }
        data.updated_at = new Date();
        const { data: updated, error } = await supabase.from('products').update(data)
            .eq('id', id).eq('tienda', tienda).select('id').maybeSingle();
        if (error) throw error;
        if (!updated) {
            await cleanupUploadedImages(uploadedImages);
            return res.status(404).json({ error: 'Producto no encontrado' });
        }
        res.json({ success: true });
    } catch (error) {
        await cleanupUploadedImages(uploadedImages);
        res.status(500).json({ error: 'No se pudo actualizar el producto' });
    }
});

app.post('/api/mis-productos', requireOwnerOrAdmin, async (req, res) => {
    const uploadedImages = [];
    try {
        const tiendaId = String(req.body?.tienda || '').trim();
        const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId, 'id, plan, max_productos, categorias, configuracion, suscripcion_snapshot');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const isReservationStore = store.configuracion?.tipo === 'reserva';
        const duration = Number(req.body.duracion_minutos);
        if (isReservationStore && (!Number.isInteger(duration) || duration < 5 || duration > 1440)) {
            return res.status(400).json({ error: 'Indica una duración válida para este servicio (5 a 1440 minutos).' });
        }
        if (!isReservationStore && req.body.duracion_minutos !== undefined) {
            return res.status(400).json({ error: 'La duración por servicio solo está disponible en tiendas de reservas.' });
        }
        const nombre = String(req.body.nombre || '').trim();
        const descripcion = String(req.body.descripcion || '');
        const precio = Number(req.body.precio);
        const descuento = Number.parseInt(req.body.descuento, 10) || 0;
        const categoria = String(req.body.categoria || 'otros').trim().toLowerCase();
        const categoriasPermitidas = [...new Set([...(Array.isArray(store.categorias) ? store.categorias : []), 'otros'])];
        if (!nombre || nombre.length > 100 || descripcion.length > 2000 ||
            !Number.isFinite(precio) || precio < 0 || precio > 100000000 ||
            !Number.isInteger(descuento) || descuento < 0 || descuento > 100 ||
            !categoriasPermitidas.includes(categoria)) {
            return res.status(400).json({ error: 'Datos del producto inválidos' });
        }
        if (req.body.imagen !== undefined &&
            (typeof req.body.imagen !== 'string' || req.body.imagen.length > 5 * 1024 * 1024)) {
            return res.status(400).json({ error: 'Imagen inválida o demasiado grande' });
        }
        if (req.body.imagen_proveedor !== undefined &&
            req.body.imagen_proveedor !== null &&
            (typeof req.body.imagen_proveedor !== 'string' || req.body.imagen_proveedor.length > 5 * 1024 * 1024)) {
            return res.status(400).json({ error: 'Imagen de proveedor inválida' });
        }
        if (req.body.whatsapp_proveedor !== undefined) {
            const phone = String(req.body.whatsapp_proveedor || '').replace(/\D/g, '');
            if (phone && (phone.length < 7 || phone.length > 15)) return res.status(400).json({ error: 'WhatsApp inválido' });
        }
        if (req.body.contacto_nombre !== undefined && String(req.body.contacto_nombre || '').trim().length > 60) {
            return res.status(400).json({ error: 'Nombre de contacto demasiado largo' });
        }
        if (req.body.tamanio !== undefined && String(req.body.tamanio).trim().length > 20) {
            return res.status(400).json({ error: 'Tamaño inválido' });
        }

        if (req.body.imagenes_servicio !== undefined &&
            (!Array.isArray(req.body.imagenes_servicio) || req.body.imagenes_servicio.length > 6 ||
             req.body.imagenes_servicio.some(image => typeof image !== 'string' || image.length > 5 * 1024 * 1024))) {
            return res.status(400).json({ error: 'Galería de imágenes inválida' });
        }
        const quotaImagenes = await validarCuotaImagenesTienda(tiendaId, req.isAdminSession ? null : req.user.id, {
            imagen: req.body.imagen || null,
            imagen_proveedor: req.body.imagen_proveedor || null,
            imagenes_servicio: Array.isArray(req.body.imagenes_servicio) ? req.body.imagenes_servicio : []
        });
        if (!quotaImagenes.allowed) return res.status(409).json({ success: false, codigo: 'LIMITE_IMAGENES', error: quotaImagenes.error, limite: quotaImagenes.limite, total: quotaImagenes.total });

        const { count, error: countError } = await supabase.from('products')
            .select('id', { count: 'exact', head: true }).eq('tienda', tiendaId);
        if (countError) throw countError;
        const snapshot = store.suscripcion_snapshot && typeof store.suscripcion_snapshot === 'object'
            ? store.suscripcion_snapshot : {};
        let maxProductosPermitidos = Number(store.max_productos);
        // Aplica las capacidades del contrato vigente sin duplicarlas ni reactivar
        // capacidades de una suscripción anterior después de un cambio de plan.
        if (snapshot.plan_id === store.plan && Array.isArray(snapshot.capacidades)) {
            const baseSnapshot = Number(snapshot.max_productos_base ?? snapshot.max_productos ?? snapshot.plan?.max_productos);
            const limiteSnapshot = getContractedProductLimit(baseSnapshot, snapshot.capacidades);
            const snapshotEsActual = snapshot.max_productos_base !== undefined || maxProductosPermitidos === baseSnapshot;
            if (limiteSnapshot && snapshotEsActual) maxProductosPermitidos = limiteSnapshot;
        }
        if (!Number.isSafeInteger(maxProductosPermitidos) || maxProductosPermitidos < 1) {
            return res.status(409).json({ error: 'La tienda no tiene un límite de productos válido configurado en su plan.' });
        }
        if (Number(count || 0) >= maxProductosPermitidos) return res.status(409).json({ success: false, codigo: 'LIMITE_PRODUCTOS', error: `Has alcanzado el límite de ${maxProductosPermitidos} productos contratados para esta tienda. Elimina un producto o amplía tu capacidad desde tu plan.`, limite: maxProductosPermitidos, total: Number(count || 0) });

        const payload = {
            tienda: tiendaId, nombre, descripcion,
            precio, descuento,
            categoria, imagen: req.body.imagen ? await storeProductImage(req.body.imagen, uploadedImages) : 'https://via.placeholder.com/300',
            disponible: req.body.disponible === true || req.body.disponible === 'true',
            tamanio: req.body.tamanio || 'pequeno', created_at: new Date()
        };
        if (req.body.imagen_proveedor !== undefined) payload.imagen_proveedor = await storeOptionalImage(req.body.imagen_proveedor, uploadedImages);
        if (req.body.whatsapp_proveedor !== undefined) payload.whatsapp_proveedor = String(req.body.whatsapp_proveedor || '').replace(/\D/g, '') || null;
        if (req.body.contacto_nombre !== undefined) payload.contacto_nombre = (req.body.contacto_nombre || '').toString().trim() || null;
        if (req.body.requiere_carnet !== undefined) payload.requiere_carnet = req.body.requiere_carnet === true || req.body.requiere_carnet === 'true';
        if (req.body.imagenes_servicio !== undefined) payload.imagenes_servicio = await storeServiceImages(req.body.imagenes_servicio, uploadedImages);
        if (isReservationStore) payload.duracion_minutos = duration;
        const { error } = await supabase.from('products').insert(payload);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        await cleanupUploadedImages(uploadedImages);
        res.status(500).json({ error: 'No se pudo crear el producto' });
    }
});

app.delete('/api/mis-productos/:id', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { data: product, error: productError } = await supabase.from('products')
            .select('id, tienda').eq('id', req.params.id).maybeSingle();
        if (productError) throw productError;
        if (!product) return res.status(404).json({ error: 'Producto no encontrado' });
        const { data: store, error: storeError } = await getAccessibleStore(req, product.tienda);
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const { error } = await supabase.from('products').delete()
            .eq('id', product.id).eq('tienda', product.tienda);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'No se pudo eliminar el producto' });
    }
});

app.get('/api/mis-pedidos', requireOwnerOrAdmin, async (req, res) => {
    try {
        const tiendaId = req.query.tienda;
        const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId);
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const { data, error } = await supabase.from('orders').select('*')
            .eq('tienda', tiendaId).order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (error) {
        res.status(500).json({ error: 'No se pudieron cargar los pedidos' });
    }
});

app.patch('/api/mis-pedidos/:id/estado', requireOwnerOrAdmin, async (req, res) => {
    try {
        const orderIdText = String(req.params.id || '');
        const tiendaId = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
        if (!/^[1-9]\d{0,9}$/.test(orderIdText) || !Number.isSafeInteger(Number(orderIdText))) {
            return res.status(400).json({ success: false, error: 'Identificador de pedido inválido' });
        }
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tiendaId)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
        }
        const allowedStatuses = new Set(['pendiente', 'confirmado', 'listo_para_recoger', 'enviado', 'entregado']);
        const estado = typeof req.body?.estado === 'string' ? req.body.estado.trim() : '';
        if (!allowedStatuses.has(estado)) {
            return res.status(400).json({ success: false, error: 'Estado de pedido no permitido' });
        }

        const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId, 'id,owner_id,configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No autorizado' });
        if (store.configuracion?.tipo === 'reserva') {
            return res.status(409).json({ success: false, error: 'Esta tienda gestiona reservas, no pedidos' });
        }

        if (estado === 'listo_para_recoger') {
            const entitlements = await getStorePlanEntitlements(
                supabase,
                store.id,
                req.isAdminSession ? null : req.user?.id
            );
            if (entitlements.active !== true || entitlements.features?.courier_gps !== true) {
                return res.status(403).json({
                    success: false,
                    error: 'La tienda no tiene activo el complemento GPS de repartidores.',
                    code: 'COURIER_GPS_NOT_ENTITLED'
                });
            }

            const { data: dispatchResult, error: dispatchError } = await supabase.rpc(
                'mark_order_ready_and_assign_courier',
                { p_store_id: store.id, p_order_id: Number(orderIdText) }
            );
            if (dispatchError) {
                console.error('[orders] No se pudo marcar listo y asignar repartidor:', dispatchError.code || 'COURIER_DISPATCH_FAILED');
                return res.status(503).json({
                    success: false,
                    error: 'El despacho GPS todavía no está disponible. El pedido no se modificó.',
                    code: 'COURIER_DISPATCH_UNAVAILABLE'
                });
            }
            const result = Array.isArray(dispatchResult) ? dispatchResult[0] : dispatchResult;
            if (!result) return res.status(404).json({ success: false, error: 'Pedido no encontrado en esta tienda' });
            return res.json({
                success: true,
                pedido: { id: result.order_id, estado: result.order_status },
                asignacion: {
                    asignado: result.assigned === true,
                    repartidorId: result.courier_id || null,
                    entregaId: result.delivery_id || null
                }
            });
        }

        if (estado === 'entregado') {
            const entitlements = await getStorePlanEntitlements(
                supabase,
                store.id,
                req.isAdminSession ? null : req.user?.id
            );
            if (entitlements.active === true && entitlements.features?.courier_gps === true) {
                return res.status(409).json({
                    success: false,
                    error: 'La entrega debe finalizarla el repartidor desde su panel.',
                    code: 'COURIER_DELIVERY_COMPLETION_REQUIRED'
                });
            }
        }

        const { data: updatedOrder, error: updateError } = await supabase.from('orders')
            .update({ estado, updated_at: new Date().toISOString() })
            .eq('id', Number(orderIdText)).eq('tienda', store.id)
            .select('id,estado').maybeSingle();
        if (updateError) throw updateError;
        if (!updatedOrder) return res.status(404).json({ success: false, error: 'Pedido no encontrado en esta tienda' });
        return res.json({ success: true, pedido: updatedOrder });
    } catch (error) {
        console.error('[orders] No se pudo actualizar el estado del pedido:', error?.code || 'ORDER_STATUS_UPDATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo actualizar el estado del pedido' });
    }
});

app.delete('/api/mis-pedidos/:id', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { data: order, error: orderError } = await supabase.from('orders')
            .select('id, tienda').eq('id', req.params.id).maybeSingle();
        if (orderError) throw orderError;
        if (!order) return res.status(404).json({ error: 'Pedido no encontrado' });
        const { data: store, error: storeError } = await getAccessibleStore(req, order.tienda);
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const { error } = await supabase.from('orders').delete().eq('id', order.id).eq('tienda', order.tienda);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'No se pudo eliminar el pedido' });
    }
});

app.delete('/api/mis-pedidos', requireOwnerOrAdmin, async (req, res) => {
    try {
        const tiendaId = req.query.tienda;
        const { data: store, error: storeError } = await getAccessibleStore(req, tiendaId);
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ error: 'No autorizado' });
        const { data: deletedCount, error } = await supabase.rpc('delete_store_orders_and_reset_counter', {
            p_store_id: tiendaId
        });
        if (error) throw error;
        res.json({ success: true, deleted: Number(deletedCount) || 0, nextOrderNumber: 1 });
    } catch (error) {
        res.status(500).json({ error: 'No se pudieron eliminar los pedidos' });
    }
});

// ============ RESERVAS ============
app.get('/api/reservas/disponibles', checkAvailabilityRateLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    try {
        const { tienda, fecha, producto_id: productoIdText } = req.query;
        if (typeof tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
        }
        if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)
            || new Date(`${fecha}T00:00:00.000Z`).toISOString().slice(0, 10) !== fecha) {
            return res.status(400).json({ success: false, error: 'Fecha inválida. Usa el formato YYYY-MM-DD.' });
        }
        const productoId = Number(productoIdText);
        if (!Number.isSafeInteger(productoId) || productoId <= 0) {
            return res.status(400).json({ success: false, error: 'Selecciona un servicio válido.' });
        }

        const { data: store, error: storeError } = await supabase
            .from('stores').select('configuracion, activa, pausada, estado_pago, fecha_vencimiento').eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });
        if (!isStorePubliclyAvailable(store)) {
            return res.status(403).json({ success: false, error: 'La tienda no está disponible' });
        }
        if (store.configuracion?.tipo !== 'reserva') {
            return res.status(400).json({ success: false, error: 'Esta tienda no ofrece reservas' });
        }

        const cfg = store.configuracion?.horario || {};
        const timeZone = typeof cfg.timezone === 'string' && cfg.timezone ? cfg.timezone : 'America/Havana';
        let localClock;
        try { localClock = getStoreLocalClock(timeZone); }
        catch (_) { return res.status(409).json({ success: false, error: 'La zona horaria de la tienda no es válida.' }); }

        const { data: product, error: productError } = await supabase.from('products')
            .select('id, disponible, duracion_minutos').eq('id', productoId).eq('tienda', tienda).maybeSingle();
        if (productError) throw productError;
        if (!product || product.disponible !== true) {
            return res.status(404).json({ success: false, error: 'Servicio no disponible en esta tienda.' });
        }

        const apertura = typeof cfg.apertura === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(cfg.apertura) ? cfg.apertura : '09:00';
        const cierre = typeof cfg.cierre === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(cfg.cierre) ? cfg.cierre : '18:00';
        const configuredInterval = Number.parseInt(cfg.intervalo, 10);
        const intervalo = Number.isInteger(configuredInterval) && configuredInterval >= 5 && configuredInterval <= 480 ? configuredInterval : 60;
        const duration = Number(product.duracion_minutos) || intervalo;
        const diasLaborables = normalizeDias(cfg.dias);
        const diaSemana = new Date(`${fecha}T12:00:00.000Z`).getUTCDay();
        if (!diasLaborables.includes(diaSemana)) {
            return res.json({ success: true, slots: [], noLaborable: true, timezone: timeZone, localToday: localClock.date, durationMinutes: duration });
        }

        const toMinutes = value => {
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
            const [h, m] = value.split(':').map(Number);
            return h * 60 + m;
        };
        const startMins = toMinutes(apertura);
        const endMins = toMinutes(cierre);
        if (startMins === null || endMins === null || startMins >= endMins || duration < 5 || duration > 1440) {
            return res.status(409).json({ success: false, error: 'El horario o la duración del servicio no son válidos.' });
        }

        const { data: bookings, error: bookingsError } = await supabase.from('bookings')
            .select('hora, duracion_minutos').eq('tienda', tienda).eq('fecha', fecha);
        if (bookingsError) throw bookingsError;

        const occupied = (bookings || []).map(booking => {
            const start = toMinutes(booking.hora);
            if (start === null) return null;
            return { start, end: start + (Number(booking.duracion_minutos) || intervalo) };
        }).filter(Boolean);

        const slots = [];
        for (let minute = startMins; minute + duration <= endMins; minute += intervalo) {
            const h = Math.floor(minute / 60);
            const min = minute % 60;
            const hora = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
            const ocupado = occupied.some(item => minute < item.end && minute + duration > item.start);
            const pasado = fecha < localClock.date || (fecha === localClock.date && minute <= localClock.minutes);
            slots.push({ hora, ocupado, pasado, disponible: !ocupado && !pasado, duracion_minutos: duration });
        }

        res.json({ success: true, slots, noLaborable: false, timezone: timeZone, localToday: localClock.date, durationMinutes: duration });
    } catch (error) {
        console.error('[reservas/disponibles] Error consultando disponibilidad:', error?.code || 'AVAILABILITY_FAILED');
        res.status(500).json({ success: false, error: 'No se pudo consultar la disponibilidad' });
    }
});

app.post('/api/reservas', checkReservationRateLimit, async (req, res) => {
    try {
        const tienda = String(req.body?.tienda || '').trim();
        const productoIdText = String(req.body?.producto_id ?? '').trim();
        const productoId = Number(productoIdText);
        const clienteNombre = String(req.body?.cliente_nombre || '').trim();
        const clienteTelefono = String(req.body?.cliente_telefono || '').trim();
        const fecha = String(req.body?.fecha || '').trim();
        const hora = String(req.body?.hora || '').trim();

        if (!tienda || !productoIdText || !clienteNombre || !clienteTelefono || !fecha || !hora) {
            return res.status(400).json({ success: false, error: 'Faltan datos' });
        }
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) || !Number.isSafeInteger(productoId) || productoId <= 0) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda o servicio inválido' });
        }
        if (clienteNombre.length > 60 || /[\u0000-\u001F\u007F]/.test(clienteNombre) ||
            clienteTelefono.length > 20 || !/^[+0-9().\s-]{7,20}$/.test(clienteTelefono) ||
            clienteTelefono.replace(/\D/g, '').length < 7 || clienteTelefono.replace(/\D/g, '').length > 15) {
            return res.status(400).json({ success: false, error: 'Datos del cliente inválidos' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) {
            return res.status(400).json({ success: false, error: 'Fecha u hora inválida' });
        }
        const dateCheck = new Date(`${fecha}T12:00:00Z`);
        if (Number.isNaN(dateCheck.getTime()) || dateCheck.toISOString().slice(0, 10) !== fecha) {
            return res.status(400).json({ success: false, error: 'Fecha inválida' });
        }

        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id, configuracion, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });
        if (!isStorePubliclyAvailable(store)) {
            return res.status(403).json({ success: false, error: 'La tienda no está disponible' });
        }
        const cfg = store.configuracion || {};
        if (cfg.tipo !== 'reserva') {
            return res.status(400).json({ success: false, error: 'Esta tienda no acepta reservas' });
        }

        const { data: product, error: productError } = await supabase.from('products')
            .select('id, tienda, nombre, disponible, duracion_minutos')
            .eq('id', productoId).eq('tienda', tienda).maybeSingle();
        if (productError) throw productError;
        if (!product) return res.status(404).json({ success: false, error: 'Servicio no encontrado en esta tienda' });
        if (product.disponible !== true) {
            return res.status(400).json({ success: false, error: 'Este servicio no está disponible' });
        }

        const notificationMode = ['admin', 'whatsapp', 'ambos'].includes(cfg.notificaciones_modo)
            ? cfg.notificaciones_modo : 'admin';
        const usesWhatsApp = notificationMode === 'whatsapp' || notificationMode === 'ambos';
        const rawWhatsApp = cfg.datos_bancarios?.whatsapp_confirmacion || cfg.contacto?.telefono || '';
        const whatsappDigits = String(rawWhatsApp).replace(/\D/g, '');
        const whatsappValid = whatsappDigits.length >= 7 && whatsappDigits.length <= 15;
        if (usesWhatsApp && !whatsappValid) {
            return res.status(409).json({
                success: false,
                code: 'WHATSAPP_NOT_CONFIGURED',
                error: 'El negocio debe configurar un número de WhatsApp válido en su panel antes de recibir reservas por este canal.'
            });
        }

        const { data: reservationResult, error: reservationError } = await supabase.rpc('create_store_booking', {
            p_tienda: tienda,
            p_producto_id: productoId,
            p_cliente_nombre: clienteNombre,
            p_cliente_telefono: clienteTelefono,
            p_fecha: fecha,
            p_hora: hora
        });
        if (reservationError) throw reservationError;
        const bookingData = Array.isArray(reservationResult) ? reservationResult[0] : reservationResult;
        if (!bookingData?.success) {
            const messages = {
                SLOT_OCCUPIED: 'Ese horario se cruza con otra reserva. Selecciona otro turno.',
                PAST_TIME: 'No puedes reservar un horario pasado según la hora del negocio.',
                NON_WORKING_DAY: 'El negocio no trabaja ese día.',
                OUTSIDE_BUSINESS_HOURS: 'El servicio no cabe dentro del horario de atención.',
                INVALID_LOCAL_TIME: 'Ese horario no existe por el cambio de hora de la zona horaria.',
                STORE_UNAVAILABLE: 'La tienda no está disponible para reservas.',
                SERVICE_UNAVAILABLE: 'Este servicio ya no está disponible.',
                INVALID_SERVICE_DURATION: 'La duración del servicio no es válida.',
                INVALID_TIMEZONE: 'La zona horaria del negocio no es válida.',
                INVALID_SCHEDULE: 'El horario del negocio no está configurado correctamente.'
            };
            const status = bookingData?.code === 'SLOT_OCCUPIED' ? 409
                : bookingData?.code === 'STORE_UNAVAILABLE' ? 403
                    : bookingData?.code === 'SERVICE_UNAVAILABLE' ? 404 : 400;
            return res.status(status).json({
                success: false,
                code: bookingData?.code || 'BOOKING_REJECTED',
                error: messages[bookingData?.code] || 'No se pudo validar ese horario. Actualiza la disponibilidad e inténtalo nuevamente.'
            });
        }

        const bookingId = bookingData.booking_id;
        const [hourNumber, minuteNumber] = hora.split(':').map(Number);
        const hora12 = `${hourNumber % 12 || 12}:${String(minuteNumber).padStart(2, '0')} ${hourNumber < 12 ? 'AM' : 'PM'}`;

        let pushDelivery = { status: 'skipped', targetCount: 0, successCount: 0, failedCount: 0, errorCode: 'NOTIFICATION_MODE_EXCLUDES_PUSH' };
        if (notificationMode === 'admin' || notificationMode === 'ambos') {
            try {
                const { sendPushToAll } = await import('./src/utils/pushNotifications.js');
                pushDelivery = await sendPushToAll({
                    title: 'Nueva reserva recibida',
                    body: `${clienteNombre} · ${fecha} ${hora12}`,
                    url: `${APP_URL}/admin-cliente?tienda=${encodeURIComponent(tienda)}`,
                    tienda
                });
            } catch (pushError) {
                pushDelivery = { status: 'failed', targetCount: 0, successCount: 0, failedCount: 0, errorCode: pushError?.code || 'PUSH_DELIVERY_FAILED' };
            }
            console.info('[RESERVATION_PUSH] Resultado de aviso', {
                storeId: tienda, bookingId, status: pushDelivery.status,
                targets: pushDelivery.targetCount, delivered: pushDelivery.successCount,
                failed: pushDelivery.failedCount, errorCode: pushDelivery.errorCode || null
            });
        }

        return res.json({
            success: true,
            bookingId,
            notificationMode,
            pushDelivery,
            whatsapp_destino: usesWhatsApp ? whatsappDigits : null
        });
    } catch (error) {
        console.error('Error creando reserva:', error?.code || 'BOOKING_CREATE_FAILED');
        res.status(500).json({ success: false, error: 'No se pudo crear la reserva' });
    }
});

app.get('/api/reservas', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { tienda } = req.query;
        if (!tienda) return res.status(400).json({ success: false, error: 'Falta tienda' });
        const { data: store, error: storeError } = await getAccessibleStore(req, tienda, 'id, configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No autorizado' });
        if (store.configuracion?.tipo !== 'reserva') return res.status(409).json({ success: false, error: 'Esta tienda no está en modo reservas' });

        const { data, error } = await supabase.from('bookings').select('*')
            .eq('tienda', tienda).order('fecha', { ascending: false });
        if (error) throw error;
        if (data?.length) {
            const productIds = [...new Set(data.map(b => b.producto_id).filter(id => id !== null && id !== undefined && Number.isSafeInteger(Number(id)) && Number(id) > 0))];
            let prods = [];
            if (productIds.length) {
                const { data: products, error: productError } = await supabase.from('products')
                    .select('id, nombre, precio, imagen, imagenes_servicio, whatsapp_proveedor, contacto_nombre, duracion_minutos')
                    .eq('tienda', tienda)
                    .in('id', productIds);
                if (productError) throw productError;
                prods = products || [];
            }
            const prodMap = {};
            prods.forEach(product => { prodMap[product.id] = product; });
            data.forEach(booking => {
                const currentProduct = prodMap[booking.producto_id] || null;
                booking.producto = currentProduct
                    ? { ...currentProduct, nombre: booking.servicio_nombre || currentProduct.nombre, duracion_minutos: booking.duracion_minutos ?? currentProduct.duracion_minutos }
                    : (booking.servicio_nombre ? { nombre: booking.servicio_nombre, duracion_minutos: booking.duracion_minutos } : null);
            });
        }
        res.json(data || []);
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudieron cargar las reservas' });
    }
});

app.put('/api/reservas/:id/confirmar', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { data: booking, error: bookingError } = await supabase.from('bookings')
            .select('id, tienda').eq('id', req.params.id).maybeSingle();
        if (bookingError) throw bookingError;
        if (!booking) return res.status(404).json({ success: false, error: 'Reserva no encontrada' });
        const { data: store, error: storeError } = await getAccessibleStore(req, booking.tienda, 'id, configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No autorizado' });
        if (store.configuracion?.tipo !== 'reserva') return res.status(409).json({ success: false, error: 'Esta tienda no está en modo reservas' });
        const { error } = await supabase.from('bookings').update({ estado: 'confirmado' })
            .eq('id', booking.id).eq('tienda', booking.tienda);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudo confirmar la reserva' });
    }
});

app.delete('/api/reservas/:id', requireOwnerOrAdmin, async (req, res) => {
    try {
        const { data: booking, error: bookingError } = await supabase.from('bookings')
            .select('id, tienda').eq('id', req.params.id).maybeSingle();
        if (bookingError) throw bookingError;
        if (!booking) return res.status(404).json({ success: false, error: 'Reserva no encontrada' });
        const { data: store, error: storeError } = await getAccessibleStore(req, booking.tienda, 'id, configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No autorizado' });
        if (store.configuracion?.tipo !== 'reserva') return res.status(409).json({ success: false, error: 'Esta tienda no está en modo reservas' });
        const { error } = await supabase.from('bookings').delete()
            .eq('id', booking.id).eq('tienda', booking.tienda);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, error: 'No se pudo eliminar la reserva' });
    }
});

// ============ CREAR TIENDA CLIENTE (CON PAGO + DEVICE ID) ============
// FIX: codigo_pago y device_id se guardan DENTRO del JSON 'configuracion' (no como columnas)
// porque la base de datos podría no tener esas columnas. 'configuracion' es JSON y seguro existe.
app.post('/api/crear-tienda-cliente', requireSupabaseAuth, async (req, res) => {
    try {
        await recordSentinelaStage({ stage: 'store_creation_request_received', state: 'processing', department: 'stores' });
        const { nombre_dueno, nombre_negocio, tipo, telefono, plan, fecha_vencimiento, direccion, hora_apertura, hora_cierre, tasa_usd, metodos_pago, garantia, transporte, dias_laborables, notificaciones_modo, codigo_pago, complemento_ids, seleccion_comercial, device_id } = req.body;
        const user_id = req.user.id;
        const email = req.user.email || '';
        const identityProviders = new Set([
            req.user.app_metadata?.provider,
            ...(Array.isArray(req.user.identities) ? req.user.identities.map(identity => identity?.provider) : [])
        ].filter(Boolean));
        if (!identityProviders.has('google')) {
            return res.status(403).json({ success: false, error: 'Para crear una tienda debes iniciar sesión con una cuenta de Google.' });
        }
        if (!nombre_negocio) return res.status(400).json({ success: false, error: 'Faltan datos' });
        if (!['tienda', 'reserva'].includes(tipo) || typeof plan !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(plan)) {
            return res.status(400).json({ success: false, error: 'La modalidad o el plan seleccionado no son válidos.' });
        }

        const codigoPago = typeof codigo_pago === 'string' ? codigo_pago.trim() : '';
        let selectedPlan = null;
        if (!codigoPago) {
            const { data, error: selectedPlanError } = await supabase.from('plans')
                .select('id,precio,max_productos,duracion_dias,condiciones_comerciales,activo,estado_publicacion,requiere_pago')
                .eq('id', plan)
                .maybeSingle();
            if (selectedPlanError) throw selectedPlanError;
            selectedPlan = data;
            if (!selectedPlan || selectedPlan.activo !== true || selectedPlan.estado_publicacion !== 'publicado' ||
                !['prueba', 'basico'].includes(selectedPlan.id)) {
                return res.status(400).json({ success: false, error: 'La modalidad seleccionada ya no está disponible para nuevas tiendas.' });
            }
        }
        const complementoIds = complemento_ids === undefined ? [] : complemento_ids;
        if (!Array.isArray(complementoIds) || complementoIds.length > 50 ||
            complementoIds.some(id => typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id)) ||
            new Set(complementoIds).size !== complementoIds.length) {
            return res.status(400).json({ success: false, error: 'La selección de complementos no es válida.' });
        }

        let maxProd = selectedPlan ? 5 : 0; // Los planes oficiales Gratis y Pago parten de 5 imágenes/productos.
        if (selectedPlan && (!Number.isSafeInteger(maxProd) || maxProd < 1 || maxProd > 1000000)) {
            return res.status(400).json({ success: false, error: 'El límite de productos del plan no es válido.' });
        }

        let checkout = null;
        let checkoutModular = null;
        let esPago = Boolean(codigoPago);
        const usaConfiguracionModular = seleccion_comercial !== undefined;
        if (!esPago && selectedPlan?.id === 'basico' && !usaConfiguracionModular) {
            return res.status(400).json({ success: false, error: 'La contratación Pago requiere el configurador comercial vigente y un precio base configurado.' });
        }
        if (!esPago && usaConfiguracionModular && complementoIds.length) {
            return res.status(400).json({ success: false, error: 'Las nuevas contrataciones deben utilizar únicamente capacidades y servicios del configurador modular.' });
        }
        if (!esPago && usaConfiguracionModular) {
            checkoutModular = calculateModularPlanCheckout(selectedPlan, tipo, seleccion_comercial, 1);
            if (checkoutModular.error) return res.status(400).json({ success: false, error: checkoutModular.error });
        }
        if (!esPago) {
            const checkoutLegacy = usaConfiguracionModular ? null : calculatePlanCheckout(selectedPlan, tipo, complementoIds, 1);
            if (checkoutLegacy?.error) return res.status(400).json({ success: false, error: checkoutLegacy.error });
            checkout = usaConfiguracionModular ? {
                ...checkoutModular,
                complementos_mensuales: 0,
                modulos: [...checkoutModular.servicios]
            } : checkoutLegacy;
            if (!Number.isFinite(checkout.total_mensual) || checkout.total_mensual < 0 || checkout.total_mensual > 100000000 ||
                !Number.isFinite(checkout.total) || checkout.total < 0 || checkout.total > Number.MAX_SAFE_INTEGER) {
                return res.status(400).json({ success: false, error: 'El importe combinado de la configuración no es válido.' });
            }
            esPago = checkout.total > 0;
        }

        let modalidadFinal = tipo;
        let suscripcionSnapshot;

        if (esPago) {
            if (!/^PAY-[A-F0-9]{16}$/i.test(codigoPago)) {
                return res.status(400).json({ success: false, error: 'Genera primero el ticket de pago de esta configuración.' });
            }
            const { data: payment, error: paymentError } = await supabase.from('pagos_planes')
                .select('id,codigo,plan,meses,total,estado,store_id,owner_id,configuracion_snapshot')
                .eq('codigo', codigoPago)
                .maybeSingle();
            if (paymentError) throw paymentError;
            // Los tickets nuevos siempre tienen owner_id. Se conserva el flujo
            // histórico solo para tickets anteriores a esa columna (owner_id NULL).
            if (!payment || (payment.owner_id && payment.owner_id !== user_id)) {
                return res.status(403).json({ success: false, error: 'Este ticket pertenece a otra cuenta.' });
            }

            if (payment.store_id) {
                const { data: linkedStore, error: linkedStoreError } = await supabase.from('stores')
                    .select('*')
                    .eq('id', payment.store_id)
                    .eq('owner_id', user_id)
                    .maybeSingle();
                if (linkedStoreError) throw linkedStoreError;
                if (linkedStore && linkedStore.configuracion?._codigo_pago === codigoPago) {
                    return res.json({ success: true, slug: linkedStore.id, store: linkedStore, recuperada: true });
                }
                return res.status(409).json({ success: false, error: 'Este ticket ya fue utilizado o vinculado a otra tienda.' });
            }

            const ticketSnapshot = payment.configuracion_snapshot;
            const ticketEsModular = ticketSnapshot?.sistema_comercial === 'modular';
            const ticketValidation = validatePaymentSnapshotForStore(
                payment, plan, tipo,
                ticketEsModular ? [] : complementoIds,
                maxProd,
                ticketEsModular ? seleccion_comercial : undefined
            );
            if (ticketValidation.error) {
                return res.status(400).json({ success: false, error: ticketValidation.error });
            }
            await recordSentinelaStage({ stage: 'payment_ticket_verified_for_store', state: 'completed', department: 'plans', table: 'pagos_planes', operation: 'select' });

            maxProd = ticketValidation.max_productos;
            modalidadFinal = ticketValidation.modalidad;
            suscripcionSnapshot = ticketValidation.snapshot;
        } else {
            const limiteProductosContratado = getContractedProductLimit(maxProd, checkout.capacidades || []);
            if (!limiteProductosContratado) return res.status(400).json({ success: false, error: 'La capacidad de productos seleccionada no tiene un límite válido.' });
            maxProd = limiteProductosContratado;
            suscripcionSnapshot = {
                version: 2,
                origen: 'registro_gratuito',
                sistema_comercial: usaConfiguracionModular ? 'modular' : 'legacy',
                plan_id: selectedPlan.id,
                max_productos_base: Number(selectedPlan.max_productos),
                max_productos: maxProd,
                modelo_imagenes: 'trial_5_only',
                imagenes_incluidas: 5,
                paquetes_imagenes: [],
                modalidad: tipo,
                complemento_ids: usaConfiguracionModular ? [] : [...complementoIds],
                modulos: checkout.modulos,
                precio_base_mensual: checkout.precio_base_mensual,
                complementos_mensuales: checkout.complementos_mensuales,
                capacidades_mensuales: checkout.capacidades_mensuales || 0,
                servicios_mensuales: checkout.servicios_mensuales || 0,
                capacidades: checkout.capacidades || [],
                servicios: checkout.servicios || [],
                total_mensual: checkout.total_mensual,
                duracion_dias: Number(selectedPlan.duracion_dias || 30),
                moneda: 'CUP',
                total: 0,
                creado_at: new Date().toISOString()
            };
        }

        const esSuperadmin = SUPERADMIN_EMAILS.includes((email || '').toLowerCase());

        // FIX: Una tienda por cuenta (verificar si el usuario ya tiene tienda)
        if (!esSuperadmin) {
            const { data: exist, error: existingStoreError } = await supabase.from('stores')
                .select('id,configuracion')
                .eq('owner_id', user_id)
                .maybeSingle();
            if (existingStoreError) throw existingStoreError;
            if (exist) {
                // Una petición paralela puede haber terminado el mismo ticket
                // después de nuestra primera lectura del pago.
                if (esPago && exist.configuracion?._codigo_pago === codigoPago) {
                    return res.json({ success: true, slug: exist.id, store: exist, recuperada: true });
                }
                return res.status(400).json({
                    success: false,
                    error: 'Ya tienes una tienda registrada con esta cuenta. Solo se permite una tienda por usuario.',
                    codigo: 'TIENDA_EXISTENTE'
                });
            }
        }

        // FIX: Una tienda por dispositivo — buscar device_id dentro del JSON configuracion
        // (no como columna separada porque podría no existir)
        if (device_id && !esSuperadmin) {
            const { data: allStores } = await supabase.from('stores').select('id, nombre, configuracion');
            const deviceExist = (allStores || []).find(s => s.configuracion && s.configuracion._device_id === device_id);
            if (deviceExist) return res.status(400).json({ success: false, error: 'Este dispositivo ya tiene una tienda registrada. Solo se permite una tienda por dispositivo.', codigo: 'DISPOSITIVO_BLOQUEADO' });
        }

        let slug = nombre_negocio.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
        const { data: dup } = await supabase.from('stores').select('id').eq('id', slug).maybeSingle();
        if (dup) return res.status(400).json({ success: false, error: 'Nombre en uso', codigo: 'NOMBRE_DUPLICADO' });

        const tasa = (parseFloat(tasa_usd) > 0) ? parseFloat(tasa_usd) : 25;
        const diasFinales = dias_laborables !== undefined ? normalizeDias(dias_laborables) : [1,2,3,4,5,6];
        const modoNotif = ['admin', 'whatsapp', 'ambos'].includes(notificaciones_modo) ? notificaciones_modo : 'admin';

        // Todas las tiendas nuevas esperan liberación del Admin Central.
        // El estado de pago depende del total calculado en el servidor.
        const configuracionCompleta = {
            tipo: modalidadFinal,
            _plan_modulos: suscripcionSnapshot.modulos || [],
            _plan_complemento_ids: suscripcionSnapshot.complemento_ids || [],
            _plan_capacidades: suscripcionSnapshot.capacidades || [],
            _plan_servicios: suscripcionSnapshot.servicios || [],
            whatsapp_por_producto: false,
            notificaciones_modo: modoNotif,
            contacto: { telefono, email, ubicacion: direccion || 'Cuba' },
            horario: { apertura: hora_apertura || '09:00', cierre: hora_cierre || '18:00', dias: diasFinales, intervalo: 60 },
            envio: { disponible: transporte === true, costo: 0, tiempo_estimado: '24-48h' },
            garantia: { disponible: garantia === true, duracion: '12 meses', descripcion: 'Garantía del vendedor' },
            metodos_pago: Array.isArray(metodos_pago) && metodos_pago.length ? metodos_pago : ['Efectivo'],
            datos_bancarios: { numero_tarjeta: '', whatsapp_confirmacion: telefono },
            tasas: { CUP: 1, USD: 1 / tasa, EUR: 1 / (tasa * 1.1) },
            _codigo_pago: codigoPago || null,
            _device_id: device_id || null,
            _pausa_mensaje: 'Tienda en revisión. El administrador debe liberarla para que sea visible públicamente.'
        };

        // Todos los planes esperan liberación del Admin Central antes de publicarse.
        const insertData = {
            id: slug,
            nombre: nombre_negocio,
            descripcion: 'Bienvenido a ' + nombre_negocio,
            icono: '🛒',
            categorias: ['otros'],
            configuracion: configuracionCompleta,
            owner_id: user_id,
            plan,
            fecha_vencimiento: null,
            estado_pago: esPago ? 'pendiente' : 'activo',
            max_productos: maxProd,
            suscripcion_snapshot: suscripcionSnapshot,
            activa: false, // Todos los registros esperan liberación explícita del Admin Central.
            pausada: false,
            es_superadmin: esSuperadmin,
            created_at: new Date(),
            updated_at: new Date()
        };

        let store;

        if (esPago) {
            // Atomic DB operation: create store + link payment ticket. The RPC
            // accepts only allowlisted store fields and receives the verified owner.
            const rpcStoreData = { ...insertData };
            delete rpcStoreData.owner_id;
            delete rpcStoreData.created_at;
            delete rpcStoreData.updated_at;

            await recordSentinelaStage({ stage: 'store_atomic_creation_started', state: 'processing', department: 'stores', table: 'stores', operation: 'rpc' });
            const { data: creationResult, error: creationError } = await supabase.rpc(
                'create_store_from_payment_ticket',
                {
                    p_owner_id: user_id,
                    p_payment_code: codigoPago,
                    p_store_data: rpcStoreData
                }
            );

            if (creationError) throw creationError;
            if (!creationResult?.store ||
                creationResult.store.owner_id !== user_id ||
                creationResult.store.configuracion?._codigo_pago !== codigoPago ||
                !/^[a-z0-9-]{1,100}$/.test(creationResult.store.id || '') ||
                typeof creationResult.created !== 'boolean' ||
                (creationResult.created && creationResult.store.id !== slug)) {
                throw new Error('ATOMIC_STORE_CREATION_INVALID_RESULT');
            }
            store = creationResult.store;
            slug = store.id;

            // A concurrent request may have completed this exact ticket first.
            // Return its store without repeating registration events or notifications.
            if (!creationResult.created) {
                await recordSentinelaStage({ stage: 'store_creation_recovered', state: 'completed', department: 'stores', storeId: slug, storeVerified: true, table: 'stores', operation: 'select', terminal: true });
                return res.json({ success: true, slug, store, recuperada: true });
            }
        } else {
            // Free registrations do not have a payment ticket to link.
            let { data: createdStores, error: createError } = await supabase.from('stores').insert({
                ...insertData,
                pausada_por: null,
                pausada_mensaje: null
            }).select();

            if (createError && (
                createError.message.includes('pausada_por') ||
                createError.message.includes('pausada_mensaje') ||
                createError.message.includes('column')
            )) {
                const retry = await supabase.from('stores').insert(insertData).select();
                createdStores = retry.data;
                createError = retry.error;
            }

            if (createError) throw createError;
            store = createdStores?.[0];
            if (!store) throw new Error('FREE_STORE_CREATION_EMPTY_RESULT');
        }

        await recordSentinelaStage({ stage: 'store_created_pending_admin_review', state: 'completed', department: 'stores', storeId: slug, storeVerified: true, table: 'stores', operation: esPago ? 'rpc' : 'insert', terminal: true });
        try {
            await logStoreFlowEvent({ event: 'store_registration_pending', storeId: slug, storeName: nombre_negocio, sessionId: req.body?._sentinelaSessionId, actorUserId: user_id, actorRole: 'store_owner' });
        } catch (eventError) {
            console.error('[Sentinela] No se pudo registrar el evento de creación:', eventError?.message || 'EVENT_LOG_FAILED');
        }
        // El evento de creación ya quedó persistido en Sentinela. El push se
        // intenta de forma controlada y su resultado queda trazado sin revertir
        // una tienda creada correctamente si no hay dispositivos suscritos.
        try {
            const { sendPushToAll } = await import('./src/utils/pushNotifications.js');
            const delivery = await sendPushToAll({
                title: 'Nueva tienda pendiente de aprobación',
                body: nombre_negocio,
                url: `${APP_URL}/admin`,
                tienda: null
            });
            const deliveryState = delivery.status === 'sent' || delivery.status === 'partial'
                ? 'completed'
                : delivery.status === 'skipped' ? 'rejected' : 'failed';
            await recordSentinelaStage({
                stage: 'central_push_delivery',
                state: deliveryState,
                department: 'communications',
                storeId: slug,
                storeVerified: true,
                table: 'push_subscriptions',
                operation: 'select',
                errorCode: delivery.errorCode || undefined,
                terminal: true
            });
            console.info('[PUSH] Aviso de nueva tienda al Admin Central', {
                storeId: slug,
                status: delivery.status,
                targets: delivery.targetCount,
                delivered: delivery.successCount,
                failed: delivery.failedCount,
                errorCode: delivery.errorCode || null
            });
        } catch (pushError) {
            console.error('[PUSH] No se pudo procesar el aviso de nueva tienda:', pushError?.code || 'STORE_PUSH_FAILED');
            await recordSentinelaStage({
                stage: 'central_push_delivery',
                state: 'failed',
                department: 'communications',
                storeId: slug,
                storeVerified: true,
                errorCode: 'STORE_PUSH_FAILED',
                terminal: true
            });
        }

        res.json({ success: true, slug, store });
    } catch (error) {
        await recordSentinelaStage({ stage: 'store_creation_failed', state: 'failed', department: 'stores', errorCode: /^[A-Z0-9_]{1,48}$/.test(String(error?.code || '')) ? error.code : 'STORE_CREATION_FAILED', terminal: true });
        // La restricción UNIQUE de stores.owner_id es la autoridad final ante
        // solicitudes simultáneas; la comprobación previa solo mejora el mensaje.
        if (error?.code === '23505' && /owner_id|idx_stores_owner_unique/i.test(error.message || '')) {
            return res.status(409).json({
                success: false,
                error: 'Esta cuenta ya tiene una tienda vinculada. Recupera su administración desde el perfil.',
                codigo: 'TIENDA_EXISTENTE'
            });
        }
        console.error('[CrearTienda] No se pudo crear la tienda:', error?.code || 'STORE_CREATE_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo crear la tienda. Intenta nuevamente.' });
    }
});

// ============ SUPER-ADMIN ============
app.get('/api/superadmin/usuarios', async (req, res) => {
    try {
        const { data: userList } = await supabase.auth.admin.listUsers();
        const usuarios = await Promise.all((userList?.users || []).map(async (u) => {
            // FIX: Seleccionar solo columnas seguras + configuracion (que contiene _pausada_por, _pausa_mensaje)
            const { data: tienda } = await supabase.from('stores').select('id, nombre, plan, fecha_vencimiento, pausada, activa, estado_pago, configuracion').eq('owner_id', u.id).maybeSingle();
            return { id: u.id, email: u.email, nombre: u.user_metadata?.full_name || 'Sin nombre', created_at: u.created_at, es_superadmin: SUPERADMIN_EMAILS.includes((u.email || '').toLowerCase()), tienda: tienda || null };
        }));
        res.json(usuarios);
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.delete('/api/superadmin/usuarios/:id', async (req, res) => {
    try {
        const { data: userData } = await supabase.auth.admin.getUserById(req.params.id);
        if (SUPERADMIN_EMAILS.includes((userData.user.email || '').toLowerCase())) return res.status(403).json({ error: 'No puedes eliminar un superadmin' });
        const { data: tienda } = await supabase.from('stores').select('id').eq('owner_id', req.params.id).maybeSingle();
        if (tienda) {
            await borrarTodoDeTienda(tienda.id);
        }
        await supabase.auth.admin.deleteUser(req.params.id);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.get('/api/superadmin/tiendas', async (req, res) => {
    try {
        const { data } = await supabase.from('stores').select('*').order('created_at', { ascending: false });
        const tiendas = await Promise.all((data || []).map(async (t) => {
            const { count } = await supabase.from('products').select('*', { count: 'exact', head: true }).eq('tienda', t.id);
            let ownerEmail = null;
            if (t.owner_id) { try { const { data: u } = await supabase.auth.admin.getUserById(t.owner_id); if (u?.user) ownerEmail = u.user.email; } catch (e) {} }
            const esMia = t.es_superadmin === true || (!!ownerEmail && SUPERADMIN_EMAILS.includes(ownerEmail.toLowerCase()));
            const permanente = isPermanentExpiry(t.fecha_vencimiento);
            const diasRestantes = getSubscriptionDaysRemaining(t.fecha_vencimiento);
            return { ...t, productos_count: count || 0, owner_email: ownerEmail, es_mia: !!esMia, suscripcion_permanente: permanente, dias_restantes: diasRestantes };
        }));
        res.json(tiendas);
    } catch (error) { res.status(500).json({ error: error.message }); }
});

// Recupera una tienda individual para el editor del Admin Central.
// La autorización se valida antes de consultar y la sesión central puede
// acceder a tiendas administradas; los propietarios solo a su propia tienda.
app.get('/api/admin/tiendas/:id', requireOwnerOrAdmin, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        const storeId = String(req.params.id || '').trim();
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido.' });
        }
        const { data: store, error } = await getAccessibleStore(req, storeId, '*');
        if (error) throw error;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada o sin permisos de acceso.' });

        let ownerEmail = null;
        if (store.owner_id) {
            const { data: owner, error: ownerError } = await supabase.auth.admin.getUserById(store.owner_id);
            if (ownerError) throw ownerError;
            ownerEmail = owner?.user?.email || null;
        }
        return res.json({ ...store, owner_email: ownerEmail });
    } catch (error) {
        console.error('[Admin tiendas] Error recuperando tienda:', error?.code || 'STORE_READ_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo cargar la configuración de la tienda.' });
    }
});


app.put('/api/admin/tiendas/:id', requireOwnerOrAdmin, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        if (req.isAdminSession !== true) {
            return res.status(403).json({ success: false, error: 'Solo el Administrador Central puede editar la configuración integral.' });
        }
        const storeId = String(req.params.id || '').trim();
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido.' });
        }
        if (typeof body.nombre !== 'string' || !body.nombre.trim() || body.nombre.trim().length > 120) {
            return res.status(400).json({ success: false, error: 'El nombre de la tienda es obligatorio y debe tener como máximo 120 caracteres.' });
        }
        if (body.configuracion !== undefined && (!body.configuracion || typeof body.configuracion !== 'object' || Array.isArray(body.configuracion))) {
            return res.status(400).json({ success: false, error: 'La configuración debe ser un objeto válido.' });
        }
        if (body.categorias !== undefined && (!Array.isArray(body.categorias) || body.categorias.length > 100 || body.categorias.some(item => typeof item !== 'string' || item.length > 80))) {
            return res.status(400).json({ success: false, error: 'La lista de categorías no es válida.' });
        }
        const { data: current, error: readError } = await getAccessibleStore(req, storeId, 'id, nombre, icono, descripcion, categorias, configuracion');
        if (readError) throw readError;
        if (!current) return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });

        const incomingConfig = body.configuracion || {};
        if (incomingConfig.tipo !== undefined && !['tienda', 'reserva'].includes(incomingConfig.tipo)) {
            return res.status(400).json({ success: false, error: 'Modalidad de tienda inválida.' });
        }
        const configuracion = deepMerge(current.configuracion || {}, incomingConfig);
        if (configuracion.horario && configuracion.horario.dias !== undefined) {
            configuracion.horario.dias = normalizeDias(configuracion.horario.dias);
        }
        const updates = {
            nombre: body.nombre.trim(),
            icono: typeof body.icono === 'string' ? body.icono.trim().slice(0, 12) : current.icono,
            descripcion: typeof body.descripcion === 'string' ? body.descripcion.trim().slice(0, 2000) : current.descripcion,
            categorias: Array.isArray(body.categorias) ? body.categorias.map(item => item.trim()).filter(Boolean) : current.categorias,
            configuracion,
            updated_at: new Date()
        };
        const { data: updated, error: updateError } = await supabase.from('stores').update(updates)
            .eq('id', storeId).select('id, nombre, icono, descripcion, categorias, configuracion').maybeSingle();
        if (updateError) throw updateError;
        if (!updated) return res.status(404).json({ success: false, error: 'No se pudo encontrar la tienda para guardar los cambios.' });
        return res.json({ success: true, ...updated });
    } catch (error) {
        console.error('[Admin tiendas] Error guardando configuración:', error?.code || 'STORE_UPDATE_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudieron guardar los cambios de la tienda.' });
    }
});

app.post('/api/superadmin/extender/:id', async (req, res) => {
    try {
        const { data: store, error: readError } = await supabase.from('stores').select('id,fecha_vencimiento').eq('id', req.params.id).maybeSingle();
        if (readError) throw readError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });
        if (isPermanentExpiry(store.fecha_vencimiento)) return res.status(409).json({ success: false, error: 'La suscripción ya es permanente.' });
        const nuevaFecha = calculateSubscriptionExpiry(store.fecha_vencimiento, 1);
        const { error: updateError } = await supabase.from('stores').update({ fecha_vencimiento: nuevaFecha.toISOString(), estado_pago: 'activo' }).eq('id', store.id);
        if (updateError) throw updateError;
        return res.json({ success: true, nuevaFecha: nuevaFecha.toISOString() });
    } catch (error) { res.status(500).json({ success: false, error: 'No se pudo extender la suscripción.' }); }
});

app.post('/api/superadmin/pausar/:id', async (req, res) => {
    try {
        const pausar = req.body.pausar === true;
        const mensajePausa = (req.body.mensaje || 'Tienda pausada por administración').toString().slice(0, 200);

        // FIX: Guardar info de pausa DENTRO de configuracion (JSON)
        const { data: storeData } = await supabase.from('stores').select('configuracion').eq('id', req.params.id).maybeSingle();
        const cfg = storeData?.configuracion || {};
        if (pausar) {
            cfg._pausada_por = 'admin';
            cfg._pausa_mensaje = mensajePausa;
        } else {
            cfg._pausada_por = null;
            cfg._pausa_mensaje = null;
        }

        const updateBase = { pausada: pausar, updated_at: new Date(), configuracion: cfg };

        // Intentar con pausada_por y pausada_mensaje
        let { error } = await supabase.from('stores').update({
            ...updateBase,
            pausada_por: pausar ? 'admin' : null,
            pausada_mensaje: pausar ? mensajePausa : null
        }).eq('id', req.params.id);

        if (error && (error.message.includes('pausada_por') || error.message.includes('pausada_mensaje') || error.message.includes('column'))) {
            const retry = await supabase.from('stores').update(updateBase).eq('id', req.params.id);
            error = retry.error;
        }
        if (error) throw error;

        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
});

app.delete('/api/superadmin/tiendas/:id', async (req, res) => {
    try {
        const { data: store, error: readError } = await supabase.from('stores')
            .select('id,nombre,activa').eq('id', req.params.id).maybeSingle();
        if (readError) throw readError;
        const result = await borrarTodoDeTienda(req.params.id);
        if (store) {
            await logStoreFlowEvent({
                event: store.activa === false ? 'store_rejected' : 'store_deleted',
                storeId: store.id,
                storeName: store.nombre,
                actorRole: 'superadmin'
            });
        }
        return res.json(result);
    } catch (error) {
        const status = error.code === 'INVALID_STORE_ID' ? 400
            : error.code === 'STORE_NOT_FOUND' ? 404 : 500;
        return res.status(status).json({
            success: false,
            error: status === 500 ? 'No se pudo completar la eliminación de la tienda. Revisa el estado y vuelve a intentarlo.' : error.message
        });
    }
});

app.put('/api/superadmin/tiendas/:id/plan', async (req, res) => {
    try {
        const storeId = String(req.params.id || '').trim();
        const planId = typeof req.body?.plan === 'string' ? req.body.plan.trim() : '';
        const duracionMeses = Number(req.body?.duracion_meses);
        if (!storeId || storeId.length > 120 || !planId || planId.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(planId)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda o plan inválido.' });
        }
        if (![0, 1, 3, 6, 12].includes(duracionMeses)) {
            return res.status(400).json({ success: false, error: 'Selecciona 1, 3, 6 o 12 meses, o Permanente.' });
        }

        const { data: store, error: storeReadError } = await supabase.from('stores')
            .select('id, nombre, plan, max_productos, fecha_vencimiento')
            .eq('id', storeId)
            .maybeSingle();
        if (storeReadError) throw storeReadError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });

        const { data: selectedPlan, error: plansError } = await supabase.from('plans')
            .select('id,nombre,max_productos,activo,estado_publicacion')
            .eq('id', planId)
            .maybeSingle();
        if (plansError) throw plansError;
        if (!selectedPlan) return res.status(404).json({ success: false, error: 'El plan seleccionado no existe en el catálogo central.' });
        if (selectedPlan.activo !== true || selectedPlan.estado_publicacion !== 'publicado') {
            return res.status(409).json({ success: false, error: 'Solo se pueden asignar planes activos y publicados.' });
        }

        const maxProductos = Number(selectedPlan.max_productos);
        if (!Number.isSafeInteger(maxProductos) || maxProductos < 1 || maxProductos > 100000) {
            return res.status(400).json({ success: false, error: 'El límite de productos configurado para este plan no es válido.' });
        }

        const nuevaFechaVencimiento = duracionMeses === 0
            ? '9999-12-31'
            : (isPermanentExpiry(store.fecha_vencimiento)
                ? addCalendarMonths(new Date(), duracionMeses)
                : calculateSubscriptionExpiry(store.fecha_vencimiento, duracionMeses)).toISOString().slice(0, 10);
        const { error: updateError } = await supabase.from('stores').update({
            plan: selectedPlan.id,
            max_productos: maxProductos,
            fecha_vencimiento: nuevaFechaVencimiento,
            updated_at: new Date().toISOString()
        }).eq('id', storeId);
        if (updateError) throw updateError;

        return res.json({
            success: true,
            plan: selectedPlan.id,
            planNombre: selectedPlan.nombre || selectedPlan.id,
            max_productos: maxProductos,
            duracion_meses: duracionMeses,
            permanente: duracionMeses === 0,
            fecha_vencimiento: nuevaFechaVencimiento,
            estado_pago_conservado: true
        });
    } catch (error) {
        console.error('[Superadmin] Error cambiando plan:', error.message);
        return res.status(500).json({ success: false, error: 'No se pudo actualizar el plan de la tienda.' });
    }
});

app.post('/api/superadmin/tiendas/:id/tiempo', async (req, res) => {
    try {
        const mesesNumero = Number(req.body?.meses || 0);
        const diasNumero = Number(req.body?.dias || 0);
        const horasNumero = Number(req.body?.horas || 0);
        if (!Number.isSafeInteger(mesesNumero) || !Number.isSafeInteger(diasNumero) || !Number.isSafeInteger(horasNumero) ||
            mesesNumero < 0 || mesesNumero > 1200 || diasNumero < 0 || horasNumero < 0 ||
            (mesesNumero === 0 && diasNumero === 0 && horasNumero === 0)) {
            return res.status(400).json({ success: false, error: 'Indica una cantidad válida de meses, días u horas.' });
        }
        const { data: tienda, error: readError } = await supabase.from('stores').select('id,fecha_vencimiento').eq('id', req.params.id).maybeSingle();
        if (readError) throw readError;
        if (!tienda) return res.status(404).json({ success: false, error: 'Tienda no encontrada.' });
        if (isPermanentExpiry(tienda.fecha_vencimiento)) return res.status(409).json({ success: false, error: 'La suscripción es permanente y no necesita extensión.' });
        const now = new Date();
        const base = mesesNumero > 0
            ? calculateSubscriptionExpiry(tienda.fecha_vencimiento, mesesNumero, now)
            : (() => {
                const value = tienda.fecha_vencimiento;
                if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
                    const expiryDay = Date.parse(`${value}T00:00:00.000Z`);
                    const todayDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
                    return Number.isFinite(expiryDay) && expiryDay >= todayDay ? new Date(expiryDay) : now;
                }
                const expiry = value ? new Date(value) : null;
                return expiry && Number.isFinite(expiry.getTime()) && expiry > now ? expiry : now;
            })();
        base.setUTCDate(base.getUTCDate() + diasNumero);
        base.setUTCHours(base.getUTCHours() + horasNumero);
        const { error: updateError } = await supabase.from('stores').update({ fecha_vencimiento: base.toISOString(), estado_pago: 'activo' }).eq('id', tienda.id);
        if (updateError) throw updateError;
        res.json({ success: true, nuevaFecha: base.toISOString() });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.post('/api/superadmin/tiendas/:id/cancelar', async (req, res) => {
    try {
        await supabase.from('stores').update({ fecha_vencimiento: new Date().toISOString(), estado_pago: 'cancelado' }).eq('id', req.params.id);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.get('/api/public/auth-config', (req, res) => {
    const url = runtimeConfig.supabase.url;
    const anonKey = runtimeConfig.supabase.anonKey;
    if (!url || !anonKey) return res.status(503).json({ success: false, error: 'Falta configurar SUPABASE_URL o SUPABASE_ANON_KEY en Render.' });
    return res.json({ url, anonKey });
});

app.get('/admin-auth-callback', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return sendHtml(res, 'admin-auth-callback.html');
});

app.post('/api/superadmin/crear-tienda', requireAuth, async (req, res) => {
    try {
        const { nombre_negocio, nombre, icono, descripcion, categorias, telefono, email_contacto, ubicacion, apertura, cierre, tasaUSD, tasaEUR, tarjeta, whatsapp, tipo, plan, permanente, duracion_meses, dias_laborables, notificaciones_modo } = req.body || {};
        const finalNombre = typeof (nombre || nombre_negocio) === 'string' ? (nombre || nombre_negocio).trim() : '';
        if (!finalNombre) return res.status(400).json({ success: false, error: 'El nombre del negocio es obligatorio' });
        if (tipo !== undefined && !['tienda', 'reserva'].includes(tipo)) {
            return res.status(400).json({ success: false, error: 'Tipo de negocio no válido' });
        }
        const esPermanente = permanente === true;
        const mesesSuscripcion = Number(duracion_meses);
        if (!esPermanente && (!Number.isSafeInteger(mesesSuscripcion) || mesesSuscripcion < 1 || mesesSuscripcion > 1200)) {
            return res.status(400).json({ success: false, error: 'La duración debe ser de al menos 1 mes y no superar 1200 meses, o seleccionar Permanente.' });
        }
        const fechaVencimiento = esPermanente ? PERMANENT_EXPIRY : addCalendarMonths(new Date(), mesesSuscripcion).toISOString();

        // Las tiendas creadas desde Administración Central pertenecen a la plataforma.
        // No se autentica ni se vincula una cuenta externa durante este flujo.

        let slug = finalNombre.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
        if (!slug) slug = 'tienda-' + Date.now();
        const { data: dup } = await supabase.from('stores').select('id').eq('id', slug).maybeSingle();
        if (dup) slug = slug + '-' + Math.floor(Math.random() * 1000);
        const usd = (parseFloat(tasaUSD) > 0) ? parseFloat(tasaUSD) : 25;
        const eur = (parseFloat(tasaEUR) > 0) ? parseFloat(tasaEUR) : 27;
        let cats = ['otros'];
        if (Array.isArray(categorias) && categorias.length) cats = categorias;
        else if (typeof categorias === 'string' && categorias.trim()) cats = categorias.split(',').map(c => c.trim()).filter(Boolean);
        if (typeof plan !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(plan)) {
            return res.status(400).json({ success: false, error: 'El plan seleccionado no es válido.' });
        }
        const { data: selectedPlan, error: selectedPlanError } = await supabase.from('plans')
            .select('id,max_productos,activo,estado_publicacion')
            .eq('id', plan)
            .maybeSingle();
        if (selectedPlanError) throw selectedPlanError;
        if (!selectedPlan || selectedPlan.activo !== true || selectedPlan.estado_publicacion !== 'publicado') {
            return res.status(400).json({ success: false, error: 'El plan debe estar activo y publicado en el catálogo central.' });
        }
        const maxProd = Number(selectedPlan.max_productos);
        if (!Number.isSafeInteger(maxProd) || maxProd < 1 || maxProd > 1000000) {
            return res.status(400).json({ success: false, error: 'El límite de productos del plan no es válido.' });
        }
        const diasFinales = dias_laborables !== undefined ? normalizeDias(dias_laborables) : [1,2,3,4,5,6];
        const modoNotif = ['admin', 'whatsapp', 'ambos'].includes(notificaciones_modo) ? notificaciones_modo : 'admin';

        const { data: createdStore, error: createError } = await supabase.from('stores').insert({
            id: slug, nombre: finalNombre, descripcion: (descripcion || '').trim() || ('Bienvenido a ' + finalNombre),
            icono: (icono || '🛒').slice(0, 4), categorias: cats,
            configuracion: {
                tipo: tipo || 'tienda',
                whatsapp_por_producto: false,
                notificaciones_modo: modoNotif,
                contacto: { telefono: telefono || '', email: email_contacto || '', ubicacion: ubicacion || '' },
                horario: { apertura: apertura || '09:00', cierre: cierre || '18:00', dias: diasFinales, intervalo: 60 },
                envio: { disponible: true, costo: 0, tiempo_estimado: '24-48h' },
                garantia: { disponible: true, duracion: '12 meses', descripcion: 'Garantía del vendedor' },
                metodos_pago: ['Efectivo', 'Transferencia'],
                datos_bancarios: { numero_tarjeta: tarjeta || '', whatsapp_confirmacion: whatsapp || telefono || '' },
                tasas: { CUP: 1, USD: 1 / usd, EUR: 1 / eur }
            },
            owner_id: null, plan: plan || 'basico', fecha_vencimiento: fechaVencimiento,
            estado_pago: 'activo', max_productos: maxProd, activa: true, pausada: false,
            es_superadmin: true,
            created_at: new Date(), updated_at: new Date()
        }).select('id').single();
        if (createError) throw createError;
        if (!createdStore) throw new Error('Supabase no confirmó la creación de la tienda.');

        // Cada negocio recibe su propia identidad de agente. El motor se adapta
        // al tipo de plataforma; esto no activa WhatsApp Cloud ni runtime externo.
        try {
            const entitlements = await getStorePlanEntitlements(supabase, createdStore.id);
            const agentLabel = tipo === 'reserva' ? 'Asistente de reservas' : 'Asistente de ventas';
            const { error: agentError } = await supabase.from('store_agents').insert({
                store_id: createdStore.id,
                status: 'registered',
                display_name: (finalNombre + ' · ' + agentLabel).slice(0, 80),
                runtime_enabled: false,
                web_chat_enabled: entitlements.features?.whatsapp_agent === true
            });
            if (agentError) console.error('[Superadmin] No se pudo registrar el asistente:', agentError.code || 'AGENT_REGISTER_FAILED');
        } catch (agentError) {
            console.error('[Superadmin] No se pudo preparar el asistente:', agentError.code || 'AGENT_SETUP_FAILED');
        }
        res.json({ success: true, slug: createdStore.id, owner_assigned: false, ownership: 'admin_central' });
    } catch (error) {
        console.error('[Superadmin] Error creando tienda:', error.message);
        res.status(500).json({ success: false, error: 'No se pudo crear la tienda. Revisa los datos e inténtalo nuevamente.' });
    }
});


app.post('/api/superadmin/crear-producto', async (req, res) => {
    const uploadedImages = [];
    try {
        const { tienda, nombre, descripcion, precio, descuento, categoria, imagen, disponible, garantia, transporte, whatsapp_proveedor, contacto_nombre, requiere_carnet } = req.body;
        if (!tienda || !nombre || !precio) return res.status(400).json({ success: false, error: 'Faltan datos' });
        let descFinal = descripcion || '';
        if (garantia || transporte) {
            descFinal += `\n\n--- Detalles ---\n`;
            if (garantia) descFinal += `🛡️ Garantía: ${garantia}\n`;
            if (transporte) descFinal += `🚚 Transporte: ${transporte}\n`;
        }
        const imagenFinal = imagen ? await storeProductImage(imagen, uploadedImages) : 'https://via.placeholder.com/300';
        const { data, error } = await supabase.from('products').insert({
            tienda, nombre, descripcion: descFinal.trim(), precio: parseFloat(precio), descuento: parseInt(descuento) || 0,
            categoria: categoria || 'otros', imagen: imagenFinal,
            disponible: disponible === true || disponible === 'true', tamanio: 'pequeno',
            whatsapp_proveedor: (whatsapp_proveedor || '').trim() || null,
            contacto_nombre: (contacto_nombre || '').trim() || null,
            requiere_carnet: requiere_carnet === true || requiere_carnet === 'true',
            created_at: new Date(), updated_at: new Date()
        }).select();
        if (error) throw error;
        res.json({ success: true, product: data[0] });
    } catch (error) {
        await cleanupUploadedImages(uploadedImages);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.put('/api/superadmin/tiendas/:id/contexto', requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const { tipo, whatsapp_por_producto, notificaciones_modo } = req.body;
        if (!['tienda', 'reserva'].includes(tipo)) {
            return res.status(400).json({ success: false, error: 'Modalidad de tienda inválida' });
        }

        const { data: tienda } = await supabase.from('stores').select('configuracion').eq('id', id).single();
        if (!tienda) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });

        const cfg = tienda.configuracion || {};
        cfg.tipo = tipo === 'reserva' ? 'reserva' : 'tienda';
        cfg.whatsapp_por_producto = whatsapp_por_producto === true;
        if (notificaciones_modo && ['admin', 'whatsapp', 'ambos'].includes(notificaciones_modo)) {
            cfg.notificaciones_modo = notificaciones_modo;
        }

        const { error } = await supabase.from('stores').update({
            configuracion: cfg,
            updated_at: new Date()
        }).eq('id', id);

        if (error) throw error;
        res.json({ success: true, configuracion: cfg });
    } catch (error) {
        console.error('❌ [cambiar contexto]', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============ ADMIN: LIBERAR TIENDA ============
// La liberación y el inicio de la prueba gratuita ocurren en una sola transacción.
app.post('/api/admin/liberar-tienda/:slug', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim();
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido.' });
        }

        await recordSentinelaStage({
            stage: 'store_release_requested',
            state: 'processing',
            department: 'stores',
            storeId: slug,
            table: 'stores',
            operation: 'rpc'
        });

        const { data, error } = await supabase.rpc('release_store_with_trial', {
            p_store_id: slug
        });
        if (error) throw error;
        if (!data?.success) {
            return res.status(409).json({ success: false, error: 'No se pudo confirmar la liberación de la tienda.' });
        }

        await recordSentinelaStage({
            stage: data.trial_started_now ? 'store_trial_started' : 'store_released',
            state: 'completed',
            department: 'stores',
            storeId: slug,
            storeVerified: true,
            table: 'stores',
            operation: 'rpc',
            terminal: true
        });

        if (data.trial_started_now) {
            await logStoreFlowEvent({
                event: 'store_approved',
                storeId: slug,
                storeName: data.store_name || slug,
                actorRole: 'superadmin'
            });
            import('./src/utils/pushNotifications.js').then(m => {
                m.sendPushToAll({
                    title: 'Tienda aprobada',
                    body: 'Tu tienda ya fue aprobada y comenzó tu período gratuito de 30 días.',
                    url: `${APP_URL}/admin-cliente?tienda=${encodeURIComponent(slug)}`,
                    tienda: slug
                }).catch(console.error);
            }).catch(console.error);
        }

        return res.json({
            success: true,
            approved: true,
            trial_started_now: data.trial_started_now === true,
            trial_started_at: data.trial_started_at || null,
            trial_ends_at: data.trial_ends_at || null,
            fecha_vencimiento: data.fecha_vencimiento || null
        });
    } catch (error) {
        const message = String(error?.message || '');
        const status = message.includes('STORE_NOT_FOUND') ? 404
            : message.includes('INVALID_STORE_ID') ? 400
                : message.includes('STORE_PAYMENT_PENDING') ? 409 : 500;
        await recordSentinelaStage({
            stage: 'store_release_failed',
            state: 'failed',
            department: 'stores',
            storeId: req.params.slug,
            errorCode: message.includes('STORE_NOT_FOUND') ? 'STORE_NOT_FOUND'
                : message.includes('INVALID_STORE_ID') ? 'INVALID_STORE_ID'
                    : message.includes('STORE_PAYMENT_PENDING') ? 'STORE_PAYMENT_PENDING' : 'STORE_RELEASE_FAILED',
            terminal: true
        });
        console.error('[Admin] No se pudo liberar la tienda:', error.code || 'STORE_RELEASE_FAILED');
        return res.status(status).json({
            success: false,
            error: status === 500 ? 'No se pudo completar la aprobación de la tienda.'
                : message.includes('STORE_PAYMENT_PENDING') ? 'El pago inicial debe aprobarse antes de liberar la tienda.'
                    : 'No se encontró una tienda válida.'
        });
    }
});

// ============ ADMIN: PAGOS Y DATOS DE PAGO ============
// Lista todos los tickets de pago (para el panel de "Pagos Pendientes" del admin)
app.get('/api/admin/pagos', async (_req, res) => {
    try {
        const fields = 'id,codigo,owner_id,nombre_cliente,telefono,plan,meses,total,estado,store_id,configuracion_snapshot,created_at,aprobado_at,comprobante_estado,comprobante_motivo_rechazo,comprobante_recibido_at,comprobante_validado_at,comprobante_actualizado_at,comprobante_actualizado_por,comprobante_storage_path,comprobante_mime_type,comprobante_size_bytes,comprobante_nombre_archivo';
        const codigo = String(_req.query?.codigo || '').trim().toUpperCase();
        if (codigo && !/^PAY-(?:[A-F0-9]{16}|[A-Z0-9]{8})$/.test(codigo)) {
            return res.status(400).json({ success: false, error: 'El código PAY no tiene un formato válido.' });
        }
        let paymentsQuery = supabase.from('pagos_planes').select(fields);
        if (codigo) {
            // La búsqueda exacta permite consultar también tickets cancelados o ya aprobados.
            paymentsQuery = paymentsQuery.eq('codigo', codigo).limit(1);
        } else {
            // La bandeja operativa solo muestra pagos que todavía requieren acción.
            paymentsQuery = paymentsQuery.eq('estado', 'pendiente')
                .order('created_at', { ascending: false }).limit(200);
        }
        const { data, error } = await paymentsQuery;
        if (error) throw error;
        const paymentIds = (data || []).map(payment => payment.id).filter(Number.isSafeInteger);
        let eventsByPayment = new Map();
        if (paymentIds.length) {
            const { data: events, error: eventsError } = await supabase.from('payment_receipt_review_events')
                .select('id,payment_id,event,reason,actor_role,created_at')
                .in('payment_id', paymentIds).order('created_at', { ascending: true }).order('id', { ascending: true });
            if (eventsError) throw eventsError;
            eventsByPayment = new Map();
            for (const event of events || []) {
                if (!eventsByPayment.has(event.payment_id)) eventsByPayment.set(event.payment_id, []);
                eventsByPayment.get(event.payment_id).push(event);
            }
        }
        res.setHeader('Cache-Control', 'no-store');
        const paymentsWithReceipts = await Promise.all((data || []).map(async payment => {
            let comprobanteUrl = null;
            if (payment.comprobante_storage_path) {
                const { data: signed, error: signedError } = await supabase.storage
                    .from('payment-receipts').createSignedUrl(payment.comprobante_storage_path, 300);
                if (!signedError) comprobanteUrl = signed?.signedUrl || null;
            }
            return {
                ...payment,
                comprobante_url: comprobanteUrl,
                eventos_comprobante: eventsByPayment.get(payment.id) || []
            };
        }));
        return res.json(paymentsWithReceipts);
    } catch (error) {
        console.error('[Admin] No se pudieron consultar los pagos:', error?.code || 'PAYMENTS_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron consultar los pagos.' });
    }
});

// Admin registra manualmente las acciones realizadas sobre el comprobante recibido por WhatsApp.
app.post('/api/admin/pagos/:id/comprobante', async (req, res) => {
    const paymentId = Number(req.params.id);
    const action = String(req.body?.action || '');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const suppliedCode = typeof req.body?.codigo === 'string' ? req.body.codigo.trim().toUpperCase() : '';
    if (!Number.isSafeInteger(paymentId) || paymentId < 1 ||
        !['received', 'reject', 'resubmitted', 'validate'].includes(action) ||
        (action === 'reject' && (reason.length < 8 || reason.length > 500))) {
        return res.status(400).json({ success: false, error: action === 'reject'
            ? 'El motivo del rechazo es obligatorio y debe tener entre 8 y 500 caracteres.'
            : 'La acción o el ticket no son válidos.' });
    }

    try {
        if (action === 'validate') {
            if (!/^PAY-(?:[A-F0-9]{16}|[A-Z0-9]{8})$/.test(suppliedCode)) {
                return res.status(400).json({ success: false, error: 'Debes introducir el código PAY del ticket antes de validar.' });
            }
            const { data: payment, error: paymentError } = await supabase.from('pagos_planes')
                .select('id,codigo')
                .eq('id', paymentId).maybeSingle();
            if (paymentError) throw paymentError;
            if (!payment || String(payment.codigo || '').toUpperCase() !== suppliedCode) {
                return res.status(409).json({ success: false, error: 'El código introducido no coincide con el ticket seleccionado.' });
            }
        }
        const { data, error } = await supabase.rpc('review_plan_payment_receipt', {
            p_payment_id: paymentId,
            p_action: action,
            p_reason: action === 'reject' ? reason : null
        });
        if (error) throw error;
        const stageByAction = {
            received: 'payment_receipt_received',
            reject: 'payment_receipt_rejected',
            resubmitted: 'payment_receipt_resubmitted',
            validate: 'payment_receipt_validated'
        };
        await recordSentinelaStage({
            stage: stageByAction[action], state: action === 'reject' ? 'rejected' : 'completed',
            department: 'plans', paymentId, table: 'pagos_planes', operation: 'rpc', terminal: action === 'validate' || action === 'reject'
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, review: data });
    } catch (error) {
        const message = String(error?.message || '');
        const code = message.includes('PAYMENT_NOT_FOUND') ? 'PAYMENT_NOT_FOUND'
            : message.includes('PAYMENT_NOT_PENDING') ? 'PAYMENT_NOT_PENDING'
                : message.includes('REJECTION_REASON_REQUIRED') ? 'REJECTION_REASON_REQUIRED'
                    : message.includes('RECEIPT_STATE_TRANSITION_INVALID') ? 'RECEIPT_STATE_TRANSITION_INVALID'
                        : 'PAYMENT_RECEIPT_REVIEW_FAILED';
        await recordSentinelaStage({ stage: 'payment_receipt_review_failed', state: 'failed', department: 'plans', paymentId, errorCode: code, terminal: true });
        const status = code === 'PAYMENT_NOT_FOUND' ? 404 : code === 'PAYMENT_NOT_PENDING' || code === 'RECEIPT_STATE_TRANSITION_INVALID' ? 409 : code === 'REJECTION_REASON_REQUIRED' ? 400 : 503;
        return res.status(status).json({ success: false, code, error: status === 503 ? 'No se pudo actualizar la revisión del comprobante.' : 'No se puede realizar esta transición del comprobante.' });
    }
});

// Aprueba el pago y activa la tienda en una única transacción de PostgreSQL.
app.post('/api/admin/aprobar-pago/:id', async (req, res) => {
    const paymentId = Number(req.params.id);
    const slug = String(req.body?.slug || '').trim();
    const suppliedCode = typeof req.body?.codigo === 'string' ? req.body.codigo.trim().toUpperCase() : '';
    if (!Number.isSafeInteger(paymentId) || paymentId < 1 ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
        return res.status(400).json({ success: false, error: 'Pago o tienda inválidos.' });
    }

    try {
        const { data: payment, error: paymentError } = await supabase.from('pagos_planes')
            .select('id,codigo,store_id')
            .eq('id', paymentId).maybeSingle();
        if (paymentError) throw paymentError;
        if (!payment) return res.status(404).json({ success: false, error: 'No se encontró el ticket.' });
        if (payment.store_id) {
            if (!/^PAY-(?:[A-F0-9]{16}|[A-Z0-9]{8})$/.test(suppliedCode) ||
                String(payment.codigo || '').toUpperCase() !== suppliedCode) {
                return res.status(409).json({ success: false, error: 'El código introducido no coincide con el ticket seleccionado.' });
            }
        } else if (suppliedCode && String(payment.codigo || '').toUpperCase() !== suppliedCode) {
            return res.status(409).json({ success: false, error: 'El código introducido no coincide con el ticket seleccionado.' });
        }
        await recordSentinelaStage({ stage: 'payment_approval_requested', state: 'processing', department: 'plans', paymentId, storeId: slug });
        await recordSentinelaStage({ stage: 'payment_approval_transaction_started', state: 'processing', department: 'plans', paymentId, storeId: slug, table: 'pagos_planes', operation: 'rpc' });
        const { data, error } = await supabase.rpc('approve_plan_payment', {
            p_payment_id: paymentId,
            p_store_id: slug
        });
        if (error) throw error;

        const result = data && typeof data === 'object' ? data : {};
        await recordSentinelaStage({ stage: 'payment_approved_store_updated', state: 'completed', department: 'stores', paymentId, storeId: slug, storeVerified: true, table: 'pagos_planes', operation: 'rpc', terminal: true });
        if (result.was_pending === true) {
            await logStoreFlowEvent({
                event: 'store_approved',
                storeId: slug,
                storeName: result.store_name || slug,
                actorRole: 'superadmin'
            });
            import('./src/utils/pushNotifications.js').then(m => {
                m.sendPushToAll({
                    title: 'Tienda aprobada',
                    body: 'Tu pago fue aprobado y tu tienda ya está publicada.',
                    url: `${APP_URL}/admin-cliente?tienda=${encodeURIComponent(slug)}`,
                    tienda: slug
                }).catch(console.error);
            }).catch(console.error);
        }

        return res.json({
            success: true,
            fecha_vencimiento: result.fecha_vencimiento,
            legacy_without_snapshot: result.legacy_without_snapshot === true
        });
    } catch (error) {
        const message = String(error?.message || '');
        const approvalErrorCode = message.includes('PAYMENT_RECEIPT_NOT_VALIDATED') ? 'PAYMENT_RECEIPT_NOT_VALIDATED'
            : message.includes('PAYMENT_NOT_PENDING') ? 'PAYMENT_NOT_PENDING'
            : message.includes('PAYMENT_NOT_FOUND') ? 'PAYMENT_NOT_FOUND'
                : message.includes('STORE_NOT_FOUND') ? 'STORE_NOT_FOUND'
                    : message.includes('PAYMENT_STORE_MISMATCH') ? 'PAYMENT_STORE_MISMATCH'
                        : message.includes('PAYMENT_STORE_NOT_LINKED') ? 'PAYMENT_STORE_NOT_LINKED'
                            : message.includes('PAYMENT_CODE_MISMATCH') ? 'PAYMENT_CODE_MISMATCH'
                                : message.includes('PAYMENT_OWNER_MISMATCH') ? 'PAYMENT_OWNER_MISMATCH'
                                    : 'PAYMENT_APPROVAL_FAILED';
        await recordSentinelaStage({ stage: 'payment_approval_failed', state: approvalErrorCode === 'PAYMENT_OWNER_MISMATCH' || approvalErrorCode === 'PAYMENT_STORE_MISMATCH' || approvalErrorCode === 'PAYMENT_STORE_NOT_LINKED' || approvalErrorCode === 'PAYMENT_CODE_MISMATCH' || approvalErrorCode === 'PAYMENT_NOT_PENDING' ? 'rejected' : 'failed', department: 'plans', paymentId, storeId: slug, errorCode: approvalErrorCode, terminal: true });
        if (message.includes('PAYMENT_RECEIPT_NOT_VALIDATED')) {
            return res.status(409).json({ success: false, code: 'PAYMENT_RECEIPT_NOT_VALIDATED', error: 'Debes validar el comprobante antes de aprobar el pago.' });
        }
        if (message.includes('PAYMENT_NOT_PENDING')) {
            return res.status(409).json({ success: false, error: 'Este pago ya fue procesado o no está pendiente.' });
        }
        if (message.includes('PAYMENT_NOT_FOUND') || message.includes('STORE_NOT_FOUND')) {
            return res.status(404).json({ success: false, error: 'No se encontró el pago o la tienda indicada.' });
        }
        if (message.includes('PAYMENT_STORE_MISMATCH') ||
            message.includes('PAYMENT_STORE_NOT_LINKED') ||
            message.includes('PAYMENT_CODE_MISMATCH')) {
            return res.status(409).json({
                success: false,
                error: 'La tienda no coincide con el ticket o todavía no está vinculada. Verifica la creación de la tienda antes de aprobar.'
            });
        }
        if (message.includes('PAYMENT_OWNER_MISMATCH')) {
            return res.status(403).json({ success: false, error: 'El ticket no pertenece al propietario de esta tienda.' });
        }
        console.error('[admin:aprobar-pago] No se pudo completar la transacción:', error?.code || 'PAYMENT_APPROVAL_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo completar la aprobación del pago.' });
    }
});

// Consulta y aprueba solicitudes SRV independientes de los tickets PAY.
app.get('/api/admin/solicitudes-servicios', requireOwnerOrAdmin, async (req, res) => {
    if (req.isAdminSession !== true) return res.status(403).json({ success: false, error: 'Solo Administración Central puede consultar estas solicitudes.' });
    const code = String(req.query?.codigo || '').trim().toUpperCase();
    if (!/^SRV-[A-F0-9]{16}$/.test(code)) return res.status(400).json({ success: false, error: 'Introduce un código SRV válido.' });
    try {
        const { data: request, error } = await supabase.from('service_purchase_requests')
            .select('id,code,store_id,owner_id,service_id,feature_key,service_snapshot,plan_expires_at,months_remaining,monthly_price,total,status,receipt_storage_path,receipt_mime_type,receipt_size_bytes,receipt_file_name,receipt_received_at,approved_at,rejection_reason,created_at')
            .eq('code', code).maybeSingle();
        if (error) throw error;
        if (!request) return res.status(404).json({ success: false, error: 'No se encontró una solicitud con ese código.' });
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id,nombre,plan,owner_id,fecha_vencimiento,activa,pausada,estado_pago')
            .eq('id', request.store_id).maybeSingle();
        if (storeError) throw storeError;
        let receiptUrl = null;
        if (request.receipt_storage_path) {
            const { data: signed, error: signedError } = await supabase.storage.from('payment-receipts')
                .createSignedUrl(request.receipt_storage_path, 300);
            if (!signedError) receiptUrl = signed?.signedUrl || null;
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, solicitud: { ...request, comprobante_url: receiptUrl }, tienda: store ? {
            id: store.id, nombre: store.nombre, plan: store.plan, owner_id: store.owner_id,
            fecha_vencimiento: store.fecha_vencimiento, activa: store.activa, pausada: store.pausada, estado_pago: store.estado_pago
        } : null });
    } catch (error) {
        console.error('[AdminServicePurchase] No se pudo consultar SRV:', error?.code || 'SERVICE_REQUEST_LOOKUP_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo consultar la solicitud de servicio.' });
    }
});

app.post('/api/admin/rechazar-servicio/:id', requireOwnerOrAdmin, async (req, res) => {
    if (req.isAdminSession !== true) return res.status(403).json({ success: false, error: 'Solo Administración Central puede rechazar solicitudes.' });
    const requestId = Number(req.params.id);
    const code = typeof req.body?.codigo === 'string' ? req.body.codigo.trim().toUpperCase() : '';
    const reason = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
    if (!Number.isSafeInteger(requestId) || requestId < 1 || !/^SRV-[A-F0-9]{16}$/.test(code) || reason.length < 8 || reason.length > 500) {
        return res.status(400).json({ success: false, error: 'Código, solicitud o motivo de rechazo no válidos (8–500 caracteres).' });
    }
    try {
        const { data: updated, error } = await supabase.from('service_purchase_requests').update({ status: 'rejected', rejection_reason: reason, rejected_at: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq('id', requestId).eq('code', code).eq('status', 'receipt_received').select('id,code,status,rejection_reason').maybeSingle();
        if (error) throw error;
        if (!updated) return res.status(409).json({ success: false, error: 'La solicitud no existe o ya fue procesada.' });
        await recordSentinelaStage({ stage: 'service_purchase_rejected', state: 'rejected', department: 'plans', paymentId: requestId, table: 'service_purchase_requests', operation: 'update', terminal: true });
        return res.json({ success: true, solicitud: updated });
    } catch (error) {
        console.error('[AdminServicePurchase] No se pudo rechazar SRV:', error?.code || 'SERVICE_PURCHASE_REJECTION_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo rechazar la solicitud.' });
    }
});

app.post('/api/admin/aprobar-servicio/:id', requireOwnerOrAdmin, async (req, res) => {
    if (req.isAdminSession !== true) return res.status(403).json({ success: false, error: 'Solo Administración Central puede aprobar servicios.' });
    const requestId = Number(req.params.id);
    const code = typeof req.body?.codigo === 'string' ? req.body.codigo.trim().toUpperCase() : '';
    if (!Number.isSafeInteger(requestId) || requestId < 1 || !/^SRV-[A-F0-9]{16}$/.test(code)) {
        return res.status(400).json({ success: false, error: 'La solicitud o el código SRV no son válidos.' });
    }
    try {
        const { data: request, error: requestError } = await supabase.from('service_purchase_requests')
            .select('id,code,store_id,status,receipt_storage_path').eq('id', requestId).eq('code', code).maybeSingle();
        if (requestError) throw requestError;
        if (!request) return res.status(404).json({ success: false, error: 'No se encontró la solicitud vinculada a ese código.' });
        if (request.status !== 'receipt_received' || !request.receipt_storage_path) {
            return res.status(409).json({ success: false, code: 'SERVICE_RECEIPT_NOT_RECEIVED', error: 'La solicitud debe tener un comprobante recibido antes de aprobarse.' });
        }
        await recordSentinelaStage({ stage: 'service_purchase_approval_requested', state: 'processing', department: 'plans', storeId: request.store_id, paymentId: requestId, table: 'service_purchase_requests', operation: 'rpc' });
        const { data, error } = await supabase.rpc('approve_service_purchase_request', { p_request_id: requestId, p_code: code });
        if (error) throw error;
        const result = Array.isArray(data) ? data[0] : data;
        if (!result?.success) {
            const resultCode = result?.code || 'SERVICE_PURCHASE_APPROVAL_REJECTED';
            await recordSentinelaStage({ stage: 'service_purchase_approval_failed', state: 'rejected', department: 'plans', storeId: request.store_id, paymentId: requestId, errorCode: resultCode, terminal: true });
            return res.status(409).json({ success: false, code: resultCode, error: resultCode === 'SERVICE_PURCHASE_PLAN_EXPIRED' ? 'El plan venció. El propietario debe renovarlo antes de activar este servicio.' : resultCode === 'SERVICE_PURCHASE_PLAN_CHANGED' ? 'El plan cambió después de crear la solicitud. Esta solicitud caducó; el propietario debe crear una nueva.' : 'La solicitud ya no cumple las condiciones para aprobarse.' });
        }
        await recordSentinelaStage({ stage: 'service_purchase_approved', state: 'completed', department: 'plans', storeId: request.store_id, paymentId: requestId, table: 'service_purchase_requests', operation: 'rpc', terminal: true });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, activacion: result });
    } catch (error) {
        const message = String(error?.message || '');
        const codeValue = message.includes('SERVICE_PURCHASE_ALREADY_APPROVED') ? 'SERVICE_PURCHASE_ALREADY_APPROVED'
            : message.includes('SERVICE_PURCHASE_PLAN_INACTIVE') ? 'SERVICE_PURCHASE_PLAN_INACTIVE'
                : message.includes('SERVICE_PURCHASE_PLAN_EXPIRED') ? 'SERVICE_PURCHASE_PLAN_EXPIRED'
                    : message.includes('SERVICE_PURCHASE_PLAN_CHANGED') ? 'SERVICE_PURCHASE_PLAN_CHANGED'
                        : message.includes('SERVICE_PURCHASE_RECEIPT_NOT_RECEIVED') ? 'SERVICE_RECEIPT_NOT_RECEIVED'
                            : message.includes('SERVICE_PURCHASE_NOT_FOUND') ? 'SERVICE_PURCHASE_NOT_FOUND' : 'SERVICE_PURCHASE_APPROVAL_FAILED';
        await recordSentinelaStage({ stage: 'service_purchase_approval_failed', state: 'failed', department: 'plans', storeId: null, paymentId: requestId, errorCode: codeValue, terminal: true });
        const status = ['SERVICE_PURCHASE_ALREADY_APPROVED', 'SERVICE_PURCHASE_PLAN_INACTIVE', 'SERVICE_PURCHASE_PLAN_EXPIRED', 'SERVICE_PURCHASE_PLAN_CHANGED', 'SERVICE_RECEIPT_NOT_RECEIVED'].includes(codeValue) ? 409 : codeValue === 'SERVICE_PURCHASE_NOT_FOUND' ? 404 : 500;
        console.error('[AdminServicePurchase] No se pudo aprobar SRV:', error?.code || codeValue);
        return res.status(status).json({ success: false, code: codeValue, error: status === 500 ? 'No se pudo completar la activación del servicio.' : 'La solicitud ya fue procesada o el plan no cumple las condiciones vigentes.' });
    }
});

// Aprueba un paquete adicional sin ejecutar la renovación ni la activación de un plan.
app.post('/api/admin/aprobar-paquete-imagenes/:id', async (req, res) => {
    const paymentId = Number(req.params.id);
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
        return res.status(400).json({ success: false, error: 'El ticket no es válido.' });
    }

    try {
        const { data: payment, error: paymentError } = await supabase.from('pagos_planes')
            .select('id,store_id,estado,comprobante_estado,configuracion_snapshot')
            .eq('id', paymentId).maybeSingle();
        if (paymentError) throw paymentError;
        if (!payment || payment.configuracion_snapshot?.tipo_operacion !== 'paquete_imagenes' || !payment.store_id) {
            return res.status(404).json({ success: false, error: 'No se encontró un ticket de paquete de imágenes vinculado a una tienda.' });
        }
        if (payment.estado !== 'pendiente') {
            return res.status(409).json({ success: false, code: 'PAYMENT_NOT_PENDING', error: 'Este pago ya fue procesado o no está pendiente.' });
        }
        if (payment.comprobante_estado !== 'validado') {
            return res.status(409).json({ success: false, code: 'PAYMENT_RECEIPT_NOT_VALIDATED', error: 'Debes validar el comprobante antes de aprobar el paquete.' });
        }

        await recordSentinelaStage({
            stage: 'image_package_approval_requested', state: 'processing',
            department: 'plans', paymentId, storeId: payment.store_id
        });
        const { data, error } = await supabase.rpc('approve_store_image_package', {
            p_payment_id: paymentId,
            p_store_id: payment.store_id
        });
        if (error) throw error;

        const result = data && typeof data === 'object' ? data : {};
        await recordSentinelaStage({
            stage: 'image_package_approved', state: 'completed',
            department: 'stores', paymentId, storeId: payment.store_id,
            table: 'pagos_planes', operation: 'rpc', terminal: true
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, approval: result });
    } catch (error) {
        const message = String(error?.message || '');
        const code = message.includes('PAYMENT_NOT_FOUND') ? 'PAYMENT_NOT_FOUND'
            : message.includes('PAYMENT_NOT_PENDING') ? 'PAYMENT_NOT_PENDING'
                : message.includes('PAYMENT_RECEIPT_NOT_VALIDATED') ? 'PAYMENT_RECEIPT_NOT_VALIDATED'
                    : message.includes('PAYMENT_NOT_IMAGE_PACKAGE') ? 'PAYMENT_NOT_IMAGE_PACKAGE'
                        : message.includes('IMAGE_PACKAGE_STORE_MISMATCH') ? 'IMAGE_PACKAGE_STORE_MISMATCH'
                            : 'IMAGE_PACKAGE_APPROVAL_FAILED';
        await recordSentinelaStage({
            stage: 'image_package_approval_failed',
            state: ['PAYMENT_NOT_PENDING', 'PAYMENT_NOT_IMAGE_PACKAGE', 'IMAGE_PACKAGE_STORE_MISMATCH'].includes(code) ? 'rejected' : 'failed',
            department: 'plans', paymentId, errorCode: code, terminal: true
        });
        const status = code === 'PAYMENT_NOT_FOUND' ? 404
            : ['PAYMENT_NOT_PENDING', 'PAYMENT_RECEIPT_NOT_VALIDATED', 'PAYMENT_NOT_IMAGE_PACKAGE', 'IMAGE_PACKAGE_STORE_MISMATCH'].includes(code) ? 409 : 500;
        console.error('[admin:aprobar-paquete-imagenes] No se pudo completar la aprobación:', error?.code || code);
        return res.status(status).json({
            success: false, code,
            error: status === 500 ? 'No se pudo completar la aprobación del paquete.' : 'El ticket no cumple las condiciones para aprobar este paquete.'
        });
    }
});

// Guarda los datos de pago del admin (tarjeta + WhatsApp) en la tabla config.
// Estos datos aparecen automáticamente en el formulario de pago del plan (index.html).
app.put('/api/superadmin/payment-methods', async (req, res) => {
    try {
        const { bank, qr, whatsapp } = req.body;
        const payment_settings = { bank: bank || '', qr: qr || '', whatsapp: whatsapp || '' };

        const { data: current } = await supabase.from('config').select('*').eq('id', 1).maybeSingle();

        if (current) {
            // FIX: Guardar dentro del JSON 'tasas' (que seguro existe) como _payment_settings.
            // También intentamos la columna payment_settings por si existe, pero sin fallar si no.
            const tasasActualizadas = { ...(current.tasas || { CUP: 1, USD: 0.04, EUR: 0.037 }) };
            tasasActualizadas._payment_settings = payment_settings;

            // Intentar update con payment_settings (si la columna existe)
            const { error: errCol } = await supabase.from('config')
                .update({ payment_settings, tasas: tasasActualizadas }).eq('id', 1);
            if (errCol) {
                // Si falla por la columna payment_settings, actualizar solo tasas
                const { error: errTasas } = await supabase.from('config')
                    .update({ tasas: tasasActualizadas }).eq('id', 1);
                if (errTasas) throw errTasas;
            }
        } else {
            // Insertar nueva fila
            const { error: errInsert } = await supabase.from('config').insert({
                id: 1,
                moneda_base: 'CUP',
                tasas: { CUP: 1, USD: 0.04, EUR: 0.037, _payment_settings: payment_settings },
                payment_settings
            });
            if (errInsert) {
                // Reintentar sin payment_settings (la columna podría no existir)
                const { error: errInsert2 } = await supabase.from('config').insert({
                    id: 1,
                    moneda_base: 'CUP',
                    tasas: { CUP: 1, USD: 0.04, EUR: 0.037, _payment_settings: payment_settings }
                });
                if (errInsert2) throw errInsert2;
            }
        }
        res.json({ success: true, payment_settings });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

// ============ PLANES (Catálogo oficial y administración) ============
app.get('/api/planes', async (req, res) => {
    try {
        const { data, error } = await supabase.from('plans')
            .select('id,nombre,descripcion,precio,max_productos,duracion_dias,caracteristicas,features,condiciones_comerciales,requiere_pago,activo,orden')
            .eq('activo', true)
            .eq('estado_publicacion', 'publicado')
            .in('id', ['prueba', 'basico'])
            .order('orden', { ascending: true })
            .order('precio', { ascending: true });
        if (error) throw error;
        return res.json((data || []).map(plan => ({
            ...plan,
            // La prueba conserva 5 imágenes/productos; Pago usa la cantidad del paquete.
            max_productos: plan.id === 'prueba' ? 5 : null,
            caracteristicas: (Array.isArray(plan.caracteristicas) ? plan.caracteristicas : [])
                .filter(item => !/^\d+ productos?$/i.test(String(item).trim()))
                .concat(plan.id === 'prueba' ? '5 productos de prueba' : 'Imágenes/productos según el paquete contratado'),
            features: plan.features && typeof plan.features === 'object' && !Array.isArray(plan.features) ? plan.features : {},
            condiciones_comerciales: getPublicPlanCommercialConditions(plan.condiciones_comerciales)
        })));
    } catch (error) {
        console.error('[Planes] No se pudo cargar el catálogo público:', error.code || 'PLAN_CATALOG_READ_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudo cargar el catálogo de planes.' });
    }
});

app.get('/api/superadmin/planes', async (req, res) => {
    try {
        const { data, error } = await supabase.from('plans').select('*')
            .order('orden', { ascending: true })
            .order('precio', { ascending: true });
        if (error) throw error;
        return res.json(data || []);
    } catch (error) {
        console.error('[Planes] No se pudo cargar la administración:', error.code || 'PLAN_ADMIN_READ_FAILED');
        return res.status(500).json({ success: false, error: 'No se pudieron cargar los planes.' });
    }
});

app.put('/api/superadmin/planes/:id/paquetes-imagenes', async (req, res) => {
    const planId = String(req.params.id || '').trim();
    const levels = req.body?.niveles;
    const required = [5, 20, 40, 80, 100];
    const expectedIds = ['imagenes_5', 'imagenes_20', 'imagenes_40', 'imagenes_80', 'imagenes_100'];
    const expectedNames = [
        'Paquete de 5 imágenes/productos',
        'Paquete de 20 imágenes/productos',
        'Paquete de 40 imágenes/productos',
        'Paquete de 80 imágenes/productos',
        'Paquete de 100 imágenes/productos'
    ];
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(planId) || !Array.isArray(levels) || levels.length !== 5) {
        return res.status(400).json({ success: false, error: 'El plan o los cinco paquetes oficiales no son válidos.' });
    }
    const normalizedLevels = required.map((quantity, index) => {
        const level = levels.find(item => item && item.cantidad === quantity);
        if (!level || level.id !== expectedIds[index] || level.nombre !== expectedNames[index] ||
            !Number.isFinite(level.precio) || level.precio <= 0 || level.precio > 100000000 ||
            level.activo !== true) return null;
        return {
            id: expectedIds[index],
            nombre: expectedNames[index],
            cantidad: quantity,
            precio: level.precio,
            activo: true
        };
    });
    if (normalizedLevels.some(level => !level) ||
        new Set(levels.map(level => level?.cantidad)).size !== 5) {
        return res.status(400).json({ success: false, error: 'Configura los paquetes de 5, 20, 40, 80 y 100 imágenes con precios positivos.' });
    }

    try {
        const { data, error } = await supabase.rpc('publish_plan_image_packages', {
            p_plan_id: planId,
            p_levels: normalizedLevels
        });
        if (error) {
            const message = String(error.message || '');
            if (message.includes('PLAN_NOT_FOUND') || message.includes('PLAN_NOT_PUBLISHED')) {
                return res.status(409).json({ success: false, error: 'El plan debe existir y estar publicado antes de publicar sus paquetes.' });
            }
            if (message.includes('IMAGE_CAPACITY_INVALID')) {
                return res.status(409).json({ success: false, error: 'La configuración de capacidades del plan no es válida.' });
            }
            throw error;
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, publication: Array.isArray(data) ? data[0] : data });
    } catch (error) {
        console.error('[Planes] No se pudieron publicar los paquetes de imágenes:', error?.code || 'IMAGE_PACKAGE_PUBLICATION_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron publicar los paquetes de imágenes.' });
    }
});

app.put('/api/superadmin/planes/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '').trim();
        const body = req.body || {};
        if (!['prueba', 'basico'].includes(id)) {
            return res.status(400).json({ success: false, error: 'Solo se pueden administrar las modalidades Gratis y Pago. Los planes históricos no admiten nuevas configuraciones.' });
        }

        const { data: currentPlan, error: currentPlanError } = await supabase.from('plans')
            .select('*').eq('id', id).maybeSingle();
        if (currentPlanError) throw currentPlanError;

        const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : (currentPlan?.nombre || id);
        const descripcion = typeof body.descripcion === 'string' ? body.descripcion.trim() : (currentPlan?.descripcion || '');
        const precio = body.precio !== undefined ? Number(body.precio) : Number(currentPlan?.precio ?? 0);
        const maxProductos = 5; // La base de Gratis y Pago es fija; solo cambia con paquetes contratados.
        // La prueba gratuita del catálogo oficial siempre dura 30 días (un mes).
        // La duración de los planes de pago continúa siendo configurable desde Admin Central.
        const duracionDias = id === 'prueba' ? 30 : (body.duracion_dias !== undefined ? Number(body.duracion_dias) : Number(currentPlan?.duracion_dias ?? 30));
        const orden = id === 'prueba' ? 0 : (body.orden !== undefined && Number.isSafeInteger(Number(body.orden))
            ? Number(body.orden) : Number(currentPlan?.orden ?? 100));
        const estadoPublicacion = body.estado_publicacion || 'borrador';
        const caracteristicasRaw = body.caracteristicas !== undefined ? body.caracteristicas : (currentPlan?.caracteristicas || []);
        const features = body.features ?? currentPlan?.features ?? {};
        const condiciones = body.condiciones_comerciales ?? currentPlan?.condiciones_comerciales ?? {};
        // POS/IPV, Promoción OFC y GPS de repartidores son servicios estructurales:
        // aunque una petición manipulada los omita, se conservan en el plan.
        const protectedService = item => Boolean(item && (
            ['pos', 'ipv', 'punto_de_venta', 'promocion_ofc', 'ofc_promotion', 'courier_gps', 'gps_repartidores'].includes(item.id) ||
            ['pos', 'ofc_promotion', 'courier_gps'].includes(item.feature_key)
        ));
        const currentServices = Array.isArray(currentPlan?.condiciones_comerciales?.servicios)
            ? currentPlan.condiciones_comerciales.servicios : [];
        const submittedServices = Array.isArray(condiciones.servicios) ? [...condiciones.servicios] : [];
        const serviceFeatureKey = item => item.feature_key === 'pos' || ['pos', 'ipv', 'punto_de_venta'].includes(item.id)
            ? 'pos'
            : item.feature_key === 'courier_gps' || ['courier_gps', 'gps_repartidores'].includes(item.id)
                ? 'courier_gps'
                : 'ofc_promotion';
        const submittedProtectedKeys = new Set(submittedServices.filter(protectedService).map(serviceFeatureKey));
        for (const service of currentServices.filter(protectedService)) {
            const key = serviceFeatureKey(service);
            if (!submittedProtectedKeys.has(key)) {
                submittedServices.push(service);
                submittedProtectedKeys.add(key);
            }
        }
        // Pago siempre conserva ambos servicios fijos, incluso en planes históricos
        // que todavía no tenían sus registros. Se crean desactivados y sin precio.
        if (id === 'basico') {
            const requiredProtectedServices = [
                {
                    key: 'pos', id: 'pos', nombre: 'Punto de venta (POS/IPV)',
                    descripcion: 'Módulo de ventas presenciales, caja e inventario.',
                    feature_key: 'pos', estado_operativo: 'operativo', modalidades: ['tienda']
                },
                {
                    key: 'ofc_promotion', id: 'promocion_ofc', nombre: 'Promoción automática en OFC',
                    descripcion: 'Publica automáticamente la tienda en la sección de tiendas destacadas de OFC mientras el servicio esté contratado y pagado.',
                    feature_key: 'ofc_promotion', estado_operativo: 'operativo', modalidades: ['tienda', 'reserva']
                }
            ];
            for (const required of requiredProtectedServices) {
                if (submittedProtectedKeys.has(required.key)) continue;
                submittedServices.push({ ...required, precio: 0, activo: false });
                submittedProtectedKeys.add(required.key);
            }
        }
        const condicionesSeguras = { ...condiciones, servicios: submittedServices };
        const requierePago = id === 'prueba' ? false : (body.requiere_pago !== undefined ? body.requiere_pago === true : currentPlan?.requiere_pago !== false);
        const activo = body.activo !== undefined ? body.activo === true : currentPlan?.activo !== false;

        if (!nombre || nombre.length > 100 || descripcion.length > 1200 ||
            !Number.isFinite(precio) || precio < 0 || precio > 100000000 ||
            !Number.isSafeInteger(maxProductos) || maxProductos < 1 || maxProductos > 100000 ||
            !Number.isSafeInteger(duracionDias) || duracionDias < 1 || duracionDias > 36500 ||
            !['borrador', 'publicado'].includes(estadoPublicacion) ||
            !Array.isArray(caracteristicasRaw) || caracteristicasRaw.length > 500 ||
            caracteristicasRaw.some(item => typeof item !== 'string' || item.length > 240) ||
            !features || typeof features !== 'object' || Array.isArray(features) ||
            !condiciones || typeof condiciones !== 'object' || Array.isArray(condiciones)) {
            return res.status(400).json({ success: false, error: 'Los datos del plan no son válidos.' });
        }

        if (features.whatsapp_agent !== undefined && typeof features.whatsapp_agent !== 'boolean') {
            return res.status(400).json({ success: false, error: 'El permiso del agente WhatsApp debe ser booleano.' });
        }
        if (features.pos !== undefined && typeof features.pos !== 'boolean') {
            return res.status(400).json({ success: false, error: 'El permiso POS debe ser booleano.' });
        }
        if (features.courier_gps !== undefined && typeof features.courier_gps !== 'boolean') {
            return res.status(400).json({ success: false, error: 'El permiso GPS de repartidores debe ser booleano.' });
        }
        if (JSON.stringify(features).length > 12000 || JSON.stringify(condicionesSeguras).length > 12000) {
            return res.status(400).json({ success: false, error: 'La configuración del plan supera el tamaño permitido.' });
        }
        const commercialValidationError = validatePlanCommercialConditions(condicionesSeguras);
        if (commercialValidationError) {
            return res.status(400).json({ success: false, error: commercialValidationError });
        }

        // Las características son etiquetas de texto: normalizar antes de persistir
        // evita duplicados por mayúsculas/espacios y descarta etiquetas automáticas de UI.
        const caracteristicas = [...new Map(caracteristicasRaw
            .map(item => item.trim())
            .filter(item => item && !/^\d+ productos?$/i.test(item) &&
                !/^imágenes\/productos según el paquete contratado$/i.test(item))
            .map(item => [item.toLocaleLowerCase('es'), item])).values()];
        if (caracteristicas.length > 100) {
            return res.status(400).json({ success: false, error: 'El plan supera el máximo de 100 características.' });
        }

        const planData = {
            nombre, descripcion, precio,
            max_productos: maxProductos,
            duracion_dias: duracionDias,
            caracteristicas,
            features,
            condiciones_comerciales: condicionesSeguras,
            requiere_pago: requierePago,
            activo,
            orden
        };
        const now = new Date().toISOString();

        if (estadoPublicacion === 'borrador') {
            const draftPayload = { ...planData, estado_publicacion: 'borrador' };
            const storagePayload = currentPlan
                ? { borrador: draftPayload, updated_at: now }
                : {
                    id, ...planData, activo: false, estado_publicacion: 'borrador',
                    borrador: draftPayload, publicado_at: null, created_at: now, updated_at: now
                };
            // Un borrador de un plan existente se guarda en la fila actual.
            // upsert sin id no puede resolver el conflicto de clave primaria.
            const saveDraft = currentPlan
                ? await supabase.from('plans').update(storagePayload).eq('id', id)
                : await supabase.from('plans').insert(storagePayload);
            if (saveDraft.error) throw saveDraft.error;
            return res.json({ success: true, id, estado_publicacion: 'borrador', publicado: Boolean(currentPlan && currentPlan.estado_publicacion === 'publicado') });
        }

        const payload = {
            id, ...planData, estado_publicacion: 'publicado',
            borrador: null,
            publicado_at: now,
            updated_at: now
        };
        // El plan Pago ya existe: actualizar su fila evita que un upsert
        // ambiguo deje una versión antigua del borrador asociada al registro.
        const saveResult = currentPlan
            ? await supabase.from('plans').update(payload).eq('id', id)
                .select('id, estado_publicacion, borrador, condiciones_comerciales').single()
            : await supabase.from('plans').insert(payload)
                .select('id, estado_publicacion, borrador, condiciones_comerciales').single();
        const { data: savedPlan, error } = saveResult;
        if (error) throw error;
        if (!savedPlan) throw new Error('PLAN_SAVE_RETURNED_EMPTY');

        const savedPrices = savedPlan?.condiciones_comerciales?.precios_base;
        const pricesPersisted = Number.isFinite(Number(savedPrices?.tienda)) &&
            savedPrices?.tienda !== null && Number.isFinite(Number(savedPrices?.reserva)) &&
            savedPrices?.reserva !== null;
        if (savedPlan?.estado_publicacion !== 'publicado' || savedPlan?.borrador !== null || !pricesPersisted) {
            console.error('[Planes] La publicación no quedó persistida correctamente:', {
                id, estado_publicacion: savedPlan?.estado_publicacion,
                borrador_limpiado: savedPlan?.borrador === null,
                precios_base_guardados: pricesPersisted
            });
            return res.status(503).json({ success: false, error: 'El servidor no pudo verificar la publicación de los precios base. No se confirmó el guardado.' });
        }
        return res.json({
            success: true,
            id,
            estado_publicacion: savedPlan.estado_publicacion,
            precios_base: savedPrices
        });
    } catch (error) {
        console.error('[Planes] No se pudo guardar el plan:', {
            code: error?.code || 'PLAN_SAVE_FAILED',
            message: error?.message || 'Sin mensaje',
            details: error?.details || null,
            hint: error?.hint || null
        });
        return res.status(500).json({
            success: false,
            error: 'No se pudo guardar el plan. Código: ' + String(error?.code || 'PLAN_SAVE_FAILED')
        });
    }
});

// ============ PRIVACIDAD (Oficial y Admin) ============
app.get('/api/privacidad', async (req, res) => {
    try {
        const { data } = await supabase.from('config').select('*').eq('id', 1).maybeSingle();
        
        const privacidadOficial = {
            titulo: 'Política de Privacidad y Términos de Uso',
            contenido: `Bienvenido a Tienda-FG. Nos tomamos muy en serio la privacidad de nuestros usuarios y dueños de tiendas.

1. INFORMACIÓN QUE RECOPILAMOS
Recopilamos únicamente los datos necesarios para procesar tus pedidos: nombre, número de teléfono, dirección de entrega y, en algunos casos, número de carnet de identidad (si el vendedor lo requiere explícitamente). Esta información es compartida directamente con el dueño de la tienda para gestionar la venta.

2. USO DE LA INFORMACIÓN
Los datos proporcionados se utilizan exclusivamente para la comunicación entre el cliente y el vendedor, procesar el envío y mejorar la experiencia de compra. No vendemos ni compartimos tu información con terceros ajenos a la transacción.

3. PAGOS
Tienda-FG no procesa pagos directamente. Las transacciones se realizan a través de los métodos de pago acordados con el vendedor (Efectivo, Transferencia, etc.). No almacenamos datos bancarios sensibles.

4. NOTIFICACIONES PUSH
Si activas las notificaciones, utilizaremos tu navegador para enviarte alertas sobre el estado de tus pedidos y nuevas ofertas de tus tiendas favoritas. Puedes desactivar esto en cualquier momento desde la configuración de tu navegador.

5. CONTACTO
Si tienes dudas sobre esta política, puedes contactar al administrador del sistema a través del soporte técnico.

Al utilizar esta plataforma, aceptas los términos aquí descritos.`,
            actualizado: new Date().toISOString()
        };

        res.json(data?.privacidad || privacidadOficial);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/superadmin/privacidad', async (req, res) => {
    try {
        const { titulo, contenido } = req.body;
        const { data: current } = await supabase.from('config').select('*').eq('id', 1).maybeSingle();
        const privacidad = { titulo: titulo || 'Política de Privacidad', contenido: contenido || '', actualizado: new Date().toISOString() };
        if (current) {
            await supabase.from('config').update({ privacidad }).eq('id', 1);
        } else {
            await supabase.from('config').insert({ id: 1, moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 }, privacidad });
        }
        res.json({ success: true, privacidad });
    } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// ============ FUNCIÓN AUXILIAR BORRAR TIENDA ============
async function borrarTodoDeTienda(slug) {
    if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
        const error = new Error('Identificador de tienda inválido');
        error.code = 'INVALID_STORE_ID';
        throw error;
    }

    const { data: store, error: storeReadError } = await supabase
        .from('stores').select('id').eq('id', slug).maybeSingle();
    if (storeReadError) throw new Error('No se pudo verificar la tienda antes de eliminarla');
    if (!store) {
        const error = new Error('La tienda ya no existe o no está disponible');
        error.code = 'STORE_NOT_FOUND';
        throw error;
    }

    // Eliminar dependencias primero y detenerse ante cualquier error.
    // La fila principal de la tienda solo se elimina cuando las dependencias terminaron.
    const dependentDeletes = [
        ['products', 'tienda'],
        ['bookings', 'tienda'],
        ['orders', 'tienda'],
        ['push_subscriptions', 'tienda_id']
    ];
    for (const [table, column] of dependentDeletes) {
        const { error } = await supabase.from(table).delete().eq(column, slug);
        if (error) {
            console.error('[Admin] No se pudo limpiar una dependencia de tienda:', table, error.code || 'DB_ERROR');
            const failure = new Error('No se pudo completar la eliminación. La tienda se conservó para evitar dejarla parcialmente borrada.');
            failure.code = 'STORE_CLEANUP_FAILED';
            throw failure;
        }
    }

    // Invalidar primero todos los tickets pendientes vinculados a esta tienda.
    // Un ticket inicial todavía sin store_id no se toca: puede estar esperando
    // que el propietario termine de crear su tienda.
    const { error: cancelPaymentsError } = await supabase.from('pagos_planes')
        .update({ estado: 'cancelado' })
        .eq('store_id', slug)
        .eq('estado', 'pendiente');
    if (cancelPaymentsError) {
        console.error('[Admin] No se pudieron invalidar los tickets de la tienda:', cancelPaymentsError.code || 'DB_ERROR');
        const failure = new Error('No se pudo invalidar el pago pendiente de la tienda. La tienda se conservó para evitar una activación posterior.');
        failure.code = 'STORE_PAYMENT_TICKETS_CANCEL_FAILED';
        throw failure;
    }

    const { data: deleted, error: deleteError } = await supabase
        .from('stores').delete().eq('id', slug).select('id');
    if (deleteError) throw new Error('No se pudo eliminar el registro principal de la tienda');
    if (!Array.isArray(deleted) || deleted.length !== 1) {
        throw new Error('No se pudo confirmar la eliminación de la tienda');
    }
    return { success: true, storeId: slug };
}

// La ingestión pública de telemetría está deshabilitada por política de seguridad.
// Centinela registra ataques, bloqueos y abusos desde los controles del servidor.

// ============ ROUTES & HTML ============
app.use('/api/pos', posRoutes);
app.use('/api/courier', courierRoutes);
app.use('/api', apiRoutes);
app.use('/api/admin', adminRoutes);

app.get('/admin-cliente', async (req, res) => {
    const slug = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!slug || !/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) return sendHtml(res, 'admin-cliente.html');
    try {
        const store = await getOwnerPanelPwaStore(slug);
        if (!store) return res.status(404).send('Esta tienda no está disponible.');
        let html = fs.readFileSync(path.join(PUBLIC_PATH, 'admin-cliente.html'), 'utf8');
        html = html.replace('<link rel="manifest" href="/manifest-panel.json">', `<link rel="manifest" href="/manifest-admin-cliente/${encodeURIComponent(slug)}.webmanifest">`);
        html = html.replace('</head>', `<link rel="apple-touch-icon" href="/store-app-icon/admin-${encodeURIComponent(slug)}-180.png"></head>`);
        html = html.replace('<title>Mi Panel - Tienda-fg</title>', `<title>${escapeHtmlAttribute(store.storeTitle)} Admin</title>`);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.type('html').send(html);
    } catch (error) {
        console.error('[PWA] No se pudo preparar el panel del propietario:', error?.code || 'OWNER_PANEL_HTML_ERROR');
        return res.status(500).send('No se pudo abrir el panel.');
    }
});
app.get('/admin', (req, res) => sendHtml(res, 'admin.html'));
app.get('/planes', (req, res) => {
    try {
        const file = path.join(PUBLIC_PATH, 'index.html');
        let html = fs.readFileSync(file, 'utf8');
        // Esta ruta reutiliza el catálogo y el flujo de selección existentes,
        // pero no monta la interfaz de una tienda detrás del modal de planes.
        html = html.replace('<body>', '<body class="plans-only" style="overflow:hidden">');
        // Mantener la ruta compatible con clases visuales añadidas al overlay.
        // La versión anterior exigía que class fuese exactamente fullscreen-overlay,
        // por lo que dejó de activarlo al introducir plans-reference-shell.
        let plansOverlayActivated = false;
        html = html.replace(/(<div\b[^>]*\bid=["']overlayPlans["'][^>]*\bclass=["'])([^"']*)(["'][^>]*>)/, (_match, open, classes, close) => {
            plansOverlayActivated = true;
            const tokens = classes.trim().split(/\s+/);
            if (!tokens.includes('active')) tokens.push('active');
            return open + tokens.join(' ') + close;
        });
        if (!plansOverlayActivated) throw new Error('PLANS_OVERLAY_NOT_FOUND');
        html = html.replace('</head>', `<style id="plans-only-layout">
            body.plans-only { overflow-x: hidden; }
            body.plans-only > *:not(#overlayPlans):not(.modal):not(.modal-backdrop) { display: none !important; }
        </style></head>`);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        return res.type('html').send(html);
    } catch (error) {
        console.error('[Planes] No se pudo preparar la página de selección:', error?.code || 'PLANS_PAGE_ERROR');
        return res.status(500).send('No se pudo abrir el catálogo de planes.');
    }
});
app.get('/', async (req, res) => {
    // El retorno OAuth de creación usa la URL raíz. Debe volver a la aplicación
    // de tiendas para completar el formulario, no a la portada institucional.
    if (req.query.registro === '1') return sendHtml(res, 'index.html');

    // La tienda se identifica en el HTML inicial para que el navegador lea su
    // manifiesto antes de evaluar JavaScript o mostrar la opción de instalar.
    const slug = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    if (slug && /^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
        try {
            const store = await getPublicShareStore(slug);
            if (!store) return res.status(404).send('Esta tienda no está disponible.');
            const file = path.join(PUBLIC_PATH, 'index.html');
            let html = fs.readFileSync(file, 'utf8');
            html = html.replace('<link rel="manifest" href="/manifest.json">', `<link rel="manifest" href="/manifest/${encodeURIComponent(slug)}.webmanifest">`);
            html = html.replace('<link rel="apple-touch-icon" href="/icons/store-default.png">', `<link rel="apple-touch-icon" href="/store-app-icon/${encodeURIComponent(slug)}-180.png">`);
            html = html.replace('<title id="dynamicTitle">Tienda-fg - Calidad y Confianza</title>', `<title id="dynamicTitle">${escapeHtmlAttribute(store.storeTitle)}</title>`);
            // No ocultar la plantilla completa antes de que el frontend construya
            // la vista real de reservas. El modo reserva se activa desde StoreApp
            // después de crear #bookingStorefront, evitando una pantalla en blanco.
            const initialBodyClasses = store.storeType === 'reserva'
                ? ''
                : `store-sales-template store-theme-${store.storeBackground}`;
            const bodyAttributes = initialBodyClasses
                ? `class="${initialBodyClasses}" data-store-type="${store.storeType}"`
                : `data-store-type="${store.storeType}"`;
            html = html.replace('<body>', `<body ${bodyAttributes}>`);
            html = html.replace('content="Compra los mejores productos con calma y consciencia."', `content="${escapeHtmlAttribute(store.description)}"`);
            html = html.replace('<meta name="theme-color" content="#0C2D48">', `<meta name="theme-color" content="${store.themeColor}">`);
            html = html.replace('<meta property="og:title" content="Tienda-fg - Calidad y Confianza">', `<meta property="og:title" content="${escapeHtmlAttribute(store.storeTitle)}">`);
            html = html.replace('<meta property="og:description" content="Compra los mejores productos con calma y consciencia.">', `<meta property="og:description" content="${escapeHtmlAttribute(store.description)}">`);
            html = html.replace('<meta property="og:image" content="/icons/store-default.png">', `<meta property="og:image" content="${escapeHtmlAttribute(store.image)}">`);
            html = html.replace('<meta name="twitter:title" content="Tienda-fg - Calidad y Confianza">', `<meta name="twitter:title" content="${escapeHtmlAttribute(store.storeTitle)}">`);
            html = html.replace('<meta name="twitter:description" content="Compra los mejores productos con calma y consciencia.">', `<meta name="twitter:description" content="${escapeHtmlAttribute(store.description)}">`);
            html = html.replace('<meta name="twitter:image" content="/icons/store-default.png">', `<meta name="twitter:image" content="${escapeHtmlAttribute(store.image)}">`);
            html = html.replace('<meta property="og:url" content="__APP_URL__/">', `<meta property="og:url" content="${escapeHtmlAttribute(`${APP_URL}/?tienda=${encodeURIComponent(slug)}`)}">`);
            html = html.replace('<meta name="twitter:card" content="summary_large_image">', '<meta name="twitter:card" content="summary_large_image">');
            html = html.replace('</head>', `<link rel="canonical" href="${escapeHtmlAttribute(`${APP_URL}/?tienda=${encodeURIComponent(slug)}`)}"></head>`);
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.type('html').send(html);
        } catch (error) {
            console.error('[PWA] No se pudo preparar la tienda:', error?.code || 'STORE_HTML_ERROR');
            return res.status(500).send('No se pudo abrir la tienda.');
        }
    }
    return sendHtml(res, 'home.html');
});
app.get('/tienda/:tienda', (req, res) => {
    const tienda = typeof req.params.tienda === 'string' ? req.params.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
        return res.status(400).send('Identificador de tienda inválido.');
    }
    return res.redirect(302, '/?tienda=' + encodeURIComponent(tienda));
});

app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ success: false, error: 'Endpoint no encontrado' });
    sendHtml(res, 'offline.html');
});

const stopCommunicationWorker = startCommunicationWorker();

const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Puerto ${PORT}`);
    console.log(`🌐 URL Pública: ${APP_URL}`);
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal}: cerrando HTTP y drenando el trabajador de comunicaciones`);
    const forceExit = setTimeout(() => {
        console.error('[shutdown] tiempo de cierre agotado');
        process.exit(1);
    }, 10000);
    forceExit.unref();

    const httpClosed = new Promise(resolve => httpServer.close(resolve));
    try {
        await Promise.all([httpClosed, stopCommunicationWorker()]);
        clearTimeout(forceExit);
        console.log('[shutdown] HTTP y trabajador cerrados correctamente');
        process.exit(0);
    } catch (error) {
        console.error('[shutdown] cierre incompleto', error?.code || 'GRACEFUL_SHUTDOWN_FAILED');
        process.exit(1);
    }
}

process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => gracefulShutdown('SIGINT'));