const STORE_MODALITIES = Object.freeze(['tienda', 'reserva']);
const SERVICE_OPERATIONAL_STATES = Object.freeze(['operativo', 'mantenimiento', 'no_implementado']);

function isServiceOperational(service) {
  if (service?.estado_operativo !== undefined) return service.estado_operativo === 'operativo';
  // Compatibilidad con servicios POS y Promoción guardados antes de incorporar
  // estado_operativo: ambos módulos ya están implementados y pueden contratarse.
  if (['pos', 'ofc_promotion'].includes(service?.feature_key) ||
      ['pos', 'ipv', 'punto_de_venta', 'promocion_ofc', 'ofc_promotion'].includes(service?.id)) return true;
  // Los módulos aún no implementados siguen cerrados por defecto.
  return !service?.feature_key && !['whatsapp_agent', 'agente_whatsapp', 'modo_gestor', 'courier_gps', 'gps_repartidores'].includes(service?.id);
}

function resolveAddonFeatureKey(item) {
  if (typeof item?.feature_key === 'string' && item.feature_key) return item.feature_key;
  if (['pos', 'ipv', 'punto_de_venta'].includes(item?.id)) return 'pos';
  if (['whatsapp_agent', 'agente_whatsapp'].includes(item?.id)) return 'whatsapp_agent';
  if (['promocion_ofc', 'ofc_promotion'].includes(item?.id)) return 'ofc_promotion';
  if (['courier_gps', 'gps_repartidores'].includes(item?.id)) return 'courier_gps';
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
          (addon.feature_key !== undefined && addon.feature_key !== null && !['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps'].includes(addon.feature_key)) ||
          !Number.isFinite(addon.precio) || addon.precio < 0 || addon.precio > 100000000 ||
          typeof addon.activo !== 'boolean') {
        return 'Hay un complemento con datos inválidos o identificadores repetidos.';
      }
      ids.add(addon.id);
    }
  }

  if (conditions.capacidades !== undefined) {
    const capabilities = conditions.capacidades;
    if (!Array.isArray(capabilities) || capabilities.length > 20) return 'La configuración de capacidades no es válida.';
    const capabilityIds = new Set();
    for (const capability of capabilities) {
      if (!capability || typeof capability !== 'object' || Array.isArray(capability) ||
          typeof capability.id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(capability.id) || capabilityIds.has(capability.id) ||
          typeof capability.nombre !== 'string' || !capability.nombre.trim() || capability.nombre.length > 80 ||
          typeof capability.descripcion !== 'string' || capability.descripcion.length > 500 ||
          typeof capability.activo !== 'boolean' || !Array.isArray(capability.niveles) || capability.niveles.length < 1 || capability.niveles.length > 20) {
        return 'Hay una capacidad con datos inválidos o identificadores repetidos.';
      }
      capabilityIds.add(capability.id);
      if (capability.id === 'imagenes_catalogo') {
        const allowedQuantities = [5, 20, 40, 80, 100];
        if (capability.niveles.length !== allowedQuantities.length ||
            allowedQuantities.some(quantity => !capability.niveles.some(level => level?.cantidad === quantity)) ||
            capability.niveles.some(level => !Number.isFinite(level?.precio) || level.precio <= 0)) {
          return 'Los paquetes de imágenes deben ser exactamente 5, 20, 40, 80 y 100, con precios mayores que cero.';
        }
      }
      const levelIds = new Set();
      for (const level of capability.niveles) {
        if (!level || typeof level !== 'object' || Array.isArray(level) ||
            typeof level.id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(level.id) || levelIds.has(level.id) ||
            typeof level.nombre !== 'string' || !level.nombre.trim() || level.nombre.length > 80 ||
            !Number.isSafeInteger(level.cantidad) || level.cantidad < 1 || level.cantidad > 1000000 ||
            !Number.isFinite(level.precio) || level.precio < 0 || level.precio > 100000000 ||
            typeof level.activo !== 'boolean') {
          return 'Hay un nivel de capacidad con datos inválidos o identificadores repetidos.';
        }
        levelIds.add(level.id);
      }
    }
  }

  if (conditions.servicios !== undefined) {
    const services = conditions.servicios;
    if (!Array.isArray(services) || services.length > 50) return 'La lista de servicios no es válida.';
    const serviceIds = new Set();
    for (const service of services) {
      if (!service || typeof service !== 'object' || Array.isArray(service) ||
          typeof service.id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(service.id) || serviceIds.has(service.id) ||
          typeof service.nombre !== 'string' || !service.nombre.trim() || service.nombre.length > 80 ||
          typeof service.descripcion !== 'string' || service.descripcion.length > 500 ||
          !Number.isFinite(service.precio) || service.precio < 0 || service.precio > 100000000 ||
          typeof service.activo !== 'boolean' ||
          (service.estado_operativo !== undefined && !SERVICE_OPERATIONAL_STATES.includes(service.estado_operativo)) ||
          (service.feature_key !== undefined && service.feature_key !== null && !['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps'].includes(service.feature_key)) ||
          (service.modalidades !== undefined && (!Array.isArray(service.modalidades) || service.modalidades.length === 0 || service.modalidades.some(value => !STORE_MODALITIES.includes(value))))) {
        return 'Hay un servicio con datos inválidos o identificadores repetidos.';
      }
      serviceIds.add(service.id);
    }
  }

  return null;
}

export function getPlanBasePrice(plan, modality) {
  if (!STORE_MODALITIES.includes(modality)) return null;
  const configured = plan?.condiciones_comerciales?.precios_base?.[modality];
  if (Number.isFinite(configured) && configured >= 0) return configured;
  // Pago requiere un precio explícito e independiente para Ventas y Reservas.
  // No reutilizar plan.precio como sustituto de una modalidad sin configurar.
  if (plan?.id === 'basico') return null;
  const legacy = Number(plan?.precio);
  return Number.isFinite(legacy) && legacy >= 0 ? legacy : 0;
}

export function getPublicPlanCommercialConditions(conditions) {
  const source = conditions && typeof conditions === 'object' && !Array.isArray(conditions)
    ? conditions : {};
  const prices = source.precios_base && typeof source.precios_base === 'object' && !Array.isArray(source.precios_base)
    ? source.precios_base : {};
  const addons = Array.isArray(source.complementos) ? source.complementos : [];
  const capabilities = Array.isArray(source.capacidades) ? source.capacidades : [];
  const services = Array.isArray(source.servicios) ? source.servicios : [];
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
      (item.feature_key === undefined || item.feature_key === null || ['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps'].includes(item.feature_key)) &&
      Number.isFinite(item.precio) && item.precio >= 0 && item.precio <= 100000000
    ).map(item => ({
      id: item.id,
      nombre: item.nombre,
      descripcion: item.descripcion,
      precio: item.precio,
      activo: true,
      feature_key: resolveAddonFeatureKey(item)
    })),
    capacidades: capabilities.filter(item =>
      item && item.activo === true &&
      typeof item.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id) &&
      typeof item.nombre === 'string' && item.nombre.trim() &&
      typeof item.descripcion === 'string' && Array.isArray(item.niveles)
    ).map(item => ({
      id: item.id,
      nombre: item.nombre,
      descripcion: item.descripcion,
      activo: true,
      niveles: item.niveles.filter(level =>
        level && level.activo === true &&
        typeof level.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(level.id) &&
        typeof level.nombre === 'string' && level.nombre.trim() &&
        Number.isSafeInteger(level.cantidad) && level.cantidad > 0 &&
        Number.isFinite(level.precio) && level.precio >= 0 && level.precio <= 100000000
      ).map(level => ({
        id: level.id, nombre: level.nombre, cantidad: level.cantidad, precio: level.precio, activo: true
      }))
    })).filter(item => item.niveles.length > 0),
    servicios: services.filter(item =>
      item && item.activo === true && isServiceOperational(item) &&
      typeof item.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id) &&
      typeof item.nombre === 'string' && item.nombre.trim() &&
      typeof item.descripcion === 'string' &&
      Number.isFinite(item.precio) && item.precio >= 0 && item.precio <= 100000000 &&
      (item.feature_key === undefined || item.feature_key === null || ['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps'].includes(item.feature_key)) &&
      (item.modalidades === undefined || (Array.isArray(item.modalidades) && item.modalidades.length > 0 && item.modalidades.every(value => STORE_MODALITIES.includes(value))))
    ).map(item => ({
      id: item.id, nombre: item.nombre, descripcion: item.descripcion,
      precio: item.precio, activo: true, estado_operativo: item.estado_operativo || 'operativo', feature_key: resolveAddonFeatureKey(item),
      ...(Array.isArray(item.modalidades) ? { modalidades: [...item.modalidades] } : {})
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
    (item.feature_key === undefined || item.feature_key === null || ['pos', 'whatsapp_agent', 'ofc_promotion', 'courier_gps'].includes(item.feature_key)) &&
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

// Cuota de imágenes para contratos nuevos. Los contratos históricos no llevan
// este identificador y conservan su comportamiento anterior.
export function getContractedImageLimit(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const model = snapshot.modelo_imagenes;
  if (!['trial_5_only', 'contracted_packages', 'base_5_mas_paquetes'].includes(model)) return null;
  if (!Array.isArray(snapshot.capacidades) || !Array.isArray(snapshot.paquetes_imagenes ?? [])) return 0;

  const imageCapacities = snapshot.capacidades.filter(item => item && item.id === 'imagenes_catalogo');
  if (imageCapacities.length > 1) return 0;
  const purchasedPackages = snapshot.paquetes_imagenes ?? [];
  if (purchasedPackages.length > 1000 || purchasedPackages.some(item =>
    !item || typeof item !== 'object' || !Number.isSafeInteger(item.cantidad) ||
    item.cantidad < 1 || item.cantidad > 1000000)) return 0;

  if (model === 'trial_5_only') {
    return snapshot.imagenes_incluidas === 5 && imageCapacities.length === 0 && purchasedPackages.length === 0 ? 5 : 0;
  }

  const initialQuantity = imageCapacities.length ? imageCapacities[0].cantidad : 0;
  if (!Number.isSafeInteger(initialQuantity) || initialQuantity < 0 || initialQuantity > 1000000) return 0;
  if (model === 'contracted_packages') {
    if (snapshot.imagenes_incluidas !== 0 || ![5, 20, 40, 80, 100].includes(initialQuantity) ||
        purchasedPackages.some(item => ![5, 20, 40, 80, 100].includes(item.cantidad))) return 0;
  } else if (snapshot.imagenes_incluidas !== 5) {
    return 0;
  }

  const additional = purchasedPackages.reduce((sum, item) => sum + item.cantidad, initialQuantity);
  const limit = (model === 'base_5_mas_paquetes' ? 5 : 0) + additional;
  return Number.isSafeInteger(limit) && limit <= 1000000 ? limit : 0;
}

export function getContractedProductLimit(baseLimit, capacities = []) {
  if (!Number.isSafeInteger(baseLimit) || baseLimit < 1 || baseLimit > 1000000 || !Array.isArray(capacities)) return null;
  const imagePackages = capacities.filter(item => item && item.id === 'imagenes_catalogo');
  if (imagePackages.length > 1) return null;
  // En el contrato comercial actual, imágenes y productos representan la misma cuota total.
  if (imagePackages.length === 1) {
    const quantity = imagePackages[0].cantidad;
    return Number.isSafeInteger(quantity) && [5, 20, 40, 80, 100].includes(quantity) ? quantity : null;
  }
  // Compatibilidad con contratos históricos que usaban productos_publicados como ampliación.
  const selected = capacities.filter(item => item && item.id === 'productos_publicados');
  if (selected.length > 1) return null;
  if (!selected.length) return baseLimit;
  const additional = selected[0].cantidad;
  if (!Number.isSafeInteger(additional) || additional < 1 || additional > 1000000 || baseLimit + additional > 1000000) return null;
  return baseLimit + additional;
}

export function validatePaymentSnapshotForStore(payment, planId, modality, addonIds, fallbackMaxProducts, commercialSelection) {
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
  const snapshotCapabilities = Array.isArray(snapshot.capacidades) ? snapshot.capacidades : [];
  const snapshotServices = Array.isArray(snapshot.servicios) ? snapshot.servicios : [];
  const requestedCapabilities = commercialSelection && typeof commercialSelection === 'object' && !Array.isArray(commercialSelection)
    ? commercialSelection.capacidades ?? {} : {};
  const requestedServices = commercialSelection && typeof commercialSelection === 'object' && !Array.isArray(commercialSelection)
    ? commercialSelection.servicios ?? [] : [];
  const validSelection = commercialSelection === undefined
    ? true
    : Boolean(commercialSelection && typeof commercialSelection === 'object' && !Array.isArray(commercialSelection) &&
      requestedCapabilities && typeof requestedCapabilities === 'object' && !Array.isArray(requestedCapabilities) &&
      Object.keys(requestedCapabilities).length <= 20 &&
      Object.entries(requestedCapabilities).every(([id, levelId]) =>
        /^[a-z0-9_-]{1,64}$/.test(id) && typeof levelId === 'string' && /^[a-z0-9_-]{1,64}$/.test(levelId)) &&
      Array.isArray(requestedServices) && requestedServices.length <= 50 &&
      requestedServices.every(id => typeof id === 'string' && /^[a-z0-9_-]{1,64}$/.test(id)) &&
      new Set(requestedServices).size === requestedServices.length);
  const validSnapshotSelection =
    snapshotCapabilities.length <= 20 &&
    snapshotCapabilities.every(item => item && typeof item === 'object' &&
      typeof item.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id) &&
      typeof item.nivel_id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.nivel_id)) &&
    new Set(snapshotCapabilities.map(item => item.id)).size === snapshotCapabilities.length &&
    snapshotServices.length <= 50 &&
    snapshotServices.every(item => item && typeof item === 'object' &&
      typeof item.id === 'string' && /^[a-z0-9_-]{1,64}$/.test(item.id)) &&
    new Set(snapshotServices.map(item => item.id)).size === snapshotServices.length;
  const normalizedSnapshotCapabilities = snapshotCapabilities.map(item => [item.id, item.nivel_id]).sort((a, b) => a[0].localeCompare(b[0]));
  const normalizedRequestedCapabilities = Object.entries(requestedCapabilities).sort((a, b) => a[0].localeCompare(b[0]));
  const normalizedSnapshotServices = snapshotServices.map(item => item.id).sort();
  const normalizedRequestedServices = Array.isArray(requestedServices) ? [...requestedServices].sort() : [];
  const selectionMatches = validSelection && validSnapshotSelection &&
    (commercialSelection === undefined
      ? snapshotCapabilities.length === 0 && snapshotServices.length === 0
      : JSON.stringify(normalizedSnapshotCapabilities) === JSON.stringify(normalizedRequestedCapabilities) &&
        JSON.stringify(normalizedSnapshotServices) === JSON.stringify(normalizedRequestedServices));
  const snapshotTotal = Number(snapshot.total);
  const paymentTotal = Number(payment.total);
  const ticketMonths = Number(payment.meses);
  const snapshotMonths = Number(snapshot.duracion_meses ?? ticketMonths);
  const baseMaxProducts = Number(snapshot.max_productos_base ?? snapshot.plan?.max_productos ?? snapshot.max_productos ?? fallbackMaxProducts);
  const maxProducts = getContractedProductLimit(baseMaxProducts, snapshotCapabilities);

  if (snapshotPlanId !== planId || payment.plan !== planId || snapshotModality !== modality ||
      JSON.stringify(requestedIds) !== JSON.stringify(ticketIds) || !selectionMatches ||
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


// Checkout modular: las capacidades se contratan por nivel y los servicios son opcionales e independientes.
// Mantiene separado el contrato nuevo del checkout histórico basado en complementos.
export function calculateModularPlanCheckout(plan, modality, selection, months) {
  if (!plan || !STORE_MODALITIES.includes(modality)) {
    return { error: 'El plan o la modalidad seleccionados no son válidos.' };
  }
  if (![1, 3, 6, 12].includes(Number(months))) {
    return { error: 'La duración seleccionada no es válida.' };
  }
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    return { error: 'La selección comercial no es válida.' };
  }
  const selectedCapabilities = selection.capacidades ?? {};
  const selectedServiceIds = selection.servicios ?? [];
  if (!selectedCapabilities || typeof selectedCapabilities !== 'object' || Array.isArray(selectedCapabilities) ||
      Object.keys(selectedCapabilities).length > 20 ||
      Object.entries(selectedCapabilities).some(([id, levelId]) =>
        !/^[a-z0-9_-]{1,64}$/.test(id) || typeof levelId !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(levelId)) ||
      !Array.isArray(selectedServiceIds) || selectedServiceIds.length > 50 ||
      selectedServiceIds.some(id => typeof id !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(id)) ||
      new Set(selectedServiceIds).size !== selectedServiceIds.length) {
    return { error: 'Las capacidades o servicios seleccionados no son válidos.' };
  }

  const conditions = plan.condiciones_comerciales && typeof plan.condiciones_comerciales === 'object' && !Array.isArray(plan.condiciones_comerciales)
    ? plan.condiciones_comerciales : {};
  const validationError = validatePlanCommercialConditions(conditions);
  if (validationError) return { error: validationError };

  const capabilityCatalog = Array.isArray(conditions.capacidades) ? conditions.capacidades : [];
  if (plan.requiere_pago === true && typeof plan.id === 'string' && plan.id !== 'prueba' &&
      !Object.hasOwn(selectedCapabilities, 'imagenes_catalogo')) {
    return { error: 'Selecciona el paquete de imágenes que define la capacidad total de tu contrato.' };
  }
  const capabilities = [];
  for (const [id, levelId] of Object.entries(selectedCapabilities)) {
    const capability = capabilityCatalog.find(item => item.id === id && item.activo === true);
    const level = capability?.niveles?.find(item => item.id === levelId && item.activo === true);
    if (!capability || !level) return { error: `La capacidad o el nivel seleccionado (${id}) ya no está disponible.` };
    capabilities.push({
      id: capability.id,
      nombre: capability.nombre,
      nivel_id: level.id,
      nivel: level.nombre,
      cantidad: level.cantidad,
      precio_mensual: level.precio
    });
  }

  const serviceCatalog = Array.isArray(conditions.servicios) ? conditions.servicios : [];
  const services = selectedServiceIds.map(id => serviceCatalog.find(item =>
    item.id === id && item.activo === true && isServiceOperational(item) && (!Array.isArray(item.modalidades) || item.modalidades.includes(modality))
  ));
  if (services.some(item => !item)) return { error: 'Uno de los servicios seleccionados ya no está disponible para esta modalidad.' };

  const configuredBasePrice = plan?.condiciones_comerciales?.precios_base?.[modality];
  if (plan.requiere_pago === true && plan.id === 'basico' &&
      (!Number.isFinite(configuredBasePrice) || configuredBasePrice < 0)) {
    return { error: 'El precio base de esta modalidad todavía no está configurado por administración.' };
  }
  const basePrice = plan.requiere_pago === true ? getPlanBasePrice(plan, modality) : 0;
  const capabilitiesPrice = capabilities.reduce((sum, item) => sum + Number(item.precio_mensual || 0), 0);
  const periodCapabilitiesPrice = 0;
  const servicesPrice = services.reduce((sum, item) => sum + item.precio, 0);
  const monthlyTotal = basePrice + capabilitiesPrice + servicesPrice;
  const total = monthlyTotal * Number(months);
  if (![basePrice, capabilitiesPrice, periodCapabilitiesPrice, servicesPrice, monthlyTotal, total].every(Number.isFinite) ||
      [basePrice, capabilitiesPrice, periodCapabilitiesPrice, servicesPrice, monthlyTotal].some(value => value < 0 || value > 100000000) ||
      total < 0 || total > Number.MAX_SAFE_INTEGER) {
    return { error: 'El importe calculado no es válido.' };
  }

  return {
    version: 1,
    precio_base_mensual: basePrice,
    capacidades_mensuales: capabilitiesPrice,
    capacidades_periodo: periodCapabilitiesPrice,
    servicios_mensuales: servicesPrice,
    total_mensual: monthlyTotal,
    total_periodo: total,
    total,
    capacidades: capabilities,
    servicios: services.map(item => ({
      id: item.id,
      nombre: item.nombre,
      descripcion: item.descripcion,
      precio_mensual: item.precio,
      estado_operativo: item.estado_operativo || 'operativo',
      feature_key: resolveAddonFeatureKey(item)
    }))
  };
}
