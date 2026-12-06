// ============================================================
// src/utils/upload.js — Subida y eliminación segura en Supabase Storage
// ============================================================

import crypto from 'crypto';
import { URL } from 'url';
import { supabase } from '../config/supabase.js';

const BUCKET_NAME = 'Productos';
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const EXTENSIONS_BY_MIME = Object.freeze({
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif'
});

function getTrustedStorageObjectPath(imageUrl) {
    if (typeof imageUrl !== 'string' || !imageUrl || !process.env.SUPABASE_URL) return null;

    try {
        const trustedOrigin = new URL(process.env.SUPABASE_URL).origin;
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

export async function uploadToSupabase(file) {
    try {
        if (!file || !Buffer.isBuffer(file.buffer)) return null;

        const extension = EXTENSIONS_BY_MIME[file.mimetype];
        if (!extension || file.buffer.length === 0 || file.buffer.length > MAX_FILE_SIZE) {
            return null;
        }

        const fileName = String(Date.now()) + '-' + crypto.randomBytes(16).toString('hex') + '.' + extension;
        const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                cacheControl: '3600',
                upsert: false
            });

        if (error) {
            console.error('❌ [Upload] Error al subir a Supabase:', error.message);
            return null;
        }

        const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(fileName);
        if (!data?.publicUrl) {
            console.error('❌ [Upload] No se pudo generar la URL pública');
            return null;
        }

        return data.publicUrl;
    } catch (error) {
        console.error('❌ [Upload] Error crítico:', error.message);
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
