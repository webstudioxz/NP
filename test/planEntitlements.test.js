import test from 'node:test';
import assert from 'node:assert/strict';
import { getStorePlanEntitlements } from '../src/services/planEntitlements.js';

function createSupabaseMock(store, plan) {
    return {
        from(table) {
            let selected = null;
            return {
                select(columns) { selected = columns; return this; },
                eq() { return this; },
                async maybeSingle() { return { data: table === 'stores' ? store : plan, error: null }; }
            };
        }
    };
}

const activeStore = {
    id: 'demo-store', owner_id: 'owner-1', plan: 'premium', activa: true,
    pausada: false, estado_pago: 'activo', fecha_vencimiento: '9999-12-31',
    configuracion: { tipo: 'tienda' }
};
const premiumPlan = {
    id: 'premium', precio: 2500, requiere_pago: true, activo: true,
    features: { whatsapp_agent: true, pos: true },
    condiciones_comerciales: { precios_base: { tienda: 2500, reserva: 0 } }
};

test('POS se habilita cuando el plan activo y pagado lo autoriza', async () => {
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, premiumPlan), 'demo-store');
    assert.equal(result.features.pos, true);
    assert.equal(result.features.whatsapp_agent, true);
});

test('POS permanece bloqueado si el plan no incluye la función', async () => {
    const plan = { ...premiumPlan, features: { whatsapp_agent: true, pos: false } };
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, plan), 'demo-store');
    assert.equal(result.features.pos, false);
});

test('POS permanece bloqueado si la clave no está configurada explícitamente', async () => {
    const legacyPlan = { ...premiumPlan, features: { whatsapp_agent: true } };
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, legacyPlan), 'demo-store');
    assert.equal(result.features.pos, false);
});

test('un false explícito de Administración Central sigue deshabilitando POS', async () => {
    const plan = { ...premiumPlan, features: { whatsapp_agent: true, pos: false } };
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, plan), 'demo-store');
    assert.equal(result.features.pos, false);
});

test('POS permanece bloqueado si la suscripción no está activa', async () => {
    const store = { ...activeStore, estado_pago: 'pendiente' };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, premiumPlan), 'demo-store');
    assert.equal(result.features.pos, false);
});

test('la modalidad de reservas usa su propio precio base', async () => {
    const store = { ...activeStore, configuracion: { tipo: 'reserva' } };
    const plan = { ...premiumPlan, condiciones_comerciales: { precios_base: { tienda: 2500, reserva: 0 } } };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, plan), 'demo-store');
    assert.equal(result.paid, false);
    assert.equal(result.features.pos, false);
});

test('un complemento contratado puede habilitar la función correspondiente', async () => {
    const store = {
        ...activeStore,
        configuracion: { tipo: 'reserva' },
        suscripcion_snapshot: {
            total_mensual: 0,
            modulos: [{ id: 'punto_de_venta', nombre: 'Punto de Venta', precio_mensual: 0 }]
        }
    };
    const plan = {
        ...premiumPlan,
        features: { pos: false, whatsapp_agent: false },
        condiciones_comerciales: { precios_base: { tienda: 2500, reserva: 0 } }
    };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, plan), 'demo-store');
    assert.equal(result.paid, true);
    assert.equal(result.features.pos, true);
    assert.equal(result.features.whatsapp_agent, false);
});

test('un identificador de tienda inválido no obtiene permisos', async () => {
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, premiumPlan), '../demo-store');
    assert.equal(result.exists, false);
    assert.equal(result.features.pos, false);
});

test('un complemento puede habilitar un permiso por su clave explícita, sin depender del nombre', async () => {
    const store = {
        ...activeStore,
        suscripcion_snapshot: {
            total_mensual: 0,
            modulos: [{ id: 'herramienta_extra', feature_key: 'pos', precio_mensual: 0 }]
        }
    };
    const plan = {
        ...premiumPlan,
        features: { pos: false, whatsapp_agent: false },
        condiciones_comerciales: { precios_base: { tienda: 2500, reserva: 0 } }
    };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, plan), 'demo-store');
    assert.equal(result.features.pos, true);
    assert.equal(result.features.whatsapp_agent, false);
});

test('una función incluida explícitamente en un plan gratuito permanece disponible', async () => {
    const store = { ...activeStore, plan: 'prueba' };
    const freePlan = {
        id: 'prueba',
        precio: 0,
        requiere_pago: false,
        activo: true,
        features: { pos: true, whatsapp_agent: false },
        condiciones_comerciales: {}
    };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, freePlan), 'demo-store');
    assert.equal(result.active, true);
    assert.equal(result.paid, false);
    assert.equal(result.features.pos, true);
    assert.equal(result.features.whatsapp_agent, false);
});


test('una contratación modular no hereda los interruptores históricos del plan', async () => {
    const store = {
        ...activeStore,
        suscripcion_snapshot: { sistema_comercial: 'modular', total_mensual: 2500, modulos: [], capacidades: [], servicios: [] }
    };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, premiumPlan), 'demo-store');
    assert.equal(result.features.pos, false);
    assert.equal(result.features.whatsapp_agent, false);
});

test('una contratación modular habilita solo los servicios seleccionados', async () => {
    const store = {
        ...activeStore,
        suscripcion_snapshot: {
            sistema_comercial: 'modular', total_mensual: 2700,
            modulos: [{ id: 'asistente', feature_key: 'whatsapp_agent', precio_mensual: 200 }],
            capacidades: [], servicios: [{ id: 'asistente', feature_key: 'whatsapp_agent' }]
        }
    };
    const result = await getStorePlanEntitlements(createSupabaseMock(store, premiumPlan), 'demo-store');
    assert.equal(result.features.pos, false);
    assert.equal(result.features.whatsapp_agent, true);
});
