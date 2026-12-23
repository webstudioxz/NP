import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('el retorno de Google restaura primero el checkout pendiente sin abrir registroModal encima del pago', () => {
    assert.match(
        html,
        /if \(vieneDeOAuth && pendingPlanCheckoutDraft\) \{[\s\S]*?searchParams\.delete\('registro'\)[\s\S]*?\} else if \(vieneDeOAuth\) \{\s*abrirRegistroModal\(\)/
    );
});

test('una cuenta que ya tiene tienda descarta el borrador de una segunda contratación', () => {
    assert.match(
        html,
        /if \(tieneTienda\) \{\s*if \(vieneDeOAuth\) \{[\s\S]*?sessionStorage\.removeItem\('fg_plan_checkout_draft'\)[\s\S]*?limiteModal/
    );
});

test('el borrador OAuth sigue restaurándose después de cargar el catálogo público', () => {
    assert.match(html, /await loadPublicPlans\(\);\s*await restaurarCheckoutPlanTrasGoogle\(\);/);
    assert.match(html, /async function restaurarCheckoutPlanTrasGoogle\(\)[\s\S]*?await elegirPlan\(draft\.plan\)[\s\S]*?await generarPago\(\)/);
});
