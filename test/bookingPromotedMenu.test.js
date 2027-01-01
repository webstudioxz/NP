import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync('public/js/store/app.js', 'utf8');
const css = fs.readFileSync('public/css/store.css', 'utf8');
const route = fs.readFileSync('src/routes/apiRoutes.js', 'utf8');

test('el modal de reservas ofrece menú superior de servicios promocionados', () => {
  assert.match(app, /id="bookingPromotedMenuToggle"/);
  assert.match(app, /toggleBookingPromotedMenu\(force\)/);
  assert.match(app, /aria-controls="bookingPromotedWrap"/);
  assert.match(css, /booking-promoted-menu-toggle/);
});

test('el menú solo presenta tiendas de reservas con promoción activa confirmada por permisos', () => {
  assert.match(app, /stores\.filter\(store => \/RESERVAS\/i\.test/);
  assert.match(app, /button\.hidden = target\.hidden/);
  assert.match(route, /entitlements\[index\]\.features\?\.ofc_promotion === true/);
  assert.match(route, /const promotedStores = promotedIds\.map/);
});
