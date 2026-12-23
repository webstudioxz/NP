import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261223195246_monthly_image_package_checkout.sql', import.meta.url), 'utf8');

test('la migración publica nombres que expresan la equivalencia imagen/producto', () => {
  assert.match(migration, /imágenes\/productos/);
  assert.match(migration, /Cada imagen equivale a un producto/);
});

test('actualiza solo el precio inicial anterior de 20 imágenes a 5.000 CUP', () => {
  assert.match(migration, /level->>'cantidad' = '20' AND \(level->>'precio'\)::numeric = 4000/);
  assert.match(migration, /THEN '5000'::jsonb/);
  assert.match(migration, /ELSE level->'precio'/);
});

test('la migración solo toca el plan Pago publicado, activo y de pago', () => {
  assert.match(migration, /WHERE id = 'basico'/);
  assert.match(migration, /activo IS TRUE/);
  assert.match(migration, /requiere_pago IS TRUE/);
  assert.match(migration, /estado_publicacion = 'publicado'/);
  assert.match(migration, /public\.publish_plan_image_packages\(v_plan\.id, v_levels\)/);
});
