// ============================================================
// src/routes/apiRoutes.js — CORREGIDO v2
// ============================================================

import express from 'express';
import { getProducts } from '../controllers/productController.js';
import { createOrder } from '../controllers/orderController.js';
import { getStoreConfig, sanitizePublicConfig } from '../controllers/storeController.js';
import { checkRateLimit } from '../middlewares/rateLimit.js';
import { supabase } from '../config/supabase.js';

const router = express.Router();

router.get('/status', (req, res) => res.json({ online: true }));

router.get('/config', async (req, res) => {
    try {
        const { data, error } = await supabase.from('config')
            .select('moneda_base, tasas').eq('id', 1).maybeSingle();
        if (error) throw error;
        if (!data) return res.json({ moneda_base: 'CUP', tasas: { CUP: 1, USD: 0.04, EUR: 0.037 } });
        const tasas = { ...(data.tasas || {}) };
        delete tasas._payment_settings;
        res.json({ moneda_base: data.moneda_base || 'CUP', tasas });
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
        const ahora = Date.now();
        const visibles = (data || []).filter(t => {
            if (!t || typeof t.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(t.id)) return false;
            if (t.pausada === true || t.activa !== true || t.estado_pago === 'cancelado') return false;
            if (t.fecha_vencimiento && !String(t.fecha_vencimiento).startsWith('9999')) {
                const vencimiento = Date.parse(t.fecha_vencimiento);
                if (!Number.isFinite(vencimiento) || vencimiento < ahora) return false;
            }
            return true;
        }).map(t => ({
            id: t.id,
            nombre: t.nombre || 'Tienda',
            descripcion: t.descripcion || '',
            icono: t.icono || '🛒'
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

        const ahora = new Date();
        const vencida = data.fecha_vencimiento &&
            !String(data.fecha_vencimiento).startsWith('9999') &&
            new Date(data.fecha_vencimiento) < ahora;

        if (data.pausada === true || data.activa === false || data.estado_pago === 'cancelado' || vencida) {
            // 🚨 FIX: Calcular pausada_mensaje según el motivo real de indisponibilidad.
            // Cuando activa===false la tienda está pendiente de liberación por el admin,
            // NO está "pausada" por el dueño. El mensaje debe reflejar eso para que el
            // storefront no muestre "Volvemos pronto" cuando en realidad está "en revisión".
            let pausada_mensaje = null;
            if (data.activa === false && !data.pausada) {
                pausada_mensaje = 'Tienda en revisión. Pronto estará disponible.';
            } else if (data.pausada === true) {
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
                inactiva: data.activa === false,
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
        res.json({ id: data.id, nombre: data.nombre, descripcion: data.descripcion, icono: data.icono, categorias: data.categorias, configuracion: sanitizePublicConfig(data.configuracion) });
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
        const { data } = await supabase.from('stores').select('categorias').eq('id', req.query.tienda).single();
        res.json(data?.categorias || ['otros']);
    } catch (e) { res.json(['otros']); }
});

router.post('/pedidos', checkRateLimit, createOrder);

router.get('/push/public-key', (req, res) => res.json({ publicKey: process.env.VAPID_PUBLIC_KEY }));



export default router;