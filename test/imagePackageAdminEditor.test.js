import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

test('el editor aclara que las cinco imágenes gratuitas solo existen antes de contratar', () => {
  assert.match(admin, /Una imagen equivale a un producto/);
  assert.match(admin, /Las 5 de prueba no se suman/);
});

test('el editor presenta los cinco paquetes oficiales con precio mensual editable', () => {
  for (const [quantity, price] of [[5, 1000], [20, 5000], [40, 8000], [80, 16000], [100, 20000]]) {
    assert.match(admin, new RegExp('cantidad: ' + quantity + ', precio: ' + price));
  }
  assert.match(admin, /Paquete de 5 imágenes\/productos/);
  assert.match(admin, /Paquete de 20 imágenes\/productos/);
  assert.match(admin, /Paquete de 40 imágenes\/productos/);
  assert.match(admin, /Paquete de 80 imágenes\/productos/);
  assert.match(admin, /Paquete de 100 imágenes\/productos/);
  assert.doesNotMatch(admin, /5, 10, 15/);
});

test('los paquetes se cobran mensualmente y el precio es editable en Administración Central', () => {
  assert.match(admin, /Paquetes oficiales · precio mensual \(CUP\)/);
  assert.match(admin, /Precio mensual \(CUP\)/);
  assert.match(admin, /se multiplica por la duración contratada/);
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
  assert.match(admin, /nombre: 'Paquetes de imágenes\/productos'/);
  assert.match(admin, /imagenes_20/);
  assert.match(admin, /imagenes_40/);
  assert.match(admin, /imagenes_80/);
  assert.match(admin, /imagenes_100/);
});
