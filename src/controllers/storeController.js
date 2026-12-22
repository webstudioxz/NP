// ============================================================
// src/controllers/storeController.js — CORREGIDO v3
// ============================================================

import { supabase } from '../config/supabase.js';
import { isStorePubliclyAvailable } from '../utils/subscription.js';

// 🚨 Merge profundo: preserva claves anidadas que no vengan en el payload
function mergeProfundo(target = {}, source = {}) {
    const output = { ...target };
    Object.keys(source || {}).forEach(key => {
        // No permitir claves capaces de alterar prototipos al editar la configuración completa.
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') return;
        const sv = source[key];
        const tv = target[key];
        if (sv && typeof sv === 'object' && !Array.isArray(sv) &&
            tv && typeof tv === 'object' && !Array.isArray(tv)) {
            output[key] = mergeProfundo(tv, sv);
        } else {
            output[key] = sv;
        }
    });
    return output;
}

// 🚨 Normaliza días (acepta números, strings, nombres)
function normalizarDias(dias) {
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

export const getStoresInfo = async (req, res) => {
    try {
        const { data, error } = await supabase.from('stores').select('*');
        if (error) throw error;
        res.json(data || []);
    } catch (error) { res.status(500).json({ error: error.message }); }
};

export const getStoreById = async (req, res) => {
    try {
        const { data, error } = await supabase.from('stores').select('*').eq('id', req.params.id).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'No encontrada' });
        res.json(data);
    } catch (error) { res.status(500).json({ error: error.message }); }
};

export function sanitizePublicConfig(config = {}) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return {};

    // Lista explícita de datos que el escaparate público necesita.
    // Cualquier clave interna, futura o desconocida queda excluida por defecto.
    const safe = {};
    if (typeof config.tipo === 'string') safe.tipo = config.tipo;
    if (config.tipo_negocio === 'optica') safe.tipo_negocio = 'optica';
    // El fondo es una preferencia pública de apariencia; publicar solo los tres valores permitidos.
    const storeBackground = config.appearance?.store_background;
    if (['ivory', 'white', 'black'].includes(storeBackground)) {
        safe.appearance = { store_background: storeBackground };
    }
    if (config.modulo_optica === true) safe.modulo_optica = true;
    if (typeof config.whatsapp_por_producto === 'boolean') safe.whatsapp_por_producto = config.whatsapp_por_producto;
    if (['admin', 'whatsapp', 'ambos'].includes(config.notificaciones_modo)) {
        safe.notificaciones_modo = config.notificaciones_modo;
    }

    const copyFields = (source, fields) => {
        if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
        const result = {};
        for (const field of fields) {
            const value = source[field];
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                result[field] = value;
            } else if (field === 'dias' && Array.isArray(value)) {
                result[field] = value.filter(day => Number.isInteger(day) && day >= 0 && day <= 6);
            }
        }
        return Object.keys(result).length ? result : undefined;
    };

    const nestedFields = {
        horario: ['apertura', 'cierre', 'dias', 'intervalo'],
        envio: ['disponible', 'costo', 'tiempo_estimado'],
        garantia: ['disponible', 'duracion', 'descripcion'],
        datos_bancarios: ['numero_tarjeta', 'whatsapp_confirmacion', 'qr_tarjeta'],
        contacto: ['telefono', 'email', 'ubicacion']
    };
    for (const [key, fields] of Object.entries(nestedFields)) {
        const value = copyFields(config[key], fields);
        if (value) safe[key] = value;
    }

    if (config.branding && typeof config.branding === 'object' && !Array.isArray(config.branding)) {
        const branding = {};
        for (const [field, maxLength] of [
            ['tagline', 80], ['booking_specialty', 60], ['booking_title', 120], ['booking_description', 300]
        ]) {
            const value = config.branding[field];
            if (typeof value === 'string' && value.trim().length <= maxLength) {
                branding[field] = value.trim();
            }
        }
        for (const field of ['logo_url', 'owner_image_url', 'booking_hero_image', 'booking_banner_image']) {
            const value = config.branding[field];
            if (typeof value !== 'string' || value.length > 2048) continue;
            try {
                const url = new URL(value);
                if (url.protocol === 'https:' && !url.username && !url.password) branding[field] = url.href;
            } catch { /* No publicar URLs de imagen no válidas */ }
        }
        const imagePositionX = Number(config.branding.owner_image_position_x);
        if (Number.isFinite(imagePositionX)) branding.owner_image_position_x = Math.min(140, Math.max(100, imagePositionX));
        if (Object.keys(branding).length) safe.branding = branding;
    }

    if (Array.isArray(config.metodos_pago)) {
        safe.metodos_pago = [...new Set(config.metodos_pago
            .filter(method => typeof method === 'string')
            .map(method => method.trim())
            .filter(method => method.length > 0 && method.length <= 40))].slice(0, 20);
    }

    // Las tasas y métodos de pago pertenecen a la configuración comercial
    // pública: el checkout necesita recibir exactamente lo que Admin Central guarda.
    if (config.tasas && typeof config.tasas === 'object' && !Array.isArray(config.tasas)) {
        const rates = {};
        for (const currency of ['CUP', 'USD', 'EUR']) {
            const value = Number(config.tasas[currency]);
            if (Number.isFinite(value) && value > 0 && value <= 100000000) rates[currency] = value;
        }
        if (Object.keys(rates).length) safe.tasas = rates;
    }
    return safe;
}

export const getStoreConfig = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    try {
        if (typeof req.params.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(req.params.id)) return res.status(400).json({ error: 'Identificador de tienda inválido' });
        const { data, error } = await supabase.from('stores')
            .select('configuracion, activa, pausada, estado_pago, fecha_vencimiento')
            .eq('id', req.params.id).maybeSingle();
        if (error) throw error;
        if (!data || !isStorePubliclyAvailable(data)) return res.status(404).json({ error: 'Tienda no disponible' });
        return res.json(sanitizePublicConfig(data.configuracion || {}));
    } catch (error) {
        console.error('[GET /api/tiendas/:id/config] Error consultando tienda:', error?.code || 'SUPABASE_ERROR');
        return res.status(500).json({ error: 'No se pudo cargar la configuración de la tienda' });
    }
};

export const createStore = async (req, res) => {
    try {
        const cfg = req.body.configuracion || {};
        if (cfg.horario && cfg.horario.dias !== undefined) {
            cfg.horario.dias = normalizarDias(cfg.horario.dias);
        }
        const { error } = await supabase.from('stores').insert({
            id: req.body.id,
            nombre: req.body.nombre,
            icono: req.body.icono,
            descripcion: req.body.descripcion,
            configuracion: cfg,
            categorias: req.body.categorias,
            // La creación desde el panel central es una publicación autorizada por el administrador.
            activa: true,
            pausada: false,
            estado_pago: 'activo',
            created_at: new Date(),
            updated_at: new Date()
        });
        if (error) throw error;
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};

// 🚨 UPDATE: merge profundo + preserva pausada_por / pausada_mensaje
export const updateStore = async (req, res) => {
    try {
        const slug = req.params.id;

        // 1. Leer configuración actual
        const { data: current, error: errGet } = await supabase
            .from('stores')
            .select('configuracion')
            .eq('id', slug)
            .maybeSingle();
        if (errGet) throw errGet;
        if (!current) return res.status(404).json({ error: 'Tienda no encontrada' });

        // 2. Preparar incoming
        const incomingRaw = req.body.configuracion;
        if (!incomingRaw || typeof incomingRaw !== 'object' || Array.isArray(incomingRaw)) {
            return res.status(400).json({ success: false, error: 'Configuración de tienda inválida' });
        }

        // El tipo es un campo crítico: solo se aceptan las dos modalidades soportadas.
        if (incomingRaw.tipo !== undefined &&
            !['tienda', 'reserva'].includes(incomingRaw.tipo)) {
            return res.status(400).json({ success: false, error: 'Tipo de tienda inválido' });
        }

        // Copiar antes de normalizar para no mutar req.body.
        const incoming = { ...incomingRaw };
        if (incomingRaw.horario && typeof incomingRaw.horario === 'object' &&
            !Array.isArray(incomingRaw.horario)) {
            incoming.horario = { ...incomingRaw.horario };
            if (incoming.horario.dias !== undefined) {
                incoming.horario.dias = normalizarDias(incoming.horario.dias);
            }
        }

        // 3. Merge profundo; el tipo seleccionado prevalece explícitamente.
        const merged = mergeProfundo(current.configuracion || {}, incoming);
        if (incomingRaw.tipo !== undefined) merged.tipo = incomingRaw.tipo;

        // 4. Garantizar estructura mínima
        if (!merged.horario) merged.horario = {};
        if (!Array.isArray(merged.horario.dias)) merged.horario.dias = [1, 2, 3, 4, 5, 6];

        // 5. Payload final
        const payload = {
            nombre: req.body.nombre,
            icono: req.body.icono,
            descripcion: req.body.descripcion,
            categorias: req.body.categorias,
            configuracion: merged,
            updated_at: new Date()
        };

        // 6. Campos opcionales (solo si vienen)
        if (req.body.pausada !== undefined) payload.pausada = req.body.pausada === true;
        if (req.body.pausada_por !== undefined) payload.pausada_por = req.body.pausada_por || null;
        if (req.body.pausada_mensaje !== undefined) payload.pausada_mensaje = req.body.pausada_mensaje || null;
        if (req.body.plan !== undefined) payload.plan = req.body.plan;
        if (req.body.fecha_vencimiento !== undefined) payload.fecha_vencimiento = req.body.fecha_vencimiento;

        const { data: updated, error } = await supabase
            .from('stores')
            .update(payload)
            .eq('id', slug)
            .select('id, configuracion')
            .maybeSingle();
        if (error) throw error;
        if (!updated) {
            return res.status(404).json({ success: false, error: 'La tienda no fue actualizada' });
        }

        // No confirmar al panel un cambio de modalidad que no quedó persistido.
        if (incomingRaw.tipo !== undefined && updated.configuracion?.tipo !== incomingRaw.tipo) {
            console.error('[updateStore] El tipo persistido no coincide con el solicitado');
            return res.status(409).json({ success: false, error: 'No se pudo confirmar el cambio de tipo de tienda' });
        }

        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.json({ success: true, id: updated.id, configuracion: updated.configuracion || merged });
    } catch (error) {
        console.error('❌ [updateStore]', error);
        res.status(500).json({ error: error.message });
    }
};

export const deleteStore = async (req, res) => {
    try {
        const { error } = await supabase.from('stores').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: error.message }); }
};