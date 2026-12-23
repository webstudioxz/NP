import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261222200000_start_trial_on_store_release.sql', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

function functionBody(name) {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}`;
  const start = migration.indexOf(marker);
  assert.notEqual(start, -1, `No se encontró ${name}`);
  const bodyStart = migration.indexOf('AS $function$', start);
  const bodyEnd = migration.indexOf('$function$;', bodyStart + 13);
  assert.ok(bodyStart > start && bodyEnd > bodyStart, `Cuerpo SQL inválido para ${name}`);
  return migration.slice(bodyStart + 13, bodyEnd);
}

const releaseBody = functionBody('release_store_with_trial');
const approvalBody = functionBody('approve_plan_payment');

test('la tienda conserva marcas explícitas de inicio y fin de prueba', () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS trial_started_at timestamptz/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz/);
});

test('la liberación bloquea la fila y comienza 30 días solo en la primera liberación sin vencimiento', () => {
  assert.match(releaseBody, /WHERE id = p_store_id\s+FOR UPDATE/);
  assert.match(releaseBody, /v_started_at IS NULL AND v_expiry IS NULL AND v_store\.activa IS DISTINCT FROM true/);
  assert.match(releaseBody, /v_store\.estado_pago IS DISTINCT FROM 'activo'[\s\S]*?STORE_PAYMENT_PENDING/);
  assert.match(releaseBody, /v_ends_at := v_started_at \+ interval '30 days'/);
  assert.match(releaseBody, /v_expiry := \(CURRENT_DATE \+ 30\)::date/);
});

test('repetir la liberación no reinicia la fecha de inicio ni el vencimiento', () => {
  assert.match(releaseBody, /v_started_at := v_store\.trial_started_at/);
  assert.match(releaseBody, /v_ends_at := v_store\.trial_ends_at/);
  assert.match(releaseBody, /fecha_vencimiento = v_expiry/);
  assert.match(releaseBody, /trial_started_at = v_started_at/);
  assert.match(releaseBody, /trial_ends_at = v_ends_at/);
});

test('la liberación se ejecuta mediante RPC y Sentinela registra inicio y resultado', () => {
  const start = server.indexOf("app.post('/api/admin/liberar-tienda/:slug'");
  const end = server.indexOf("// ============ ADMIN: PAGOS", start);
  const route = server.slice(start, end);
  assert.match(route, /supabase\.rpc\('release_store_with_trial'/);
  assert.match(route, /store_release_requested/);
  assert.match(route, /store_trial_started/);
  assert.doesNotMatch(route, /\.from\(['"]stores['"]\)\.update/);
});

test('un pago nuevo solo inicia la prueba si corresponde a la primera activación', () => {
  assert.match(approvalBody, /v_initial_release := v_payment\.owner_id IS NOT NULL[\s\S]*?v_store\.fecha_vencimiento IS NULL[\s\S]*?v_store\.trial_started_at IS NULL/);
  assert.match(approvalBody, /v_trial_started_at := pg_catalog\.now\(\)/);
  assert.match(approvalBody, /v_trial_ends_at := v_trial_started_at \+ interval '30 days'/);
});

test('un pago nuevo de servicios conserva vencimiento y no reactiva una tienda pausada', () => {
  assert.match(approvalBody, /v_expiry := v_store\.fecha_vencimiento/);
  assert.match(approvalBody, /activa = CASE WHEN v_payment\.owner_id IS NULL OR v_initial_release THEN true ELSE v_store\.activa END/);
  assert.match(approvalBody, /fecha_vencimiento = v_expiry/);
  assert.match(approvalBody, /pausada_mensaje = CASE WHEN v_payment\.owner_id IS NULL OR v_initial_release THEN NULL ELSE pausada_mensaje END/);
});

test('los tickets históricos sin propietario conservan la duración anterior', () => {
  assert.match(approvalBody, /IF v_payment\.owner_id IS NULL THEN[\s\S]*?CURRENT_DATE \+ make_interval\(months => v_payment\.meses\)/);
});

test('las funciones transaccionales quedan restringidas a service_role', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.release_store_with_trial\(text\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.release_store_with_trial\(text\) TO service_role/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.approve_plan_payment\(integer, text\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_plan_payment\(integer, text\) TO service_role/);
});
