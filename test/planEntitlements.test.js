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
    pausada: false, estado_pago: 'activo', fecha_vencimiento: '9999-12-31'
};
const premiumPlan = {
    id: 'premium', precio: 2500, requiere_pago: true, activo: true,
    features: { whatsapp_agent: true, pos: true }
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

test('Premium hereda POS habilitado cuando la configuración antigua no contiene la clave pos', async () => {
    const legacyPlan = { ...premiumPlan, features: { whatsapp_agent: true } };
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, legacyPlan), 'demo-store');
    assert.equal(result.features.pos, true);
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

test('un identificador de tienda inválido no obtiene permisos', async () => {
    const result = await getStorePlanEntitlements(createSupabaseMock(activeStore, premiumPlan), '../demo-store');
    assert.equal(result.exists, false);
    assert.equal(result.features.pos, false);
});
