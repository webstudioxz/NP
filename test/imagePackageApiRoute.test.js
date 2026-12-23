import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const ownerPanel = readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');

const routeMatch = routes.match(/router\.post\('\/paquetes-imagenes'[\s\S]*?\n\}\);/);

 test('la ruta de paquetes exige autenticación y límite de solicitudes', () => {
  assert.ok(routeMatch, 'Debe existir la ruta POST /api/paquetes-imagenes');
  assert.match(routeMatch[0], /requireSupabaseAuth, checkRateLimit/);
  assert.match(server, /ownerImagePackageRequest = req\.method === 'POST' && pathname === '\/api\/paquetes-imagenes'/);
  assert.match(server, /ownerRenewalRequest[\s\S]*ownerImagePackageRequest[\s\S]*ownerRenewalReceiptUpload/);
});

test('el código del ticket se genera en el servidor y la RPC recibe la identidad autenticada', () => {
  assert.match(routeMatch[0], /randomBytes\(8\)\.toString\('hex'\)\.toUpperCase\(\)/);
  assert.match(routeMatch[0], /p_owner_id: req\.user\.id/);
  assert.match(routeMatch[0], /create_store_image_package_payment_ticket/);
});

test('el cliente solo puede elegir tienda y nivel, nunca precio, cantidad o duración', () => {
  assert.doesNotMatch(routeMatch[0], /req\.body\?\.(?:precio|cantidad|meses|duracion_meses|total)/);
  assert.match(routeMatch[0], /p_store_id: storeId/);
  assert.match(routeMatch[0], /p_level_id: levelId/);
});

test('la API traduce estados comerciales y evita exponer errores internos', () => {
  assert.match(routeMatch[0], /IMAGE_PACKAGE_PAYMENT_ALREADY_PENDING/);
  assert.match(routeMatch[0], /NO_PAID_CONTRACT_PERIOD/);
  assert.match(routeMatch[0], /IMAGE_PACKAGE_UNAVAILABLE/);
  assert.match(routeMatch[0], /status\(503\)\.json/);
});


test('el panel del propietario ofrece paquetes publicados del plan actual y genera el ticket con tienda y nivel', () => {
  assert.match(ownerPanel, /id="buyImagePackageButton"[\s\S]*onclick="comprarPaqueteImagenes\(\)"/);
  assert.match(ownerPanel, /ownerApiFetch\('\/api\/planes'/);
  assert.match(ownerPanel, /String\(plan\.id\) === String\(myStore\.plan\)/);
  assert.match(ownerPanel, /capacity\.id === 'imagenes_catalogo' && capacity\.activo === true/);
  assert.match(ownerPanel, /level\.activo === true/);
  assert.match(ownerPanel, /ownerApiFetch\('\/api\/paquetes-imagenes'/);
  assert.match(ownerPanel, /JSON\.stringify\(\{ tienda_slug: myStore\.id, nivel_id: levelId \}\)/);
  assert.match(ownerPanel, /Importe único:/);
  assert.match(ownerPanel, /pago único por todo el período contratado/i);
  assert.match(ownerPanel, /await cargarRenovaciones\(\)/);
});

test('el botón de compra de paquetes no aparece en la sesión de Administración Central', () => {
  assert.match(ownerPanel, /imagePackageButton\.hidden = !currentUser \|\| window\.__centralAdminSession/);
});

test('el panel del propietario solo ofrece los cinco paquetes oficiales y deriva contratos mayores a Administración', () => {
  assert.match(ownerPanel, /\[5, 20, 40, 80, 100\]\.includes\(level\.cantidad\)/);
  assert.match(ownerPanel, /level\.id === 'imagenes_' \+ level\.cantidad/);
  assert.match(ownerPanel, /más de 100 imágenes/);
});
