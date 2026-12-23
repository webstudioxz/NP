import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/20261223202000_seed_official_image_packages_for_paid_plans.sql', import.meta.url), 'utf8');

test('el catálogo oficial se inicializa solo en planes publicados, activos y de pago', () => {
  assert.match(migration, /activo IS TRUE/);
  assert.match(migration, /requiere_pago IS TRUE/);
  assert.match(migration, /estado_publicacion = 'publicado'/);
});

test('la inicialización reutiliza la publicación independiente sin reemplazar otras condiciones', () => {
  assert.match(migration, /public\.publish_plan_image_packages\(v_plan\.id, v_levels\)/);
  assert.match(migration, /Solo modifica la capacidad de imágenes/);
});

test('los cinco paquetes se inicializan con los precios oficiales', () => {
  for (const [quantity, price] of [[5, 1000], [20, 4000], [40, 8000], [80, 16000], [100, 20000]]) {
    assert.match(migration, new RegExp('"cantidad":' + quantity + ',"precio":' + price));
  }
});
