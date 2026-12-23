import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261223171938_publish_plan_image_packages.sql', import.meta.url), 'utf8');

test('la API publica únicamente los cinco niveles de imágenes', () => {
  assert.match(server, /\/api\/superadmin\/planes\/:id\/paquetes-imagenes/);
  assert.match(server, /publish_plan_image_packages/);
  assert.match(server, /\[5, 20, 40, 80, 100\]/);
});

test('la función SQL modifica solo condiciones_comerciales.capacidades', () => {
  assert.match(migration, /SET condiciones_comerciales = v_conditions/);
  assert.match(migration, /jsonb_set\(v_conditions, '\{capacidades\}'/);
  assert.doesNotMatch(migration, /SET precio\s*=|SET features\s*=|SET borrador\s*=|SET max_productos\s*=/i);
});

test('la publicación exige que el plan ya esté publicado', () => {
  assert.match(migration, /estado_publicacion IS DISTINCT FROM 'publicado'/);
  assert.match(migration, /SET search_path TO ''/);
  assert.match(migration, /PLAN_NOT_PUBLISHED/);
});

test('la publicación valida cantidades y precios antes de persistir', () => {
  assert.match(migration, /ARRAY\[5, 20, 40, 80, 100\]/);
  assert.match(migration, /precio.*<= 0/s);
  assert.match(migration, /precio.*> 100000000/s);
  assert.match(migration, /v_image_capacity_count > 1/);
});
