import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePlanCommercialConditions,
  getPlanBasePrice,
  getPublicPlanCommercialConditions,
  calculatePlanCheckout,
  calculateModularPlanCheckout,
  validatePaymentSnapshotForStore,
  getContractedProductLimit,
  getContractedImageLimit
} from '../src/services/planCommercialConfig.js';

test('acepta precios base separados para ventas y reservas', () => {
  assert.equal(validatePlanCommercialConditions({
    precios_base: { tienda: 1200, reserva: 900 },
    complementos: []
  }), null);
});

test('rechaza precios base incompletos o negativos', () => {
  assert.match(validatePlanCommercialConditions({ precios_base: { tienda: -1, reserva: 900 } }), /precios base/i);
  assert.match(validatePlanCommercialConditions({ precios_base: { tienda: 1200 } }), /precios base/i);
});

test('valida identificadores únicos y estructura de complementos', () => {
  const valid = { complementos: [
    { id: 'whatsapp_agent', nombre: 'Agente WhatsApp', descripcion: 'Atención automatizada', precio: 300, activo: true }
  ] };
  assert.equal(validatePlanCommercialConditions(valid), null);
  assert.match(validatePlanCommercialConditions({ complementos: [
    valid.complementos[0], { ...valid.complementos[0] }
  ] }), /identificadores repetidos/i);
});

test('rechaza complementos que intentan habilitar permisos técnicos desconocidos', () => {
  const error = validatePlanCommercialConditions({
    complementos: [{
      id: 'inventado',
      nombre: 'Función no soportada',
      descripcion: 'Prueba',
      precio: 100,
      activo: true,
      feature_key: 'root_access'
    }]
  });
  assert.match(error, /datos inválidos/i);
});

test('el catálogo permite contratar promoción OFC como servicio independiente', () => {
  const service = {
    id: 'promocion_ofc',
    nombre: 'Promoción automática en OFC',
    descripcion: 'Publicación automática en la portada.',
    precio: 450,
    activo: true,
    estado_operativo: 'operativo',
    feature_key: 'ofc_promotion',
    modalidades: ['tienda', 'reserva']
  };
  assert.equal(validatePlanCommercialConditions({ servicios: [service] }), null);
  const publicCatalog = getPublicPlanCommercialConditions({ servicios: [service] });
  assert.equal(publicCatalog.servicios[0].feature_key, 'ofc_promotion');
  const plan = {
    id: 'basico', requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 1000, reserva: 800 },
      servicios: [service],
      capacidades: [{
        id: 'imagenes_catalogo', nombre: 'Imágenes', descripcion: 'Catálogo',
        activo: true, niveles: [5, 20, 40, 80, 100].map((cantidad, index) => ({ id: 'imagenes_' + cantidad, nombre: cantidad + ' imágenes', cantidad, precio: (index + 1) * 100, activo: true }))
      }]
    }
  };
  const checkout = calculateModularPlanCheckout(plan, 'tienda', {
    capacidades: { imagenes_catalogo: 'imagenes_5' },
    servicios: ['promocion_ofc']
  }, 1);
  assert.equal(checkout.error, undefined);
  assert.equal(checkout.total, 1550);
  assert.equal(checkout.servicios[0].feature_key, 'ofc_promotion');
});

test('usa precios independientes por modalidad y no hereda el precio genérico de Pago', () => {
  const plan = { id: 'basico', precio: 1000, condiciones_comerciales: { precios_base: { tienda: 1300, reserva: 2500 } } };
  assert.equal(getPlanBasePrice(plan, 'tienda'), 1300);
  assert.equal(getPlanBasePrice(plan, 'reserva'), 2500);
  assert.equal(getPlanBasePrice({ id: 'basico', precio: 1000 }, 'reserva'), null);
  assert.equal(getPlanBasePrice({ id: 'historico', precio: 1000 }, 'reserva'), 1000);
  assert.equal(getPlanBasePrice(plan, 'otra'), null);
});

test('el catálogo público solo expone complementos activos y precios conocidos', () => {
  const result = getPublicPlanCommercialConditions({
    precios_base: { tienda: 500, reserva: 700, interno: 99 },
    complementos: [
      { id: 'a', nombre: 'A', descripcion: 'Activa', precio: 50, activo: true },
      { id: 'b', nombre: 'B', descripcion: 'Desactivada', precio: 80, activo: false }
    ],
    notas_privadas: 'no publicar'
  });
  assert.deepEqual(result, {
    precios_base: { tienda: 500, reserva: 700 },
    complementos: [{ id: 'a', nombre: 'A', descripcion: 'Activa', precio: 50, activo: true, feature_key: null }],
    capacidades: [],
    servicios: []
  });
});

test('el catálogo público expone capacidades y servicios activos sin datos internos', () => {
  const result = getPublicPlanCommercialConditions({
    capacidades: [{
      id: 'usuarios', nombre: 'Usuarios', descripcion: 'Cuentas', activo: true,
      niveles: [
        { id: 'cinco', nombre: 'Hasta 5', cantidad: 5, precio: 100, activo: true },
        { id: 'privado', nombre: 'Interno', cantidad: 99, precio: 999, activo: false }
      ],
      dato_interno: 'oculto'
    }],
    servicios: [
      { id: 'agente', nombre: 'Agente', descripcion: 'WhatsApp', precio: 250, activo: true, estado_operativo: 'operativo', feature_key: 'whatsapp_agent' },
      { id: 'apagado', nombre: 'Desactivado', descripcion: 'No mostrar', precio: 1, activo: false }
    ]
  });
  assert.deepEqual(result.capacidades, [{
    id: 'usuarios', nombre: 'Usuarios', descripcion: 'Cuentas', activo: true,
    niveles: [{ id: 'cinco', nombre: 'Hasta 5', cantidad: 5, precio: 100, activo: true }]
  }]);
  assert.deepEqual(result.servicios, [{
    id: 'agente', nombre: 'Agente', descripcion: 'WhatsApp',
    precio: 250, activo: true, estado_operativo: 'operativo', feature_key: 'whatsapp_agent'
  }]);
});

test('calcula el ticket con el precio de la modalidad y los complementos activos', () => {
  const plan = {
    id: 'pro',
    precio: 1000,
    requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 1200, reserva: 900 },
      complementos: [
        { id: 'whatsapp_agent', nombre: 'Agente WhatsApp', descripcion: 'Atención automatizada', precio: 300, activo: true, feature_key: 'whatsapp_agent' },
        { id: 'pos', nombre: 'POS', descripcion: 'Punto de venta', precio: 500, activo: false }
      ]
    }
  };
  const result = calculatePlanCheckout(plan, 'reserva', ['whatsapp_agent'], 6);
  assert.deepEqual(result, {
    precio_base_mensual: 900,
    complementos_mensuales: 300,
    total_mensual: 1200,
    total: 7200,
    modulos: [{
      id: 'whatsapp_agent',
      nombre: 'Agente WhatsApp',
      descripcion: 'Atención automatizada',
      precio_mensual: 300,
      feature_key: 'whatsapp_agent'
    }]
  });
});

test('rechaza complementos inactivos o que no pertenecen al plan', () => {
  const plan = {
    requiere_pago: true,
    precio: 1000,
    condiciones_comerciales: {
      precios_base: { tienda: 1000, reserva: 1000 },
      complementos: [{ id: 'pos', nombre: 'POS', descripcion: 'Caja', precio: 200, activo: false }]
    }
  };
  assert.match(calculatePlanCheckout(plan, 'tienda', ['pos'], 3).error, /ya no está disponible/i);
  assert.match(calculatePlanCheckout(plan, 'tienda', ['otro'], 3).error, /ya no está disponible/i);
});

test('un plan gratuito solo genera ticket cuando se contrata un complemento de pago', () => {
  const plan = {
    requiere_pago: false,
    precio: 0,
    condiciones_comerciales: {
      complementos: [{ id: 'agente_whatsapp', nombre: 'Agente WhatsApp', descripcion: 'Atención', precio: 250, activo: true }]
    }
  };
  assert.equal(calculatePlanCheckout(plan, 'tienda', [], 3).total, 0);
  assert.equal(calculatePlanCheckout(plan, 'tienda', ['agente_whatsapp'], 3).total, 750);
});

test('rechaza duración y modalidad fuera de las opciones comerciales', () => {
  const plan = { precio: 1000, requiere_pago: true };
  assert.match(calculatePlanCheckout(plan, 'tienda', [], 0).error, /duración/i);
  assert.match(calculatePlanCheckout(plan, 'otra', [], 3).error, /modalidad/i);
});

test('valida que el ticket pendiente conserve plan, modalidad, complementos y límites', () => {
  const payment = {
    estado: 'pendiente',
    store_id: null,
    plan: 'pro',
    total: 3600,
    meses: 3,
    configuracion_snapshot: {
      version: 2,
      plan_id: 'pro',
      max_productos: 20,
      modalidad: 'reserva',
      complemento_ids: ['agente_whatsapp'],
      modulos: [{ id: 'agente_whatsapp', precio_mensual: 200 }],
      duracion_meses: 3,
      total: 3600
    }
  };
  const result = validatePaymentSnapshotForStore(payment, 'pro', 'reserva', ['agente_whatsapp'], 10);
  assert.equal(result.error, undefined);
  assert.equal(result.max_productos, 20);
  assert.equal(result.modalidad, 'reserva');
});

test('rechaza tickets usados o con modalidad y complementos distintos', () => {
  const payment = {
    estado: 'pendiente',
    store_id: null,
    plan: 'pro',
    total: 3000,
    meses: 3,
    configuracion_snapshot: {
      plan_id: 'pro',
      max_productos: 20,
      modalidad: 'tienda',
      complemento_ids: [],
      duracion_meses: 3,
      total: 3000
    }
  };
  assert.match(validatePaymentSnapshotForStore(payment, 'pro', 'reserva', [], 10).error, /no coincide/i);
  assert.match(validatePaymentSnapshotForStore({ ...payment, store_id: 'otra-tienda' }, 'pro', 'tienda', [], 10).error, /utilizado/i);
});

test('acepta el formato anterior de snapshot y conserva compatibilidad con tickets pendientes', () => {
  const payment = {
    estado: 'pendiente',
    store_id: null,
    plan: 'pro',
    total: 4500,
    meses: 3,
    configuracion_snapshot: {
      plan: { id: 'pro', max_productos: 20 },
      modalidad: null,
      modulos: [],
      duracion_meses: 3,
      total: 4500
    }
  };
  const result = validatePaymentSnapshotForStore(payment, 'pro', 'tienda', [], 5);
  assert.equal(result.error, undefined);
  assert.equal(result.max_productos, 20);
  assert.equal(result.modalidad, 'tienda');
});

test('conserva el permiso de complementos históricos identificados por su ID', () => {
  const plan = {
    requiere_pago: false,
    condiciones_comerciales: {
      complementos: [{
        id: 'punto_de_venta',
        nombre: 'Punto de Venta',
        descripcion: 'Caja e inventario',
        precio: 0,
        activo: true
      }]
    }
  };
  const result = calculatePlanCheckout(plan, 'tienda', ['punto_de_venta'], 1);
  assert.equal(result.modulos[0].feature_key, 'pos');
});

test('valida capacidades con niveles, cantidades y precios configurables', async () => {
  const { validatePlanCommercialConditions } = await import('../src/services/planCommercialConfig.js');
  assert.equal(validatePlanCommercialConditions({ capacidades: [{
    id: 'usuarios', nombre: 'Usuarios', descripcion: 'Cuentas del negocio', activo: true,
    niveles: [{ id: 'hasta_5', nombre: 'Hasta 5', cantidad: 5, precio: 100, activo: true }]
  }] }), null);
  assert.match(validatePlanCommercialConditions({ capacidades: [{
    id: 'usuarios', nombre: 'Usuarios', descripcion: '', activo: true,
    niveles: [{ id: 'x', nombre: 'X', cantidad: 0, precio: -1, activo: true }]
  }] }), /nivel de capacidad/i);
});

test('calcula capacidades y servicios opcionales sin imponer dependencia entre POS y asistente', async () => {
  const { calculateModularPlanCheckout } = await import('../src/services/planCommercialConfig.js');
  const plan = {
    requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 500, reserva: 400 },
      capacidades: [
        { id: 'usuarios', nombre: 'Usuarios', descripcion: 'Cuentas', activo: true,
          niveles: [{ id: 'hasta_5', nombre: 'Hasta 5', cantidad: 5, precio: 100, activo: true }] },
        { id: 'imagenes_catalogo', nombre: 'Imágenes', descripcion: 'Cuota total inicial', activo: true,
          niveles: [
            { id: 'imagenes_5', nombre: '5 imágenes', cantidad: 5, precio: 1000, activo: true },
            { id: 'imagenes_20', nombre: '20 imágenes', cantidad: 20, precio: 4000, activo: true },
            { id: 'imagenes_40', nombre: '40 imágenes', cantidad: 40, precio: 8000, activo: true },
            { id: 'imagenes_80', nombre: '80 imágenes', cantidad: 80, precio: 16000, activo: true },
            { id: 'imagenes_100', nombre: '100 imágenes', cantidad: 100, precio: 20000, activo: true }
          ] }
      ],
      servicios: [
        { id: 'pos', nombre: 'POS', descripcion: 'Punto de venta', precio: 250, activo: true, feature_key: 'pos' },
        { id: 'asistente', nombre: 'Asistente', descripcion: 'Atención', precio: 300, activo: true, estado_operativo: 'operativo', feature_key: 'whatsapp_agent' },
        { id: 'gestor', nombre: 'Modo Gestor', descripcion: 'Gestión', precio: 150, activo: true }
      ]
    }
  };
  const result = calculateModularPlanCheckout(plan, 'tienda', {
    capacidades: { usuarios: 'hasta_5', imagenes_catalogo: 'imagenes_5' }, servicios: ['asistente', 'gestor']
  }, 3);
  assert.equal(result.error, undefined);
  assert.equal(result.precio_base_mensual, 500);
  assert.equal(result.capacidades_mensuales, 1100);
  assert.equal(result.capacidades_periodo, 0);
  assert.equal(result.servicios_mensuales, 450);
  assert.equal(result.total_mensual, 2050);
  assert.equal(result.total, 6150);
  assert.deepEqual(result.servicios.map(item => item.id), ['asistente', 'gestor']);
});

test('cobra los paquetes de imágenes mensualmente y multiplica por la duración contratada', async () => {
  const { calculateModularPlanCheckout } = await import('../src/services/planCommercialConfig.js');
  const plan = {
    id: 'basico',
    requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 2000, reserva: 1800 },
      capacidades: [{
        id: 'imagenes_catalogo', nombre: 'Imágenes', descripcion: 'Paquetes de imágenes', activo: true,
        niveles: [
          { id: 'imagenes_5', nombre: 'Paquete de 5 imágenes/productos', cantidad: 5, precio: 1000, activo: true },
          { id: 'imagenes_20', nombre: 'Paquete de 20 imágenes/productos', cantidad: 20, precio: 4000, activo: true },
          { id: 'imagenes_40', nombre: 'Paquete de 40 imágenes/productos', cantidad: 40, precio: 8000, activo: true },
          { id: 'imagenes_80', nombre: 'Paquete de 80 imágenes/productos', cantidad: 80, precio: 16000, activo: true },
          { id: 'imagenes_100', nombre: 'Paquete de 100 imágenes/productos', cantidad: 100, precio: 20000, activo: true }
        ]
      }]
    }
  };

  for (const months of [1, 3, 6, 12]) {
    const result = calculateModularPlanCheckout(plan, 'tienda', {
      capacidades: { imagenes_catalogo: 'imagenes_5' }, servicios: []
    }, months);
    assert.equal(result.error, undefined);
    assert.equal(result.precio_base_mensual, 2000);
    assert.equal(result.capacidades_mensuales, 1000);
    assert.equal(result.capacidades_periodo, 0);
    assert.equal(result.total_mensual, 3000);
    assert.equal(result.total, 3000 * months);
    assert.equal(result.capacidades[0].precio_mensual, 1000);
    assert.equal(result.capacidades[0].precio_periodo, undefined);
  }
  const threeMonths = calculateModularPlanCheckout(plan, 'tienda', {
    capacidades: { imagenes_catalogo: 'imagenes_5' }, servicios: []
  }, 3);
  assert.equal(threeMonths.total, 9000);
});

test('calcula Ventas y Reservas con paquete mensual editable y cuota idéntica de imágenes/productos', async () => {
  const { calculateModularPlanCheckout, getContractedProductLimit } = await import('../src/services/planCommercialConfig.js');
  const plan = { id: 'basico', requiere_pago: true, condiciones_comerciales: {
    precios_base: { tienda: 1000, reserva: 1200 },
    capacidades: [{ id: 'imagenes_catalogo', nombre: 'Imágenes/productos', descripcion: 'Cuota total', activo: true,
      niveles: [
        { id: 'imagenes_5', nombre: '5 imágenes/productos', cantidad: 5, precio: 1000, activo: true },
        { id: 'imagenes_20', nombre: '20 imágenes/productos', cantidad: 20, precio: 5000, activo: true },
        { id: 'imagenes_40', nombre: '40 imágenes/productos', cantidad: 40, precio: 8000, activo: true },
        { id: 'imagenes_80', nombre: '80 imágenes/productos', cantidad: 80, precio: 16000, activo: true },
        { id: 'imagenes_100', nombre: '100 imágenes/productos', cantidad: 100, precio: 20000, activo: true }
      ] }],
    servicios: []
  }};
  for (const modality of ['tienda', 'reserva']) {
    const result = calculateModularPlanCheckout(plan, modality, {
      capacidades: { imagenes_catalogo: 'imagenes_20' }, servicios: []
    }, 3);
    assert.equal(result.error, undefined);
    assert.equal(result.capacidades_mensuales, 5000);
    assert.equal(result.total_mensual, (modality === 'tienda' ? 6000 : 6200));
    assert.equal(result.total, (modality === 'tienda' ? 18000 : 18600));
    assert.equal(getContractedProductLimit(5, result.capacidades), 20);
    assert.equal(result.capacidades[0].precio_mensual, 5000);
  }
});

test('el catálogo público oculta servicios en mantenimiento o no implementados', () => {
  const result = getPublicPlanCommercialConditions({ servicios: [
    { id: 'activo', nombre: 'Activo', descripcion: 'Disponible', precio: 100, activo: true, estado_operativo: 'operativo' },
    { id: 'mantenimiento', nombre: 'Mantenimiento', descripcion: 'Pausado', precio: 100, activo: true, estado_operativo: 'mantenimiento' },
    { id: 'pendiente', nombre: 'Pendiente', descripcion: 'No listo', precio: 100, activo: true, estado_operativo: 'no_implementado' }
  ] });
  assert.deepEqual(result.servicios.map(item => item.id), ['activo']);
});

test('no publica módulos técnicos históricos sin estado operativo explícito', () => {
  const result = getPublicPlanCommercialConditions({ servicios: [
    { id: 'agente_ia_whatsapp', nombre: 'Agente', descripcion: 'WhatsApp', precio: 100, activo: true, feature_key: 'whatsapp_agent' },
    { id: 'modo_gestor', nombre: 'Gestor', descripcion: 'Gestión', precio: 100, activo: true },
    { id: 'soporte', nombre: 'Soporte', descripcion: 'Ayuda', precio: 100, activo: true }
  ] });
  assert.deepEqual(result.servicios.map(item => item.id), ['soporte']);
});

test('rechaza estados operativos desconocidos en el catálogo', () => {
  assert.match(validatePlanCommercialConditions({ servicios: [
    { id: 'servicio', nombre: 'Servicio', descripcion: 'Prueba', precio: 100, activo: true, estado_operativo: 'inventado' }
  ] }), /servicio con datos inválidos/i);
});

test('rechaza servicios inactivos y niveles de capacidad no disponibles', async () => {
  const { calculateModularPlanCheckout } = await import('../src/services/planCommercialConfig.js');
  const plan = { requiere_pago: true, precio: 500, condiciones_comerciales: {
    servicios: [{ id: 'pos', nombre: 'POS', descripcion: 'Caja', precio: 200, activo: false }]
  } };
  assert.match(calculateModularPlanCheckout(plan, 'tienda', { servicios: ['pos'] }, 1).error, /no está disponible/i);
  const pendingPlan = { requiere_pago: true, precio: 500, condiciones_comerciales: {
    servicios: [{ id: 'pos', nombre: 'POS', descripcion: 'Caja', precio: 200, activo: true, estado_operativo: 'no_implementado' }]
  } };
  assert.match(calculateModularPlanCheckout(pendingPlan, 'tienda', { servicios: ['pos'] }, 1).error, /no está disponible/i);
  assert.match(calculateModularPlanCheckout(plan, 'tienda', { capacidades: { usuarios: 'nivel_inexistente' } }, 1).error, /no está disponible/i);
});

test('un ticket modular conserva y valida exactamente capacidades y servicios contratados', async () => {
  const { validatePaymentSnapshotForStore } = await import('../src/services/planCommercialConfig.js');
  const payment = {
    estado: 'pendiente', store_id: null, plan: 'pro', total: 2100, meses: 3,
    configuracion_snapshot: {
      plan_id: 'pro', max_productos: 25, modalidad: 'tienda', complemento_ids: [],
      capacidades: [{ id: 'usuarios', nivel_id: 'hasta_5', cantidad: 5, precio_mensual: 100 }],
      servicios: [{ id: 'agente', precio_mensual: 300 }],
      duracion_meses: 3, total: 2100
    }
  };
  const selection = { capacidades: { usuarios: 'hasta_5' }, servicios: ['agente'] };
  assert.equal(validatePaymentSnapshotForStore(payment, 'pro', 'tienda', [], 10, selection).error, undefined);
  assert.match(validatePaymentSnapshotForStore(payment, 'pro', 'tienda', [], 10, {
    capacidades: { usuarios: 'hasta_10' }, servicios: ['agente']
  }).error, /no coincide/i);
  assert.match(validatePaymentSnapshotForStore(payment, 'pro', 'tienda', [], 10, {
    capacidades: { usuarios: 'hasta_5' }, servicios: []
  }).error, /no coincide/i);
  assert.match(validatePaymentSnapshotForStore(payment, 'pro', 'tienda', [], 10, {
    capacidades: 'usuarios', servicios: ['agente']
  }).error, /no coincide/i);
});



test('el contrato nuevo recibe exactamente las imágenes compradas y suma solo ampliaciones posteriores', () => {
  const snapshot = {
    modelo_imagenes: 'contracted_packages',
    imagenes_incluidas: 0,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 20 }],
    paquetes_imagenes: [
      { payment_id: 101, cantidad: 5 },
      { payment_id: 102, cantidad: 20 }
    ]
  };
  assert.equal(getContractedImageLimit(snapshot), 45);
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'contracted_packages', imagenes_incluidas: 0,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 5 }], paquetes_imagenes: []
  }), 5);
});

test('la prueba gratuita conserva cinco imágenes antes de contratar y no permite ampliaciones', () => {
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'trial_5_only', imagenes_incluidas: 5,
    capacidades: [], paquetes_imagenes: []
  }), 5);
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'trial_5_only', imagenes_incluidas: 5,
    capacidades: [], paquetes_imagenes: [{ cantidad: 5 }]
  }), 0);
});

test('el modelo anterior conserva la cuota de cinco imágenes más su capacidad contratada', () => {
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'base_5_mas_paquetes', imagenes_incluidas: 5,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 20 }], paquetes_imagenes: []
  }), 25);
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'base_5_mas_paquetes', imagenes_incluidas: 5,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 10 }], paquetes_imagenes: [{ cantidad: 15 }]
  }), 30);
});

test('los contratos históricos mantienen la cuota de imágenes anterior', () => {
  assert.equal(getContractedImageLimit(null), null);
  assert.equal(getContractedImageLimit({ modelo_imagenes: 'legacy_mas_paquetes', paquetes_imagenes: [{ cantidad: 5 }] }), null);
  assert.equal(getContractedImageLimit({ capacidades: [] }), null);
  assert.equal(getContractedImageLimit({
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 20 }]
  }), null);
});

test('una cuota nueva de imágenes mal formada falla de forma cerrada', () => {
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'contracted_packages', imagenes_incluidas: 5,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 20 }], paquetes_imagenes: []
  }), 0);
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'contracted_packages', imagenes_incluidas: 0,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 10 }], paquetes_imagenes: []
  }), 0);
  assert.equal(getContractedImageLimit({
    modelo_imagenes: 'contracted_packages', imagenes_incluidas: 0,
    capacidades: [{ id: 'imagenes_catalogo', cantidad: 5 }], paquetes_imagenes: [{ cantidad: -5 }]
  }), 0);
});

test('un plan de pago con catálogo de imágenes exige seleccionar uno de los paquetes oficiales', async () => {
  const { calculateModularPlanCheckout } = await import('../src/services/planCommercialConfig.js');
  const plan = {
    id: 'pro', requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 2000, reserva: 1800 },
      capacidades: [{ id: 'imagenes_catalogo', nombre: 'Imágenes', descripcion: 'Cuota inicial', activo: true,
        niveles: [
          { id: 'imagenes_5', nombre: '5 imágenes', cantidad: 5, precio: 1000, activo: true },
          { id: 'imagenes_20', nombre: '20 imágenes', cantidad: 20, precio: 4000, activo: true },
          { id: 'imagenes_40', nombre: '40 imágenes', cantidad: 40, precio: 8000, activo: true },
          { id: 'imagenes_80', nombre: '80 imágenes', cantidad: 80, precio: 16000, activo: true },
          { id: 'imagenes_100', nombre: '100 imágenes', cantidad: 100, precio: 20000, activo: true }
        ] }],
      servicios: []
    }
  };
  const result = calculateModularPlanCheckout(plan, 'tienda', { capacidades: {}, servicios: [] }, 1);
  assert.match(result.error, /Selecciona el paquete de imágenes/i);
  const selected = calculateModularPlanCheckout(plan, 'tienda', {
    capacidades: { imagenes_catalogo: 'imagenes_5' }, servicios: []
  }, 1);
  assert.equal(selected.error, undefined);
  assert.equal(selected.capacidades[0].cantidad, 5);
});

test('suma la capacidad adicional de productos al límite base contratado', () => {
  assert.equal(getContractedProductLimit(10, [{ id: 'productos_publicados', cantidad: 5 }]), 15);
  assert.equal(getContractedProductLimit(10, []), 10);
  assert.equal(getContractedProductLimit(10, [{ id: 'imagenes_catalogo', cantidad: 20 }]), 20);
  assert.equal(getContractedProductLimit(10, [{ id: 'productos_publicados', cantidad: 0 }]), null);
});

test('el alias IPV sin feature_key se resuelve al permiso técnico POS', () => {
  const plan = {
    id: 'basico', requiere_pago: false,
    condiciones_comerciales: {
      servicios: [{ id: 'ipv', nombre: 'Punto de venta IPV', descripcion: 'Caja e inventario', precio: 250, activo: true, feature_key: null, modalidades: ['tienda'] }]
    }
  };
  const publicCatalog = getPublicPlanCommercialConditions(plan.condiciones_comerciales);
  assert.equal(publicCatalog.servicios[0].feature_key, 'pos');
  const checkout = calculateModularPlanCheckout(plan, 'tienda', { capacidades: {}, servicios: ['ipv'] }, 1);
  assert.equal(checkout.error, undefined);
  assert.equal(checkout.servicios[0].feature_key, 'pos');
});

test('el ticket aplica productos adicionales sin duplicarlos al validar la tienda', () => {
  const payment = {
    estado: 'pendiente', store_id: null, plan: 'basico', total: 3000, meses: 3,
    configuracion_snapshot: {
      plan_id: 'basico', max_productos_base: 10, max_productos: 15,
      modalidad: 'tienda', complemento_ids: [], duracion_meses: 3, total: 3000,
      capacidades: [{ id: 'productos_publicados', nivel_id: 'productos_5', cantidad: 5 }],
      servicios: []
    }
  };
  const result = validatePaymentSnapshotForStore(payment, 'basico', 'tienda', [], 10, {
    capacidades: { productos_publicados: 'productos_5' }, servicios: []
  });
  assert.equal(result.error, undefined);
  assert.equal(result.max_productos, 15);
});

test('mantiene operativos POS y Promoción antiguos aunque no tengan estado_operativo', () => {
  const services = [
    { id: 'pos', nombre: 'Punto de venta', descripcion: 'Caja e inventario', precio: 250, activo: true, feature_key: 'pos', modalidades: ['tienda'] },
    { id: 'promocion_ofc', nombre: 'Promoción OFC', descripcion: 'Tienda destacada', precio: 150, activo: true, feature_key: 'ofc_promotion', modalidades: ['tienda', 'reserva'] }
  ];
  const catalog = getPublicPlanCommercialConditions({ servicios: services });
  assert.deepEqual(catalog.servicios.map(item => item.id), ['pos', 'promocion_ofc']);
  assert.ok(catalog.servicios.every(item => item.estado_operativo === 'operativo'));

  const plan = {
    id: 'basico', requiere_pago: true,
    condiciones_comerciales: {
      precios_base: { tienda: 1000, reserva: 800 },
      servicios: services,
      capacidades: [{
        id: 'imagenes_catalogo', nombre: 'Imágenes', descripcion: 'Catálogo', activo: true,
        niveles: [5, 20, 40, 80, 100].map((cantidad, index) => ({ id: 'imagenes_' + cantidad, nombre: cantidad + ' imágenes', cantidad, precio: (index + 1) * 100, activo: true }))
      }]
    }
  };
  const checkout = calculateModularPlanCheckout(plan, 'tienda', {
    capacidades: { imagenes_catalogo: 'imagenes_5' }, servicios: ['pos', 'promocion_ofc']
  }, 1);
  assert.equal(checkout.error, undefined);
  assert.equal(checkout.total, 1500);
  assert.deepEqual(checkout.servicios.map(item => item.feature_key), ['pos', 'ofc_promotion']);
});


test('GPS de repartidores solo aparece en el catálogo cuando está operativo y activo', () => {
  const draft = {
    servicios: [{ id: 'courier_gps', nombre: 'GPS y gestión de repartidores', descripcion: 'Cola y seguimiento GPS', precio: 900, activo: true, feature_key: 'courier_gps', estado_operativo: 'no_implementado', modalidades: ['tienda'] }]
  };
  assert.equal(getPublicPlanCommercialConditions(draft).servicios.length, 0);
  assert.equal(getPublicPlanCommercialConditions({ servicios: [{ ...draft.servicios[0], feature_key: null, estado_operativo: undefined }] }).servicios.length, 0);
  const ready = { servicios: [{ ...draft.servicios[0], estado_operativo: 'operativo' }] };
  assert.equal(getPublicPlanCommercialConditions(ready).servicios[0].feature_key, 'courier_gps');
  assert.equal(validatePlanCommercialConditions(ready), null);
});
