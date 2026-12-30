// ============================================================
// src/routes/adminRoutes.js — CORREGIDO v3 (CON SOPORTE DE IMÁGENES)
// ============================================================

import express from 'express';
import multer from 'multer';
import { login, googleLogin, verifySession, logout } from '../controllers/authController.js';
import { createProduct, updateProduct, deleteProduct, getProducts } from '../controllers/productController.js';
import { getOrders, searchOrder, updateOrderStatus, deleteOrder, deleteAllOrders } from '../controllers/orderController.js';
import { createStore, updateStore, deleteStore, getStoresInfo, getStoreById } from '../controllers/storeController.js';
import { supabase } from '../config/supabase.js';
import { uploadDataImage, deleteFromSupabase } from '../utils/upload.js';
import { calculateSubscriptionExpiry, PERMANENT_EXPIRY, isExpiredSubscription, isStorePubliclyAvailable } from '../utils/subscription.js';
import { isIP } from 'node:net';
import {
    setSupabaseClient, getSecurityStats, banIp, unbanIp, isBanned
} from '../../security.js';
import { getSentinelaOverview, getSentinelaThreatDetails, containSentinelaThreat, releaseSentinelaAnonymousVisitor, clearSentinelaHistory } from '../services/sentinela.js';

setSupabaseClient(supabase);

const router = express.Router();

// 🚨 CONFIGURACIÓN DE MULTER PARA SUBIDA DE IMÁGENES
// Guarda el archivo temporalmente en memoria RAM antes de enviarlo a Supabase Storage
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 20,
        parts: 21
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
        if (allowedTypes.has(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('UNSUPPORTED_IMAGE_TYPE'));
        }
    }
});

// Convierte errores de Multer en respuestas controladas, sin exponer trazas.
// La imagen es opcional en productos; si se envía, debe superar todos los límites.
function parseProductImageUpload(req, res, next) {
    upload.single('imagen')(req, res, (error) => {
        if (!error) return next();

        if (error.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ success: false, error: 'La imagen supera el límite de 5 MB.' });
        }
        if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE' ||
            error.code === 'LIMIT_FIELD_COUNT' || error.code === 'LIMIT_PART_COUNT' ||
            error.code === 'LIMIT_FIELD_KEY' || error.code === 'LIMIT_FIELD_VALUE') {
            return res.status(400).json({ success: false, error: 'La solicitud de imagen no cumple los límites permitidos.' });
        }
        if (error.message === 'UNSUPPORTED_IMAGE_TYPE') {
            return res.status(415).json({ success: false, error: 'Formato no permitido. Usa JPG, PNG, WEBP o GIF.' });
        }

        return res.status(400).json({ success: false, error: 'No se pudo procesar el archivo enviado.' });
    });
}

function validateImageUpload(req, res, next) {
    if (!req.file) return next();
    const buffer = req.file.buffer;
    const isPng = buffer?.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const isJpeg = buffer?.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isGif = buffer?.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'));
    const isWebp = buffer?.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    const validSignatureByMime = {
        'image/png': isPng,
        'image/jpeg': isJpeg,
        'image/gif': isGif,
        'image/webp': isWebp
    };
    if (!validSignatureByMime[req.file.mimetype]) {
        return res.status(400).json({ success: false, error: 'El contenido no coincide con el formato declarado' });
    }
    return next();
}

// Control local de recursos para impedir ráfagas de procesamiento de imágenes.
// Es por worker: la siguiente fase lo moverá a un contador compartido.
const uploadAttempts = new Map();
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;
const MAX_UPLOADS_PER_IP = 20;
const MAX_CONCURRENT_UPLOADS = 2;
let activeUploads = 0;

setInterval(() => {
    const now = Date.now();
    for (const [ip, attempt] of uploadAttempts) {
        if (attempt.resetAt <= now) uploadAttempts.delete(ip);
    }
}, 60_000).unref?.();

function admitProductImageUpload(req, res, next) {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    let attempt = uploadAttempts.get(ip);

    if (!attempt || attempt.resetAt <= now) {
        if (uploadAttempts.size >= 5000) {
            for (const [key, value] of uploadAttempts) {
                if (value.resetAt <= now) uploadAttempts.delete(key);
            }
        }
        if (uploadAttempts.size >= 5000) {
            res.setHeader('Retry-After', '60');
            return res.status(429).json({ success: false, error: 'Servicio de imágenes ocupado. Intenta más tarde.' });
        }
        attempt = { count: 0, resetAt: now + UPLOAD_WINDOW_MS };
    }

    if (attempt.count >= MAX_UPLOADS_PER_IP) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((attempt.resetAt - now) / 1000))));
        return res.status(429).json({ success: false, error: 'Demasiadas cargas de imágenes. Intenta más tarde.' });
    }

    if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
        res.setHeader('Retry-After', '10');
        return res.status(503).json({ success: false, error: 'El servicio de imágenes está procesando otras cargas. Intenta nuevamente.' });
    }

    attempt.count += 1;
    uploadAttempts.set(ip, attempt);
    activeUploads += 1;

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        activeUploads = Math.max(0, activeUploads - 1);
    };
    res.once('finish', release);
    res.once('close', release);
    return next();
}


const HOMEPAGE_FIELDS = 'id,eyebrow,hero_title,hero_description,hero_image_url,featured_store_ids,updated_at';

router.get('/homepage', async (_req, res) => {
    try {
        const [{ data: homepage, error: homepageError }, { data: stores, error: storesError }] = await Promise.all([
            supabase.from('platform_homepage').select(HOMEPAGE_FIELDS).eq('id', 1).maybeSingle(),
            supabase.from('stores').select('id,nombre,activa,pausada,estado_pago,fecha_vencimiento,configuracion').order('nombre')
        ]);
        if (homepageError) throw homepageError;
        if (storesError) throw storesError;
        const eligibleStores = (stores || []).filter(store =>
            isStorePubliclyAvailable(store)
        ).map(store => ({
            id: store.id,
            nombre: store.nombre,
            tipo: store.configuracion?.tipo === 'reserva' ? 'Reservas' : 'Ventas'
        }));
        return res.json({ success: true, homepage: homepage || null, eligibleStores });
    } catch (error) {
        console.error('[admin:homepage] No se pudo cargar:', error?.code || 'HOMEPAGE_READ_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo cargar la configuración de la portada.' });
    }
});

router.put('/homepage', async (req, res) => {
    let newImageUrl = null;
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const eyebrow = String(body.eyebrow || '').trim();
        const heroTitle = String(body.heroTitle || '').trim();
        const heroDescription = String(body.heroDescription || '').trim();
        const ids = Array.isArray(body.featuredStoreIds) ? body.featuredStoreIds : [];
        if (eyebrow.length > 100 || !heroTitle || heroTitle.length > 180 ||
            !heroDescription || heroDescription.length > 500) {
            return res.status(400).json({ success: false, error: 'Revisa los textos de la portada. Hay campos vacíos o demasiado largos.' });
        }
        if (ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length ||
            ids.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))) {
            return res.status(400).json({ success: false, error: 'Selecciona entre una y tres tiendas distintas.' });
        }
        const { data: selectedStores, error: storesError } = await supabase.from('stores')
            .select('id,activa,pausada,estado_pago,fecha_vencimiento').in('id', ids);
        if (storesError) throw storesError;
        const eligibleIds = new Set((selectedStores || []).filter(store =>
            isStorePubliclyAvailable(store)
        ).map(store => store.id));
        if (eligibleIds.size !== ids.length || ids.some(id => !eligibleIds.has(id))) {
            return res.status(409).json({ success: false, error: 'Una o más tiendas seleccionadas ya no están activas. Actualiza la lista.' });
        }

        const { data: current, error: currentError } = await supabase.from('platform_homepage')
            .select('hero_image_url').eq('id', 1).maybeSingle();
        if (currentError) throw currentError;
        let imageUrl = current?.hero_image_url || null;
        if (body.heroImageDataUrl) {
            if (typeof body.heroImageDataUrl !== 'string' || body.heroImageDataUrl.length > 7 * 1024 * 1024) {
                return res.status(413).json({ success: false, error: 'La imagen supera el tamaño permitido.' });
            }
            newImageUrl = await uploadDataImage(body.heroImageDataUrl);
            if (!newImageUrl) return res.status(400).json({ success: false, error: 'La imagen no es válida o no pudo subirse.' });
            imageUrl = newImageUrl;
        } else if (body.removeHeroImage === true) {
            imageUrl = null;
        }

        const { error: writeError } = await supabase.from('platform_homepage').upsert({
            id: 1, eyebrow, hero_title: heroTitle, hero_description: heroDescription,
            hero_image_url: imageUrl, featured_store_ids: ids, updated_at: new Date().toISOString()
        });
        if (writeError) throw writeError;
        if (current?.hero_image_url && current.hero_image_url !== imageUrl) {
            await deleteFromSupabase(current.hero_image_url);
        }
        return res.json({ success: true, homepage: {
            eyebrow, heroTitle, heroDescription, heroImageUrl: imageUrl, featuredStoreIds: ids
        }});
    } catch (error) {
        if (newImageUrl) await deleteFromSupabase(newImageUrl);
        console.error('[admin:homepage] No se pudo guardar:', error?.code || 'HOMEPAGE_WRITE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo guardar la portada. Inténtalo nuevamente.' });
    }
});

// ============ AUTENTICACIÓN ============
router.post('/login', login);
router.post('/google-login', googleLogin);
router.get('/verify-session', verifySession);
router.post('/logout', logout);

// ============ RUTAS PROTEGIDAS (Requieren Token) ============
// ---- Tiendas ----
router.get('/tiendas', getStoresInfo);
router.get('/tiendas/:id', getStoreById);
router.post('/tiendas', createStore);
router.put('/tiendas/:id', updateStore); // Hace merge profundo
router.delete('/tiendas/:id', deleteStore);

// ---- Categorías ----
router.get('/categorias', async (req, res) => {
    try {
        const { data } = await supabase.from('stores').select('categorias').eq('id', req.query.tienda).maybeSingle();
        res.json(data?.categorias || ['otros']);
    } catch (e) {
        res.json(['otros']);
    }
});

router.post('/categorias', async (req, res) => {
    try {
        const { data: s, error: readError } = await supabase
            .from('stores')
            .select('categorias')
            .eq('id', req.body.tienda)
            .maybeSingle();
        if (readError) throw readError;
        if (!s) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });

        const cats = Array.isArray(s.categorias) ? [...s.categorias] : [];
        const nueva = (req.body.categoria || '').toString().trim().toLowerCase();
        if (nueva && !cats.includes(nueva)) cats.push(nueva);

        const { data: updated, error: updateError } = await supabase
            .from('stores')
            .update({ categorias: cats })
            .eq('id', req.body.tienda)
            .select('categorias')
            .maybeSingle();
        if (updateError) throw updateError;
        if (!updated) return res.status(404).json({ success: false, error: 'No se pudo actualizar la tienda' });

        res.json({ success: true, categorias: updated.categorias || [] });
    } catch (e) {
        console.error('[admin:categorias] Error al guardar categorías:', e);
        res.status(500).json({ success: false, error: 'No se pudieron guardar las categorías' });
    }
});

// ---- Productos (CON SUBIDA DE IMAGEN) ----
// 🚨 'upload.single('imagen')' intercepta el archivo enviado en el FormData
router.get('/productos', getProducts);
router.post('/productos', admitProductImageUpload, parseProductImageUpload, validateImageUpload, createProduct);
router.put('/productos/:id', admitProductImageUpload, parseProductImageUpload, validateImageUpload, updateProduct);
router.delete('/productos/:id', deleteProduct);

// ---- Pedidos ----
router.get('/pedidos', getOrders);
router.get('/pedidos/buscar', searchOrder);
router.put('/pedidos/:id', updateOrderStatus);
router.delete('/pedidos/:id', deleteOrder);
router.delete('/pedidos', deleteAllOrders);

// ---- Config global (moneda) ----
router.get('/config', async (req, res) => {
    try {
        const { data } = await supabase.from('config').select('*').eq('id', 1).maybeSingle();
        res.json(data || { moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } });
    } catch (e) {
        res.json({ moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } });
    }
});

router.put('/config', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const monedaBase = ['CUP', 'USD', 'EUR'].includes(body.monedaBase) ? body.monedaBase : null;
        if (!monedaBase || !body.tasas || typeof body.tasas !== 'object' || Array.isArray(body.tasas)) {
            return res.status(400).json({ success: false, error: 'Configuración de moneda inválida' });
        }
        const { data: current, error: readError } = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
        if (readError) throw readError;
        // Preservar metadatos internos (métodos de pago y contacto público) al actualizar las tasas.
        const safeRates = current?.tasas && typeof current.tasas === 'object' && !Array.isArray(current.tasas)
            ? { ...current.tasas }
            : {};
        for (const currency of ['CUP', 'USD', 'EUR']) {
            const value = Number(body.tasas[currency]);
            if (Number.isFinite(value) && value > 0 && value <= 100000000) safeRates[currency] = value;
        }
        const { error: writeError } = await supabase.from('config').upsert({
            id: 1,
            moneda_base: monedaBase,
            tasas: safeRates,
            updated_at: new Date().toISOString()
        });
        if (writeError) throw writeError;
        return res.json({ success: true });
    } catch (e) {
        console.error('[admin:config] No se pudo actualizar la moneda:', e.code || 'DB_ERROR');
        return res.status(500).json({ success: false, error: 'No se pudo actualizar la configuración de moneda' });
    }
});


// Modo temporal de pruebas: solo el superadministrador puede consultar o cambiarlo.
router.get('/testing-mode', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.admin?.role !== 'superadmin') return res.status(403).json({ success: false, error: 'Acceso exclusivo del superadministrador.' });
    try {
        const { data, error } = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
        if (error) throw error;
        const enabled = data?.tasas?._testing_mode?.skip_account_ticket_limit === true;
        return res.json({ success: true, enabled });
    } catch (error) {
        console.error('[admin:testing-mode] No se pudo consultar:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo consultar el modo de pruebas.' });
    }
});

router.put('/testing-mode', async (req, res) => {
    if (req.admin?.role !== 'superadmin') return res.status(403).json({ success: false, error: 'Acceso exclusivo del superadministrador.' });
    if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({ success: false, error: 'El estado del modo de pruebas no es válido.' });
    }
    try {
        const { data: current, error: readError } = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
        if (readError) throw readError;
        const tasas = current?.tasas && typeof current.tasas === 'object' && !Array.isArray(current.tasas)
            ? { ...current.tasas }
            : { CUP: 1, USD: 0.04, EUR: 0.037 };
        tasas._testing_mode = {
            ...(tasas._testing_mode && typeof tasas._testing_mode === 'object' ? tasas._testing_mode : {}),
            skip_account_ticket_limit: req.body.enabled,
            updated_at: new Date().toISOString()
        };
        const { error: writeError } = await supabase.from('config').upsert({
            id: 1,
            moneda_base: current?.moneda_base || 'CUP',
            tasas,
            updated_at: new Date().toISOString()
        });
        if (writeError) throw writeError;
        return res.json({ success: true, enabled: req.body.enabled });
    } catch (error) {
        console.error('[admin:testing-mode] No se pudo guardar:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo guardar el modo de pruebas.' });
    }
});

// Admin Central: editar únicamente los canales públicos de contacto de Tienda-fg.
router.put('/platform-info', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const clean = {};
        const phone = String(body.phone || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const whatsapp = String(body.whatsapp || '').trim();
        if (phone.length > 30 || (phone && !/^[+0-9().\s-]{7,30}$/.test(phone))) {
            return res.status(400).json({ success: false, error: 'Teléfono inválido' });
        }
        if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
            return res.status(400).json({ success: false, error: 'Correo electrónico inválido' });
        }
        const whatsappDigits = whatsapp.replace(/\D/g, '');
        if (whatsapp.length > 30 || (whatsapp && (whatsappDigits.length < 7 || whatsappDigits.length > 15))) {
            return res.status(400).json({ success: false, error: 'WhatsApp inválido' });
        }
        clean.phone = phone;
        clean.email = email;
        clean.whatsapp = whatsapp;

        for (const key of ['website', 'instagram', 'facebook', 'tiktok', 'portfolio']) {
            const value = String(body[key] || '').trim();
            if (!value) { clean[key] = ''; continue; }
            if (value.length > 2048) return res.status(400).json({ success: false, error: `El enlace ${key} es demasiado largo` });
            let parsed;
            try { parsed = new URL(value); } catch (_) {
                return res.status(400).json({ success: false, error: `El enlace ${key} no es válido` });
            }
            if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
                return res.status(400).json({ success: false, error: `El enlace ${key} debe ser HTTPS y no contener credenciales` });
            }
            clean[key] = parsed.href;
        }

        const { data: current, error: readError } = await supabase.from('config').select('tasas').eq('id', 1).maybeSingle();
        if (readError) throw readError;
        const tasas = current?.tasas && typeof current.tasas === 'object' && !Array.isArray(current.tasas)
            ? { ...current.tasas }
            : { CUP: 1, USD: 0.04, EUR: 0.037 };
        tasas._platform_contact = clean;

        let write;
        if (current) {
            write = await supabase.from('config').update({ tasas }).eq('id', 1);
        } else {
            write = await supabase.from('config').insert({ id: 1, moneda_base: 'CUP', tasas });
        }
        if (write.error) throw write.error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, contact: clean });
    } catch (error) {
        console.error('[admin:platform-info] No se pudo guardar la información pública:', error.code || 'DB_ERROR');
        return res.status(500).json({ success: false, error: 'No se pudo guardar la información de contacto' });
    }
});

// ============ SENTINELA: TELEMETRÍA Y SEGURIDAD ADMINISTRATIVA ============
// Estas rutas quedan detrás del control requireAuth global montado en server.js.
router.get('/sentinela/overview', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const overview = await getSentinelaOverview(supabase);
        return res.json({ success: true, overview });
    } catch (error) {
        console.error('[Sentinela] Error consultando actividad:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo consultar Sentinela' });
    }
});


router.post('/sentinela/history/clear', async (req, res) => {
    if (req.admin?.role !== 'superadmin') {
        return res.status(403).json({ success: false, error: 'Se requiere administración central.' });
    }
    if (req.body?.confirm !== true) {
        return res.status(400).json({ success: false, error: 'Se requiere confirmación explícita.' });
    }
    try {
        const result = await clearSentinelaHistory(supabase);
        return res.json({ success: true, ...result });
    } catch (error) {
        const code = error?.message === 'HISTORY_LIMIT_EXCEEDED' ? 413 : 503;
        console.error('[Sentinela] Error limpiando historial:', error.code || error.message || 'DB_ERROR');
        return res.status(code).json({
            success: false,
            error: code === 413
                ? 'El historial supera el límite de limpieza segura. Se requiere una operación por periodos.'
                : 'No se pudo limpiar el historial; no se modificaron los bloqueos activos.'
        });
    }
});

router.get('/sentinela/threats/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const result = await getSentinelaThreatDetails(supabase, req.params.id);
        if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
        return res.json({ success: true, threat: result.threat });
    } catch (error) {
        console.error('[Sentinela] Error investigando alerta:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo investigar la alerta' });
    }
});

router.post('/sentinela/visitors/:id/release', async (req, res) => {
    if (req.admin?.role !== 'superadmin') return res.status(403).json({ success: false, error: 'Se requiere administración central.' });
    if (req.body?.confirm !== true) return res.status(400).json({ success: false, error: 'Se requiere confirmación administrativa explícita.' });
    try {
        const result = await releaseSentinelaAnonymousVisitor(supabase, req.params.id, req.admin?.email || 'superadmin', req.body?.reason);
        if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
        return res.json({ success: true, released: result.released === true, alreadyReleased: result.alreadyReleased === true, auditPersisted: result.auditPersisted !== false });
    } catch (error) {
        console.error('[Sentinela] Error liberando identidad:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo completar la liberación.' });
    }
});

router.post('/sentinela/threats/:id/contain', async (req, res) => {
    try {
        const confirmation = req.body?.confirm === true;
        if (!confirmation) return res.status(400).json({ success: false, error: 'Se requiere confirmación administrativa explícita' });
        const result = await containSentinelaThreat(supabase, req.params.id, req.admin?.email || 'superadmin');
        if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
        return res.json({ success: true, blocked: result.blocked === true, alreadyBlocked: result.alreadyBlocked === true, durationHours: result.durationHours || null });
    } catch (error) {
        console.error('[Sentinela] Error aplicando contención:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo completar la contención' });
    }
});

// Conecta el módulo de seguridad existente con la base de datos y la UI administrativa.
router.get('/security/stats', async (req, res) => {
    try {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const [{ count, error }, { count: banCount, error: banError }] = await Promise.all([
            supabase.from('security_log').select('id', { count: 'exact', head: true }).gte('timestamp', since),
            supabase.from('security_bans').select('id', { count: 'exact', head: true })
                .eq('active', true).gt('expires_at', new Date().toISOString())
        ]);
        if (error) throw error;
        if (banError) throw banError;
        return res.json({ success: true, stats: { ...getSecurityStats(), active_bans: banCount || 0, db_log_24h: count || 0 } });
    } catch (error) {
        console.error('[security:stats] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudieron cargar las estadísticas de seguridad' });
    }
});

router.get('/security/bans', async (req, res) => {
    try {
        const { data, error } = await supabase.from('security_bans')
            .select('ip,reason,banned_by,banned_at,expires_at,active')
            .eq('active', true).gt('expires_at', new Date().toISOString())
            .order('banned_at', { ascending: false }).limit(200);
        if (error) throw error;
        return res.json({ success: true, bans: data || [] });
    } catch (error) {
        console.error('[security:bans] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudieron cargar los bloqueos' });
    }
});

router.get('/security/log', async (req, res) => {
    try {
        const requested = Number.parseInt(req.query.limit, 10);
        const limit = Number.isInteger(requested) ? Math.max(1, Math.min(requested, 100)) : 50;
        const { data, error } = await supabase.from('security_log')
            .select('id,timestamp,ip,action,type,severity,details,blocked')
            .order('timestamp', { ascending: false }).limit(limit);
        if (error) throw error;
        return res.json({ success: true, logs: data || [] });
    } catch (error) {
        console.error('[security:log] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo cargar el registro de seguridad' });
    }
});

router.post('/security/ban', async (req, res) => {
    const ip = typeof req.body?.ip === 'string' ? req.body.ip.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    const duration = Number(req.body?.duration_hours);
    if (!isIP(ip) || !reason || !Number.isFinite(duration) || duration < 1 || duration > 720) {
        return res.status(400).json({ success: false, error: 'IP, motivo o duración inválidos' });
    }
    try {
        const ok = await banIp(ip, reason, 'admin', Math.floor(duration));
        if (!ok) return res.status(400).json({ success: false, error: 'No se pudo aplicar el bloqueo' });
        return res.json({ success: true });
    } catch (error) {
        console.error('[security:ban] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo aplicar el bloqueo' });
    }
});

router.delete('/security/ban/:ip', async (req, res) => {
    const ip = req.params.ip;
    if (!isIP(ip)) return res.status(400).json({ success: false, error: 'IP inválida' });
    try {
        await unbanIp(ip);
        return res.json({ success: true });
    } catch (error) {
        console.error('[security:unban] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo retirar el bloqueo' });
    }
});

router.get('/security/check/:ip', async (req, res) => {
    const ip = req.params.ip;
    if (!isIP(ip)) return res.status(400).json({ success: false, error: 'IP inválida' });
    try {
        const ban = await isBanned(ip);
        return res.json({ success: true, banned: Boolean(ban), ban: ban || null });
    } catch (error) {
        console.error('[security:check] Error:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo verificar la IP' });
    }
});

// Solicitudes del propietario: consulta y aprobación exclusivamente desde Admin Central.
router.get('/solicitudes', async (_req, res) => {
    try {
        const { data, error } = await supabase.from('solicitudes')
            .select('id,tipo,user_id,email,tienda_actual,tienda_slug,plan_actual,plan_deseado,meses,codigo_pago,motivo,estado,created_at,processed_at,motivo_admin')
            .order('created_at', { ascending: false }).limit(200);
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, solicitudes: data || [] });
    } catch (error) {
        console.error('[admin:solicitudes] Error consultando solicitudes:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, solicitudes: [], error: 'No se pudieron cargar las solicitudes.' });
    }
});

router.post('/solicitudes/:id/aprobar', async (req, res) => {
    const id = Number(req.params.id);
    const accion = req.body?.accion;
    if (!Number.isSafeInteger(id) || id < 1 || !['aprobar', 'rechazar'].includes(accion)) {
        return res.status(400).json({ success: false, error: 'Solicitud o acción inválida.' });
    }

    let claimed = false;
    try {
        const { data: request, error: claimError } = await supabase.from('solicitudes')
            .update({ estado: 'procesando' })
            .eq('id', id).eq('estado', 'pendiente')
            .select('id,tipo,user_id,tienda_slug,plan_deseado,meses,estado')
            .maybeSingle();
        if (claimError) throw claimError;
        if (!request) return res.status(409).json({ success: false, error: 'La solicitud ya fue procesada o está siendo atendida.' });
        claimed = true;

        if (accion === 'rechazar') {
            const { error: rejectError } = await supabase.from('solicitudes').update({
                estado: 'rechazado', processed_at: new Date().toISOString(),
                motivo_admin: 'Solicitud rechazada por Administración Central'
            }).eq('id', id).eq('estado', 'procesando');
            if (rejectError) throw rejectError;
            return res.json({ success: true, estado: 'rechazado' });
        }

        if (request.tipo !== 'upgrade_plan') {
            await supabase.from('solicitudes').update({ estado: 'pendiente' }).eq('id', id).eq('estado', 'procesando');
            return res.status(409).json({ success: false, error: 'Este tipo de solicitud requiere un flujo de aprobación diferente.' });
        }

        const { data: plan, error: planError } = await supabase.from('plans')
            .select('id,nombre,max_productos,activo,requiere_pago')
            .eq('id', request.plan_deseado).maybeSingle();
        if (planError) throw planError;
        if (!plan || plan.activo !== true || plan.requiere_pago !== true ||
            !Number.isSafeInteger(Number(plan.max_productos)) || Number(plan.max_productos) < 1) {
            throw new Error('El plan solicitado ya no está disponible o tiene límites inválidos.');
        }

        if (typeof request.user_id !== 'string' || !request.user_id) {
            throw new Error('La solicitud no contiene la identidad autenticada del propietario.');
        }
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id,owner_id,fecha_vencimiento').eq('id', request.tienda_slug)
            .eq('owner_id', request.user_id).maybeSingle();
        if (storeError) throw storeError;
        if (!store) throw new Error('La tienda ya no pertenece al usuario que realizó la solicitud.');

        const mesesSolicitados = Number(request.meses);
        if (![0, 1, 3, 6, 12].includes(mesesSolicitados)) throw new Error('La duración solicitada no es válida.');
        const nuevaFechaVencimiento = mesesSolicitados === 0
            ? new Date(PERMANENT_EXPIRY)
            : calculateSubscriptionExpiry(store.fecha_vencimiento, mesesSolicitados);
        const { error: updateStoreError } = await supabase.from('stores').update({
            plan: plan.id,
            max_productos: Number(plan.max_productos),
            fecha_vencimiento: mesesSolicitados === 0 ? '9999-12-31' : nuevaFechaVencimiento.toISOString().slice(0, 10),
            estado_pago: 'activo',
            updated_at: new Date().toISOString()
        }).eq('id', store.id).eq('owner_id', store.owner_id);
        if (updateStoreError) throw updateStoreError;

        const { error: approveError } = await supabase.from('solicitudes').update({
            estado: 'aprobado', processed_at: new Date().toISOString(),
            motivo_admin: `Plan ${plan.nombre || plan.id} asignado por Administración Central`
        }).eq('id', id).eq('estado', 'procesando');
        if (approveError) throw approveError;

        return res.json({ success: true, estado: 'aprobado', plan: plan.id, max_productos: Number(plan.max_productos), meses: mesesSolicitados, permanente: mesesSolicitados === 0, fecha_vencimiento: mesesSolicitados === 0 ? '9999-12-31' : nuevaFechaVencimiento.toISOString().slice(0, 10) });
    } catch (error) {
        if (claimed) {
            await supabase.from('solicitudes').update({ estado: 'pendiente' }).eq('id', id).eq('estado', 'procesando');
        }
        console.error('[admin:solicitudes] Error procesando solicitud:', error.code || error.message || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo procesar la solicitud. Sigue pendiente para revisarla nuevamente.' });
    }
});


// ============ ENTREGAS DE CÓDIGO: EXPEDIENTES COMERCIALES ============
// Estas rutas están protegidas por requireAuth en el montaje global /api/admin.
const CODE_DELIVERY_FIELDS = [
    'id', 'case_number', 'store_id', 'company_id', 'branch_id', 'buyer_type',
    'buyer_name', 'buyer_legal_name', 'buyer_email', 'buyer_phone', 'buyer_country_code',
    'commercial_mode', 'status', 'payment_state', 'amount', 'currency', 'payment_method',
    'payment_reference', 'paid_at', 'payment_verified_at', 'license_type', 'rights_scope',
    'contract_version', 'contract_accepted_at', 'installation_included', 'installation_status',
    'maintenance_included', 'maintenance_status', 'package_version', 'package_sha256',
    'delivered_at', 'delivered_to', 'created_at', 'updated_at'
].join(',');

const CODE_DELIVERY_MODES = new Set([
    'hosted_service', 'independent_code', 'code_installation',
    'code_maintenance', 'code_installation_maintenance'
]);
const CODE_DELIVERY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function cleanDeliveryText(value, maxLength = 180) {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    return normalized ? normalized.slice(0, maxLength) : null;
}

async function addCodeDeliveryEvent({ caseId, eventType, previousStatus = null, newStatus = null, details = {} }) {
    const { error } = await supabase.from('code_delivery_case_events').insert({
        case_id: caseId,
        event_type: eventType,
        previous_status: previousStatus,
        new_status: newStatus,
        details,
        actor_role: 'superadmin',
        actor_identifier: 'central_admin'
    });
    if (error) throw error;
}

router.get('/entregas', async (req, res) => {
    const status = cleanDeliveryText(req.query.status, 30);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    if (status && !['draft', 'pending_payment', 'paid', 'under_review', 'approved', 'delivered', 'cancelled'].includes(status)) {
        return res.status(400).json({ success: false, error: 'Estado de expediente inválido.' });
    }
    try {
        let query = supabase.from('code_delivery_cases').select(CODE_DELIVERY_FIELDS)
            .order('created_at', { ascending: false }).limit(limit);
        if (status) query = query.eq('status', status);
        const { data, error } = await query;
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, expedientes: data || [] });
    } catch (error) {
        console.error('[admin:entregas] Error consultando expedientes:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, expedientes: [], error: 'No se pudieron cargar los expedientes.' });
    }
});

router.post('/entregas', async (req, res) => {
    const body = req.body || {};
    const buyerName = cleanDeliveryText(body.buyer_name, 180);
    const buyerEmail = cleanDeliveryText(body.buyer_email, 254)?.toLowerCase() || null;
    const buyerPhone = cleanDeliveryText(body.buyer_phone, 40);
    const storeId = cleanDeliveryText(body.store_id, 80);
    const commercialMode = cleanDeliveryText(body.commercial_mode, 40);
    const buyerType = cleanDeliveryText(body.buyer_type, 20) || 'individual';
    const currency = (cleanDeliveryText(body.currency, 3) || 'USD').toUpperCase();
    const amount = body.amount === undefined || body.amount === '' ? 0 : Number(body.amount);
    const rightsScope = body.rights_scope && typeof body.rights_scope === 'object' && !Array.isArray(body.rights_scope) ? body.rights_scope : {};

    if (!buyerName || buyerName.length < 2 || !CODE_DELIVERY_MODES.has(commercialMode) ||
        !['individual', 'business', 'reseller'].includes(buyerType) ||
        !Number.isFinite(amount) || amount < 0 || amount > 999999999999.99 ||
        !/^[A-Z]{3}$/.test(currency) ||
        (buyerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) ||
        (storeId && !/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) ||
        Buffer.byteLength(JSON.stringify(rightsScope), 'utf8') > 10000) {
        return res.status(400).json({ success: false, error: 'Revisa el comprador, modalidad, tienda e importe del expediente.' });
    }

    try {
        let store = null;
        if (storeId) {
            const { data, error } = await supabase.from('stores')
                .select('id,nombre,company_id,branch_id,plan,activa,estado_pago')
                .eq('id', storeId).maybeSingle();
            if (error) throw error;
            if (!data) return res.status(404).json({ success: false, error: 'La tienda seleccionada no existe.' });
            store = data;
        }

        const installationIncluded = ['code_installation', 'code_installation_maintenance'].includes(commercialMode);
        const maintenanceIncluded = ['code_maintenance', 'code_installation_maintenance'].includes(commercialMode);
        const record = {
            store_id: store?.id || null,
            company_id: store?.company_id || null,
            branch_id: store?.branch_id || null,
            buyer_type: buyerType,
            buyer_name: buyerName,
            buyer_legal_name: cleanDeliveryText(body.buyer_legal_name, 180),
            buyer_email: buyerEmail,
            buyer_phone: buyerPhone,
            buyer_country_code: cleanDeliveryText(body.buyer_country_code, 2)?.toUpperCase() || null,
            commercial_mode: commercialMode,
            status: 'draft',
            payment_state: 'unpaid',
            amount: Number(amount.toFixed(2)),
            currency,
            license_type: ['non_exclusive', 'exclusive', 'assignment'].includes(body.license_type) ? body.license_type : 'not_selected',
            rights_scope: rightsScope,
            installation_included: installationIncluded,
            installation_status: installationIncluded ? 'pending' : 'not_included',
            maintenance_included: maintenanceIncluded,
            maintenance_status: maintenanceIncluded ? 'pending' : 'not_included',
            store_snapshot: store ? { id: store.id, nombre: store.nombre, plan: store.plan, activa: store.activa, estado_pago: store.estado_pago } : {},
            internal_notes: cleanDeliveryText(body.internal_notes, 4000),
            created_by: 'superadmin',
            updated_by: 'superadmin'
        };
        const { data: created, error } = await supabase.from('code_delivery_cases')
            .insert(record).select(CODE_DELIVERY_FIELDS).single();
        if (error) throw error;
        let auditWarning = false;
        try {
            await addCodeDeliveryEvent({
                caseId: created.id, eventType: 'case_created', newStatus: 'draft',
                details: { commercial_mode: commercialMode, payment_state: 'unpaid', amount: record.amount, currency }
            });
        } catch (eventError) {
            auditWarning = true;
            console.error('[admin:entregas] Borrador creado sin evento de auditoría:', eventError.code || 'AUDIT_EVENT_FAILED');
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.status(201).json({ success: true, audit_warning: auditWarning, expediente: created });
    } catch (error) {
        console.error('[admin:entregas] Error creando expediente:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo crear el expediente.' });
    }
});

router.post('/entregas/:id/submit', async (req, res) => {
    const id = req.params.id;
    if (!CODE_DELIVERY_UUID.test(id)) return res.status(400).json({ success: false, error: 'Identificador de expediente inválido.' });
    try {
        const { data: updated, error } = await supabase.from('code_delivery_cases')
            .update({ status: 'pending_payment', updated_by: 'superadmin', updated_at: new Date().toISOString() })
            .eq('id', id).eq('status', 'draft')
            .select(CODE_DELIVERY_FIELDS).maybeSingle();
        if (error) throw error;
        if (!updated) return res.status(409).json({ success: false, error: 'El expediente ya no está en borrador o fue procesado.' });
        let auditWarning = false;
        try {
            await addCodeDeliveryEvent({ caseId: id, eventType: 'payment_requested', previousStatus: 'draft', newStatus: 'pending_payment' });
        } catch (eventError) {
            auditWarning = true;
            console.error('[admin:entregas] Estado actualizado sin evento de auditoría:', eventError.code || 'AUDIT_EVENT_FAILED');
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, audit_warning: auditWarning, expediente: updated });
    } catch (error) {
        console.error('[admin:entregas] Error enviando expediente a pago:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, error: 'No se pudo actualizar el expediente.' });
    }
});

router.get('/entregas/:id/events', async (req, res) => {
    const id = req.params.id;
    if (!CODE_DELIVERY_UUID.test(id)) return res.status(400).json({ success: false, error: 'Identificador de expediente inválido.' });
    try {
        const { data, error } = await supabase.from('code_delivery_case_events')
            .select('id,event_type,previous_status,new_status,details,actor_role,created_at')
            .eq('case_id', id).order('created_at', { ascending: false }).limit(100);
        if (error) throw error;
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ success: true, eventos: data || [] });
    } catch (error) {
        console.error('[admin:entregas] Error consultando auditoría:', error.code || 'DB_ERROR');
        return res.status(503).json({ success: false, eventos: [], error: 'No se pudo cargar el historial del expediente.' });
    }
});

export default router;
