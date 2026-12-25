// ============================================================
// src/controllers/orderController.js — CORREGIDO v4 (BLINDADO)
// ============================================================

import { supabase } from '../config/supabase.js';
import { generarCodigoUnico } from '../utils/helpers.js';
import { recordSentinelaBusinessEvent } from '../services/sentinela.js';
import { isStorePubliclyAvailable } from '../utils/subscription.js';
import { recordSentinelaStage } from '../services/sentinelaTracing.js';

// 🚨 Resuelve el WhatsApp al que debe ir el pedido.
async function resolverContacto(tienda, items) {
    try {
        const { data: store } = await supabase
            .from('stores')
            .select('configuracion')
            .eq('id', tienda)
            .maybeSingle();

        const cfg = store?.configuracion || {};
        const esReserva = cfg.tipo === 'reserva';
        const esOptica = cfg.tipo_negocio === 'optica' && cfg.modulo_optica === true;
        const defaultWa = cfg.datos_bancarios?.whatsapp_confirmacion || cfg.contacto?.telefono || '';

        // 🔴 MODO RESERVA: nunca usa proveedor
        if (esReserva || esOptica) {
            return { whatsapp: defaultWa, contacto_nombre: null };
        }

        // Si no está activado el multi-contacto, va al WhatsApp de la tienda
        if (cfg.whatsapp_por_producto !== true) {
            return { whatsapp: defaultWa, contacto_nombre: null };
        }

        // Multi-contacto activo: buscar el primer ítem con whatsapp_proveedor
        const ids = (items || []).map(i => i.id).filter(Boolean);
        if (!ids.length) return { whatsapp: defaultWa, contacto_nombre: null };

        const { data: prods } = await supabase
            .from('products')
            .select('id, whatsapp_proveedor, contacto_nombre')
            .eq('tienda', tienda)
            .in('id', ids);

        const map = {};
        (prods || []).forEach(p => { map[p.id] = p; });

        // Recorrer en el orden de los items del carrito
        for (const it of items) {
            const p = map[it.id];
            if (p && p.whatsapp_proveedor && String(p.whatsapp_proveedor).trim()) {
                return {
                    whatsapp: String(p.whatsapp_proveedor).trim(),
                    contacto_nombre: p.contacto_nombre ? String(p.contacto_nombre).trim() : null
                };
            }
        }

        // Si nadie tiene whatsapp_proveedor, cae al de la tienda
        return { whatsapp: defaultWa, contacto_nombre: null };
    } catch (e) {
        console.error('❌ [resolverContacto]', e);
        return { whatsapp: '', contacto_nombre: null };
    }
}

export const createOrder = async (req, res) => {
    try {
        await recordSentinelaStage({ stage: 'order_received', state: 'processing', department: 'orders' });
        const rejectOrder = async (status, error, stage) => {
            await recordSentinelaStage({ stage, state: 'rejected', department: 'orders', errorCode: stage, terminal: true });
            return res.status(status).json({ success: false, error });
        };
        const tiendaRaw = req.body?.tienda;
        if (typeof tiendaRaw !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tiendaRaw)) {
            return rejectOrder(400, 'Identificador de tienda inválido', 'order_invalid_store');
        }
        const tienda = tiendaRaw.trim();
        const codigoSolicitado = req.body?.codigoCliente;
        if (codigoSolicitado !== undefined && (typeof codigoSolicitado !== 'string' || !/^[A-F0-9]{16}$/i.test(codigoSolicitado))) {
            return rejectOrder(400, 'Identificador de solicitud inválido', 'order_invalid_request_id');
        }
        const nombre = String(req.body.nombre || '').trim();
        const telefono = String(req.body.telefono || '').trim();
        const direccion = String(req.body.direccion || '').trim();
        const carnet = String(req.body.carnet || '').trim();
        const metodoPago = typeof req.body?.metodoPago === 'string' ? req.body.metodoPago.trim() : 'Efectivo';
        if (!metodoPago || metodoPago.length > 40) return rejectOrder(400, 'Método de pago inválido', 'order_invalid_payment_method');
        if (req.body?.moneda !== undefined && !['CUP', 'USD', 'EUR'].includes(req.body.moneda)) {
            return rejectOrder(400, 'Moneda no válida', 'order_invalid_currency');
        }
        const moneda = req.body?.moneda || 'CUP';
        const incomingItems = Array.isArray(req.body.items) ? req.body.items : [];

        if (!nombre || !telefono || !direccion || !incomingItems.length || incomingItems.length > 30) {
            return rejectOrder(400, 'Datos del pedido incompletos o inválidos', 'order_incomplete_payload');
        }
        if (nombre.length > 60 || telefono.length > 20 || direccion.length > 200 || carnet.length > 30 || /[\u0000-\u001F]/.test(nombre + telefono + direccion + carnet)) {
            return rejectOrder(400, 'Uno de los datos supera el límite permitido', 'order_payload_limit_rejected');
        }
        await recordSentinelaStage({ stage: 'order_payload_validated', state: 'completed', department: 'orders' });

        // La tienda debe existir y estar disponible. No se confía en el estado del navegador.
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id, configuracion, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (store) await recordSentinelaStage({ stage: 'order_store_verified', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, table: 'stores', operation: 'select' });
        if (!store) return rejectOrder(404, 'Tienda no encontrada', 'order_store_not_found');
        if (!isStorePubliclyAvailable(store)) {
            return rejectOrder(403, 'La tienda no está disponible para recibir pedidos', 'order_store_unavailable');
        }
        if (store.configuracion?.tipo === 'reserva') {
            return rejectOrder(400, 'Esta tienda gestiona reservas, no pedidos', 'order_store_reservations_only');
        }

        const allowedMethods = Array.isArray(store.configuracion?.metodos_pago) && store.configuracion.metodos_pago.length
            ? store.configuracion.metodos_pago
            : ['Efectivo'];
        if (!allowedMethods.includes(metodoPago)) {
            return rejectOrder(400, 'Método de pago no válido', 'order_payment_method_not_allowed');
        }

        // Recuperar precios y datos oficiales desde la base de datos. Se ignoran
        // nombre, precio, imagen y total enviados por el navegador.
        const requestedById = new Map();
        for (const item of incomingItems) {
            const id = Number(item?.id);
            const qty = Number(item?.qty);
            if (!Number.isSafeInteger(id) || id < 1 || !Number.isInteger(qty) || qty < 1 || qty > 3) {
                return rejectOrder(400, 'Producto o cantidad inválidos', 'order_invalid_product_quantity');
            }
            const key = String(id);
            const totalQty = (requestedById.get(key)?.qty || 0) + qty;
            if (totalQty > 3) {
                return rejectOrder(400, 'Máximo 3 unidades por producto', 'order_quantity_limit');
            }
            requestedById.set(key, { id, qty: totalQty });
        }
        const normalized = [...requestedById.values()];
        const ids = normalized.map(item => item.id);
        const { data: products, error: productsError } = await supabase.from('products')
            .select('id, tienda, nombre, precio, descuento, imagen, disponible')
            .eq('tienda', tienda).in('id', ids);
        if (productsError) throw productsError;
        await recordSentinelaStage({ stage: 'order_products_loaded', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, table: 'products', operation: 'select' });
        const productMap = new Map((products || []).map(product => [String(product.id), product]));
        if (productMap.size !== ids.length) {
            return rejectOrder(400, 'Uno o más productos no pertenecen a esta tienda', 'order_product_store_mismatch');
        }

        const items = [];
        let total = 0;
        for (const requested of normalized) {
            const product = productMap.get(String(requested.id));
            if (!product || !(product.disponible === true || product.disponible === 'true')) {
                return rejectOrder(400, 'Uno o más productos no están disponibles', 'order_product_unavailable');
            }
            const price = Number(product.precio);
            const discount = Number(product.descuento || 0);
            if (!Number.isFinite(price) || price < 0 || !Number.isFinite(discount) || discount < 0 || discount > 100) {
                return rejectOrder(400, 'El precio de un producto no es válido', 'order_invalid_product_price');
            }
            const finalPrice = Math.round(price * (1 - discount / 100) * 100) / 100;
            total += finalPrice * requested.qty;
            items.push({
                id: product.id,
                nombre: product.nombre,
                precio: finalPrice,
                qty: requested.qty,
                imagen: product.imagen || ''
            });
        }
        total = Math.round(total * 100) / 100;
        const { data: currencyConfig, error: currencyError } = await supabase.from('config')
            .select('tasas').eq('id', 1).maybeSingle();
        if (currencyError) throw currencyError;
        const configuredRate = moneda === 'CUP' ? 1 : Number(currencyConfig?.tasas?.[moneda]);
        const totalDisplay = Math.round(total * (Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : 1) * 100) / 100;

        await recordSentinelaStage({ stage: 'order_totals_calculated', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true });
        const contacto = await resolverContacto(tienda, items);
        const notificationMode = ['admin', 'whatsapp', 'ambos'].includes(store.configuracion?.notificaciones_modo)
            ? store.configuracion.notificaciones_modo : 'admin';
        const opticalWhatsAppRequired = store.configuracion?.tipo_negocio === 'optica' && store.configuracion?.modulo_optica === true;
        const whatsappRequired = notificationMode === 'whatsapp' || notificationMode === 'ambos' || opticalWhatsAppRequired;
        const whatsappDigits = String(contacto.whatsapp || '').replace(/\D/g, '');
        if (whatsappRequired && (whatsappDigits.length < 7 || whatsappDigits.length > 15)) {
            return rejectOrder(409, 'La tienda debe configurar un número de WhatsApp válido en su panel antes de recibir pedidos por este canal.', 'order_whatsapp_not_configured');
        }
        const codigoCliente = (codigoSolicitado || generarCodigoUnico()).toUpperCase();
        const orderDataToInsert = {
            codigo_cliente: codigoCliente,
            tienda,
            nombre,
            telefono,
            carnet: carnet || null,
            direccion,
            items,
            total,
            total_display: totalDisplay,
            moneda,
            metodo_pago: metodoPago,
            contacto_nombre: contacto.contacto_nombre || null,
            estado: 'pendiente',
            created_at: new Date(),
            updated_at: new Date()
        };

        // codigo_cliente tiene una restricción UNIQUE. PostgreSQL arbitra las
        // solicitudes simultáneas con la misma clave: solo una inserta el pedido.
        await recordSentinelaStage({ stage: 'order_insert_started', state: 'processing', department: 'orders', storeId: store.id, storeVerified: true, table: 'orders', operation: 'insert' });
        const { data: insertedOrder, error: insertError } = await supabase
            .from('orders').insert(orderDataToInsert).select().single();

        let orderData = insertedOrder;
        let replayed = false;
        if (insertError?.code === '23505') {
            const { data: existingOrder, error: lookupError } = await supabase
                .from('orders').select('*').eq('codigo_cliente', codigoCliente).maybeSingle();
            if (lookupError) throw lookupError;
            if (!existingOrder) throw insertError;

            const sameRequest = existingOrder.tienda === tienda &&
                existingOrder.nombre === nombre && existingOrder.telefono === telefono &&
                existingOrder.direccion === direccion &&
                (existingOrder.carnet || '') === (carnet || '') &&
                existingOrder.metodo_pago === metodoPago && existingOrder.moneda === moneda &&
                JSON.stringify(existingOrder.items) === JSON.stringify(items);
            if (!sameRequest) {
                return rejectOrder(409, 'Esta solicitud ya fue utilizada con otros datos. Verifica el pedido anterior antes de intentar nuevamente.', 'order_idempotency_conflict');
            }
            orderData = existingOrder;
            replayed = true;
            await recordSentinelaStage({ stage: 'order_duplicate_verified', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, orderId: orderData.id, table: 'orders', operation: 'select' });
        } else if (insertError) {
            throw insertError;
        }
        if (!orderData) throw new Error('No se pudo guardar el pedido');
        if (!replayed) await recordSentinelaStage({ stage: 'order_persisted', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, orderId: orderData.id, table: 'orders', operation: 'insert' });

        // Evento comercial emitido por el servidor tras validar y guardar el pedido.
        const sentinelaSessionId = typeof req.body?._sentinelaSessionId === 'string' ? req.body._sentinelaSessionId : null;
        try {
            await recordSentinelaBusinessEvent(supabase, {
                event: replayed ? 'order_replayed' : 'order_created',
                sessionId: sentinelaSessionId,
                actorUserId: req.user?.id,
                storeId: store.id,
                orderId: orderData.id,
                orderCode: codigoCliente
            });
        } catch (telemetryError) {
            console.error('[Sentinela] No se pudo correlacionar el pedido:', telemetryError.code || 'ORDER_EVENT_FAILED');
        }

        if (replayed) {
            await recordSentinelaStage({ stage: 'order_replay_response', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, orderId: orderData.id, terminal: true });
            return res.json({
                success: true,
                orderId: orderData.id,
                codigoCliente,
                total: Number(orderData.total),
                totalDisplay: Number(orderData.total_display ?? orderData.total),
                moneda: orderData.moneda || moneda,
                whatsapp_destino: whatsappDigits || null,
                contacto_nombre: contacto.contacto_nombre || orderData.contacto_nombre || null,
                items: orderData.items || [],
                replayed: true
            });
        }

        // El aviso al propietario se procesa desde communication_outbox.
        // WhatsApp continúa siendo una apertura manual desde el dispositivo del cliente.

        await recordSentinelaStage({ stage: 'order_response_ready', state: 'completed', department: 'orders', storeId: store.id, storeVerified: true, orderId: orderData.id, terminal: true });
        res.json({
            success: true,
            orderId: orderData.id,
            codigoCliente,
            total,
            totalDisplay,
            moneda,
            whatsapp_destino: whatsappDigits || null,
            contacto_nombre: contacto.contacto_nombre || null,
            items: orderData.items || []
        });
    } catch (error) {
        await recordSentinelaStage({ stage: 'order_processing_failed', state: 'failed', department: 'orders', errorCode: /^[A-Z0-9_]{1,48}$/.test(String(error?.code || '')) ? error.code : 'ORDER_PROCESSING_FAILED', terminal: true });
        console.error('❌ Error creando pedido:', error);
        res.status(500).json({ success: false, error: 'No se pudo procesar el pedido' });
    }
};

async function requireSalesMode(tienda, res) {
    if (!tienda) {
        res.status(400).json({ success: false, error: 'Falta tienda' });
        return false;
    }
    const { data: store, error } = await supabase.from('stores')
        .select('id, configuracion').eq('id', tienda).maybeSingle();
    if (error) throw error;
    if (!store) {
        res.status(404).json({ success: false, error: 'Tienda no encontrada' });
        return false;
    }
    if (store.configuracion?.tipo === 'reserva') {
        res.status(409).json({ success: false, error: 'Esta tienda está en modo reservas; los pedidos están desactivados' });
        return false;
    }
    return true;
}

export const getOrders = async (req, res) => {
    try {
        if (req.query.tienda && !(await requireSalesMode(req.query.tienda, res))) return;
        let q = supabase.from('orders').select('*').order('created_at', { ascending: false });
        if (req.query.tienda) q = q.eq('tienda', req.query.tienda);
        const { data } = await q;
        res.json(data || []);
    } catch (error) { res.json([]); }
};

export const searchOrder = async (req, res) => {
    try {
        const codigo = typeof req.query.codigo === 'string' ? req.query.codigo.trim().toUpperCase() : '';
        if (!/^[A-Z0-9]{4,20}$/.test(codigo)) return res.status(400).json({ success: false, error: 'Código de pedido inválido' });
        if (req.query.tienda && !(await requireSalesMode(req.query.tienda, res))) return;
        let q = supabase.from('orders').select('*').eq('codigo_cliente', codigo);
        if (req.query.tienda) q = q.eq('tienda', req.query.tienda);
        const { data } = await q;
        res.json({ success: true, data: data || [] });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
};

export const updateOrderStatus = async (req, res) => {
    try {
        const orderIdText = String(req.params.id || '');
        if (!/^[1-9]\d{0,9}$/.test(orderIdText) || !Number.isSafeInteger(Number(orderIdText))) {
            return res.status(400).json({ success: false, error: 'Identificador de pedido inválido' });
        }
        const allowedStatuses = new Set(['pendiente', 'confirmado', 'enviado', 'entregado']);
        const estado = typeof req.body?.estado === 'string' ? req.body.estado.trim() : '';
        if (!allowedStatuses.has(estado)) {
            return res.status(400).json({ success: false, error: 'Estado de pedido no permitido' });
        }
        if (typeof req.body?.tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(req.body.tienda.trim())) {
            return res.status(400).json({ success: false, error: 'Identificador de tienda inválido' });
        }
        if (!(await requireSalesMode(req.body.tienda.trim(), res))) return;
        const { data, error } = await supabase.from('orders')
            .update({ estado, updated_at: new Date().toISOString() })
            .eq('id', Number(orderIdText))
            .eq('tienda', req.body.tienda)
            .select('id,estado').maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ success: false, error: 'Pedido no encontrado en esta tienda' });
        return res.json({ success: true, pedido: data });
    } catch (error) {
        console.error('[orders] No se pudo actualizar el estado:', error?.code || 'ORDER_STATUS_UPDATE_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudo actualizar el estado del pedido' });
    }
};

export const deleteOrder = async (req, res) => {
    try {
        if (!(await requireSalesMode(req.query?.tienda, res))) return;
        await supabase.from('orders').delete().eq('id', req.params.id).eq('tienda', req.query.tienda);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};

export const deleteAllOrders = async (req, res) => {
    try {
        const tienda = String(req.query?.tienda || '').trim();
        if (!tienda) return res.status(400).json({ success: false, error: 'Tienda requerida' });
        if (!(await requireSalesMode(tienda, res))) return;
        const { data: deletedCount, error } = await supabase.rpc('delete_store_orders_and_reset_counter', {
            p_store_id: tienda
        });
        if (error) throw error;
        return res.json({ success: true, deleted: Number(deletedCount) || 0, nextOrderNumber: 1 });
    } catch (error) {
        console.error('[orders] No se pudieron eliminar todos los pedidos:', error?.code || 'DELETE_ALL_ORDERS_FAILED');
        return res.status(503).json({ success: false, error: 'No se pudieron eliminar los pedidos' });
    }
};