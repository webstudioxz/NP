import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261222172136_harden_plan_payment_approval.sql', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('la aprobación de tickets nuevos exige tienda vinculada y código de pago coincidente', () => {
  assert.match(migration, /v_payment\.owner_id IS NOT NULL[\s\S]*?v_payment\.store_id IS NULL[\s\S]*?PAYMENT_STORE_NOT_LINKED/);
  assert.match(migration, /v_config->>'_codigo_pago' IS DISTINCT FROM v_payment\.codigo/);
  assert.match(migration, /PAYMENT_CODE_MISMATCH/);
});

test('la aprobación conserva compatibilidad para tickets históricos sin owner_id', () => {
  assert.match(migration, /Los tickets históricos \(owner_id NULL\) conservan el flujo manual anterior/);
  assert.match(adminUi, /p\.owner_id == null[\s\S]*?Aprobar histórico/);
});

test('la función fija search_path y restringe EXECUTE a service_role', () => {
  assert.match(migration, /SET search_path TO 'pg_catalog', 'public', 'pg_temp'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.approve_plan_payment\(integer, text\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_plan_payment\(integer, text\) TO service_role/);
});

test('la activación restaura módulos, complementos, capacidades y servicios del snapshot', () => {
  for (const key of ['_plan_modulos', '_plan_complemento_ids', '_plan_capacidades', '_plan_servicios']) {
    assert.ok(migration.includes(key), `Falta restaurar ${key}`);
  }
});

test('Admin Central no permite introducir manualmente una tienda para tickets nuevos', () => {
  assert.match(adminUi, /Tienda no vinculada/);
  assert.match(adminUi, /permitirVinculacionHistorica/);
  assert.doesNotMatch(adminUi, /prompt\('Ingresa el ID \(slug\) de la tienda que pertenece a este pago para activarla:/);
});

test('la API clasifica los rechazos de vinculación como conflicto y el propietario incorrecto como prohibido', () => {
  assert.match(server, /message\.includes\('PAYMENT_STORE_NOT_LINKED'\)/);
  assert.match(server, /message\.includes\('PAYMENT_CODE_MISMATCH'\)/);
  assert.match(server, /res\.status\(409\)/);
  assert.match(server, /message\.includes\('PAYMENT_OWNER_MISMATCH'\)[\s\S]*?res\.status\(403\)/);
});
