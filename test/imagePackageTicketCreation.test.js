import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261223171900_create_store_image_package_payment_ticket.sql', import.meta.url),
  'utf8'
);

test('la creación del ticket usa una RPC transaccional con bloqueo de tienda', () => {
  assert.match(migration, /create_store_image_package_payment_ticket/i);
  assert.match(migration, /SECURITY DEFINER/i);
  assert.match(migration, /FOR UPDATE/i);
});

test('la RPC exige identidad del propietario y nivel válido', () => {
  assert.match(migration, /WHERE id = p_store_id AND owner_id = p_owner_id/i);
  assert.match(migration, /p_level_id !~ '\^\[a-z0-9_-/i);
  assert.match(migration, /IMAGE_PACKAGE_LEVEL_UNAVAILABLE/i);
});

test('el precio procede del catálogo publicado de imágenes', () => {
  assert.match(migration, /estado_publicacion IS DISTINCT FROM 'publicado'/i);
  assert.match(migration, /capability->>'id' = 'imagenes_catalogo'/i);
  assert.match(migration, /level->>'id' = p_level_id/i);
  assert.match(migration, /v_price := \(v_level->>'precio'\)::numeric/i);
  assert.doesNotMatch(migration, /p_total|p_price|p_quantity/i);
});

test('la duración procede del último período base aprobado', () => {
  assert.match(migration, /estado = 'aprobado'/i);
  assert.match(migration, /COALESCE\(configuracion_snapshot->>'tipo_operacion', ''\) IN \('', 'renovacion'\)/i);
  assert.match(migration, /v_period := v_contract\.meses/i);
  assert.match(migration, /NO_PAID_CONTRACT_PERIOD/i);
});

test('la RPC evita tickets duplicados y guarda un snapshot de precio inmutable', () => {
  assert.match(migration, /IMAGE_PACKAGE_PAYMENT_ALREADY_PENDING/i);
  assert.match(migration, /'tipo_operacion', 'paquete_imagenes'/i);
  assert.match(migration, /'duracion_meses', v_period/i);
  assert.match(migration, /'total', v_price/i);
});

test('solo service_role puede ejecutar la RPC', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.create_store_image_package_payment_ticket\(text, uuid, text, text\) FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_store_image_package_payment_ticket\(text, uuid, text, text\) TO service_role/i);
});

test('la RPC limita los paquetes a múltiplos de cinco entre 5 y 100 imágenes', () => {
  assert.match(migration, /v_quantity NOT IN \(5, 20, 40, 80, 100\)/i);
});
