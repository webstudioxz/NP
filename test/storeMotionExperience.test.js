import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/js/store/app.js', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../public/js/store/ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/css/store.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('el contenido del modal anima sus bloques y revela información conforme se desplaza', () => {
  assert.match(ui, /animateModalContent\(container\)/);
  assert.match(ui, /new IntersectionObserver\(\(entries, observer\)/);
  assert.match(ui, /modal-reveal-item/);
  assert.match(css, /\.modal-reveal-item\.is-visible/);
  assert.match(css, /\.product-modal-body,\.modal-product-info\{scroll-behavior:smooth/);
});

test('el catálogo anima tarjetas y secciones al entrar en pantalla', () => {
  assert.match(ui, /scroll-section-entered/);
  assert.match(css, /\.scroll-section-reveal\.scroll-section-entered/);
});

test('menú y bolso tienen entrada y salida con transición de visibilidad segura', () => {
  assert.match(css, /\.panel-desplegable,\.cart-panel\{right:0!important;transform:translate3d\(105%,0,0\);visibility:hidden/);
  assert.match(css, /\.panel-desplegable\.mostrar,\.cart-panel\.mostrar,\.cart-panel\.active\{right:0!important;transform:translate3d\(0,0,0\);visibility:visible/);
});

test('Planes y otros overlays reproducen entrada y salida', () => {
  assert.match(html, /el\.classList\.add\('is-closing'\)/);
  assert.match(html, /el\.classList\.remove\('active', 'is-closing', 'overlay-entered'\)/);
  assert.match(css, /\.fullscreen-overlay\.is-closing\{opacity:0/);
});

test('Perfil y Mis pedidos reutilizan el modal animado', () => {
  assert.match(app, /StoreUI\.animateModalContent\?\.\(modalBody\)/);
  assert.match(app, /async abrirMiPerfil\(\)/);
  assert.match(app, /abrirMisPedidos\(\)/);
});

test('el checkout se cierra y limpia después de confirmar el pedido y mostrar el código', () => {
  assert.ok(app.includes('alert(`✅ ¡Compra exitosa!'));
  assert.ok(app.includes('this.cancelarCheckout();\n                this.toggleCart(false);'));
});

test('la animación respeta la preferencia de movimiento reducido', () => {
  assert.match(ui, /prefers-reduced-motion: reduce/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)/);
});

test('las transiciones de modales y paneles son perceptibles y el cierre permanece visible', () => {
  assert.match(css, /store-modal-enter \.68s/);
  assert.match(css, /\.modal-close\{display:grid!important/);
  assert.match(css, /\.booking-modal-title\{position:sticky/);
  assert.match(css, /booking-modal-title button:focus-visible/);
  assert.match(css, /booking-modal-content input:focus/);
  assert.match(app, /\}, 360\);\n        } else \{/);
  assert.match(html, /\}, 360\);\n        }\n        function closeAllOverlays\(\)/);
});
