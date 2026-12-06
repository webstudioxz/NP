// ============================================================
// src/routes/adminRoutes.js — CORREGIDO v3 (CON SOPORTE DE IMÁGENES)
// ============================================================

import express from 'express';
import multer from 'multer';
import { login, verifySession, logout } from '../controllers/authController.js';
import { createProduct, updateProduct, deleteProduct, getProducts } from '../controllers/productController.js';
import { getOrders, searchOrder, updateOrderStatus, deleteOrder, deleteAllOrders } from '../controllers/orderController.js';
import { createStore, updateStore, deleteStore, getStoresInfo, getStoreById } from '../controllers/storeController.js';
import { requireAuth } from '../middlewares/auth.js';
import { supabase } from '../config/supabase.js';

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

// ============ AUTENTICACIÓN ============
router.post('/login', login);
router.get('/verify-session', verifySession);
router.post('/logout', logout);

// ============ RUTAS PROTEGIDAS (Requieren Token) ============
router.use(requireAuth);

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
        const { monedaBase, tasas } = req.body;
        await supabase.from('config').upsert({
            id: 1,
            moneda_base: monedaBase,
            tasas,
            updated_at: new Date().toISOString()
        });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

export default router;