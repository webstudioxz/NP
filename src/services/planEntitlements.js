import { isExpiredSubscription } from '../utils/subscription.js';

// Los permisos comerciales se leen exclusivamente del catálogo persistido.
// Si el plan no existe, el acceso a funciones de pago se deniega (fail closed).
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const FEATURE_KEYS = Object.freeze(['whatsapp_agent', 'pos']);

export async function getStorePlanEntitlements(supabase, storeId, ownerId = null) {
  const denied = {
    exists: false,
    active: false,
    paid: false,
    planId: null,
    features: { whatsapp_agent: false, pos: false }
  };
  if (typeof storeId !== 'string' || !STORE_ID_RE.test(storeId)) return denied;

  let storeQuery = supabase
    .from('stores')
    .select('id,owner_id,plan,activa,pausada,estado_pago,fecha_vencimiento')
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
    .select('id,precio,requiere_pago,activo,features')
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

  const paid = plan.requiere_pago === true &&
    Number.isFinite(Number(plan.precio)) &&
    Number(plan.precio) > 0;

  const configured = plan.features &&
    typeof plan.features === 'object' &&
    !Array.isArray(plan.features)
      ? plan.features
      : {};

  const features = Object.fromEntries(FEATURE_KEYS.map(key => [
    key,
    active && paid && configured[key] === true
  ]));

  return { exists: true, active, paid, planId: plan.id, features };
}

export async function hasStoreFeature(supabase, storeId, feature, ownerId = null) {
  if (!FEATURE_KEYS.includes(feature)) return false;
  const entitlements = await getStorePlanEntitlements(supabase, storeId, ownerId);
  return entitlements.features[feature] === true;
}
