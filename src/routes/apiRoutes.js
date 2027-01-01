// =====================================================// src/routes/apiRoutes.js — CORREGIDO v2
// =====================================================
import express from 'express';
import multer from 'multer';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { getProducts } from '../controllers/productController.js';
import { createOrder } from '../controllers/orderController.js';
import { getStoreConfig, sanitizePublicConfig } from '../controllers/storeController.js';
import { checkRateLimit } from '../middlewares/rateLimit.js';
import { getClientIp } from '../../security.js';
import { supabase } from '../config/supabase.js';
import { isExpiredSubscription, isStorePubliclyAvailable } from '../utils/subscription.js';
import { requireSupabaseAuth } from '../middlewares/supabaseAuth.js';
import { getAdminSession, getAdminSessionToken } from '../middlewares/auth.js';
import { getSentinelaTraceContext } from '../services/sentinelaTracing.js';

import { recordSentinelaEvent, recordSentinelaAgentEvent, recordSentinelaAgentConversationEvent } from '../services/sentinela.js';
import { getStorePlanEntitlements } from '../services/planEntitlements.js';
import { getPlanBasePrice, getPublicPlanCommercialConditions } from '../services/planCommercialConfig.js';
import { runtimeConfig } from '../config/runtime.js';
import { generateCatalogReply, generateReservationReply, generatePlatformReply } from '../services/agentConversationEngine.js';
import servicePurchaseRoutes from './servicePurchaseRoutes.js';

async function getAgentAccessibleStore(req, storeId, columns = 'id') {
    let query = supabase.from('stores').select(columns).eq('id', storeId);
    if (req.isCentralAdmin !== true) query = query.eq('owner_id', req.user.id);
    return query.maybeSingle();
}


const renewalReceiptUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 2, parts: 3 },
    fileFilter: (_req, file, cb) => {
        const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
        cb(allowed.has(file.mimetype) ? null : new Error('UNSUPPORTED_RECEIPT_TYPE'), allowed.has(file.mimetype));
    }
});

function parseRenewalReceiptUpload(req, res, next) {
    renewalReceiptUpload.single('comprobante')(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: 'El comprobante supera el límite de 8 MB.' });
        if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE' ||
            error.code === 'LIMIT_FIELD_COUNT' || error.code === 'LIMIT_PART_COUNT') {
            return res.status(400).json({ success: false, error: 'La solicitud contiene campos o archivos no permitidos.' });
        }
        if (error.message === 'UNSUPPORTED_RECEIPT_TYPE') return res.status(415).json({ success: false, error: 'Formato no permitido. Envía JPG, PNG, WEBP o PDF.' });
        return res.status(400).json({ success: false, error: 'No se pudo procesar el comprobante.' });
    });
}

function detectRenewalReceiptType(file) {
    const buffer = file?.buffer;
    if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
    const signatures = [
        { mime: 'image/jpeg', ext: 'jpg', ok: buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
        { mime: 'image/png', ext: 'png', ok: buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
        { mime: 'image/webp', ext: 'webp', ok: buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP' },
        { mime: 'application/pdf', ext: 'pdf', ok: buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-' }
    ];
    return signatures.find(item => item.mime === file.mimetype && item.ok) || null;
}

const PAYMENT_RECEIPT_BUCKET = 'payment-receipts';

const router = express.Router();
router.use('/servicios-adicionales', servicePurchaseRoutes);

const platformAssistantAttempts = new Map();
function limitPlatformAssistant(req, res, next) {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const now = Date.now();
    let attempt = platformAssistantAttempts.get(ip);
    if (!attempt || attempt.resetAt <= now) {
        if (platformAssistantAttempts.size >= 10000) {
            for (const [key, value] of platformAssistantAttempts) {
                if (value.resetAt <= now) platformAssistantAttempts.delete(key);
            }
        }
        if (platformAssistantAttempts.size >= 10000) {
            res.setHeader('Retry-After', '60');
            return res.status(429).json({ success: false, error: 'Asistente temporalmente ocupado. Intenta más tarde.' });
        }
        attempt = { count: 0, resetAt: now + 60_000 };
    }
    if (attempt.count >= 20) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))));
        return res.status(429).json({ success: false, error: 'Has enviado demasiadas preguntas. Espera un minuto.' });
    }
    attempt.count += 1;
    platformAssistantAttempts.set(ip, attempt);
    return next();
}


// Límite persistente para consultas públicas de seguimiento. Se limita por IP
// y por hash del código para frenar enumeración sin almacenar códigos en claro.
async function limitOrderTracking(req, res, next) {
    const secret = runtimeConfig.sentinelaVisitorSecret || '';
    const ip = getClientIp(req);
    const code = typeof req.query?.codigo === 'string' ? req.query.codigo.trim().toUpperCase() : '';
    const store = typeof req.query?.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!/^[a-f0-9]{64}$/i.test(secret) || !ip || ip === 'unknown' ||
        !/^[A-F0-9]{16}$/.test(code) || !/^[a-zA-Z0-9_-]{1,80}$/.test(store)) {
        return res.status(400).json({ success: false, error: 'Código o tienda inválidos.' });
    }
    try {
        for (const [kind, identity] of [['ip', ip], ['code', code + ':' + store]]) {
            const bucketHash = createHmac('sha256', secret)
                .update('sentinela-rate-limit:order-tracking:' + kind + ':' + identity)
                .digest('hex');
            const { data, error } = await supabase.rpc('consume_security_rate_limit', {
                p_bucket_hash: bucketHash,
                p_action: 'order-tracking:' + kind,
                p_window_seconds: 3600,
                p_max_requests: kind === 'ip' ? 60 : 20
            });
            if (error) throw error;
            const result = Array.isArray(data) ? data[0] : data;
            if (!result || typeof result.allowed !== 'boolean') throw new Error('INVALID_RATE_LIMIT_RESPONSE');
            if (!result.allowed) {
                const retryAfter = Math.max(1, Number.parseInt(result.retry_after_seconds, 10) || 1);
                res.setHeader('Retry-After', String(retryAfter));
                return res.status(429).json({ success: false, error: 'Demasiadas consultas. Intenta más tarde.', retry_after: retryAfter });
            }
        }
        return next();
    } catch (error) {
        console.error('[orders] No se pudo limitar el seguimiento:', error?.code || 'ORDER_TRACKING_RATE_LIMIT_FAILED');
        return res.status(503).json({ success: false, error: 'El seguimiento no está disponible temporalmente.' });
    }
}

// Límite persistente de valoraciones. La autenticación se ejecuta antes
// para impedir que solicitudes anónimas consuman la cuota de los miembros.
async function limitProductRating(req, res, next) {
    const secret = runtimeConfig.sentinelaVisitorSecret || '';
    const ip = getClientIp(req);
    const store = typeof req.body?.tienda === 'string' ? req.body.tienda.slice(0, 80) : 'invalid';
    const userId = typeof req.user?.id === 'string' ? req.user.id : '';

    if (!/^[a-f0-9]{64}$/i.test(secret) || !ip || ip === 'unknown' || !userId) {
        return res.status(503).json({
            success: false,
            error: 'Protección temporalmente no disponible. Intenta nuevamente.'
        });
    }

    const buckets = [
        ['ip', ip],
        ['member', userId]
    ];

    try {
        for (const [kind, identity] of buckets) {
            const bucketHash = createHmac('sha256', secret)
                .update('sentinela-rate-limit:product-ratings:' + kind + ':' + identity + ':' + store)
                .digest('hex');
            const { data, error } = await supabase.rpc('consume_security_rate_limit', {
                p_bucket_hash: bucketHash,
                p_action: 'product-ratings:' + kind,
                p_window_seconds: 3600,
                p_max_requests: 30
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
                    error: 'Has enviado demasiadas valoraciones. Intenta más tarde.',
                    retry_after: retryAfter
                });
            }
        }
        return next();
    } catch (error) {
        console.error('[Sentinela] No se pudo aplicar el límite persistente de valoraciones:', error?.code || 'RATING_RATE_LIMIT_FAILED');
        return res.status(503).json({
            success: false,
            error: 'No se pudo verificar el límite de seguridad. Intenta nuevamente.'
        });
    }
}

// Información pública de contacto de Tienda-fg. Nunca devolver el JSON global completo.
router.get('/platform-info', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    try {
        const { data, error } = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
        if (error) throw error;
        const raw = data?.tasas?._platform_contact;
        const contact = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const result = {};
        const phone = typeof contact.phone === 'string' ? contact.phone.trim() : '';
        const email = typeof contact.email === 'string' ? contact.email.trim().toLowerCase() : '';
        const whatsapp = typeof contact.whatsapp === 'string' ? contact.whatsapp.trim() : '';
        if (phone.length <= 30 && (!phone || /^[+0-9().\s-]{7,30}$/.test(phone))) result.phone = phone;
        if (email.length <= 254 && (!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) result.email = email;
        const whatsappDigits = whatsapp.replace(/\D/g, '');
        if (whatsapp.length <= 30 && (!whatsapp || (whatsappDigits.length >= 7 && whatsappDigits.length <= 15))) result.whatsapp = whatsapp;
        for (const key of ['website', 'instagram', 'facebook', 'tiktok', 'portfolio']) {
            if (typeof contact[key] !== 'string' || contact[key].length > 2048) continue;
            try {
                const url = new URL(contact[key]);
                if (url.protocol === 'https:' && !url.username && !url.password) result[key] = url.href;
            } catch (_) {}
        }
        return res.json(result);
    } catch (error) {
        return res.status(500).json({ error: 'No se pudo cargar la información de contacto' });
    }
});



router.get('/platform-homepage', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        const { data: homepage, error: homepageError } = await supabase.from('platform_homepage')
            .select('eyebrow,hero_title,hero_description,hero_image_url,featured_store_ids')
            .eq('id', 1).maybeSingle();
        if (homepageError) throw homepageError;
        const manualIds = Array.isArray(homepage?.featured_store_ids) ? homepage.featured_store_ids.slice(0, 3) : [];
        const { data: candidateStores, error: storesError } = await supabase.from('stores')
            .select('id,nombre,descripcion,icono,activa,pausada,estado_pago,fecha_vencimiento,configuracion')
            .order('nombre', { ascending: true });
        if (storesError) throw storesError;
        const publicStores = (candidateStores || []).filter(store => isStorePubliclyAvailable(store));
        const promotedIds = [];
        // Limita la concurrencia para no lanzar una consulta por tienda de forma simultánea.
        for (let offset = 0; offset < publicStores.length; offset += 10) {
            const batch = publicStores.slice(offset, offset + 10);
            const entitlements = await Promise.all(batch.map(store => getStorePlanEntitlements(supabase, store.id)));
            batch.forEach((store, index) => {
                if (entitlements[index].features?.ofc_promotion === true) promotedIds.push(store.id);
            });
        }
        // Las tiendas con promoción pagada se incorporan automáticamente.
        // La selección manual del Admin Central se conserva y ambas listas se combinan sin duplicados.
        const featuredIds = [...new Set([...promotedIds, ...manualIds])];
        const byId = new Map(publicStores.map(store => [store.id, store]));
        const toPublicStore = store => ({
            id: store.id,
            name: String(store.nombre || 'Tienda').slice(0, 120),
            description: String(store.descripcion || '').slice(0, 300),
            icon: String(store.icono || '🛍️').slice(0, 12),
            type: store.configuracion?.tipo === 'reserva' ? 'RESERVAS ONLINE' : 'E-COMMERCE & RETAIL',
            image: (() => { const branding = store.configuracion?.branding || {}; const raw = branding.owner_image_url || branding.logo_url; if (typeof raw !== 'string' || raw.length > 2048) return ''; try { const parsed = new URL(raw); return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : ''; } catch { return ''; } })(),
            tagline: String(store.configuracion?.branding?.tagline || '').slice(0, 140),
            url: '/tienda/' + encodeURIComponent(store.id)
        });
        const featuredStores = featuredIds.map(id => byId.get(id)).filter(Boolean).map(toPublicStore);
        // Separar promoción pagada de la selección manual de portada: el menú de
        // tiendas y el modal de reservas solo deben mostrar promociones activas.
        const promotedStores = promotedIds.map(id => byId.get(id)).filter(Boolean).map(toPublicStore);
        return res.json({
            success: true,
            homepage: homepage ? {
                eyebrow: homepage.eyebrow,
                heroTitle: homepage.hero_title,
                heroDescription: homepage.hero_description,
                heroImageUrl: homepage.hero_image_url
            } : null,
            featuredStores,
            promotedStores
        });
    } catch (error) {
        console.error('[PlatformHomepage] No se pudo cargar:', error?.code || 'PLATFORM_HOMEPAGE_READ_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar la portada institucional.' });
    }
});

router.post('/platform-assistant', limitPlatformAssistant, async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 500) {
        return res.status(400).json({ success: false, error: 'Escribe una pregunta de hasta 500 caracteres.' });
    }
    if (!isSameOriginAgentRequest(req)) {
        return res.status(403).json({ success: false, error: 'Origen no permitido.' });
    }
    try {
        const reply = generatePlatformReply(message);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, agent: 'Centinela', mode: 'platform_rules_v1', reply });
    } catch (error) {
        console.error('[PlatformAssistant] No se pudo responder:', error?.code || 'PLATFORM_ASSISTANT_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo procesar la consulta. Inténtalo nuevamente.' });
    }
});


const sentinelaEventBuckets = new Map();
function limitSentinelaTelemetry(req, res, next) {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const now = Date.now();
    let bucket = sentinelaEventBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
        if (sentinelaEventBuckets.size >= 10000) {
            for (const [key, value] of sentinelaEventBuckets) {
                if (value.resetAt <= now) sentinelaEventBuckets.delete(key);
            }
        }
        if (sentinelaEventBuckets.size >= 10000) {
            res.setHeader('Retry-After', '60');
            return res.status(429).json({ success: false, error: 'Telemetría temporalmente ocupada.' });
        }
        bucket = { count: 0, resetAt: now + 60 * 1000 };
    }
    if (bucket.count >= 60) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
        return res.status(429).json({ success: false, error: 'Límite de telemetría alcanzado.' });
    }
    bucket.count += 1;
    sentinelaEventBuckets.set(ip, bucket);
    return next();
}

router.post('/sentinela/event', limitSentinelaTelemetry, async (req, res) => {
    try {
        // La telemetría puede ser pública, pero la identidad nunca se acepta
        // desde req.body: se obtiene exclusivamente de una sesión validada.
        let identity = { verified: false, actorUserId: null, actorRole: null, sessionId: null };
        const authorization = String(req.headers.authorization || '');
        const token = getAdminSessionToken(req) || authorization.match(/^Bearer\s+([A-Za-z0-9._-]{40,1024})$/i)?.[1] || null;
        if (token) {
            const adminSession = await getAdminSession(token);
            if (adminSession) {
                const digest = createHash('sha256').update('sentinela-admin-session:' + adminSession.nonce).digest('hex').slice(0, 32);
                const sessionId = digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-4' + digest.slice(13, 16) + '-a' + digest.slice(17, 20) + '-' + digest.slice(20);
                identity = { verified: true, actorUserId: null, actorRole: 'superadmin', sessionId };
            } else {
                const { data, error } = await supabase.auth.getUser(token);
                if (!error && data?.user?.id) {
                    let verifiedSessionId = null;
                    try {
                        const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
                        if (typeof claims.session_id === 'string' &&
                            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.session_id)) {
                            verifiedSessionId = claims.session_id;
                        }
                    } catch { /* La identidad de usuario sigue verificada; no confiar en sessionId del cliente. */ }
                    identity = {
                        verified: true,
                        actorUserId: data.user.id,
                        actorRole: 'authenticated_user',
                        sessionId: verifiedSessionId || randomUUID()
                    };
                }
            }
        }

        // La identidad anónima solo se acepta si el middleware verificó la
        // cookie firmada del visitante. El sessionId del body nunca autentica.
        const traceContext = getSentinelaTraceContext();
        if (!identity.verified && traceContext?.anonymousVisitorHash && traceContext?.visitorSession) {
            identity = {
                verified: false,
                actorUserId: null,
                actorRole: null,
                sessionId: traceContext.visitorSession
            };
        }
        if (!identity.sessionId || (!identity.verified && !traceContext?.anonymousVisitorHash)) {
            return res.status(401).json({
                success: false,
                error: 'La telemetría requiere una sesión verificada o una identidad anónima firmada.',
                code: 'SENTINELA_SESSION_REQUIRED'
            });
        }

        const result = await recordSentinelaEvent(supabase, {
            ...req.body,
            sessionId: identity.sessionId,
            identityVerified: identity.verified,
            actorUserId: identity.actorUserId,
            actorRole: identity.actorRole
        });
        if (!result.ok) return res.status(result.status || 400).json({ success: false, error: result.error });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, ignored: result.ignored === true });
    } catch (error) {
        console.error('[Sentinela] No se pudo registrar telemetría:', error.code || 'TELEMETRY_WRITE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo registrar el evento.' });
    }
});

// Registro y ciclo de vida del agente aislado por tienda. El runtime sigue deshabilitado.

const publicAgentSessionAttempts = new Map();
const PUBLIC_AGENT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function publicAgentCookieName(tienda) { return 'np_agent_' + tienda; }

function readRequestCookie(req, name) {
    const prefix = name + '=';
    const part = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    if (!part) return null;
    try { return decodeURIComponent(part.slice(prefix.length)); } catch { return null; }
}

function publicAgentCookieOptions(req, tienda) {
    return {
        httpOnly: true,
        secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
        sameSite: 'lax',
        path: '/api/agente/public/' + tienda,
        maxAge: PUBLIC_AGENT_SESSION_TTL_MS
    };
}

function isSameOriginAgentRequest(req) {
    const origin = req.get('origin');
    if (!origin) return false;
    try { return new URL(origin).origin === req.protocol + '://' + req.get('host'); }
    catch { return false; }
}

async function getPublicStorefrontAgentContext(tienda) {
    const entitlements = await getStorePlanEntitlements(supabase, tienda);
    if (!entitlements.exists || entitlements.features?.whatsapp_agent !== true) return null;
    const { data: store, error: storeError } = await supabase.from('stores')
        .select('id,owner_id,configuracion,activa,pausada,estado_pago,fecha_vencimiento').eq('id', tienda).maybeSingle();
    if (storeError) throw storeError;
    if (!store?.owner_id || !isStorePubliclyAvailable(store)) return null;
    const { data: agent, error: agentError } = await supabase.from('store_agents')
        .select('agent_id,store_id,status,display_name,web_chat_enabled')
        .eq('store_id', tienda).maybeSingle();
    if (agentError) throw agentError;
    if (!agent || agent.status !== 'registered' || agent.web_chat_enabled !== true) return null;
    return { store, agent };
}

function allowPublicAgentSession(req, res, tienda) {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 128);
    const key = ip + ':' + tienda;
    const now = Date.now();
    let attempt = publicAgentSessionAttempts.get(key);
    if (!attempt || attempt.resetAt <= now) {
        if (publicAgentSessionAttempts.size >= 10000) {
            for (const [trackedKey, value] of publicAgentSessionAttempts) {
                if (value.resetAt <= now) publicAgentSessionAttempts.delete(trackedKey);
            }
        }
        if (publicAgentSessionAttempts.size >= 10000) {
            res.setHeader('Retry-After', '60');
            res.status(429).json({ success: false, error: 'Servicio de conversación ocupado. Intenta más tarde.' });
            return false;
        }
        attempt = { count: 0, resetAt: now + 15 * 60 * 1000 };
    }
    if (attempt.count >= 5) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))));
        res.status(429).json({ success: false, error: 'Demasiadas sesiones nuevas. Intenta más tarde.' });
        return false;
    }
    attempt.count += 1;
    publicAgentSessionAttempts.set(key, attempt);
    return true;
}

router.get('/agente/public/:tienda/config', async (req, res) => {
    const tienda = req.params.tienda;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) return res.status(400).json({ success: false, enabled: false });
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        const context = await getPublicStorefrontAgentContext(tienda);
        return res.json({ success: true, enabled: Boolean(context), agentName: context?.agent?.display_name || 'Asistente de la tienda' });
    } catch (error) {
        console.error('[PublicStoreAgent] No se pudo consultar disponibilidad:', error.code || 'PUBLIC_AGENT_CONFIG_FAILED');
        return res.status(503).json({ success: false, enabled: false });
    }
});

router.post('/agente/public/:tienda/session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    const tienda = req.params.tienda;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) return res.status(400).json({ success: false, error: 'Tienda inválida.' });
    if (!isSameOriginAgentRequest(req)) return res.status(403).json({ success: false, error: 'Origen no permitido.' });
    try {
        const context = await getPublicStorefrontAgentContext(tienda);
        if (!context) return res.status(404).json({ success: false, error: 'La atención web no está disponible.' });
        const cookieName = publicAgentCookieName(tienda);
        const currentToken = readRequestCookie(req, cookieName);
        if (currentToken && /^[A-Za-z0-9_-]{40,100}$/.test(currentToken)) {
            const currentHash = createHash('sha256').update(currentToken).digest('hex');
            const { data: existing, error: existingError } = await supabase.from('agent_visitor_sessions')
                .select('id,conversation_id').eq('token_hash', currentHash).eq('store_id', tienda)
                .eq('agent_id', context.agent.agent_id).eq('owner_user_id', context.store.owner_id)
                .gt('expires_at', new Date().toISOString()).maybeSingle();
            if (existingError) throw existingError;
            if (existing) {
                const { data: history, error: historyError } = await supabase.from('agent_messages')
                    .select('id,sender_role,content,intent,created_at')
                    .eq('conversation_id', existing.conversation_id).eq('store_id', tienda)
                    .eq('agent_id', context.agent.agent_id)
                    .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(60);
                if (historyError) throw historyError;
                return res.json({ success: true, mode: 'storefront_web', messages: (history || []).map(serializeAgentMessage) });
            }
        }
        if (!allowPublicAgentSession(req, res, tienda)) return;
        const { data: conversation, error: conversationError } = await supabase.from('agent_conversations')
            .insert({
                store_id: tienda, agent_id: context.agent.agent_id, owner_user_id: context.store.owner_id,
                channel: 'storefront_web', status: 'active', title: 'Atención web · Visitante'
            }).select('id').single();
        if (conversationError) throw conversationError;
        const token = randomBytes(32).toString('base64url');
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const expiresAt = new Date(Date.now() + PUBLIC_AGENT_SESSION_TTL_MS).toISOString();
        const { error: sessionError } = await supabase.from('agent_visitor_sessions').insert({
            store_id: tienda, agent_id: context.agent.agent_id, owner_user_id: context.store.owner_id,
            conversation_id: conversation.id, token_hash: tokenHash, expires_at: expiresAt
        });
        if (sessionError) {
            await supabase.from('agent_conversations').delete().eq('id', conversation.id).eq('store_id', tienda);
            throw sessionError;
        }
        res.cookie(cookieName, token, publicAgentCookieOptions(req, tienda));
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, mode: 'storefront_web', messages: [] });
    } catch (error) {
        console.error('[PublicStoreAgent] No se pudo iniciar sesión:', error.code || 'PUBLIC_AGENT_SESSION_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo iniciar la conversación.' });
    }
});

router.post('/agente/public/:tienda/messages', async (req, res) => {
    const tienda = req.params.tienda;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const requestId = typeof req.body?.request_id === 'string' ? req.body.request_id : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) || !AGENT_CONVERSATION_UUID_RE.test(requestId) || !message || message.length > 1000) {
        return res.status(400).json({ success: false, error: 'Mensaje o tienda inválidos.' });
    }
    if (!isSameOriginAgentRequest(req)) return res.status(403).json({ success: false, error: 'Origen no permitido.' });
    try {
        const context = await getPublicStorefrontAgentContext(tienda);
        if (!context) return res.status(404).json({ success: false, error: 'La atención web no está disponible.' });
        const token = readRequestCookie(req, publicAgentCookieName(tienda));
        if (!token || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) {
            return res.status(401).json({ success: false, error: 'La sesión de conversación expiró. Vuelve a abrir el chat.' });
        }
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const { data: session, error: sessionError } = await supabase.from('agent_visitor_sessions')
            .select('id,conversation_id,owner_user_id,expires_at')
            .eq('token_hash', tokenHash).eq('store_id', tienda).eq('agent_id', context.agent.agent_id)
            .eq('owner_user_id', context.store.owner_id).gt('expires_at', new Date().toISOString()).maybeSingle();
        if (sessionError) throw sessionError;
        if (!session) return res.status(401).json({ success: false, error: 'La sesión de conversación expiró. Vuelve a abrir el chat.' });
        const { data: quotaAllowed, error: quotaError } = await supabase.rpc('consume_agent_visitor_message_quota', {
            p_session_id: session.id, p_store_id: tienda, p_token_hash: tokenHash
        });
        if (quotaError) throw quotaError;
        if (quotaAllowed !== true) {
            res.setHeader('Retry-After', '60');
            return res.status(429).json({ success: false, error: 'Has alcanzado el límite de mensajes. Espera un minuto.' });
        }
        const { data: conversation, error: conversationError } = await supabase.from('agent_conversations')
            .select('id,status').eq('id', session.conversation_id).eq('store_id', tienda)
            .eq('agent_id', context.agent.agent_id).eq('owner_user_id', context.store.owner_id)
            .eq('channel', 'storefront_web').maybeSingle();
        if (conversationError) throw conversationError;
        if (!conversation || conversation.status !== 'active') {
            return res.status(409).json({ success: false, error: 'Esta conversación ya no está activa.' });
        }
        const result = await processAgentConversationMessage({
            tienda, conversationId: session.conversation_id, agent: context.agent,
            message, requestId, channel: 'storefront_web', storeConfig: context.store.configuracion || {}
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true, duplicate: result.duplicate, mode: 'storefront_web',
            engine: context.store.configuracion?.tipo === 'reserva' ? 'reservation_rules_v1' : 'catalog_rules_v1', sentinelaRecorded: result.sentinelaRecorded,
            messages: result.messages.map(serializeAgentMessage)
        });
    } catch (error) {
        console.error('[PublicStoreAgent] No se pudo procesar mensaje:', error.code || 'PUBLIC_AGENT_MESSAGE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo procesar el mensaje. Inténtalo nuevamente.' });
    }
});

router.get('/mi-tienda/agente', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
        return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
    }
    try {
        const entitlements = await getStorePlanEntitlements(supabase, tienda, req.isCentralAdmin === true ? null : req.user.id);
        if (!entitlements.exists) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
        const { data: agent, error } = await supabase.from('store_agents')
            .select('agent_id,store_id,status,display_name,agent_version,runtime_enabled,web_chat_enabled,settings,created_at,updated_at,last_activity_at')
            .eq('store_id', tienda).maybeSingle();
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        return res.json({
            success: true,
            eligible: entitlements.features?.whatsapp_agent === true,
            planId: entitlements.planId,
            agent: agent ? {
                id: agent.agent_id, storeId: agent.store_id, status: agent.status,
                displayName: agent.display_name, version: agent.agent_version,
                runtimeEnabled: agent.runtime_enabled === true,
                webChatEnabled: agent.web_chat_enabled === true,
                whatsappMode: ['automatic', 'manual', 'paused'].includes(agent.settings?.whatsapp_mode) ? agent.settings.whatsapp_mode : 'paused',
                whatsappConnected: false,
                createdAt: agent.created_at, updatedAt: agent.updated_at,
                lastActivityAt: agent.last_activity_at
            } : null,
            runtime: agent ? 'internal_test' : 'not_implemented',
            testConversationEnabled: Boolean(agent && agent.status === 'registered' && entitlements.features?.whatsapp_agent === true)
        });
    } catch (error) {
        console.error('[StoreAgent] No se pudo consultar el agente:', error.code || 'AGENT_LOOKUP_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo consultar el agente de esta tienda' });
    }
});

router.post('/mi-tienda/agente', requireSupabaseAuth, async (req, res) => {
    if (req.isCentralAdmin !== true) {
        return res.status(403).json({ success: false, error: 'El registro y la activación del agente se gestionan desde Administración Central.' });
    }
    const tienda = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
        return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
    }
    try {
        const entitlements = await getStorePlanEntitlements(supabase, tienda, req.isCentralAdmin === true ? null : req.user.id);
        if (!entitlements.exists) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
        if (entitlements.features?.whatsapp_agent !== true) {
            return res.status(403).json({ success: false, code: 'PLAN_FEATURE_REQUIRED', error: 'El agente WhatsApp requiere un plan Premium activo y pagado.' });
        }
        const { data: store, error: storeError } = await getAgentAccessibleStore(req, tienda, 'nombre,configuracion');
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });

        const { data: inserted, error: insertError } = await supabase.from('store_agents')
            .insert({
                store_id: tienda,
                status: 'registered',
                display_name: (String(store.nombre || tienda) + (store.configuracion?.tipo === 'reserva' ? ' · Reservas' : ' · Ventas')).slice(0, 80),
                runtime_enabled: false,
                web_chat_enabled: true,
                settings: {}
            })
            .select('agent_id,store_id,status,display_name,agent_version,runtime_enabled,web_chat_enabled,created_at,updated_at,last_activity_at')
            .maybeSingle();

        let agent = inserted;
        let created = Boolean(inserted);
        if (insertError?.code === '23505') {
            const existing = await supabase.from('store_agents')
                .select('agent_id,store_id,status,display_name,agent_version,runtime_enabled,web_chat_enabled,created_at,updated_at,last_activity_at')
                .eq('store_id', tienda).maybeSingle();
            if (existing.error) throw existing.error;
            agent = existing.data;
            created = false;
        } else if (insertError) {
            throw insertError;
        }
        if (!agent) throw new Error('AGENT_REGISTRATION_EMPTY');

        let sentinelaRecorded = true;
        if (created) {
            try {
                await recordSentinelaAgentEvent(supabase, {
                    event: 'agent_registered', storeId: tienda, agentId: agent.agent_id,
                    actorUserId: req.user.id, storeName: store.nombre
                });
            } catch (telemetryError) {
                sentinelaRecorded = false;
                console.error('[StoreAgent] Registro Centinela pendiente:', telemetryError.code || 'AGENT_TELEMETRY_FAILED');
            }
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.status(created ? 201 : 200).json({
            success: true, created, eligible: true, sentinelaRecorded,
            agent: {
                id: agent.agent_id, storeId: agent.store_id, status: agent.status,
                displayName: agent.display_name, version: agent.agent_version,
                runtimeEnabled: agent.runtime_enabled === true,
                webChatEnabled: agent.web_chat_enabled === true,
                whatsappMode: 'paused',
                whatsappConnected: false,
                createdAt: agent.created_at, updatedAt: agent.updated_at,
                lastActivityAt: agent.last_activity_at
            },
            runtime: 'internal_test',
            testConversationEnabled: true
        });
    } catch (error) {
        console.error('[StoreAgent] No se pudo registrar el agente:', error.code || 'AGENT_REGISTER_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo registrar el agente de esta tienda' });
    }
});

router.patch('/mi-tienda/agente', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
    const action = req.body?.action;
    const allowedActions = ['pause', 'resume', 'web_enable', 'web_disable', 'whatsapp_auto', 'whatsapp_manual', 'whatsapp_paused'];
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) || !allowedActions.includes(action)) {
        return res.status(400).json({ success: false, error: 'Acción o tienda inválida' });
    }
    try {
        const entitlements = await getStorePlanEntitlements(supabase, tienda, req.isCentralAdmin === true ? null : req.user.id);
        if (!entitlements.exists) return res.status(403).json({ success: false, error: 'No autorizado para esta tienda' });
        if (entitlements.features?.whatsapp_agent !== true) {
            return res.status(403).json({ success: false, code: 'PLAN_FEATURE_REQUIRED', error: 'El agente requiere un plan Premium activo y pagado.' });
        }
        const isWebAction = action === 'web_enable' || action === 'web_disable';
        const isWhatsAppModeAction = action === 'whatsapp_auto' || action === 'whatsapp_manual' || action === 'whatsapp_paused';
        const update = action === 'pause'
            ? { status: 'paused', updated_at: new Date().toISOString() }
            : action === 'resume'
                ? { status: 'registered', updated_at: new Date().toISOString() }
                : isWhatsAppModeAction ? null : { web_chat_enabled: action === 'web_enable', updated_at: new Date().toISOString() };
        let query;
        if (isWhatsAppModeAction) {
            const currentSettings = await supabase.from('store_agents').select('settings,status').eq('store_id', tienda).maybeSingle();
            if (currentSettings.error) throw currentSettings.error;
            if (!currentSettings.data) return res.status(404).json({ success: false, error: 'Primero debes registrar el agente.' });
            if (currentSettings.data.status !== 'registered') return res.status(409).json({ success: false, error: 'Reanuda el agente antes de cambiar su modo.' });
            const whatsappMode = action === 'whatsapp_auto' ? 'automatic' : action === 'whatsapp_manual' ? 'manual' : 'paused';
            const mergedSettings = { ...(currentSettings.data.settings || {}), whatsapp_mode: whatsappMode };
            query = supabase.from('store_agents').update({ settings: mergedSettings, updated_at: new Date().toISOString() })
                .eq('store_id', tienda).eq('status', 'registered');
        } else {
            query = supabase.from('store_agents').update(update).eq('store_id', tienda);
        }
        if (action === 'pause') query = query.eq('status', 'registered');
        if (action === 'resume') query = query.eq('status', 'paused');
        if (isWebAction) query = query.eq('status', 'registered');
        const { data: agent, error } = await query
            .select('agent_id,store_id,status,display_name,agent_version,runtime_enabled,web_chat_enabled,created_at,updated_at,last_activity_at')
            .maybeSingle();
        if (error) throw error;
        if (!agent) {
            const current = await supabase.from('store_agents')
                .select('agent_id,status,web_chat_enabled').eq('store_id', tienda).maybeSingle();
            if (current.error) throw current.error;
            if (!current.data) return res.status(404).json({ success: false, error: 'Primero debes registrar el agente.' });
            if (['disabled', 'suspended'].includes(current.data.status)) {
                return res.status(409).json({ success: false, error: 'El estado actual del agente no permite esta acción.' });
            }
            if (isWebAction && current.data.status !== 'registered') {
                return res.status(409).json({ success: false, error: 'Reanuda el agente antes de activar la atención web.' });
            }
            const alreadyApplied = action === 'pause' ? current.data.status === 'paused'
                : action === 'resume' ? current.data.status === 'registered'
                    : action === 'web_enable' ? current.data.web_chat_enabled === true
                        : action === 'web_disable' ? current.data.web_chat_enabled === false : false;
            if (alreadyApplied) return res.status(200).json({ success: true, unchanged: true, agent: { id: current.data.agent_id, status: current.data.status, webChatEnabled: current.data.web_chat_enabled === true } });
            return res.status(409).json({ success: false, error: 'No se pudo aplicar el cambio solicitado.' });
        }

        let sentinelaRecorded = true;
        try {
            const event = action === 'pause' ? 'agent_paused'
                : action === 'resume' ? 'agent_resumed'
                    : action === 'web_enable' ? 'agent_web_chat_enabled'
                        : action === 'web_disable' ? 'agent_web_chat_disabled'
                            : action === 'whatsapp_auto' ? 'agent_whatsapp_mode_automatic'
                                : action === 'whatsapp_manual' ? 'agent_whatsapp_mode_manual' : 'agent_whatsapp_mode_paused';
            const telemetryResult = await recordSentinelaAgentEvent(supabase, {
                event, storeId: tienda, agentId: agent.agent_id, actorUserId: req.user.id
            });
            if (!telemetryResult?.ok) {
                sentinelaRecorded = false;
                console.error('[StoreAgent] Evento rechazado por Centinela:', event);
            }
        } catch (telemetryError) {
            sentinelaRecorded = false;
            console.error('[StoreAgent] Cambio de estado sin telemetría:', telemetryError.code || 'AGENT_TELEMETRY_FAILED');
        }
        return res.json({
            success: true, sentinelaRecorded,
            agent: {
                id: agent.agent_id, storeId: agent.store_id, status: agent.status,
                displayName: agent.display_name, version: agent.agent_version,
                runtimeEnabled: agent.runtime_enabled === true,
                webChatEnabled: agent.web_chat_enabled === true,
                whatsappMode: isWhatsAppModeAction ? (action === 'whatsapp_auto' ? 'automatic' : action === 'whatsapp_manual' ? 'manual' : 'paused') : undefined,
                whatsappConnected: false,
                createdAt: agent.created_at, updatedAt: agent.updated_at,
                lastActivityAt: agent.last_activity_at
            },
            runtime: 'internal_test',
            testConversationEnabled: true
        });
    } catch (error) {
        console.error('[StoreAgent] No se pudo cambiar el estado:', error.code || 'AGENT_STATE_UPDATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cambiar el estado del agente' });
    }
});

const AGENT_CONVERSATION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const agentMessageAttempts = new Map();

async function getAgentConversationContext(req, tienda) {
    const entitlements = await getStorePlanEntitlements(supabase, tienda, req.isCentralAdmin === true ? null : req.user.id);
    if (!entitlements.exists) return { error: 'No autorizado para esta tienda', status: 403 };
    if (entitlements.features?.whatsapp_agent !== true) {
        return { error: 'El laboratorio conversacional requiere Premium activo y pagado.', status: 403 };
    }
    const { data: agent, error: agentError } = await supabase.from('store_agents')
        .select('agent_id,store_id,status,display_name,runtime_enabled')
        .eq('store_id', tienda).maybeSingle();
    if (agentError) throw agentError;
    if (!agent) return { error: 'Primero debes registrar el agente de esta tienda.', status: 404 };
    if (agent.status !== 'registered') return { error: 'El agente está pausado o requiere revisión.', status: 409 };
    const { data: store, error: storeError } = await getAgentAccessibleStore(req, tienda, 'nombre,configuracion');
    if (storeError) throw storeError;
    if (!store) return { error: 'No autorizado para esta tienda', status: 403 };
    return { entitlements, agent, store };
}

function allowAgentMessage(req, res, tienda) {
    const key = String(req.user.id) + ':' + tienda;
    const now = Date.now();
    let attempt = agentMessageAttempts.get(key);
    if (!attempt || attempt.resetAt <= now) {
        if (agentMessageAttempts.size >= 5000) {
            for (const [trackedKey, value] of agentMessageAttempts) {
                if (value.resetAt <= now) agentMessageAttempts.delete(trackedKey);
            }
        }
        if (agentMessageAttempts.size >= 5000) {
            res.setHeader('Retry-After', '60');
            res.status(429).json({ success: false, error: 'Laboratorio temporalmente ocupado.' });
            return false;
        }
        attempt = { count: 0, resetAt: now + 60 * 1000 };
    }
    if (attempt.count >= 20) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))));
        res.status(429).json({ success: false, error: 'Límite de mensajes de prueba alcanzado. Espera un minuto.' });
        return false;
    }
    attempt.count += 1;
    agentMessageAttempts.set(key, attempt);
    return true;
}

function serializeAgentMessage(message) {
    return {
        id: message.id,
        sender: message.sender_role,
        content: message.content,
        intent: message.intent || null,
        createdAt: message.created_at
    };
}

async function enqueueAgentOwnerNotification({ tienda, conversationId, requestId }) {
    const { error } = await supabase.from('communication_outbox').upsert({
        store_id: tienda,
        order_id: null,
        event_type: 'agent.message.received',
        channel: 'orchestrator',
        status: 'pending',
        idempotency_key: `agent:${tienda}:${conversationId}:${requestId}`,
        payload: { conversation_id: conversationId }
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true });
    if (error) throw error;
}

async function processAgentConversationMessage({ tienda, conversationId, agent, message, requestId, channel, actorUserId = null, storeConfig = {} }) {
    const { data: priorReply, error: priorReplyError } = await supabase.from('agent_messages')
        .select('id,sender_role,content,intent,created_at')
        .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id).eq('request_id', requestId).eq('sender_role', 'assistant').maybeSingle();
    if (priorReplyError) throw priorReplyError;
    if (priorReply) {
        const { data: priorUser, error: priorUserError } = await supabase.from('agent_messages')
            .select('id,sender_role,content,intent,created_at')
            .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id).eq('request_id', requestId).eq('sender_role', 'user').maybeSingle();
        if (priorUserError) throw priorUserError;
        if (channel === 'storefront_web' && priorUser) {
            await enqueueAgentOwnerNotification({ tienda, conversationId, requestId });
        }
        return { duplicate: true, messages: [priorUser, priorReply].filter(Boolean), sentinelaRecorded: true };
    }
    const { error: userInsertError } = await supabase.from('agent_messages').upsert({
        conversation_id: conversationId, store_id: tienda, agent_id: agent.agent_id,
        request_id: requestId, sender_role: 'user', content: message, metadata: { channel }
    }, { onConflict: 'conversation_id,request_id,sender_role', ignoreDuplicates: true });
    if (userInsertError) throw userInsertError;
    const { data: savedUser, error: savedUserError } = await supabase.from('agent_messages')
        .select('id,sender_role,content,intent,created_at')
        .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id).eq('request_id', requestId).eq('sender_role', 'user').single();
    if (savedUserError) throw savedUserError;
    const { data: recentMessages, error: recentMessagesError } = await supabase.from('agent_messages')
        .select('sender_role,metadata')
        .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(12);
    if (recentMessagesError) throw recentMessagesError;
    const lastAssistantMessage = (recentMessages || []).find(item => item.sender_role === 'assistant');
    const previousProductId = typeof lastAssistantMessage?.metadata?.matchedProductId === 'string' &&
        /^\d{1,20}$/.test(lastAssistantMessage.metadata.matchedProductId)
        ? lastAssistantMessage.metadata.matchedProductId : null;
    const isReservationStore = storeConfig?.tipo === 'reserva';
    const reply = isReservationStore
        ? await generateReservationReply({ supabase, storeId: tienda, agentName: agent.display_name, message, storeConfig })
        : await generateCatalogReply({ supabase, storeId: tienda, agentName: agent.display_name, message, contextProductId: previousProductId });
    const { error: assistantInsertError } = await supabase.from('agent_messages').upsert({
        conversation_id: conversationId, store_id: tienda, agent_id: agent.agent_id,
        request_id: requestId, sender_role: 'assistant', content: reply.content,
        intent: reply.intent,
        metadata: { channel, engine: isReservationStore ? 'reservation_rules_v1' : 'catalog_rules_v1', matchedProductId: reply.matchedProductId }
    }, { onConflict: 'conversation_id,request_id,sender_role', ignoreDuplicates: true });
    if (assistantInsertError) throw assistantInsertError;
    const { data: savedReply, error: savedReplyError } = await supabase.from('agent_messages')
        .select('id,sender_role,content,intent,created_at')
        .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id).eq('request_id', requestId).eq('sender_role', 'assistant').single();
    if (savedReplyError) throw savedReplyError;
    if (channel === 'storefront_web') {
        await enqueueAgentOwnerNotification({ tienda, conversationId, requestId });
    }
    const now = new Date().toISOString();
    const { error: updateConversationError } = await supabase.from('agent_conversations')
        .update({ last_message_at: now, updated_at: now })
        .eq('id', conversationId).eq('store_id', tienda).eq('agent_id', agent.agent_id);
    if (updateConversationError) throw updateConversationError;
    await supabase.from('store_agents').update({ last_activity_at: now })
        .eq('agent_id', agent.agent_id).eq('store_id', tienda);
    let sentinelaRecorded = true;
    for (const event of ['agent_message_received', 'agent_intent_detected', 'agent_response_generated']) {
        try {
            const telemetryResult = await recordSentinelaAgentConversationEvent(supabase, {
                event, storeId: tienda, agentId: agent.agent_id, conversationId,
                actorUserId, channel, intent: reply.intent, productId: reply.matchedProductId
            });
            if (!telemetryResult?.ok) {
                sentinelaRecorded = false;
                console.error('[AgentConversation] Centinela rechazó el evento:', event);
            }
        } catch (telemetryError) {
            sentinelaRecorded = false;
            console.error('[AgentConversation] Evento Centinela pendiente:', telemetryError.code || 'AGENT_TELEMETRY_FAILED');
        }
    }
    return { duplicate: false, messages: [savedUser, savedReply], sentinelaRecorded };
}

router.get('/mi-tienda/agente/conversaciones', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
    try {
        const context = await getAgentConversationContext(req, tienda);
        if (context.error) return res.status(context.status).json({ success: false, error: context.error });
        const { data, error } = await supabase.from('agent_conversations')
            .select('id,title,status,channel,last_message_at,created_at')
            .eq('store_id', tienda).eq('agent_id', context.agent.agent_id).eq('owner_user_id', req.user.id)
            .order('last_message_at', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false }).limit(20);
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, conversations: data || [], mode: 'internal_test' });
    } catch (error) {
        console.error('[AgentConversation] No se pudieron listar conversaciones:', error.code || 'AGENT_CONVERSATION_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron cargar las conversaciones.' });
    }
});

router.post('/mi-tienda/agente/conversaciones', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
    try {
        const context = await getAgentConversationContext(req, tienda);
        if (context.error) return res.status(context.status).json({ success: false, error: context.error });
        const { data, error } = await supabase.from('agent_conversations').insert({
            store_id: tienda,
            agent_id: context.agent.agent_id,
            owner_user_id: req.user.id,
            channel: 'internal_test',
            status: 'active',
            title: 'Prueba de conversación'
        }).select('id,title,status,channel,last_message_at,created_at').single();
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, conversation: data, mode: 'internal_test' });
    } catch (error) {
        console.error('[AgentConversation] No se pudo crear conversación:', error.code || 'AGENT_CONVERSATION_CREATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo iniciar la conversación de prueba.' });
    }
});

router.get('/mi-tienda/agente/conversaciones/:conversationId/mensajes', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    const conversationId = req.params.conversationId;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) || !AGENT_CONVERSATION_UUID_RE.test(conversationId)) {
        return res.status(400).json({ success: false, error: 'Tienda o conversación inválida.' });
    }
    try {
        const context = await getAgentConversationContext(req, tienda);
        if (context.error) return res.status(context.status).json({ success: false, error: context.error });
        const { data: conversation, error: conversationError } = await supabase.from('agent_conversations')
            .select('id').eq('id', conversationId).eq('store_id', tienda)
            .eq('agent_id', context.agent.agent_id).eq('owner_user_id', req.user.id).maybeSingle();
        if (conversationError) throw conversationError;
        if (!conversation) return res.status(404).json({ success: false, error: 'Conversación no encontrada.' });
        const { data, error } = await supabase.from('agent_messages')
            .select('id,sender_role,content,intent,created_at')
            .eq('conversation_id', conversationId).eq('store_id', tienda).eq('agent_id', context.agent.agent_id)
            .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(100);
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, messages: (data || []).map(serializeAgentMessage) });
    } catch (error) {
        console.error('[AgentConversation] No se pudieron cargar mensajes:', error.code || 'AGENT_MESSAGES_LIST_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron cargar los mensajes.' });
    }
});

router.post('/mi-tienda/agente/conversaciones/:conversationId/mensajes', requireSupabaseAuth, async (req, res) => {
    const tienda = typeof req.body?.tienda === 'string' ? req.body.tienda.trim() : '';
    const conversationId = req.params.conversationId;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const requestId = typeof req.body?.request_id === 'string' ? req.body.request_id : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) || !AGENT_CONVERSATION_UUID_RE.test(conversationId) ||
        !AGENT_CONVERSATION_UUID_RE.test(requestId) || !message || message.length > 1500) {
        return res.status(400).json({ success: false, error: 'Mensaje, identificador o tienda inválidos.' });
    }
    if (!allowAgentMessage(req, res, tienda)) return;
    try {
        const context = await getAgentConversationContext(req, tienda);
        if (context.error) return res.status(context.status).json({ success: false, error: context.error });
        const { data: conversation, error: conversationError } = await supabase.from('agent_conversations')
            .select('id,status,channel').eq('id', conversationId).eq('store_id', tienda)
            .eq('agent_id', context.agent.agent_id).eq('owner_user_id', req.user.id)
            .eq('channel', 'internal_test').maybeSingle();
        if (conversationError) throw conversationError;
        if (!conversation) return res.status(404).json({ success: false, error: 'Conversación no encontrada.' });
        if (conversation.status !== 'active') return res.status(409).json({ success: false, error: 'La conversación está cerrada.' });
        const result = await processAgentConversationMessage({
            tienda, conversationId, agent: context.agent, message, requestId,
            channel: 'internal_test', actorUserId: req.user.id, storeConfig: context.store.configuracion || {}
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({
            success: true, duplicate: result.duplicate, mode: 'internal_test',
            engine: context.store.configuracion?.tipo === 'reserva' ? 'reservation_rules_v1' : 'catalog_rules_v1', sentinelaRecorded: result.sentinelaRecorded,
            messages: result.messages.map(serializeAgentMessage)
        });
    } catch (error) {
        console.error('[AgentConversation] No se pudo procesar el mensaje:', error.code || 'AGENT_MESSAGE_PROCESS_FAILED');
        return res.status(503).json({ success: false, error: 'El agente no pudo procesar el mensaje. Puedes reintentar.' });
    }
});

router.get('/status', (req, res) => res.json({ online: true }));

router.get('/config', async (req, res) => {
    try {
        const { data, error } = await supabase.from('config')
            .select('moneda_base, tasas').eq('id', 1).maybeSingle();
        if (error) throw error;
        if (!data) return res.json({ moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } });
        const tasasRaw = data.tasas && typeof data.tasas === 'object' && !Array.isArray(data.tasas) ? data.tasas : {};
        const tasas = {};
        for (const currency of ['CUP', 'USD', 'EUR']) {
            const value = Number(tasasRaw[currency]);
            if (Number.isFinite(value) && value > 0 && value <= 100000000) tasas[currency] = value;
        }
        res.json({ moneda_base: ['CUP', 'USD', 'EUR'].includes(data.moneda_base) ? data.moneda_base : 'CUP', tasas });
    } catch (e) {
        res.json({ moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } });
    }
});

// 🚨 PÚBLICO: solo tiendas visibles (no pausadas, no canceladas, no vencidas)
router.get('/tiendas/info', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    try {
        const { data, error } = await supabase
            .from('stores')
            .select('id, nombre, descripcion, icono, activa, pausada, estado_pago, fecha_vencimiento')
            .order('nombre', { ascending: true });
        if (error) {
            console.error('[GET /api/tiendas/info] Error consultando tiendas:', error.code || 'SUPABASE_ERROR');
            throw error;
        }
        const visibles = (data || []).filter(t => {
            if (!t || typeof t.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(t.id)) return false;
            return isStorePubliclyAvailable(t);
        }).map(t => ({
            id: t.id,
            nombre: t.nombre || 'Tienda',
            descripcion: t.descripcion || '',
            icono: t.icono || '🛒',
            en_revision: t.activa === false
        }));
        return res.status(200).json(visibles);
    } catch (error) {
        return res.status(500).json({ error: 'No se pudieron cargar las tiendas. Inténtalo nuevamente.' });
    }
});

// 🚨 PÚBLICO: devuelve la tienda, o 403 si no está disponible.
//     El index usa esta señal para mostrar el banner correspondiente:
//       - inactiva:true  → "Tienda en revisión" (pendiente de liberación por el admin)
//       - pausada:true   → "Tienda pausada" (pausa manual del owner/admin)
//       - vencida        → "Tienda no disponible"
//       - cancelada      → "Tienda no disponible"
router.get('/tiendas/:id', async (req, res) => {
    try {
        if (typeof req.params.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(req.params.id)) return res.status(400).json({ error: 'Identificador de tienda inválido' });
        // 🚨 FIX: Marcar como no-cache para que cambios críticos (tipo venta ↔ reserva,
        // pausa, liberación) se reflejen siempre en el index sin servir versiones stale.
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');

        const { data, error } = await supabase.from('stores')
            .select('id, nombre, descripcion, icono, categorias, configuracion, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', req.params.id)
            .maybeSingle();
        if (error) {
            console.error('[GET /api/tiendas/:id] Error consultando tienda:', error.code || 'SUPABASE_ERROR');
            return res.status(500).json({ error: 'No se pudo consultar la tienda' });
        }
        if (!data) return res.status(404).json({ error: 'Tienda no encontrada' });
        if (data.activa !== true) return res.status(404).json({ error: 'Tienda no disponible' });

        const ahora = new Date();
        const vencida = isExpiredSubscription(data.fecha_vencimiento, ahora.getTime());

        if (data.pausada === true || data.estado_pago === 'cancelado' || vencida) {
            // 🚨 FIX: Calcular pausada_mensaje según el motivo real de indisponibilidad.
            // Cuando activa===false la tienda está pendiente de liberación por el admin,
            // NO está "pausada" por el dueño. El mensaje debe reflejar eso para que el
            // storefront no muestre "Volvemos pronto" cuando en realidad está "en revisión".
            let pausada_mensaje = null;
            if (data.pausada === true) {
                // Mensaje de pausa guardado en configuracion._pausa_mensaje o en pausada_mensaje
                pausada_mensaje = data.configuracion?._pausa_mensaje || data.pausada_mensaje || 'Volvemos pronto';
            } else if (vencida) {
                pausada_mensaje = 'Suscripción vencida. Contacta con el proveedor.';
            } else if (data.estado_pago === 'cancelado') {
                pausada_mensaje = 'Tienda no disponible.';
            }
            return res.status(403).json({
                error: 'Tienda no disponible temporalmente',
                pausada: data.pausada === true,
                inactiva: false,
                cancelada: data.estado_pago === 'cancelado',
                vencida,
                pausada_mensaje,
                // Datos mínimos para que el index muestre el banner
                nombre: data.nombre,
                icono: data.icono,
                contacto: data.configuracion?.contacto?.telefono
                    ? { telefono: data.configuracion.contacto.telefono }
                    : null,
                whatsapp_confirmacion: data.configuracion?.datos_bancarios?.whatsapp_confirmacion || null
            });
        }
        const enRevision = data.activa === false;
        res.json({ id: data.id, nombre: data.nombre, descripcion: data.descripcion, icono: data.icono, categorias: data.categorias, configuracion: sanitizePublicConfig(data.configuracion), en_revision: enRevision, publicada: !enRevision });
    } catch (error) {
        console.error('[GET /api/tiendas/:id] Fallo inesperado al cargar tienda');
        return res.status(500).json({ error: 'No se pudo cargar la tienda' });
    }
});

router.get('/tiendas/:id/config', getStoreConfig);
router.get('/productos', getProducts);

router.get('/categorias', async (req, res) => {
    try {
        if (typeof req.query.tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(req.query.tienda)) return res.status(400).json({ error: 'Identificador de tienda inválido' });
        const { data, error } = await supabase.from('stores')
            .select('categorias, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', req.query.tienda).maybeSingle();
        if (error) throw error;
        if (!isStorePubliclyAvailable(data)) return res.status(404).json({ error: 'Tienda no disponible' });
        return res.json(data.categorias || ['otros']);
    } catch (e) {
        return res.status(500).json({ error: 'No se pudieron cargar las categorías' });
    }
});

// Valoraciones públicas: los agregados se comparten entre todos los visitantes.
// La tabla permanece protegida por RLS; solo este servidor usa la clave service_role.
router.get('/product-ratings', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    try {
        const tienda = req.query.tienda;
        if (typeof tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
            return res.status(400).json({ error: 'Identificador de tienda inválido' });
        }

        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (!isStorePubliclyAvailable(store)) return res.status(404).json({ error: 'Tienda no disponible' });

        const { data: products, error: productsError } = await supabase
            .from('products').select('id').eq('tienda', tienda).limit(1000);
        if (productsError) throw productsError;

        const productIds = (products || []).map(product => product.id).filter(Number.isSafeInteger);
        if (!productIds.length) return res.json({});

        const { data: reviews, error: reviewsError } = await supabase
            .from('product_reviews').select('product_id, rating')
            .in('product_id', productIds).limit(10000);
        if (reviewsError) throw reviewsError;

        const aggregates = {};
        for (const review of reviews || []) {
            const productId = Number(review.product_id);
            const rating = Number(review.rating);
            if (!Number.isSafeInteger(productId) || rating < 1 || rating > 5) continue;
            const current = aggregates[productId] || (aggregates[productId] = { sum: 0, count: 0 });
            current.sum += rating;
            current.count += 1;
        }

        for (const value of Object.values(aggregates)) {
            value.average = Number((value.sum / value.count).toFixed(1));
        }
        return res.json(aggregates);
    } catch (error) {
        console.error('[GET /api/product-ratings] Error consultando valoraciones:', error?.code || 'SUPABASE_ERROR');
        return res.status(500).json({ error: 'No se pudieron cargar las valoraciones' });
    }
});

// Autenticar primero: las solicitudes anónimas no deben consumir la cuota de valoraciones.
router.post('/product-ratings', requireSupabaseAuth, limitProductRating, async (req, res) => {
    try {
        const tienda = req.body?.tienda;
        const productId = Number(req.body?.producto_id);
        const rating = Number(req.body?.rating);
        if (typeof tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda) ||
            !Number.isSafeInteger(productId) || productId <= 0 ||
            !Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ success: false, error: 'Valoración inválida' });
        }

        const { data: store, error: storeError } = await supabase
            .from('stores').select('id, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });

        const expired = isExpiredSubscription(store.fecha_vencimiento);
        if (store.activa !== true || store.pausada === true || store.estado_pago === 'cancelado' || expired) {
            return res.status(403).json({ success: false, error: 'Esta tienda no admite valoraciones ahora' });
        }

        const { data: product, error: productError } = await supabase
            .from('products').select('id').eq('id', productId).eq('tienda', tienda).maybeSingle();
        if (productError) throw productError;
        if (!product) return res.status(404).json({ success: false, error: 'Producto no encontrado en esta tienda' });

        // La identidad autenticada identifica una única valoración por servicio.
        // Si ya existe, se actualiza; si dos solicitudes llegan a la vez, la
        // restricción única evita duplicados y la segunda solicitud actualiza.
        const voterHash = createHash('sha256').update(String(req.user.id)).digest('hex');
        const { data: existingReview, error: lookupError } = await supabase
            .from('product_reviews').select('id')
            .eq('product_id', productId).eq('voter_hash', voterHash).maybeSingle();
        if (lookupError) throw lookupError;

        let updated = false;
        if (existingReview) {
            const { data: updatedReview, error: updateError } = await supabase
                .from('product_reviews').update({ rating })
                .eq('id', existingReview.id).eq('product_id', productId)
                .eq('voter_hash', voterHash).select('id').maybeSingle();
            if (updateError) throw updateError;
            if (!updatedReview) throw new Error('REVIEW_UPDATE_NOT_CONFIRMED');
            updated = true;
        } else {
            const { error: insertError } = await supabase.from('product_reviews').insert({
                product_id: productId,
                cliente_nombre: 'Visitante',
                rating,
                voter_hash: voterHash
            });

            if (insertError?.code === '23505') {
                // Otra solicitud del mismo miembro pudo insertar primero.
                const { data: updatedReview, error: updateError } = await supabase
                    .from('product_reviews').update({ rating })
                    .eq('product_id', productId).eq('voter_hash', voterHash)
                    .select('id').maybeSingle();
                if (updateError) throw updateError;
                if (!updatedReview) throw insertError;
                updated = true;
            } else if (insertError) {
                throw insertError;
            }
        }

        const { data: reviews, error: aggregateError } = await supabase
            .from('product_reviews').select('rating').eq('product_id', productId).limit(10000);
        if (aggregateError) throw aggregateError;

        const validRatings = (reviews || []).map(item => Number(item.rating)).filter(value => Number.isInteger(value) && value >= 1 && value <= 5);
        const sum = validRatings.reduce((total, value) => total + value, 0);
        const count = validRatings.length;
        return res.status(updated ? 200 : 201).json({
            success: true,
            updated,
            rating: { sum, count, average: count ? Number((sum / count).toFixed(1)) : 0 }
        });
    } catch (error) {
        console.error('[POST /api/product-ratings] Error guardando valoración:', error?.code || 'SUPABASE_ERROR');
        return res.status(500).json({ success: false, error: 'No se pudo guardar la valoración' });
    }
});

// Verificar identidad antes de consumir la cuota de pedidos: solicitudes anónimas
// o con sesión inválida no deben agotar el límite de compradores legítimos.
router.post('/pedidos', requireSupabaseAuth, checkRateLimit, createOrder);

// Seguimiento público con código aleatorio de 64 bits y respuesta sin datos personales.
router.get('/seguimiento-pedido', limitOrderTracking, async (req, res) => {
    try {
        const codigo = req.query.codigo.trim().toUpperCase();
        const tienda = req.query.tienda.trim();
        const { data, error } = await supabase.from('orders')
            .select('id,store_order_number,estado,created_at,updated_at')
            .eq('tienda', tienda).eq('codigo_cliente', codigo).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'No encontramos un pedido con esos datos.' });

        // Expose only the latest point of this exact order while its courier is in transit.
        // The tracking code + store have already been verified above; no courier identity
        // or delivery/session identifiers are returned to the public client.
        let ubicacion = null;
        let recorrido = [];
        const { data: delivery, error: deliveryError } = await supabase.from('courier_deliveries')
            .select('id,status')
            .eq('store_id', tienda)
            .eq('order_id', data.id)
            .eq('status', 'in_transit')
            .maybeSingle();
        if (deliveryError) throw deliveryError;
        if (delivery) {
            // Bound the public payload and return the newest 120 points in chronological order.
            // The tracking code has already authorized this exact order; never expose courier identifiers.
            const { data: routeRows, error: pointError } = await supabase.from('courier_location_points')
                .select('latitude,longitude,accuracy_m,recorded_at')
                .eq('store_id', tienda)
                .eq('delivery_id', delivery.id)
                .order('recorded_at', { ascending: false })
                .order('id', { ascending: false })
                .limit(120);
            if (pointError) throw pointError;
            recorrido = (Array.isArray(routeRows) ? routeRows : []).reverse()
                .filter(point => Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude)))
                .map(point => ({
                    latitud: Number(point.latitude),
                    longitud: Number(point.longitude),
                    precision: Number(point.accuracy_m),
                    registrada: point.recorded_at
                }));
            const latest = recorrido[recorrido.length - 1];
            if (latest) ubicacion = latest;
        }

        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return res.json({
            success: true,
            pedido: {
                numero: Number.isSafeInteger(Number(data.store_order_number)) && Number(data.store_order_number) > 0
                    ? Number(data.store_order_number) : Number(data.id),
                estado: data.estado || 'pendiente',
                creado: data.created_at,
                actualizado: data.updated_at,
                ubicacion,
                recorrido
            }
        });
    } catch (error) {
        console.error('[orders] No se pudo consultar el seguimiento:', error?.code || 'ORDER_TRACKING_LOOKUP_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo consultar el pedido. Intenta nuevamente.' });
    }
});

// Suscripción push del comprador. El código de seguimiento se valida en servidor
// y nunca se guarda ni se incluye en respuestas o notificaciones.
router.post('/pedidos/:id/push-subscription', limitOrderTracking, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const orderId = Number(req.params.id);
    const codigo = typeof req.query.codigo === 'string' ? req.query.codigo.trim().toUpperCase() : '';
    const tienda = typeof req.query.tienda === 'string' ? req.query.tienda.trim() : '';
    const subscription = req.body?.subscription;
    const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
    const keys = subscription?.keys;

    if (!Number.isSafeInteger(orderId) || orderId <= 0 ||
        !/^[A-F0-9]{16}$/.test(codigo) || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
        return res.status(400).json({ success: false, error: 'Pedido o datos de seguimiento inválidos.' });
    }
    let parsedEndpoint;
    try { parsedEndpoint = new URL(endpoint); } catch (_) {
        return res.status(400).json({ success: false, error: 'Suscripción inválida.' });
    }
    const validKey = (value, expectedBytes) => {
        if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
        try {
            const decoded = Buffer.from(value, 'base64url');
            return decoded.length === expectedBytes && decoded.toString('base64url') === value;
        } catch (_) { return false; }
    };
    const pushHost = parsedEndpoint.hostname.toLowerCase();
    const trustedPushHost = pushHost === 'fcm.googleapis.com' ||
        pushHost === 'updates.push.services.mozilla.com' || pushHost.endsWith('.push.services.mozilla.com') ||
        pushHost === 'web.push.apple.com' || pushHost.endsWith('.push.apple.com') ||
        pushHost.endsWith('.notify.windows.com');
    if (parsedEndpoint.protocol !== 'https:' || parsedEndpoint.port && parsedEndpoint.port !== '443' ||
        parsedEndpoint.username || parsedEndpoint.password || !trustedPushHost ||
        endpoint.length > 2048 || !keys || !validKey(keys.p256dh, 65) || !validKey(keys.auth, 16)) {
        return res.status(400).json({ success: false, error: 'Suscripción inválida.' });
    }

    try {
        const { data: order, error: orderError } = await supabase.from('orders')
            .select('id,tienda,codigo_cliente')
            .eq('id', orderId).eq('tienda', tienda).eq('codigo_cliente', codigo).maybeSingle();
        if (orderError) throw orderError;
        if (!order) return res.status(404).json({ success: false, error: 'No encontramos un pedido con esos datos.' });

        const { error: saveError } = await supabase.from('order_push_subscriptions').upsert({
            store_id: order.tienda,
            order_id: order.id,
            endpoint,
            p256dh: keys.p256dh,
            auth: keys.auth,
            user_agent: String(req.get('user-agent') || '').slice(0, 512)
        }, { onConflict: 'order_id,endpoint' });
        if (saveError) throw saveError;
        return res.status(201).json({ success: true, subscribed: true });
    } catch (error) {
        console.error('[orders] No se pudo registrar aviso del comprador:', error?.code || 'BUYER_PUSH_SUBSCRIBE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron activar los avisos. Intenta nuevamente.' });
    }
});

router.post('/renovar-plan', requireSupabaseAuth, checkRateLimit, async (req, res) => {
    const storeId = typeof req.body?.tienda_slug === 'string' ? req.body.tienda_slug.trim() : '';
    const months = Number(req.body?.meses);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId) || ![1, 3, 6, 12].includes(months)) {
        return res.status(400).json({ success: false, error: 'La tienda o la duración seleccionada no son válidas.' });
    }
    try {
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id,nombre,plan,owner_id,fecha_vencimiento,configuracion,activa,pausada')
            .eq('id', storeId).eq('owner_id', req.user.id).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });
        if (!store.fecha_vencimiento || String(store.fecha_vencimiento).startsWith('9999')) {
            return res.status(409).json({ success: false, error: 'Esta tienda tiene una suscripción permanente o no tiene vencimiento renovable.' });
        }
        if (!store.plan || !/^[a-zA-Z0-9_-]{1,80}$/.test(store.plan)) {
            return res.status(409).json({ success: false, error: 'No se pudo identificar el plan contratado.' });
        }
        const modality = store.configuracion?.tipo === 'reserva' ? 'reserva' : 'tienda';
        const { data: plan, error: planError } = await supabase.from('plans')
            .select('id,nombre,precio,condiciones_comerciales,activo,requiere_pago,estado_publicacion')
            .eq('id', store.plan).maybeSingle();
        if (planError) throw planError;
        if (!plan || plan.activo !== true || plan.estado_publicacion !== 'publicado' || plan.requiere_pago !== true) {
            return res.status(409).json({ success: false, error: 'El plan actual no está disponible para renovación. Contacta con Administración Central.' });
        }
        const monthlyPrice = getPlanBasePrice(plan, modality);
        const total = monthlyPrice * months;
        if (!Number.isFinite(monthlyPrice) || monthlyPrice <= 0 ||
            !Number.isFinite(total) || total <= 0 || total > Number.MAX_SAFE_INTEGER) {
            return res.status(409).json({ success: false, error: 'El precio vigente del plan no permite generar un ticket de renovación.' });
        }
        const code = 'PAY-' + randomBytes(8).toString('hex').toUpperCase();
        const snapshot = {
            version: 1, tipo_operacion: 'renovacion', origen: 'panel_propietario',
            plan_id: plan.id, plan_nombre: plan.nombre || plan.id, modalidad: modality,
            precio_base_mensual: monthlyPrice, duracion_meses: months,
            moneda: 'CUP', total, creado_at: new Date().toISOString()
        };
        const { data: ticket, error: ticketError } = await supabase.rpc('create_store_renewal_payment_ticket', {
            p_store_id: store.id, p_owner_id: req.user.id, p_code: code,
            p_months: months, p_total: total, p_snapshot: snapshot
        });
        if (ticketError) {
            const message = String(ticketError.message || '');
            if (message.includes('RENEWAL_PAYMENT_ALREADY_PENDING')) {
                return res.status(409).json({ success: false, code: 'RENEWAL_PAYMENT_ALREADY_PENDING', error: 'Esta tienda ya tiene una renovación pendiente de revisión.' });
            }
            if (message.includes('PERMANENT_SUBSCRIPTION_CANNOT_RENEW')) {
                return res.status(409).json({ success: false, error: 'Las suscripciones permanentes no necesitan renovación.' });
            }
            if (message.includes('STORE_OWNER_MISMATCH')) {
                return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });
            }
            throw ticketError;
        }
        return res.status(201).json({ success: true, ticket: Array.isArray(ticket) ? ticket[0] : ticket });
    } catch (error) {
        console.error('[StoreRenewal] No se pudo crear el ticket:', error?.code || 'RENEWAL_TICKET_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo generar el ticket de renovación. Inténtalo nuevamente.' });
    }
});


router.post('/paquetes-imagenes', requireSupabaseAuth, checkRateLimit, async (req, res) => {
    const storeId = typeof req.body?.tienda_slug === 'string' ? req.body.tienda_slug.trim() : '';
    const levelId = typeof req.body?.nivel_id === 'string' ? req.body.nivel_id.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId) || !/^[a-z0-9_-]{1,64}$/.test(levelId)) {
        return res.status(400).json({ success: false, error: 'La tienda o el paquete seleccionado no son válidos.' });
    }

    try {
        // El precio, la cantidad y el período se resuelven dentro de PostgreSQL
        // desde el catálogo publicado. El navegador solo envía tienda y nivel.
        const code = 'PAY-' + randomBytes(8).toString('hex').toUpperCase();
        const { data: ticket, error: ticketError } = await supabase.rpc('create_store_image_package_payment_ticket', {
            p_store_id: storeId,
            p_owner_id: req.user.id,
            p_code: code,
            p_level_id: levelId
        });
        if (ticketError) {
            const message = String(ticketError.message || '');
            if (message.includes('IMAGE_PACKAGE_PAYMENT_ALREADY_PENDING')) {
                return res.status(409).json({ success: false, code: 'IMAGE_PACKAGE_PAYMENT_ALREADY_PENDING', error: 'Esta tienda ya tiene una compra de imágenes pendiente de revisión.' });
            }
            if (message.includes('NO_PAID_CONTRACT_PERIOD')) {
                return res.status(409).json({ success: false, code: 'NO_PAID_CONTRACT_PERIOD', error: 'Debes tener un período de plan contratado antes de comprar paquetes de imágenes.' });
            }
            if (message.includes('IMAGE_CAPACITY_NOT_AVAILABLE') || message.includes('IMAGE_PACKAGE_LEVEL_UNAVAILABLE') || message.includes('PLAN_NOT_PUBLISHED')) {
                return res.status(409).json({ success: false, code: 'IMAGE_PACKAGE_UNAVAILABLE', error: 'Este paquete ya no está disponible. Actualiza la información comercial e inténtalo nuevamente.' });
            }
            if (message.includes('STORE_OWNER_MISMATCH')) {
                return res.status(403).json({ success: false, code: 'STORE_OWNER_MISMATCH', error: 'No tienes acceso a esta tienda.' });
            }
            throw ticketError;
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, ticket: Array.isArray(ticket) ? ticket[0] : ticket });
    } catch (error) {
        console.error('[ImagePackages] No se pudo crear el ticket:', error?.code || 'IMAGE_PACKAGE_TICKET_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo generar el ticket del paquete de imágenes. Inténtalo nuevamente.' });
    }
});


router.get('/renovaciones', requireSupabaseAuth, async (req, res) => {
    const storeId = typeof req.query?.tienda_slug === 'string' ? req.query.tienda_slug.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) return res.status(400).json({ success: false, error: 'La tienda no es válida.' });
    try {
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id').eq('id', storeId).eq('owner_id', req.user.id).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });

        const { data: payments, error } = await supabase.from('pagos_planes')
            .select('id,codigo,plan,meses,total,estado,created_at,comprobante_estado,comprobante_motivo_rechazo,comprobante_storage_path,comprobante_recibido_at,comprobante_validado_at,configuracion_snapshot')
            .eq('owner_id', req.user.id).eq('store_id', storeId)
            .order('created_at', { ascending: false }).limit(50);
        if (error) throw error;

        // El historial también debe incluir el ticket original de alta. Ese ticket
        // no tiene tipo_operacion; renovaciones y paquetes sí lo declaran.
        const visiblePayments = (payments || []).filter(payment => {
            const operationType = payment.configuracion_snapshot?.tipo_operacion;
            return !operationType || ['renovacion', 'paquete_imagenes'].includes(operationType);
        }).slice(0, 20);

        const result = await Promise.all(visiblePayments.map(async payment => {
            let receiptUrl = null;
            if (payment.comprobante_storage_path) {
                const { data: signed, error: signedError } = await supabase.storage
                    .from(PAYMENT_RECEIPT_BUCKET).createSignedUrl(payment.comprobante_storage_path, 300);
                if (!signedError) receiptUrl = signed?.signedUrl || null;
            }
            const snapshot = payment.configuracion_snapshot && typeof payment.configuracion_snapshot === 'object'
                ? payment.configuracion_snapshot : {};
            return {
                id: payment.id,
                codigo: payment.codigo,
                plan: payment.plan,
                meses: payment.meses,
                total: payment.total,
                estado: payment.estado,
                created_at: payment.created_at,
                comprobante_estado: payment.comprobante_estado,
                comprobante_motivo_rechazo: payment.comprobante_motivo_rechazo,
                comprobante_recibido_at: payment.comprobante_recibido_at,
                comprobante_validado_at: payment.comprobante_validado_at,
                tipo_operacion: snapshot.tipo_operacion || 'alta_inicial',
                paquete_imagenes: snapshot.tipo_operacion === 'paquete_imagenes' ? {
                    nivel_nombre: snapshot.nivel_nombre || null,
                    cantidad: Number.isSafeInteger(snapshot.cantidad) ? snapshot.cantidad : null,
                    duracion_meses: Number.isSafeInteger(snapshot.duracion_meses) ? snapshot.duracion_meses : payment.meses
                } : null,
                comprobante_url: receiptUrl
            };
        }));
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, payments: result });
    } catch (error) {
        console.error('[StoreRenewal] No se pudo consultar el historial:', error?.code || 'RENEWAL_HISTORY_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo consultar el estado de las renovaciones.' });
    }
});

router.post('/renovaciones/:id/comprobante', requireSupabaseAuth, checkRateLimit, parseRenewalReceiptUpload, async (req, res) => {
    const paymentId = Number(req.params.id);
    const file = req.file;
    const detected = detectRenewalReceiptType(file);
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) return res.status(400).json({ success: false, error: 'El ticket no es válido.' });
    if (!file || !detected) return res.status(415).json({ success: false, error: 'El archivo no coincide con un JPG, PNG, WEBP o PDF válido.' });

    let storagePath = null;
    try {
        const { data: payment, error: paymentError } = await supabase.from('pagos_planes')
            .select('id,owner_id,store_id,estado,comprobante_estado,comprobante_storage_path,configuracion_snapshot')
            .eq('id', paymentId).eq('owner_id', req.user.id).maybeSingle();
        if (paymentError) throw paymentError;
        const operationType = payment?.configuracion_snapshot?.tipo_operacion;
        if (!payment || !['renovacion', 'paquete_imagenes'].includes(operationType)) {
            return res.status(404).json({ success: false, error: 'No se encontró un ticket de pago compatible de tu cuenta.' });
        }
        if (payment.estado !== 'pendiente' || !['pendiente_envio', 'rechazado'].includes(payment.comprobante_estado)) {
            return res.status(409).json({ success: false, error: 'Este ticket no admite un comprobante nuevo en su estado actual.' });
        }
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id').eq('id', payment.store_id).eq('owner_id', req.user.id).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a la tienda de este ticket.' });

        const safeName = String(file.originalname || 'comprobante')
            .normalize('NFKD').replace(/[̀-ͯ]/g, '')
            .replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'comprobante';
        storagePath = req.user.id + '/' + payment.store_id + '/' + paymentId + '/' + randomUUID() + '.' + detected.ext;
        const { error: uploadError } = await supabase.storage.from(PAYMENT_RECEIPT_BUCKET).upload(storagePath, file.buffer, {
            contentType: detected.mime,
            cacheControl: '3600',
            upsert: false
        });
        if (uploadError) throw uploadError;

        const { data: submission, error: submissionError } = await supabase.rpc('submit_plan_payment_receipt', {
            p_payment_id: paymentId,
            p_owner_id: req.user.id,
            p_storage_path: storagePath,
            p_mime_type: detected.mime,
            p_size_bytes: file.size,
            p_file_name: safeName
        });
        if (submissionError) {
            await supabase.storage.from(PAYMENT_RECEIPT_BUCKET).remove([storagePath]).catch(() => {});
            const message = String(submissionError.message || '');
            const code = message.includes('PAYMENT_OWNER_MISMATCH') || message.includes('PAYMENT_STORE_OWNER_MISMATCH') ? 'PAYMENT_OWNER_MISMATCH'
                : message.includes('RECEIPT_STATE_TRANSITION_INVALID') ? 'RECEIPT_STATE_TRANSITION_INVALID'
                    : message.includes('PAYMENT_NOT_RECEIPT_ELIGIBLE') ? 'PAYMENT_NOT_RECEIPT_ELIGIBLE'
                        : 'RECEIPT_SUBMISSION_FAILED';
            const status = code === 'PAYMENT_OWNER_MISMATCH' ? 403 : ['RECEIPT_STATE_TRANSITION_INVALID', 'PAYMENT_NOT_RECEIPT_ELIGIBLE'].includes(code) ? 409 : 503;
            return res.status(status).json({ success: false, code, error: status === 503 ? 'No se pudo registrar el comprobante.' : 'El estado del ticket cambió. Actualiza el panel e inténtalo nuevamente.' });
        }
        if (payment.comprobante_estado === 'rechazado' && payment.comprobante_storage_path) {
            await supabase.storage.from(PAYMENT_RECEIPT_BUCKET)
                .remove([payment.comprobante_storage_path]).catch(() => {});
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, submission });
    } catch (error) {
        if (storagePath) await supabase.storage.from(PAYMENT_RECEIPT_BUCKET).remove([storagePath]).catch(() => {});
        console.error('[StorePayment] No se pudo guardar el comprobante:', error?.code || 'RECEIPT_UPLOAD_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo guardar el comprobante. Inténtalo nuevamente.' });
    }
});

router.get('/planes/propietario', requireSupabaseAuth, async (req, res) => {
    const storeId = typeof req.query?.tienda === 'string' ? req.query.tienda.trim() : '';
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) {
        return res.status(400).json({ success: false, error: 'Identificador de tienda no válido.' });
    }
    try {
        let storeQuery = supabase.from('stores').select('id,owner_id').eq('id', storeId);
        if (req.isCentralAdmin !== true) storeQuery = storeQuery.eq('owner_id', req.user.id);
        const { data: store, error: storeError } = await storeQuery.maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });

        const { data, error } = await supabase.from('plans')
            .select('id,nombre,descripcion,precio,max_productos,duracion_dias,caracteristicas,features,condiciones_comerciales,requiere_pago,activo,estado_publicacion,orden')
            .eq('activo', true)
            .eq('estado_publicacion', 'publicado')
            .eq('requiere_pago', true)
            .order('orden', { ascending: true })
            .order('precio', { ascending: true });
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json((data || []).map(plan => ({
            ...plan,
            max_productos: Number.isSafeInteger(plan.max_productos) ? plan.max_productos : null,
            caracteristicas: Array.isArray(plan.caracteristicas) ? plan.caracteristicas : [],
            features: plan.features && typeof plan.features === 'object' && !Array.isArray(plan.features) ? plan.features : {},
            condiciones_comerciales: getPublicPlanCommercialConditions(plan.condiciones_comerciales)
        })));
    } catch (error) {
        console.error('[PlanesPropietario] No se pudo cargar el catálogo:', error.code || 'OWNER_PLAN_CATALOG_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar el catálogo de planes.' });
    }
});

router.post('/solicitar-upgrade-plan', requireSupabaseAuth, async (req, res) => {
    const tiendaSlug = typeof req.body?.tienda_slug === 'string' ? req.body.tienda_slug.trim() : '';
    const planDeseado = typeof req.body?.plan_deseado === 'string' ? req.body.plan_deseado.trim().toLowerCase() : '';
    const meses = Number(req.body?.meses);
    const codigoPago = typeof req.body?.codigo_pago === 'string' ? req.body.codigo_pago.trim() : '';

    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(tiendaSlug) || !/^[a-z0-9_-]{1,40}$/.test(planDeseado)) {
        return res.status(400).json({ success: false, error: 'La tienda o el plan seleccionado no son válidos.' });
    }
    if (![0, 1, 3, 6, 12].includes(meses) || codigoPago.length > 100) {
        return res.status(400).json({ success: false, error: 'Selecciona 1, 3, 6 o 12 meses, o Permanente; revisa también el código de pago.' });
    }

    try {
        let storeQuery = supabase.from('stores')
            .select('id,nombre,plan,owner_id')
            .eq('id', tiendaSlug);
        if (req.isCentralAdmin !== true) storeQuery = storeQuery.eq('owner_id', req.user.id);
        const { data: store, error: storeError } = await storeQuery.maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });

        const { data: plan, error: planError } = await supabase.from('plans')
            .select('id,nombre,activo,requiere_pago,estado_publicacion')
            .eq('id', planDeseado).maybeSingle();
        if (planError) throw planError;
        if (!plan || plan.activo !== true || plan.estado_publicacion !== 'publicado' ||
            plan.requiere_pago !== true || plan.id === store.plan) {
            return res.status(400).json({ success: false, error: 'El plan elegido no está disponible para solicitarlo.' });
        }

        const { data: pending, error: pendingError } = await supabase.from('solicitudes')
            .select('id').eq('tipo', 'upgrade_plan').eq('tienda_slug', tiendaSlug)
            .eq('estado', 'pendiente').limit(1);
        if (pendingError) throw pendingError;
        if (pending?.length) return res.status(409).json({ success: false, error: 'Esta tienda ya tiene una solicitud de cambio de plan pendiente.' });

        const { data: solicitud, error: insertError } = await supabase.from('solicitudes').insert({
            tipo: 'upgrade_plan',
            user_id: req.user.id,
            email: req.user.email || null,
            tienda_actual: store.nombre || store.id,
            tienda_slug: store.id,
            plan_actual: store.plan || 'prueba',
            plan_deseado: plan.id,
            meses,
            codigo_pago: codigoPago || null,
            motivo: 'Solicitud de cambio de plan desde el panel del propietario',
            estado: 'pendiente',
            ip_solicitante: String(req.ip || '').slice(0, 128),
            user_agent: String(req.get('user-agent') || '').slice(0, 500)
        }).select('id,estado,created_at').single();
        if (insertError) throw insertError;

        return res.status(201).json({ success: true, solicitud });
    } catch (error) {
        console.error('[PlanRequest] No se pudo registrar la solicitud:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo registrar la solicitud. Inténtalo nuevamente.' });
    }
});

router.get('/push/public-key', (req, res) => res.json({ publicKey: runtimeConfig.vapid.publicKey }));



export default router;