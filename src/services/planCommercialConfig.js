const STORE_MODALITIES = Object.freeze(['tienda', 'reserva']);

function resolveAddonFeatureKey(item) {
  if (item?.feature_key !== undefined) return item.feature_key || null;
  if (['pos', 'punto_de_venta'].includes(item?.id)) return 'pos';
  if (['whatsapp_agent', 'agente_whatsapp'].includes(item?.id)) return 'whatsapp_agent';
  return null;
}

export function validatePlanCommercialConditions(conditions) {
  if (!conditions || typeof conditions !== 'object' || Array.isArray(conditions)) {
    return 'Las condiciones comerciales deben ser un objeto.';
  }

  if (conditions.precios_base !== undefined) {
    const prices = conditions.precios_base;
    if (!prices || typeof prices !== 'object' || Array.isArray(prices) ||
        !STORE_MODALITIES.every(key => Number.isFinite(prices[key]) && prices[key] >= 0 && prices[key] <= 100000000)) {
      return 'Los precios base de ventas y reservas deben ser números válidos no negativos.';
    }
  }

  if (conditions.complementos !== undefined) {
    const addons = conditions.complementos;
    if (!Array.isArray(addons) || addons.length > 50) return 'La lista de complementos no es válida.';
    const ids = new Set();
    for (const addon of addons) {
      if (!addon || typeof addon !== 'object' || Array.isArray(addon) ||
          typeof addon.id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(addon.id) || ids.has(addon.id) ||
          typeof addon.nombre !== 'string' || !addon.nombre.trim() || addon.nombre.length > 80 ||
          typeof addon.descripcion !== 'string' || addon.descripcion.length > 500 ||
          (addon.feature_key !== undefined && addon.feature_key !== null && !['pos', 'whatsapp_agent'].includes(addon.feature_key)) ||
          !Number.isFinite(addon.precio) || addon.precio < 0 || addon.precio > 100000000 ||
          typeof addon.activo !== 'boolean') {
        return 'Hay un complemento con datos inválidos o identificadores repetidos.';
      }
      ids.add(addon.id);
    }
  }

  return null;
}

export function getPlanBasePrice(plan, modality) {
  if (!STORE_MODALITIES.includes(modality)) return null;
  const configured = plan?.condiciones_comerciales?.precios_base?.[modality];
  if (Number.isFinite(configured) && configured >= 0) return configured;
  const legacy = Number(plan?.precio);
  return Number.isFinite(legacy) && legacy >= 0 ? legacy : 0;
}

export function getPublicPlanCommercialConditions(conditions) {
  const source = conditions && typeof conditions === 'object' && !Array.isArray(conditions)
    ? conditions : {};
  const prices = source.precios_base && typeof source.precios_base === 'object' && !Array.isArray(source.precios_base)
    ? source.precios_base : {};
  const addons = Array.isArray(source.complementos) ? source.complementos : [];
  return {
    precios_base: {
      tienda: Number.isFinite(prices.tienda) && prices.tienda >= 0 ? prices.tienda : null,
      reserva: Number.isFinite(prices.reserva) && prices.reserva >= 0 ? prices.reserva : null
    },
    complementos: addons.filter(item =>
      item && item.activo === true &&
      typeof item.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id) &&
      typeof item.nombre === 'string' && item.nombre.trim().length > 0 &&
      typeof item.descripcion === 'string' &&
      (item.feature_key === undefined || item.feature_key === null || ['pos', 'whatsapp_agent'].includes(item.feature_key)) &&
      Number.isFinite(item.precio) && item.precio >= 0 && item.precio <= 100000000
    ).map(item => ({
      id: item.id,
      nombre: item.nombre,
      descripcion: item.descripcion,
      precio: item.precio,
      feature_key: resolveAddonFeatureKey(item)
    }))
  };
}

export function calculatePlanCheckout(plan, modality, addonIds, months) {
  if (!plan || !['tienda', 'reserva'].includes(modality)) {
    return { error: 'El plan o la modalidad seleccionados no son válidos.' };
  }
  if (!Array.isArray(addonIds) || addonIds.length > 50 ||
      addonIds.some(id => typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id)) ||
      new Set(addonIds).size !== addonIds.length) {
    return { error: 'La selección de complementos no es válida.' };
  }
  if (![1, 3, 6, 12].includes(Number(months))) {
    return { error: 'La duración seleccionada no es válida.' };
  }

  const conditions = plan.condiciones_comerciales &&
    typeof plan.condiciones_comerciales === 'object' && !Array.isArray(plan.condiciones_comerciales)
    ? plan.condiciones_comerciales : {};
  const available = Array.isArray(conditions.complementos) ? conditions.complementos : [];
  const selected = addonIds.map(id => available.find(item =>
    item && item.id === id && item.activo === true &&
    typeof item.nombre === 'string' && item.nombre.trim() &&
    typeof item.descripcion === 'string' &&
    (item.feature_key === undefined || item.feature_key === null || ['pos', 'whatsapp_agent'].includes(item.feature_key)) &&
    Number.isFinite(item.precio) && item.precio >= 0 && item.precio <= 100000000
  ));
  if (selected.some(item => !item)) {
    return { error: 'Uno de los complementos seleccionados ya no está disponible.' };
  }

  const basePrice = plan.requiere_pago === true ? getPlanBasePrice(plan, modality) : 0;
  const addonsPrice = selected.reduce((sum, item) => sum + item.precio, 0);
  const monthlyTotal = basePrice + addonsPrice;
  const total = monthlyTotal * Number(months);
  if (!Number.isFinite(basePrice) || basePrice < 0 || basePrice > 100000000 ||
      !Number.isFinite(addonsPrice) || addonsPrice < 0 || addonsPrice > 100000000 ||
      !Number.isFinite(monthlyTotal) || monthlyTotal < 0 || monthlyTotal > 100000000 ||
      !Number.isFinite(total) || total < 0 || total > Number.MAX_SAFE_INTEGER) {
    return { error: 'El importe calculado no es válido.' };
  }

  return {
    precio_base_mensual: basePrice,
    complementos_mensuales: addonsPrice,
    total_mensual: monthlyTotal,
    total,
    modulos: selected.map(item => ({
      id: item.id,
      nombre: item.nombre,
      descripcion: item.descripcion,
      precio_mensual: item.precio,
      feature_key: resolveAddonFeatureKey(item)
    }))
  };
}

export function validatePaymentSnapshotForStore(payment, planId, modality, addonIds, fallbackMaxProducts) {
  if (!['tienda', 'reserva'].includes(modality) || !Array.isArray(addonIds) ||
      addonIds.length > 50 || addonIds.some(id => typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id)) ||
      new Set(addonIds).size !== addonIds.length) {
    return { error: 'La modalidad o los complementos del ticket no son válidos.' };
  }
  const snapshot = payment?.configuracion_snapshot &&
    typeof payment.configuracion_snapshot === 'object' &&
    !Array.isArray(payment.configuracion_snapshot)
    ? payment.configuracion_snapshot : null;
  if (!payment || payment.estado !== 'pendiente' || payment.store_id || !snapshot) {
    return { error: 'El ticket no existe, ya fue utilizado o no está pendiente.' };
  }

  const snapshotPlanId = snapshot.plan_id || snapshot.plan?.id || payment.plan;
  const snapshotModality = snapshot.modalidad || 'tienda';
  const snapshotAddonIds = Array.isArray(snapshot.complemento_ids) ? snapshot.complemento_ids : [];
  const requestedIds = [...addonIds].sort();
  const ticketIds = [...snapshotAddonIds].sort();
  const snapshotTotal = Number(snapshot.total);
  const paymentTotal = Number(payment.total);
  const ticketMonths = Number(payment.meses);
  const snapshotMonths = Number(snapshot.duracion_meses ?? ticketMonths);
  const maxProducts = Number(snapshot.max_productos ?? snapshot.plan?.max_productos ?? fallbackMaxProducts);

  if (snapshotPlanId !== planId || snapshotModality !== modality ||
      JSON.stringify(requestedIds) !== JSON.stringify(ticketIds) ||
      !Number.isFinite(snapshotTotal) || snapshotTotal <= 0 ||
      !Number.isFinite(paymentTotal) || paymentTotal <= 0 ||
      Math.abs(snapshotTotal - paymentTotal) > 0.01 ||
      !Number.isSafeInteger(ticketMonths) || ticketMonths < 1 ||
      snapshotMonths !== ticketMonths ||
      !Number.isSafeInteger(maxProducts) || maxProducts < 1 || maxProducts > 1000000) {
    return { error: 'El ticket no coincide con el plan, la modalidad o los complementos seleccionados.' };
  }

  return { snapshot, modalidad: snapshotModality, max_productos: maxProducts };
}
