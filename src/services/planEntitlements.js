// Permisos de funciones por plan. La fuente de verdad es Supabase, nunca el navegador.
const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const FEATURE_KEYS = Object.freeze(['whatsapp_agent']);

export async function getStorePlanEntitlements(supabase, storeId, ownerId = null) {
  if (typeof storeId !== 'string' || !STORE_ID_RE.test(storeId)) {
    return { exists: false, active: false, paid: false, planId: null, features: { whatsapp_agent: false } };
  }

  let storeQuery = supabase.from('stores')
    .select('id,owner_id,plan,activa,pausada,estado_pago,fecha_vencimiento')
    .eq('id', storeId);
  if (ownerId) storeQuery = storeQuery.eq('owner_id', ownerId);

  const { data: store, error: storeError } = await storeQuery.maybeSingle();
  if (storeError) throw storeError;
  if (!store) {
    return { exists: false, active: false, paid: false, planId: null, features: { whatsapp_agent: false } };
  }

  const { data: storedPlan, error: planError } = await supabase.from('plans')
    .select('id,precio,requiere_pago,activo,features')
    .eq('id', store.plan)
    .maybeSingle();
  if (planError) throw planError;

  // Catálogo de respaldo alineado con los planes que expone la API cuando
  // la tabla plans todavía no ha sido configurada. Premium habilita únicamente
  // el asistente web de catálogo; no activa WhatsApp Cloud ni el runtime externo.
  const fallbackPlans = {
    prueba: { id: 'prueba', precio: 0, requiere_pago: false, activo: true, features: { whatsapp_agent: false } },
    basico: { id: 'basico', precio: 5, requiere_pago: true, activo: true, features: { whatsapp_agent: false } },
    pro: { id: 'pro', precio: 10, requiere_pago: true, activo: true, features: { whatsapp_agent: false } },
    premium: { id: 'premium', precio: 20, requiere_pago: true, activo: true, features: { whatsapp_agent: true } }
  };
  const plan = storedPlan || fallbackPlans[store.plan] || null;

  const expired = Boolean(store.fecha_vencimiento) &&
    !String(store.fecha_vencimiento).startsWith('9999') &&
    new Date(store.fecha_vencimiento).getTime() < Date.now();
  const storeActive = store.activa === true &&
    store.pausada !== true &&
    store.estado_pago === 'activo' &&
    !expired;
  const paid = plan?.activo === true &&
    plan.requiere_pago === true &&
    Number(plan.precio) > 0;
  const active = storeActive && plan?.activo === true;
  const configuredFeatures = plan?.features && typeof plan.features === 'object' && !Array.isArray(plan.features)
    ? plan.features : {};
  const features = Object.fromEntries(FEATURE_KEYS.map(key => [
    key,
    active && paid && configuredFeatures[key] === true
  ]));

  return {
    exists: true,
    active,
    paid,
    planId: plan?.id || store.plan || null,
    features
  };
}

export async function hasStoreFeature(supabase, storeId, feature, ownerId = null) {
  if (!FEATURE_KEYS.includes(feature)) return false;
  const entitlements = await getStorePlanEntitlements(supabase, storeId, ownerId);
  return entitlements.features[feature] === true;
}
