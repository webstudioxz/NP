import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261223173422_fix_paid_image_package_entitlement_model.sql', import.meta.url), 'utf8');

test('la aprobación permite ampliaciones sobre contratos nuevos sin sumar imágenes de prueba', () => {
  assert.match(migration, /'contracted_packages'/);
  assert.match(migration, /imagenes_incluidas[^;]*IS DISTINCT FROM '0'/s);
  assert.match(migration, /CONTRACTED_IMAGE_PACKAGE_REQUIRED/);
});

test('la función conserva la protección de ejecución exclusiva del servidor', () => {
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /SET search_path TO ''/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.approve_store_image_package\(integer, text\) FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_store_image_package\(integer, text\) TO service_role/);
});

test('la migración actualiza solo la descripción de imágenes de planes publicados y de pago', () => {
  assert.match(migration, /plan\.requiere_pago IS TRUE/);
  assert.match(migration, /plan\.estado_publicacion = 'publicado'/);
  assert.match(migration, /jsonb_set\(\s*capacity,\s*'\{descripcion\}'/);
});
