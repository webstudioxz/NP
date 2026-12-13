// ============================================================
// src/utils/upload.js — Validación, reconstrucción y Storage seguro
// ============================================================

import crypto from 'crypto';
import { URL } from 'url';
import sharp from 'sharp';
import { supabase } from '../config/supabase.js';
import { runtimeConfig } from '../config/runtime.js';

// Defensa adicional: SVG no forma parte de los formatos admitidos.
// Bloquear su decodificador impide que una carga manipulada active el parser SVG.
sharp.block({ operation: ['VipsForeignLoadSvg'] });

const BUCKET_NAME = 'Productos';
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_OUTPUT_SIZE = 5 * 1024 * 1024;
const MAX_DIMENSION = 6000;
const MAX_PIXELS_PER_PAGE = 20_000_000;
const MAX_TOTAL_PIXELS = 40_000_000;
const MAX_ANIMATION_PAGES = 20;

const ALLOWED_IMAGES = Object.freeze({
    'image/jpeg': { format: 'jpeg', extension: 'jpg' },
    'image/png': { format: 'png', extension: 'png' },
    'image/webp': { format: 'webp', extension: 'webp' },
    'image/gif': { format: 'gif', extension: 'gif' }
});

export async function rebuildImage(file) {
    if (!file || !Buffer.isBuffer(file.buffer)) {
        throw new Error('Archivo de imagen inválido');
    }

    const declared = ALLOWED_IMAGES[file.mimetype];
    if (!declared || file.buffer.length === 0 || file.buffer.length > MAX_FILE_SIZE) {
        throw new Error('Formato o tamaño de imagen no permitido');
    }

    const metadata = await sharp(file.buffer, {
        failOn: 'error',
        limitInputPixels: MAX_PIXELS_PER_PAGE,
        sequentialRead: true
    }).metadata();

    if (metadata.format !== declared.format) {
        throw new Error('El contenido real no coincide con el formato declarado');
    }

    const width = Number(metadata.width);
    const height = Number(metadata.pageHeight || metadata.height);
    const pages = Math.max(1, Number(metadata.pages) || 1);

    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 1 || height < 1 ||
        width > MAX_DIMENSION || height > MAX_DIMENSION ||
        width * height > MAX_PIXELS_PER_PAGE ||
        pages > MAX_ANIMATION_PAGES ||
        width * height * pages > MAX_TOTAL_PIXELS) {
        throw new Error('Dimensiones o número de fotogramas no permitidos');
    }

    // Guardar solo píxeles reconstruidos: elimina metadatos y cargas anexadas.
    let pipeline = sharp(file.buffer, {
        failOn: 'error',
        limitInputPixels: MAX_PIXELS_PER_PAGE,
        pages,
        sequentialRead: true
    }).rotate();

    switch (declared.format) {
        case 'jpeg':
            pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
            break;
        case 'png':
            pipeline = pipeline.png({ compressionLevel: 9 });
            break;
        case 'webp':
            pipeline = pipeline.webp({ quality: 85, effort: 4 });
            break;
        case 'gif':
            pipeline = pipeline.gif({ effort: 5 });
            break;
        default:
            throw new Error('Formato de imagen no permitido');
    }

    const rebuilt = await pipeline.toBuffer();
    if (!rebuilt.length || rebuilt.length > MAX_OUTPUT_SIZE) {
        throw new Error('La imagen reconstruida supera el tamaño permitido');
    }

    return {
        buffer: rebuilt,
        contentType: file.mimetype,
        extension: declared.extension
    };
}

function getTrustedStorageObjectPath(imageUrl) {
    if (typeof imageUrl !== 'string' || !imageUrl || !runtimeConfig.supabase.url) return null;

    try {
        const trustedOrigin = new URL(runtimeConfig.supabase.url).origin;
        const parsed = new URL(imageUrl);

        if (parsed.origin !== trustedOrigin || parsed.username || parsed.password) return null;
        if (parsed.search || parsed.hash) return null;

        const prefix = '/storage/v1/object/public/' + BUCKET_NAME + '/';
        if (!parsed.pathname.startsWith(prefix)) return null;

        const encodedPath = parsed.pathname.slice(prefix.length);
        if (!encodedPath || encodedPath.length > 1024) return null;

        const objectPath = decodeURIComponent(encodedPath);
        const segments = objectPath.split('/');
        if (!segments.length || segments.some(segment =>
            !segment || segment === '.' || segment === '..' ||
            segment.includes('\\') || /[\u0000-\u001f\u007f]/.test(segment)
        )) return null;

        if (segments.length !== 1) return null;
        if (!/^[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(objectPath)) return null;

        return objectPath;
    } catch {
        return null;
    }
}

export async function uploadDataImage(dataUrl) {
    if (typeof dataUrl !== 'string') throw new Error('Imagen inválida');
    const value = dataUrl.trim();
    const match = value.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match) throw new Error('Formato de imagen inválido');

    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > MAX_FILE_SIZE ||
        buffer.toString('base64').replace(/=+$/, '') !== match[2].replace(/=+$/, '')) {
        throw new Error('Imagen inválida o demasiado grande');
    }

    const publicUrl = await uploadToSupabase({
        buffer,
        mimetype: match[1].toLowerCase()
    });
    if (!publicUrl) throw new Error('La imagen no superó la validación o no pudo guardarse');
    return publicUrl;
}

export async function uploadToSupabase(file) {
    let uploadedPath = null;
    try {
        const safeImage = await rebuildImage(file);
        const fileName = String(Date.now()) + '-' +
            crypto.randomBytes(16).toString('hex') + '.' + safeImage.extension;

        const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(fileName, safeImage.buffer, {
                contentType: safeImage.contentType,
                cacheControl: '3600',
                upsert: false
            });

        if (error) {
            console.error('❌ [Upload] Error al subir a Supabase:', error.message);
            return null;
        }

        uploadedPath = fileName;
        const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(fileName);
        if (!data?.publicUrl || getTrustedStorageObjectPath(data.publicUrl) !== fileName) {
            console.error('❌ [Upload] No se pudo generar una URL pública válida');
            await supabase.storage.from(BUCKET_NAME).remove([fileName]);
            uploadedPath = null;
            return null;
        }

        // getPublicUrl no garantiza que el bucket sea público. Verificar que el
        // archivo realmente pueda leerse desde el mismo enlace que usará la tienda.
        const publicCheck = await fetch(data.publicUrl, {
            method: 'HEAD',
            signal: AbortSignal.timeout(5000)
        });
        const publicContentType = publicCheck.headers.get('content-type') || '';
        if (!publicCheck.ok || !publicContentType.toLowerCase().startsWith('image/')) {
            console.error('❌ [Upload] El archivo se subió, pero su URL pública no es accesible');
            await supabase.storage.from(BUCKET_NAME).remove([fileName]);
            uploadedPath = null;
            return null;
        }

        uploadedPath = null;
        return data.publicUrl;
    } catch (error) {
        if (uploadedPath) {
            await supabase.storage.from(BUCKET_NAME).remove([uploadedPath]).catch(() => {});
        }
        console.warn('⚠️ [Upload] Imagen rechazada o no verificable:', error.message);
        return null;
    }
}

export async function deleteFromSupabase(imageUrl) {
    const objectPath = getTrustedStorageObjectPath(imageUrl);
    if (!objectPath) return false;

    try {
        const { error } = await supabase.storage.from(BUCKET_NAME).remove([objectPath]);
        if (error) {
            console.error('❌ [Upload] Error al eliminar imagen:', error.message);
            return false;
        }
        return true;
    } catch (error) {
        console.error('❌ [Upload] Error crítico al eliminar:', error.message);
        return false;
    }
}
