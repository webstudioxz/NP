import express from 'express';
import multer from 'multer';
import { randomBytes, randomUUID } from 'node:crypto';
import { supabase } from '../config/supabase.js';
import { requireSupabaseAuth } from '../middlewares/supabaseAuth.js';
import { checkRateLimit } from '../middlewares/rateLimit.js';
import { getStorePlanEntitlements } from '../services/planEntitlements.js';
import { isExpiredSubscription } from '../utils/subscription.js';
import { recordSentinelaStage } from '../services/sentinelaTracing.js';

const router = express.Router();

async function traceServicePurchase(stage, state, storeId, requestId, errorCode = null) {
  try { await recordSentinelaStage({ stage, state, department: 'plans', storeId, paymentId: requestId, table: 'service_purchase_requests', operation: 'rpc', ...(errorCode ? { errorCode } : {}), terminal: ['service_purchase_request_created', 'service_purchase_receipt_received', 'service_purchase_request_failed', 'service_purchase_receipt_failed'].includes(stage) }); }
  catch (error) { console.error('[Sentinela][ServicePurchase] Trace failed:', error?.code || 'SERVICE_PURCHASE_TRACE_FAILED'); }
}
const BUCKET = 'payment-receipts';
const FEATURE_KEYS = new Set(['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 1, parts: 2 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
    cb(allowed.has(file.mimetype) ? null : new Error('UNSUPPORTED_RECEIPT_TYPE'), allowed.has(file.mimetype));
  }
});

function parseReceipt(req, res, next) {
  upload.single('comprobante')(req, res, error => {
    if (!error) return next();
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : error.message === 'UNSUPPORTED_RECEIPT_TYPE' ? 415 : 400;
    return res.status(status).json({ success: false, error: status === 413 ? 'El comprobante supera 8 MB.' : status === 415 ? 'Formato no permitido. Usa JPG, PNG, WEBP o PDF.' : 'No se pudo procesar el comprobante.' });
  });
}

function detectReceipt(file) {
  const b = file?.buffer;
  if (!Buffer.isBuffer(b) || !b.length) return null;
  const types = [
    { mime: 'image/jpeg', ext: 'jpg', ok: b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255 },
    { mime: 'image/png', ext: 'png', ok: b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) },
    { mime: 'image/webp', ext: 'webp', ok: b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
    { mime: 'application/pdf', ext: 'pdf', ok: b.length >= 5 && b.toString('ascii', 0, 5) === '%PDF-' }
  ];
  return types.find(t => t.mime === file.mimetype && t.ok) || null;
}

function monthsRemaining(expiry) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiry || ''))) return 0;
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const end = Date.parse(`${expiry}T00:00:00.000Z`);
  if (!Number.isFinite(end) || end <= today) return 0;
  const date = new Date(`${expiry}T00:00:00.000Z`);
  return Math.min(120, Math.max(1, (date.getUTCFullYear() - now.getUTCFullYear()) * 12 + date.getUTCMonth() - now.getUTCMonth()));
}

function featureKey(service) {
  const direct = service?.feature_key;
  if (FEATURE_KEYS.has(direct)) return direct;
  const id = service?.id;
  if (['pos', 'ipv', 'punto_de_venta'].includes(id)) return 'pos';
  if (['whatsapp_agent', 'agente_whatsapp'].includes(id)) return 'whatsapp_agent';
  if (['promocion_ofc', 'ofc_promotion'].includes(id)) return 'ofc_promotion';
  if (['courier_gps', 'gps_repartidores'].includes(id)) return 'courier_gps';
  return null;
}

async function loadOwnedStore(storeId, ownerId) {
  return supabase.from('stores')
    .select('id,nombre,plan,owner_id,fecha_vencimiento,activa,pausada,estado_pago,configuracion')
    .eq('id', storeId).eq('owner_id', ownerId).maybeSingle();
}

router.get('/catalogo', requireSupabaseAuth, async (req, res) => {
  const storeId = typeof req.query?.tienda_slug === 'string' ? req.query.tienda_slug.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) return res.status(400).json({ success: false, error: 'La tienda no es válida.' });
  try {
    const { data: store, error: storeError } = await loadOwnedStore(storeId, req.user.id);
    if (storeError) throw storeError;
    if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });
    const entitlements = await getStorePlanEntitlements(supabase, storeId, req.user.id);
    const remaining = monthsRemaining(store.fecha_vencimiento);
    if (!entitlements.active || !remaining || isExpiredSubscription(store.fecha_vencimiento)) {
      return res.status(409).json({ success: false, code: 'PLAN_INACTIVE', error: 'Debes tener un plan activo y vigente para contratar servicios adicionales.' });
    }
    const { data: plan, error: planError } = await supabase.from('plans')
      .select('id,condiciones_comerciales').eq('id', store.plan).maybeSingle();
    if (planError) throw planError;
    const modality = store.configuracion?.tipo === 'reserva' ? 'reserva' : 'tienda';
    const services = Array.isArray(plan?.condiciones_comerciales?.servicios) ? plan.condiciones_comerciales.servicios : [];
    const catalog = services.filter(item => item?.activo === true &&
      (!item.estado_operativo || item.estado_operativo === 'operativo') &&
      (!Array.isArray(item.modalidades) || item.modalidades.includes(modality)) &&
      featureKey(item) && Number.isFinite(Number(item.precio)) && Number(item.precio) > 0
    ).map(item => ({ id: item.id, nombre: item.nombre, descripcion: item.descripcion, feature_key: featureKey(item), precio_mensual: Number(item.precio), meses_restantes: remaining, total: Number(item.precio) * remaining }));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, tienda: { id: store.id, nombre: store.nombre }, meses_restantes: remaining, fecha_vencimiento: store.fecha_vencimiento, servicios: catalog });
  } catch (error) {
    console.error('[ServicePurchase] No se pudo cargar catálogo:', error?.code || 'SERVICE_CATALOG_FAILED');
    return res.status(503).json({ success: false, error: 'No se pudo consultar el catálogo de servicios.' });
  }
});

router.post('/solicitudes', requireSupabaseAuth, checkRateLimit, async (req, res) => {
  const storeId = typeof req.body?.tienda_slug === 'string' ? req.body.tienda_slug.trim() : '';
  const serviceId = typeof req.body?.servicio_id === 'string' ? req.body.servicio_id.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId) || !/^[a-z0-9_-]{1,64}$/.test(serviceId)) return res.status(400).json({ success: false, error: 'La tienda o el servicio seleccionado no son válidos.' });
  try {
    const { data: store, error: storeError } = await loadOwnedStore(storeId, req.user.id);
    if (storeError) throw storeError;
    if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });
    const entitlements = await getStorePlanEntitlements(supabase, storeId, req.user.id);
    const remaining = monthsRemaining(store.fecha_vencimiento);
    if (!entitlements.active || !remaining || isExpiredSubscription(store.fecha_vencimiento)) return res.status(409).json({ success: false, code: 'PLAN_INACTIVE', error: 'Tu plan debe estar activo y vigente para contratar este servicio.' });
    const { data: plan, error: planError } = await supabase.from('plans').select('id,condiciones_comerciales').eq('id', store.plan).maybeSingle();
    if (planError) throw planError;
    const modality = store.configuracion?.tipo === 'reserva' ? 'reserva' : 'tienda';
    const catalog = Array.isArray(plan?.condiciones_comerciales?.servicios) ? plan.condiciones_comerciales.servicios : [];
    const service = catalog.find(item => item?.id === serviceId && item.activo === true && (!item.estado_operativo || item.estado_operativo === 'operativo') && (!Array.isArray(item.modalidades) || item.modalidades.includes(modality)));
    const key = featureKey(service);
    const price = Number(service?.precio);
    const total = price * remaining;
    if (!service || !key || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(Math.round(total)) || total <= 0 || total > Number.MAX_SAFE_INTEGER) return res.status(409).json({ success: false, error: 'El servicio ya no está disponible en el catálogo comercial.' });
    const code = 'SRV-' + randomBytes(8).toString('hex').toUpperCase();
    const snapshot = { id: service.id, nombre: String(service.nombre || service.id).slice(0, 80), descripcion: String(service.descripcion || '').slice(0, 500), modalidad: modality };
    const { data: request, error } = await supabase.from('service_purchase_requests').insert({
      code, store_id: store.id, owner_id: req.user.id, service_id: service.id, feature_key: key,
      service_snapshot: snapshot, plan_expires_at: store.fecha_vencimiento, months_remaining: remaining,
      monthly_price: price, total
    }).select('id,code,store_id,service_id,feature_key,service_snapshot,plan_expires_at,months_remaining,monthly_price,total,status,created_at').single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ success: false, code: 'SERVICE_REQUEST_ALREADY_OPEN', error: 'Ya existe una solicitud pendiente para este servicio en esta tienda.' });
      throw error;
    }
    await traceServicePurchase('service_purchase_request_created', 'completed', store.id, request.id);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({ success: true, solicitud: request });
  } catch (error) {
    console.error('[ServicePurchase] No se pudo crear solicitud:', error?.code || 'SERVICE_REQUEST_CREATE_FAILED');
    return res.status(503).json({ success: false, error: 'No se pudo crear la solicitud del servicio.' });
  }
});

router.post('/solicitudes/:id/comprobante', requireSupabaseAuth, checkRateLimit, parseReceipt, async (req, res) => {
  const id = Number(req.params.id);
  const detected = detectReceipt(req.file);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'La solicitud no es válida.' });
  if (!req.file || !detected) return res.status(415).json({ success: false, error: 'El archivo no coincide con un JPG, PNG, WEBP o PDF válido.' });
  let storagePath = null;
  try {
    const { data: request, error: requestError } = await supabase.from('service_purchase_requests')
      .select('id,code,store_id,owner_id,status,receipt_storage_path').eq('id', id).eq('owner_id', req.user.id).maybeSingle();
    if (requestError) throw requestError;
    if (!request) return res.status(404).json({ success: false, error: 'No se encontró la solicitud de tu cuenta.' });
    if (!['pending_payment', 'rejected'].includes(request.status)) return res.status(409).json({ success: false, error: 'La solicitud ya fue procesada y no admite otro comprobante.' });
    const safeName = String(req.file.originalname || 'comprobante').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'comprobante';
    storagePath = `${req.user.id}/${request.store_id}/service-${id}/${randomUUID()}.${detected.ext}`;
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, req.file.buffer, { contentType: detected.mime, cacheControl: '3600', upsert: false });
    if (uploadError) throw uploadError;
    const { data: updated, error: updateError } = await supabase.from('service_purchase_requests').update({
      status: 'receipt_received', receipt_storage_path: storagePath, receipt_mime_type: detected.mime,
      receipt_size_bytes: req.file.size, receipt_file_name: safeName, receipt_received_at: new Date().toISOString(), rejection_reason: null, updated_at: new Date().toISOString()
    }).eq('id', id).eq('owner_id', req.user.id).in('status', ['pending_payment', 'rejected']).select('id,code,status,receipt_received_at').maybeSingle();
    if (updateError) throw updateError;
    if (!updated) throw new Error('SERVICE_REQUEST_STATE_CHANGED');
    if (request.receipt_storage_path) await supabase.storage.from(BUCKET).remove([request.receipt_storage_path]).catch(() => {});
    await traceServicePurchase('service_purchase_receipt_received', 'completed', request.store_id, id);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({ success: true, solicitud: updated });
  } catch (error) {
    if (storagePath) await supabase.storage.from(BUCKET).remove([storagePath]).catch(() => {});
    console.error('[ServicePurchase] No se pudo guardar comprobante:', error?.code || 'SERVICE_RECEIPT_FAILED');
    return res.status(error?.message === 'SERVICE_REQUEST_STATE_CHANGED' ? 409 : 503).json({ success: false, error: error?.message === 'SERVICE_REQUEST_STATE_CHANGED' ? 'La solicitud cambió de estado. Actualiza el panel.' : 'No se pudo guardar el comprobante.' });
  }
});

router.get('/solicitudes', requireSupabaseAuth, async (req, res) => {
  const storeId = typeof req.query?.tienda_slug === 'string' ? req.query.tienda_slug.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(storeId)) return res.status(400).json({ success: false, error: 'La tienda no es válida.' });
  try {
    const { data: store, error: storeError } = await loadOwnedStore(storeId, req.user.id);
    if (storeError) throw storeError;
    if (!store) return res.status(403).json({ success: false, error: 'No tienes acceso a esta tienda.' });
    const { data, error } = await supabase.from('service_purchase_requests')
      .select('id,code,service_id,feature_key,service_snapshot,plan_expires_at,months_remaining,monthly_price,total,status,created_at,receipt_received_at,approved_at,rejection_reason')
      .eq('store_id', storeId).eq('owner_id', req.user.id).order('created_at', { ascending: false }).limit(30);
    if (error) throw error;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, solicitudes: data || [] });
  } catch (error) {
    console.error('[ServicePurchase] No se pudo cargar historial:', error?.code || 'SERVICE_REQUEST_HISTORY_FAILED');
    return res.status(503).json({ success: false, error: 'No se pudo consultar el historial de servicios.' });
  }
});

export default router;
