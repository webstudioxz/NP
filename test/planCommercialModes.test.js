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
  assert.match(server, /const maxProductos = 5/);
  assert.match(server, /let maxProd = selectedPlan \? 5 : 0/);
  assert.match(admin, /planMaxProd.*readonly/);
  assert.match(admin, /Productos según paquete/);
});
