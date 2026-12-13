import { isExpiredSubscription } from '../utils/subscription.js';
// Los permisos son autoritativos en servidor y se leen desde Supabase.
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const FEATURE_KEYS = Object.freeze(['whatsapp_agent', 'pos']);

export async function getStorePlanEntitlements(supabase, storeId, ownerId = null) {
  const denied = { exists: false, active: false, paid: false, planId: null, features: { whatsapp_agent: false, pos: false } };
  if (typeof storeId !== 'string' || !STORE_ID_RE.test(storeId)) return denied;

  let storeQuery = supabase.from('stores').select('id,owner_id,plan,activa,pausada,estado_pago,fecha_vencimiento').eq('id', storeId);
  if (ownerId) storeQuery = storeQuery.eq('owner_id', ownerId);
  const { data: store, error: storeError } = await storeQuery.maybeSingle();
  if (storeError) throw storeError;
  if (!store) return denied;

  const { data: storedPlan, error: planError } = await supabase.from('plans')
    .select('id,precio,requiere_pago,activo,features').eq('id', store.plan).maybeSingle();
  if (planError) throw planError;

  // POS nunca se habilita por defecto: Administración Central debe marcarlo en el plan.
  const fallbackPlans = {
    prueba: { id: 'prueba', precio: 0, requiere_pago: false, activo: true, features: { whatsapp_agent: false, pos: false } },
    basico: { id: 'basico', precio: 5, requiere_pago: true, activo: true, features: { whatsapp_agent: false, pos: false } },
    pro: { id: 'pro', precio: 10, requiere_pago: true, activo: true, features: { whatsapp_agent: false, pos: false } },
    premium: { id: 'premium', precio: 20, requiere_pago: true, activo: true, features: { whatsapp_agent: true, pos: true } }
  };
  const plan = storedPlan || fallbackPlans[store.plan] || null;
  const expired = isExpiredSubscription(store.fecha_vencimiento);
  const active = store.activa === true && store.pausada !== true && store.estado_pago === 'activo' && !expired && plan?.activo === true;
  const paid = plan?.requiere_pago === true && Number(plan.precio) > 0;
  const configured = plan?.features && typeof plan.features === 'object' && !Array.isArray(plan.features) ? plan.features : {};
  const defaultFeatures = fallbackPlans[store.plan]?.features || {};
  // Las claves ausentes heredan el valor predeterminado del plan; un false explícito del administrador se respeta.
  const features = Object.fromEntries(FEATURE_KEYS.map(key => {
    const enabled = Object.prototype.hasOwnProperty.call(configured, key)
      ? configured[key] === true
      : defaultFeatures[key] === true;
    return [key, active && paid && enabled];
  }));
  return { exists: true, active, paid, planId: plan?.id || store.plan || null, features };
}

export async function hasStoreFeature(supabase, storeId, feature, ownerId = null) {
  if (!FEATURE_KEYS.includes(feature)) return false;
  const entitlements = await getStorePlanEntitlements(supabase, storeId, ownerId);
  return entitlements.features[feature] === true;
}
