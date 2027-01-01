import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

test('el catálogo público solo ofrece las modalidades Gratis y Pago', () => {
  assert.match(server, /\.in\('id', \['prueba', 'basico'\]\)/);
  assert.match(index, /filter\(item => \['prueba', 'basico'\]\.includes\(item\.id\)\)/);
  assert.match(index, /title\.textContent = plan\.id === 'prueba' \? 'Gratis' : 'Pago'/);
});

test('CENTINELA solo presenta y permite editar las dos modalidades comerciales', () => {
  assert.match(admin, /filter\(plan => \['prueba', 'basico'\]\.includes\(plan\.id\)\)/);
  assert.match(admin, /Editar modalidad:/);
  assert.match(admin, /Solo se pueden guardar las modalidades Gratis y Pago/);
  assert.match(admin, /p\.id === 'prueba' \? 'Gratis' : 'Pago'/);
});

test('las nuevas contrataciones no aceptan planes Pro o Premium', () => {
  assert.match(server, /if \(plan !== 'basico' \|\| !mesesPermitidos\.includes\(meses\)/);
  assert.match(server, /!\['prueba', 'basico'\]\.includes\(selectedPlan\.id\)/);
  assert.match(server, /if \(!\['prueba', 'basico'\]\.includes\(id\)\)/);
});

test('Pago exige precio base configurado y paquete de imágenes antes de continuar', () => {
  assert.match(index, /continueButton\.disabled = !paqueteImagenesSeleccionado/);
  assert.match(index, /planContinueHint/);
  assert.match(index, /Administración debe configurar el precio base/);
  assert.match(index, /obtenerPaqueteImagenesSeleccionado\(plan\)/);
});

test('los precios base no configurados se muestran como pendientes y no como precio heredado', () => {
  assert.match(admin, /salesBase === null \? 'Sin configurar'/);
  assert.match(admin, /reservationBase === null \? 'Sin configurar'/);
});


test('la página principal muestra por separado los precios de Ventas y Reservas sin usar precios históricos', () => {
  assert.match(index, /\['tienda', 'reserva'\]\.forEach\(modality/);
  assert.match(index, /modalityLabel \+ ': ' \+ \(modalityPrice === null \? 'Sin configurar'/);
  assert.match(index, /return Number\.isFinite\(configured\) && configured >= 0 \? configured : null/);
  assert.doesNotMatch(index, /const legacy = Number\(plan\?\.precio\)/);
});

test('la contratación Pago se bloquea también en las funciones de navegación y en el servidor', () => {
  assert.match(index, /function continuarConfiguracionPlan\(\)[\s\S]*?obtenerPrecioBasePlanPublico\(selectedPlan\) === null/);
  assert.match(index, /const basePrice = obtenerPrecioBasePlanPublico\(planData, planModalidadSeleccionada\);[\s\S]*?basePrice === null/);
  assert.match(server, /if \(!usaConfiguracionModular\)[\s\S]*?configurador comercial vigente/);
  assert.match(server, /selectedPlan\?\.id === 'basico' && !usaConfiguracionModular/);
});

test('Gratis conserva cinco productos de prueba y Pago usa el paquete contratado', () => {
  assert.match(server, /max_productos: plan\.id === 'prueba' \? 5 : null/);
  assert.match(server, /Imágenes\/productos según el paquete contratado/);
  assert.match(server, /paquete contratado\$\/i\.test\(item\)/);
  assert.match(server, /new Map\(\(Array\.isArray\(plan\.caracteristicas\)/);
  assert.match(server, /const maxProductos = 5/);
  assert.match(server, /let maxProd = selectedPlan \? 5 : 0/);
  assert.match(admin, /planMaxProd.*readonly/);
  assert.match(admin, /Productos según paquete/);
});

test('el modal comercial mantiene las acciones visibles y desplaza solo el contenido en móviles', () => {
  assert.ok(admin.includes('#planModal .plan-editor-modal{display:flex;flex-direction:column'));
  assert.ok(admin.includes('#planModal .plan-editor-body{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto'));
  assert.ok(admin.includes('#planModal .plan-editor-footer{position:sticky;bottom:0;flex:0 0 auto'));
  assert.ok(admin.includes('grid-template-columns:minmax(0,.8fr) minmax(0,1fr) minmax(0,1.25fr)'));
  assert.ok(admin.includes('#planModal .plan-editor-footer .btn{min-width:0;min-height:44px'));
});


test('el editor comercial oculta la configuración manual JSON sin romper el estado interno', () => {
  assert.match(admin, /<input type="hidden" id="planFeaturesJson" value="\{\}">/);
  assert.doesNotMatch(admin, /for="planFeaturesJson"[^>]*>Configuración avanzada de permisos/);
  assert.match(admin, /features = JSON\.parse\(document\.getElementById\('planFeaturesJson'\)\.value \|\| '\{\}'\)/);
});


test('el modal comercial mantiene jerarquía profesional, cierre visible y controles adaptables', () => {
  assert.match(admin, /<style id="commercial-modal-professional-polish">/);
  assert.ok(admin.includes('#planModal .plan-editor-modal{height:min(900px,calc(100dvh - 40px))'));
  assert.ok(admin.includes('#planModal .plan-editor-header .btn-close{display:block'));
  assert.ok(admin.includes('#planModal .plan-editor-main{display:grid;gap:16px'));
  assert.ok(admin.includes('#planModal .plan-editor-level{display:grid;grid-template-columns:minmax(0,1.25fr)'));
  assert.ok(admin.includes('#planModal .plan-editor-footer .btn{min-width:112px;min-height:42px'));
  assert.ok(admin.includes('#planModal .plan-editor-footer .btn-primary{grid-column:1/-1;grid-row:1}'));
  assert.ok(admin.includes('env(safe-area-inset-bottom)'));
});

test('el catálogo comercial y el modal Pago tienen diseño responsive para tablet y móvil', () => {
  assert.ok(admin.includes('#view-planes .plan-card-mini{grid-template-columns:minmax(0,1fr) minmax(245px,.62fr)'));
  assert.ok(admin.includes('@media(max-width:991px)'));
  assert.ok(admin.includes('@media(max-width:767px)'));
  assert.ok(admin.includes('@media(max-width:380px)'));
  assert.ok(admin.includes('#planModal .plan-editor-body{display:flex;flex-direction:column'));
  assert.ok(admin.includes('#planModal .plan-editor-nav{position:sticky;top:0;display:flex'));
});
