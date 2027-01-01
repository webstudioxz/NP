import { isExpiredSubscription } from '../utils/subscription.js';
import { getPlanBasePrice, getContractedImageLimit } from './planCommercialConfig.js';

// Los permisos comerciales se leen exclusivamente del catálogo persistido.
// Si el plan no existe, el acceso a funciones de pago se deniega (fail closed).
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const FEATURE_KEYS = Object.freeze(['whatsapp_agent', 'pos', 'ofc_promotion', 'courier_gps']);

export async function getStorePlanEntitlements(supabase, storeId, ownerId = null) {
  const denied = {
    exists: false,
    active: false,
    paid: false,
    planId: null,
    features: { whatsapp_agent: false, pos: false, ofc_promotion: false, courier_gps: false },
    capacidades: [],
    limiteImagenes: null
  };
  if (typeof storeId !== 'string' || !STORE_ID_RE.test(storeId)) return denied;

  let storeQuery = supabase
    .from('stores')
    .select('id,owner_id,plan,activa,pausada,estado_pago,fecha_vencimiento,configuracion,suscripcion_snapshot')
    .eq('id', storeId);
  if (ownerId) storeQuery = storeQuery.eq('owner_id', ownerId);

  const { data: store, error: storeError } = await storeQuery.maybeSingle();
  if (storeError) throw storeError;
  if (!store) return denied;
  if (typeof store.plan !== 'string' || !store.plan) {
    return { ...denied, exists: true };
  }

  const { data: plan, error: planError } = await supabase
    .from('plans')
    .select('id,precio,requiere_pago,activo,features,condiciones_comerciales')
    .eq('id', store.plan)
    .maybeSingle();
  if (planError) throw planError;
  if (!plan) return { ...denied, exists: true, planId: store.plan };

  const expired = isExpiredSubscription(store.fecha_vencimiento);
  const active = store.activa === true &&
    store.pausada !== true &&
    store.estado_pago === 'activo' &&
    !expired &&
    plan.activo === true;

  const modality = ['tienda', 'reserva'].includes(store.configuracion?.tipo)
    ? store.configuracion.tipo
    : 'tienda';
  const modalityPrice = getPlanBasePrice(plan, modality);
  const snapshot = store.suscripcion_snapshot && typeof store.suscripcion_snapshot === 'object'
    ? store.suscripcion_snapshot
    : {};
  const modules = Array.isArray(snapshot.modulos) ? snapshot.modulos : [];
  // El configurador modular persiste los servicios contratados en `servicios`;
  // no todos aparecen en `modulos`. Ambos forman parte del snapshot verificado.
  const contractedServices = Array.isArray(snapshot.servicios) ? snapshot.servicios : [];
  // Los servicios adicionales aprobados tienen su propio período, pero nunca
  // pueden sobrevivir al vencimiento del plan al que quedaron vinculados.
  const now = Date.now();
  const additionalServices = Array.isArray(snapshot.servicios_adicionales)
    ? snapshot.servicios_adicionales.filter(item => {
      if (!item || typeof item !== 'object' || typeof item.feature_key !== 'string') return false;
      const startsAt = Date.parse(item.inicia_at || '');
      const expiresAt = Date.parse(item.vence_at || '');
      return Number.isFinite(startsAt) && Number.isFinite(expiresAt) && startsAt <= now && expiresAt > now;
    })
    : [];
  const contractedFeatures = [...modules, ...contractedServices, ...additionalServices];
  const paid = (plan.requiere_pago === true && Number.isFinite(modalityPrice) && modalityPrice > 0) ||
    (Number.isFinite(Number(snapshot.total_mensual)) && Number(snapshot.total_mensual) > 0) ||
    contractedFeatures.length > 0;

  const isModularContract = snapshot.sistema_comercial === 'modular';
  const configured = !isModularContract && plan.features &&
    typeof plan.features === 'object' &&
    !Array.isArray(plan.features)
      ? plan.features
      : {};

  const addonFeatureIds = {
    pos: ['pos', 'ipv', 'punto_de_venta'],
    whatsapp_agent: ['whatsapp_agent', 'agente_whatsapp'],
    ofc_promotion: ['promocion_ofc', 'ofc_promotion'],
    courier_gps: ['courier_gps', 'gps_repartidores']
  };
  const featureEntitlementsActive = active && (plan.requiere_pago !== true || paid);
  const features = Object.fromEntries(FEATURE_KEYS.map(key => [
    key,
    featureEntitlementsActive && (configured[key] === true || contractedFeatures.some(item =>
      item?.feature_key === key || (!item?.feature_key && addonFeatureIds[key].includes(item?.id))
    ))
  ]));

  return { exists: true, active, paid, planId: plan.id, features, capacidades: (Array.isArray(snapshot.capacidades) ? snapshot.capacidades : []).filter(item => item && typeof item === 'object').map(item => ({ ...item })), limiteImagenes: getContractedImageLimit(snapshot) };
}

export async function hasStoreFeature(supabase, storeId, feature, ownerId = null) {
  if (!FEATURE_KEYS.includes(feature)) return false;
  const entitlements = await getStorePlanEntitlements(supabase, storeId, ownerId);
  return entitlements.features[feature] === true;
}
