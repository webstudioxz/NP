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

// Caché breve por tienda para absorber recargas y visitas repetidas sin
// mantener datos obsoletos durante largos periodos. No se aplica al panel admin.
const publicProductCache = new Map();
const PUBLIC_PRODUCT_CACHE_TTL = 15_000;
const MAX_PUBLIC_PRODUCT_CACHE = 100;

async function optimizeInlineProductImage(value) {
    if (typeof value !== 'string') return value;
    const match = value.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match) return value;
    try {
        // Carga diferida: si el binario nativo no está disponible en un entorno,
        // la tienda sigue funcionando y conserva la imagen original.
        const { default: sharp } = await import('sharp');
        const buffer = Buffer.from(match[2], 'base64');
        if (!buffer.length || buffer.length > 5 * 1024 * 1024 ||
            buffer.toString('base64').replace(/=+$/, '') !== match[2].replace(/=+$/, '')) return value;
        const optimized = await sharp(buffer, {
            failOn: 'error',
            limitInputPixels: 20_000_000,
            sequentialRead: true
        }).rotate().resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 76, effort: 3 }).toBuffer();
        return `data:image/webp;base64,${optimized.toString('base64')}`;
    } catch (error) {
        // Una imagen que Sharp no pueda procesar se conserva; nunca se pierde del catálogo.
        return value;
    }
}

async function optimizePublicProducts(products) {
    return Promise.all((products || []).map(async product => ({
        ...product,
        imagen: Array.isArray(product.imagen)
            ? await Promise.all(product.imagen.map(optimizeInlineProductImage))
            : await optimizeInlineProductImage(product.imagen),
        imagenes_servicio: Array.isArray(product.imagenes_servicio)
            ? await Promise.all(product.imagenes_servicio.map(optimizeInlineProductImage))
            : product.imagenes_servicio
    })));
}

// ============ GET ============
export const getProducts = async (req, res) => {
    try {
        const tienda = req.query.tienda === undefined ? 'electro' : req.query.tienda;
        if (typeof tienda !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(tienda)) {
            return res.status(400).json({ error: 'Identificador de tienda inválido' });
        }
        const isAdminRoute = req.baseUrl === '/api/admin';
        const cacheKey = `public:${tienda}`;
        if (!isAdminRoute) {
            const cached = publicProductCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) {
                res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=30');
                return res.json(cached.data);
            }
            if (cached) publicProductCache.delete(cacheKey);
        }

        // Consultar configuración y catálogo simultáneamente: antes eran dos
        // viajes consecutivos a Supabase y ambos retrasaban la primera pintura.
        const publicFields = 'id, nombre, descripcion, precio, descuento, imagen, disponible, categoria, contacto_nombre, imagenes_servicio, requiere_carnet';
        const storeQuery = isAdminRoute
            ? Promise.resolve({ data: null, error: null })
            : supabase.from('stores').select('configuracion').eq('id', tienda).maybeSingle();
        const [storeResult, productsResult] = await Promise.all([
            storeQuery,
            supabase.from('products').select(`${publicFields}, whatsapp_proveedor`)
                .eq('tienda', tienda).order('created_at', { ascending: false })
        ]);
        if (productsResult.error) throw productsResult.error;
        // Si la consulta de preferencias falla, no se publica el WhatsApp del proveedor.
        const includeProviderWhatsapp = isAdminRoute || storeResult.data?.configuracion?.whatsapp_por_producto === true;
        let products = productsResult.data || [];
        if (isAdminRoute) {
            res.setHeader('Cache-Control', 'no-store');
            return res.json(products);
        }
        if (includeProviderWhatsapp) {
            // Esta variante contiene un dato de contacto sujeto a una preferencia
            // explícita del propietario: no se conserva en caché pública.
            res.setHeader('Cache-Control', 'no-store');
            return res.json(await optimizePublicProducts(products));
        }
        products = products.map(({ whatsapp_proveedor, ...product }) => product);
        products = await optimizePublicProducts(products);
        if (publicProductCache.size >= MAX_PUBLIC_PRODUCT_CACHE) {
            const oldestKey = publicProductCache.keys().next().value;
            if (oldestKey) publicProductCache.delete(oldestKey);
        }
        publicProductCache.set(cacheKey, { data: products, expiresAt: Date.now() + PUBLIC_PRODUCT_CACHE_TTL });
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=30');
        return res.json(products);
    } catch (error) {
        console.error('[getProducts] Error consultando productos:', error?.code || 'SUPABASE_ERROR');
        return res.status(500).json({ error: 'No se pudieron cargar los productos' });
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
