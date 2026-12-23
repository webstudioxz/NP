import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

test('el editor aclara que las cinco imágenes gratuitas solo existen antes de contratar', () => {
  assert.match(admin, /Prueba gratuita: 5 imágenes solo antes de contratar/);
  assert.match(admin, /Las 5 de prueba no se suman/);
});

test('el editor presenta solo los cinco paquetes oficiales y sus precios iniciales', () => {
  for (const [quantity, price] of [[5, 1000], [20, 4000], [40, 8000], [80, 16000], [100, 20000]]) {
    assert.match(admin, new RegExp('cantidad: ' + quantity + ', precio: ' + price));
  }
  assert.match(admin, /Paquete de 5 imágenes adicionales/);
  assert.match(admin, /Paquete de 20 imágenes adicionales/);
  assert.match(admin, /Paquete de 40 imágenes adicionales/);
  assert.match(admin, /Paquete de 80 imágenes adicionales/);
  assert.match(admin, /Paquete de 100 imágenes adicionales/);
  assert.doesNotMatch(admin, /5, 10, 15/);
});

test('los precios se cobran una sola vez por todo el período contratado', () => {
  assert.match(admin, /Pago único por período \(CUP\)/);
  assert.match(admin, /no cada mes/);
  assert.match(admin, /1, 3, 6 o 12 meses/);
});

test('la publicación de paquetes tiene una acción independiente del plan completo', () => {
  assert.match(admin, /publicarPaquetesImagenes\(this\)/);
  assert.match(admin, /\/paquetes-imagenes/);
  assert.match(admin, /Publicar solo paquetes/);
  assert.match(admin, /Los precios base, servicios y contratos existentes no cambiaron/);
});

test('los paquetes publicados se validan contra las cantidades oficiales', () => {
  assert.match(admin, /\[5, 20, 40, 80, 100\]/);
  assert.match(admin, /item\.id === 'imagenes_catalogo'/);
  assert.match(admin, /item\.id === 'imagenes_catalogo' \|\| item\.niveles\.length >= 20/);
});

test('el catálogo base carga los cinco paquetes con sus importes oficiales', () => {
  assert.match(admin, /nombre: 'Paquetes adicionales de imágenes'/);
  assert.match(admin, /imagenes_20/);
  assert.match(admin, /imagenes_40/);
  assert.match(admin, /imagenes_80/);
  assert.match(admin, /imagenes_100/);
});
