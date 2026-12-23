import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const ownerPanel = readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');
const adminPanel = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261223143000_add_private_payment_receipts.sql', import.meta.url), 'utf8');

test('los comprobantes usan un bucket privado con tamaño y formatos limitados', () => {
  assert.match(migration, /'payment-receipts',[\s\S]*false,[\s\S]*8388608/);
  assert.match(migration, /image\/jpeg.*image\/png.*image\/webp.*application\/pdf/);
  assert.match(api, /const PAYMENT_RECEIPT_BUCKET = 'payment-receipts'/);
  assert.match(api, /fileSize: 8 \* 1024 \* 1024/);
});

test('la API exige autenticación, valida contenido real y comprueba propiedad del ticket y tienda', () => {
  assert.match(api, /router\.post\('\/renovaciones\/:id\/comprobante', requireSupabaseAuth, checkRateLimit/);
  assert.match(api, /detectRenewalReceiptType\(file\)/);
  assert.match(api, /\.eq\('id', paymentId\)\.eq\('owner_id', req\.user\.id\)/);
  assert.match(api, /\.eq\('id', payment\.store_id\)\.eq\('owner_id', req\.user\.id\)/);
  assert.match(server, /ownerRenewalReceiptUpload = req\.method === 'POST'/);
  assert.match(server, /ownerRenewalReceiptUpload \|\| pushOperations/);
});

test('la recepción del comprobante actualiza estado e historial en una sola RPC', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.submit_plan_payment_receipt/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /v_payment\.configuracion_snapshot->>'tipo_operacion' IS DISTINCT FROM 'renovacion'/);
  assert.match(migration, /v_next_status := 'recibido'/);
  assert.match(migration, /v_next_status := 'reenviado'/);
  assert.match(migration, /INSERT INTO public\.payment_receipt_review_events/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.submit_plan_payment_receipt[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.submit_plan_payment_receipt[\s\S]*TO service_role/);
});

test('el propietario consulta sus renovaciones y obtiene enlaces privados temporales', () => {
  assert.match(api, /router\.get\('\/renovaciones', requireSupabaseAuth/);
  assert.match(api, /\.eq\('owner_id', req\.user\.id\)\.eq\('store_id', storeId\)/);
  assert.match(api, /createSignedUrl\(payment\.comprobante_storage_path, 300\)/);
  assert.match(ownerPanel, /id="renewalTicketsList"/);
  assert.match(ownerPanel, /enviarComprobanteRenovacion/);
  assert.match(ownerPanel, /accept="\.jpg,\.jpeg,\.png,\.webp,\.pdf/);
});

test('Administración Central puede abrir el comprobante desde el ticket', () => {
  assert.match(server, /createSignedUrl\(payment\.comprobante_storage_path, 300\)/);
  assert.match(adminPanel, /p\.comprobante_url/);
  assert.match(adminPanel, /target="_blank" rel="noopener noreferrer"/);
});
