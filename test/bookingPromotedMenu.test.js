import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('public/js/store/app.js', 'utf8');
const ui = fs.readFileSync('public/js/store/ui.js', 'utf8');
const css = fs.readFileSync('public/css/store.css', 'utf8');
const route = fs.readFileSync('src/routes/apiRoutes.js', 'utf8');

test('el encabezado de reservas ofrece el menú de promociones junto a compartir y perfil', () => {
  assert.match(ui, /id="bookingPromotedMenuToggle"/);
  assert.match(ui, /class="fas fa-bars"/);
  assert.match(ui, /toggleBookingPromotedMenu\(\)/);
  assert.match(ui, /aria-controls="bookingPromotedWrap"/);
  assert.match(ui, /data-store-share/);
  assert.match(ui, /abrirMiPerfil\(\)/);
  assert.doesNotMatch(ui, /aria-label="Buscar diseños"/);
  assert.doesNotMatch(ui, /aria-label="Ver favoritos"/);
  assert.match(css, /booking-promoted-header-panel/);
});

test('el menú presenta promociones activas de tiendas de ventas y reservas', () => {
  assert.match(app, /const list = Array\.isArray\(stores\) \? stores : \[\]/);
  assert.doesNotMatch(app, /stores\.filter\(store => \/RESERVAS\/i\.test/);
  assert.match(ui, /button\.hidden = false/);
  assert.doesNotMatch(ui, /id="bookingPromotedMenuToggle"[^>]* hidden/);
  assert.match(app, /No hay servicios promocionados disponibles/);
  assert.match(route, /entitlements\[index\]\.features\?\.ofc_promotion === true/);
  assert.match(route, /const promotedStores = promotedIds\.map/);
});
