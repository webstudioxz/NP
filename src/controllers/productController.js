// ============================================================
// src/controllers/productController.js — Productos y archivos seguros
// ============================================================

import { supabase } from '../config/supabase.js';
import { uploadToSupabase, uploadDataImage, deleteFromSupabase } from '../utils/upload.js';

// Helper: parsea imagenes_servicio venga como array, JSON o string CSV
function parseImagenesServicio(input) {
    if (input === undefined || input === null) return undefined;
    if (Array.isArray(input)) return input.map(String).filter(Boolean);
    const s = String(input).trim();
    if (!s) return [];
    try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch (_) { /* no era JSON */ }
    return s.split(',').map(x => x.trim()).filter(Boolean);
}

// Helper: normaliza los campos opcionales del producto
async function buildOptionalFields(body, uploadedImages = []) {
    const out = {};
    if (body.whatsapp_proveedor !== undefined) {
        const v = String(body.whatsapp_proveedor || '').trim();
        out.whatsapp_proveedor = v || null;
    }
    if (body.contacto_nombre !== undefined) {
        const v = String(body.contacto_nombre || '').trim();
        out.contacto_nombre = v || null;
    }
    if (body.imagen_proveedor !== undefined) {
        const v = String(body.imagen_proveedor || '').trim();
        if (v.startsWith('data:')) {
            out.imagen_proveedor = await uploadDataImage(v);
            uploadedImages.push(out.imagen_proveedor);
        } else {
            out.imagen_proveedor = v || null;
        }
    }
    if (body.requiere_carnet !== undefined) {
        out.requiere_carnet = body.requiere_carnet === true || body.requiere_carnet === 'true';
    }
    if (body.imagenes_servicio !== undefined) {
        const arr = parseImagenesServicio(body.imagenes_servicio);
        if (arr !== undefined) {
            if (arr.length > 6 || arr.some(image => image.length > 5 * 1024 * 1024)) {
                throw new Error('Galería de imágenes inválida');
            }
            out.imagenes_servicio = [];
            for (const image of arr) {
                if (image.startsWith('data:')) {
                    const publicUrl = await uploadDataImage(image);
                    uploadedImages.push(publicUrl);
                    out.imagenes_servicio.push(publicUrl);
                } else {
                    out.imagenes_servicio.push(image);
                }
            }
        }
    }
    return out;
}

// ============ GET ============
export const getProducts = async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        const tienda = req.query.tienda === undefined ? 'electro' : req.query.tienda;
        if (typeof tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
            return res.status(400).json({ error: 'Identificador de tienda inválido' });
        }
        // El WhatsApp del proveedor solo se publica cuando el dueño activa
        // explícitamente la función de contacto por producto. El panel admin
        // conserva acceso a todos los campos para gestionar sus productos.
        const isAdminRoute = req.baseUrl === '/api/admin';
        let includeProviderWhatsapp = isAdminRoute;
        if (!isAdminRoute) {
            const { data: store } = await supabase
                .from('stores')
                .select('configuracion')
                .eq('id', tienda)
                .maybeSingle();
            includeProviderWhatsapp = store?.configuracion?.whatsapp_por_producto === true;
        }

        const publicFields = 'id, nombre, descripcion, precio, descuento, imagen, disponible, categoria, contacto_nombre, imagenes_servicio, requiere_carnet';
        const fields = includeProviderWhatsapp
            ? `${publicFields}, whatsapp_proveedor`
            : publicFields;

        const { data, error } = await supabase
            .from('products')
            .select(fields)
            .eq('tienda', tienda)
            .order('created_at', { ascending: false });
        if (error) throw error;
        res.json(data || []);
    } catch (error) {
        console.error('[getProducts] Error consultando productos:', error?.code || 'SUPABASE_ERROR');
        res.status(500).json({ error: 'No se pudieron cargar los productos' });
    }
};

// ============ CREATE ============
export const createProduct = async (req, res) => {
    let uploadedImageUrl = null;
    const uploadedImages = [];
    try {
        let imagen = req.body.imagen_url || 'https://via.placeholder.com/400';

        if (req.file) {
            uploadedImageUrl = await uploadToSupabase(req.file);
            if (!uploadedImageUrl) {
                return res.status(400).json({
                    success: false,
                    error: 'La imagen no es válida, está dañada o supera los límites permitidos'
                });
            }
            imagen = uploadedImageUrl;
        } else if (typeof imagen === 'string' && imagen.trim().startsWith('data:')) {
            uploadedImageUrl = await uploadDataImage(imagen.trim());
            imagen = uploadedImageUrl;
        }

        const payload = {
            tienda: req.body.tienda,
            nombre: req.body.nombre,
            descripcion: req.body.descripcion,
            precio: parseFloat(req.body.precio),
            descuento: parseInt(req.body.descuento) || 0,
            imagen,
            disponible: req.body.disponible === 'true' || req.body.disponible === true,
            tamanio: req.body.tamanio,
            categoria: req.body.categoria,
            created_at: new Date(),
            updated_at: new Date(),
            ...(await buildOptionalFields(req.body, uploadedImages))
        };

        const { data, error } = await supabase.from('products').insert(payload).select();
        if (error) throw error;
        res.json({ success: true, data });
    } catch (error) {
        if (uploadedImageUrl) await deleteFromSupabase(uploadedImageUrl);
        await Promise.allSettled(uploadedImages.map(image => deleteFromSupabase(image)));
        console.error('❌ [createProduct]', error);
        res.status(500).json({ success: false, error: 'No se pudo crear el producto' });
    }
};

// ============ UPDATE ============
export const updateProduct = async (req, res) => {
    let uploadedImageUrl = null;
    const uploadedImages = [];
    try {
        const { data: old, error: oldError } = await supabase
            .from('products')
            .select('imagen')
            .eq('id', req.params.id)
            .single();

        if (oldError || !old) {
            return res.status(404).json({ success: false, error: 'Producto no encontrado' });
        }

        const upd = {
            nombre: req.body.nombre,
            descripcion: req.body.descripcion,
            precio: parseFloat(req.body.precio),
            descuento: parseInt(req.body.descuento) || 0,
            disponible: req.body.disponible === 'true' || req.body.disponible === true,
            tamanio: req.body.tamanio,
            categoria: req.body.categoria,
            updated_at: new Date()
        };

        // Primero validar y guardar la nueva imagen. La anterior se conserva
        // hasta confirmar que la actualización del producto fue exitosa.
        if (req.file) {
            uploadedImageUrl = await uploadToSupabase(req.file);
            if (!uploadedImageUrl) {
                return res.status(400).json({
                    success: false,
                    error: 'La imagen no es válida, está dañada o supera los límites permitidos'
                });
            }
            upd.imagen = uploadedImageUrl;
        } else if (req.body.imagen_url) {
            const imageValue = String(req.body.imagen_url).trim();
            if (imageValue.startsWith('data:')) {
                uploadedImageUrl = await uploadDataImage(imageValue);
                upd.imagen = uploadedImageUrl;
            } else {
                upd.imagen = imageValue;
            }
        }

        Object.assign(upd, await buildOptionalFields(req.body, uploadedImages));

        const { error } = await supabase.from('products').update(upd).eq('id', req.params.id);
        if (error) throw error;

        // Borrar la imagen anterior únicamente después de confirmar el cambio.
        if (uploadedImageUrl && old.imagen && old.imagen !== uploadedImageUrl) {
            await deleteFromSupabase(old.imagen);
        }

        res.json({ success: true });
    } catch (error) {
        if (uploadedImageUrl) await deleteFromSupabase(uploadedImageUrl);
        await Promise.allSettled(uploadedImages.map(image => deleteFromSupabase(image)));
        console.error('❌ [updateProduct]', error);
        res.status(500).json({ success: false, error: 'No se pudo actualizar el producto' });
    }
};

// ============ DELETE ============
export const deleteProduct = async (req, res) => {
    try {
        const { data: product, error: readError } = await supabase
            .from('products')
            .select('imagen')
            .eq('id', req.params.id)
            .single();

        if (readError || !product) {
            return res.status(404).json({ success: false, error: 'Producto no encontrado' });
        }

        const { error: deleteError } = await supabase
            .from('products')
            .delete()
            .eq('id', req.params.id);

        if (deleteError) throw deleteError;

        if (product.imagen) await deleteFromSupabase(product.imagen);
        res.json({ success: true });
    } catch (error) {
        console.error('❌ [deleteProduct]', error);
        res.status(500).json({ success: false, error: 'No se pudo eliminar el producto' });
    }
};
