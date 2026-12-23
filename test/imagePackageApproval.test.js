import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261223171857_approve_store_image_packages.sql', import.meta.url),
  'utf8'
);
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

test('la aprobación de paquetes tiene una RPC transaccional independiente', () => {
  assert.match(migration, /approve_store_image_package/i);
  assert.match(migration, /p_payment_id integer,[\s\S]*p_store_id text/i);
  assert.match(migration, /SECURITY DEFINER/i);
  assert.match(migration, /FOR UPDATE/i);
});

test('la aprobación exige ticket pendiente, paquete de imágenes y comprobante validado', () => {
  assert.match(migration, /v_payment\.estado IS DISTINCT FROM 'pendiente'/i);
  assert.match(migration, /comprobante_estado IS DISTINCT FROM 'validado'/i);
  assert.match(migration, /tipo_operacion' IS DISTINCT FROM 'paquete_imagenes'/i);
});

test('la aprobación comprueba propietario, tienda y plan contratado', () => {
  assert.match(migration, /v_store\.owner_id IS DISTINCT FROM v_payment\.owner_id/i);
  assert.match(migration, /v_store\.plan IS DISTINCT FROM v_plan_id/i);
  assert.match(migration, /v_payment\.store_id IS DISTINCT FROM p_store_id/i);
});

test('la aprobación valida cantidad, período e importe del snapshot inmutable', () => {
  assert.match(migration, /v_quantity NOT IN \(5, 20, 40, 80, 100\)/i);
  assert.match(migration, /v_period NOT IN \(1, 3, 6, 12\)/i);
  assert.match(migration, /v_payment\.total IS NULL/i);
  assert.match(migration, /abs\(v_payment\.total - v_total\) > 0\.01/i);
  assert.match(migration, /trunc\(/i);
});

test('la aprobación acumula paquetes sin reemplazar los anteriores', () => {
  assert.match(migration, /v_packages := v_packages \|\| jsonb_build_array\(v_package\)/i);
  assert.match(migration, /'paquetes_imagenes'/i);
  assert.match(migration, /'legacy_mas_paquetes'/i);
});

test('la aprobación no renueva ni modifica el plan o los límites de productos', () => {
  const storeUpdate = migration.match(/UPDATE public\.stores[\s\S]*?WHERE id = p_store_id;/i)?.[0] || '';
  assert.match(storeUpdate, /suscripcion_snapshot = v_subscription_snapshot/i);
  assert.doesNotMatch(storeUpdate, /fecha_vencimiento|\bplan\s*=|max_productos/i);
});

test('la RPC solo puede ejecutarse desde service_role', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.approve_store_image_package\(integer, text\) FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_store_image_package\(integer, text\) TO service_role/i);
});

test('Admin Central tiene una ruta separada para aprobar paquetes y deriva la tienda desde el ticket', () => {
  const route = server.match(/app\.post\('\/api\/admin\/aprobar-paquete-imagenes\/:id'[\s\S]*?\n\}\);/);
  assert.ok(route, 'Debe existir la ruta administrativa independiente');
  assert.match(route[0], /tipo_operacion !== 'paquete_imagenes'/);
  assert.match(route[0], /comprobante_estado !== 'validado'/);
  assert.match(route[0], /approve_store_image_package/);
  assert.match(route[0], /p_store_id: payment\.store_id/);
  assert.doesNotMatch(route[0], /req\.body\?\.slug/);
});

test('Admin Central identifica paquetes, muestra su cantidad y usa la aprobación independiente', () => {
  assert.match(admin, /Paquete adicional de imágenes/);
  assert.match(admin, /aprobarPaqueteImagenes/);
  assert.match(admin, /aprobar-paquete-imagenes/);
  assert.match(admin, /packageQuantity/);
  assert.match(admin, /El plan y su vencimiento no cambiaron/);
});
