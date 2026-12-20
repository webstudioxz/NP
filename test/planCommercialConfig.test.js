import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePlanCommercialConditions,
  getPlanBasePrice,
  getPublicPlanCommercialConditions,
  calculatePlanCheckout,
  validatePaymentSnapshotForStore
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

test('usa el precio de la modalidad y conserva compatibilidad con el precio histórico', () => {
  const plan = { precio: 1000, condiciones_comerciales: { precios_base: { tienda: 1300, reserva: 800 } } };
  assert.equal(getPlanBasePrice(plan, 'tienda'), 1300);
  assert.equal(getPlanBasePrice(plan, 'reserva'), 800);
  assert.equal(getPlanBasePrice({ precio: 1000 }, 'reserva'), 1000);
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
    complementos: [{ id: 'a', nombre: 'A', descripcion: 'Activa', precio: 50, feature_key: null }]
  });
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
