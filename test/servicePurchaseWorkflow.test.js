import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const route = fs.readFileSync('src/routes/servicePurchaseRoutes.js', 'utf8');
const server = fs.readFileSync('server.js', 'utf8');
const migration = fs.readFileSync('supabase/migrations/20270101171025_create_service_purchase_requests.sql', 'utf8');
const owner = fs.readFileSync('public/admin-cliente.html', 'utf8');
const admin = fs.readFileSync('public/admin.html', 'utf8');

test('SRV usa código independiente y vincula propietario, tienda y servicio', () => {
  assert.match(route, /'SRV-' \+ randomBytes\(8\)/);
  assert.match(route, /store_id: store\.id, owner_id: req\.user\.id, service_id: service\.id/);
  assert.match(migration, /code text NOT NULL UNIQUE CHECK \(code ~ '\^SRV-/);
  assert.doesNotMatch(route, /PAY-/);
});

test('precio y vigencia se calculan en servidor desde el catálogo comercial', () => {
  assert.match(route, /from\('plans'\)/);
  assert.match(route, /getStorePlanEntitlements/);
  assert.match(route, /const total = price \* remaining/);
  assert.match(route, /item\.activo === true/);
  assert.match(route, /item\.estado_operativo/);
});

test('el comprobante se almacena de forma privada y valida la firma del archivo', () => {
  assert.match(route, /const BUCKET = 'payment-receipts'/);
  assert.match(route, /detectReceipt\(req\.file\)/);
  assert.match(route, /storage\.from\(BUCKET\)\.upload/);
  assert.match(route, /eq\('owner_id', req\.user\.id\)/);
});

test('la política global permite solo las mutaciones SRV declaradas y conserva autenticación', () => {
  assert.match(server, /servicePurchaseOperations = req\.method === 'POST'/);
  assert.match(server, /pathname === '\/api\/servicios-adicionales\/solicitudes'/);
  assert.match(server, /servicios-adicionales.*comprobante/);
  assert.match(server, /ownerRenewalReceiptUpload \|\| servicePurchaseOperations \|\| pushOperations/);
  assert.match(route, /router\.post\('\/solicitudes', requireSupabaseAuth/);
  assert.match(route, /router\.post\('\/solicitudes\/:id\/comprobante', requireSupabaseAuth/);
});

test('solo Administración Central puede aprobar con comprobante mediante RPC', () => {
  assert.match(server, /app\.post\('\/api\/admin\/aprobar-servicio\/:id', requireOwnerOrAdmin/);
  assert.match(server, /if \(req\.isAdminSession !== true\)/);
  assert.match(server, /approve_service_purchase_request/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_service_purchase_request\(bigint, text\) TO service_role/);
});

test('la aprobación activa solo el servicio solicitado y lo limita al plan', () => {
  assert.match(migration, /'service_id', v_request\.service_id/);
  assert.match(migration, /'feature_key', v_request\.feature_key/);
  assert.match(migration, /'vence_at', v_store\.fecha_vencimiento/);
  assert.match(migration, /v_services \|\| jsonb_build_array\(v_service\)/);
  assert.match(migration, /SERVICE_PURCHASE_PLAN_CHANGED/);
});

test('el propietario puede enviar o reenviar comprobante y abrir WhatsApp', () => {
  assert.match(owner, /async function contratarServicioAdicional\(\)/);
  assert.match(owner, /async function enviarComprobanteServicio\(requestId\)/);
  assert.match(owner, /\['pending_payment', 'rejected'\]\.includes\(item\.status\)/);
  assert.match(owner, /Abrir WhatsApp y enviar código/);
});

test('Administración Central busca SRV y permite aprobar o rechazar', () => {
  assert.match(admin, /buscarSolicitudServicioPorCodigo/);
  assert.match(admin, /aprobarSolicitudServicio/);
  assert.match(admin, /rechazarSolicitudServicio/);
  assert.match(server, /service_purchase_rejected/);
});
