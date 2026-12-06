// ============================================================
// src/controllers/orderController.js — CORREGIDO v4 (BLINDADO)
// ============================================================

import { supabase } from '../config/supabase.js';
import { generarCodigoUnico } from '../utils/helpers.js';
import { rateLimitStore } from '../middlewares/rateLimit.js';
import { sendPushToAll } from '../utils/pushNotifications.js';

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
        const defaultWa = cfg.datos_bancarios?.whatsapp_confirmacion || cfg.contacto?.telefono || '';

        // 🔴 MODO RESERVA: nunca usa proveedor
        if (esReserva) {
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
        const tienda = String(req.body.tienda || '').trim();
        const nombre = String(req.body.nombre || '').trim();
        const telefono = String(req.body.telefono || '').trim();
        const direccion = String(req.body.direccion || '').trim();
        const carnet = String(req.body.carnet || '').trim();
        const metodoPago = String(req.body.metodoPago || 'Efectivo').trim();
        const moneda = ['CUP', 'USD', 'EUR'].includes(req.body.moneda) ? req.body.moneda : 'CUP';
        const incomingItems = Array.isArray(req.body.items) ? req.body.items : [];

        if (!tienda || !nombre || !telefono || !direccion || !incomingItems.length || incomingItems.length > 30) {
            return res.status(400).json({ success: false, error: 'Datos del pedido incompletos o inválidos' });
        }
        if (nombre.length > 60 || telefono.length > 20 || direccion.length > 200 || carnet.length > 30) {
            return res.status(400).json({ success: false, error: 'Uno de los datos supera el límite permitido' });
        }

        // La tienda debe existir y estar disponible. No se confía en el estado del navegador.
        const { data: store, error: storeError } = await supabase.from('stores')
            .select('id, configuracion, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', tienda).maybeSingle();
        if (storeError) throw storeError;
        if (!store) return res.status(404).json({ success: false, error: 'Tienda no encontrada' });
        const vencida = store.fecha_vencimiento &&
            !String(store.fecha_vencimiento).startsWith('9999') &&
            new Date(store.fecha_vencimiento) < new Date();
        if (store.activa === false || store.pausada === true || store.estado_pago === 'cancelado' || vencida) {
            return res.status(403).json({ success: false, error: 'La tienda no está disponible para recibir pedidos' });
        }
        if (store.configuracion?.tipo === 'reserva') {
            return res.status(400).json({ success: false, error: 'Esta tienda gestiona reservas, no pedidos' });
        }

        const allowedMethods = Array.isArray(store.configuracion?.metodos_pago) && store.configuracion.metodos_pago.length
            ? store.configuracion.metodos_pago
            : ['Efectivo'];
        if (!allowedMethods.includes(metodoPago)) {
            return res.status(400).json({ success: false, error: 'Método de pago no válido' });
        }

        // Recuperar precios y datos oficiales desde la base de datos. Se ignoran
        // nombre, precio, imagen y total enviados por el navegador.
        const requestedById = new Map();
        for (const item of incomingItems) {
            const id = item?.id;
            const qty = Number(item?.qty);
            if (id === undefined || id === null || !Number.isInteger(qty) || qty < 1) {
                return res.status(400).json({ success: false, error: 'Producto o cantidad inválidos' });
            }
            const key = String(id);
            const totalQty = (requestedById.get(key)?.qty || 0) + qty;
            if (totalQty > 3) {
                return res.status(400).json({ success: false, error: 'Máximo 3 unidades por producto' });
            }
            requestedById.set(key, { id, qty: totalQty });
        }
        const normalized = [...requestedById.values()];
        const ids = normalized.map(item => item.id);
        const { data: products, error: productsError } = await supabase.from('products')
            .select('id, tienda, nombre, precio, descuento, imagen, disponible')
            .eq('tienda', tienda).in('id', ids);
        if (productsError) throw productsError;
        const productMap = new Map((products || []).map(product => [String(product.id), product]));
        if (productMap.size !== ids.length) {
            return res.status(400).json({ success: false, error: 'Uno o más productos no pertenecen a esta tienda' });
        }

        const items = [];
        let total = 0;
        for (const requested of normalized) {
            const product = productMap.get(String(requested.id));
            if (!product || !(product.disponible === true || product.disponible === 'true')) {
                return res.status(400).json({ success: false, error: 'Uno o más productos no están disponibles' });
            }
            const price = Number(product.precio);
            const discount = Number(product.descuento || 0);
            if (!Number.isFinite(price) || price < 0 || !Number.isFinite(discount) || discount < 0 || discount > 100) {
                return res.status(400).json({ success: false, error: 'El precio de un producto no es válido' });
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

        const contacto = await resolverContacto(tienda, items);
        const codigoCliente = generarCodigoUnico();
        const ip = req.ip || req.connection.remoteAddress;
        const record = req.rateLimitRecord;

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
            whatsapp_destino: contacto.whatsapp || null,
            contacto_nombre: contacto.contacto_nombre || null,
            estado: 'pendiente',
            created_at: new Date(),
            updated_at: new Date()
        };

        // Mantener compatibilidad con instalaciones donde alguna columna opcional no exista.
        let insertError = null;
        let orderData = null;
        let intentos = 0;
        const maxIntentos = 4;
        while (intentos < maxIntentos) {
            const { data, error } = await supabase.from('orders').insert(orderDataToInsert).select().single();
            if (error) {
                if (error.message.includes('Could not find the') && error.message.includes('column')) {
                    const match = error.message.match(/the '([^']+)' column/);
                    if (match?.[1] && Object.prototype.hasOwnProperty.call(orderDataToInsert, match[1])) {
                        delete orderDataToInsert[match[1]];
                        intentos++;
                        continue;
                    }
                }
                insertError = error;
                break;
            }
            orderData = data;
            insertError = null;
            break;
        }
        if (insertError) throw insertError;
        if (!orderData) throw new Error('No se pudo guardar el pedido');

        if (record) {
            record.count++;
            rateLimitStore.set(ip, record);
        }

        sendPushToAll({
            title: `🛒 ¡Nuevo Pedido en ${tienda.toUpperCase()}!`,
            body: `${nombre} - Total: $${total.toFixed(2)} ${moneda}`,
            url: `/admin-cliente?tienda=${tienda}`,
            tienda
        }).catch(console.error);

        res.json({
            success: true,
            orderId: orderData.id,
            codigoCliente,
            total,
            totalDisplay,
            moneda,
            whatsapp_destino: contacto.whatsapp || null,
            contacto_nombre: contacto.contacto_nombre || null
        });
    } catch (error) {
        console.error('❌ Error creando pedido:', error);
        res.status(500).json({ success: false, error: 'No se pudo procesar el pedido' });
    }
};

export const getOrders = async (req, res) => {
    try {
        let q = supabase.from('orders').select('*').order('created_at', { ascending: false });
        if (req.query.tienda) q = q.eq('tienda', req.query.tienda);
        const { data } = await q;
        res.json(data || []);
    } catch (error) { res.json([]); }
};

export const searchOrder = async (req, res) => {
    try {
        let q = supabase.from('orders').select('*').eq('codigo_cliente', req.query.codigo);
        if (req.query.tienda) q = q.eq('tienda', req.query.tienda);
        const { data } = await q;
        res.json({ success: true, data: data || [] });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
};

export const updateOrderStatus = async (req, res) => {
    try {
        await supabase.from('orders')
            .update({ estado: req.body.estado, updated_at: new Date() })
            .eq('id', req.params.id)
            .eq('tienda', req.body.tienda);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};

export const deleteOrder = async (req, res) => {
    try {
        await supabase.from('orders').delete().eq('id', req.params.id).eq('tienda', req.query.tienda);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};

export const deleteAllOrders = async (req, res) => {
    try {
        if (req.query.tienda) {
            await supabase.from('orders').delete().eq('tienda', req.query.tienda);
        }
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};