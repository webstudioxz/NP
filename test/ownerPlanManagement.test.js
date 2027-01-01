import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const api = fs.readFileSync('src/routes/apiRoutes.js', 'utf8');
const owner = fs.readFileSync('public/admin-cliente.html', 'utf8');

test('el catálogo de planes del propietario exige JWT y comprueba propiedad de tienda', () => {
  const start = api.indexOf("router.get('/planes/propietario'");
  const end = api.indexOf("router.post('/solicitar-upgrade-plan'", start);
  assert.ok(start >= 0 && end > start, 'debe existir la ruta de catálogo autenticada');
  const route = api.slice(start, end);
  assert.match(route, /requireSupabaseAuth/);
  assert.match(route, /\.eq\('id', storeId\)/);
  assert.match(route, /\.eq\('owner_id', req\.user\.id\)/);
  assert.match(route, /\.eq\('activo', true\)/);
  assert.match(route, /\.eq\('estado_publicacion', 'publicado'\)/);
  assert.match(route, /\.eq\('requiere_pago', true\)/);
  assert.doesNotMatch(route, /\.in\('id', \['prueba', 'basico'\]\)/);
});

test('el panel envía JWT Supabase para catálogo y solicitud incluso con cookie central', () => {
  assert.match(owner, /async function ownerApiFetch\(url, options = \{\}, authOptions = \{\}\)/);
  assert.match(owner, /authOptions\.requireSupabaseAuth \|\| !window\.__centralAdminSession/);
  assert.match(owner, /\/api\/planes\/propietario\?tienda=' \+ encodeURIComponent\(myStore\.id\)/);
  assert.match(owner, /requireSupabaseAuth: true/);
});

test('la solicitud de cambio de plan vuelve a comprobar propiedad y plan publicado en servidor', () => {
  const start = api.indexOf("router.post('/solicitar-upgrade-plan'");
  const end = api.indexOf("router.get('/push/public-key'", start);
  assert.ok(start >= 0 && end > start);
  const route = api.slice(start, end);
  assert.match(route, /requireSupabaseAuth/);
  assert.match(route, /\.eq\('owner_id', req\.user\.id\)/);
  assert.match(route, /plan\.estado_publicacion !== 'publicado'/);
  assert.match(route, /plan\.requiere_pago !== true/);
});
