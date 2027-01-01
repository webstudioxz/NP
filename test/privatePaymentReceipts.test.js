import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const api = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const ownerPanel = readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');
const adminPanel = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const storageMigration = readFileSync(new URL('../supabase/migrations/20261223143000_add_private_payment_receipts.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261223171904_allow_image_package_receipts.sql', import.meta.url), 'utf8');

test('los comprobantes usan un bucket privado con tamaño y formatos limitados', () => {
  assert.match(storageMigration, /'payment-receipts',[\s\S]*false,[\s\S]*8388608/);
  assert.match(storageMigration, /image\/jpeg.*image\/png.*image\/webp.*application\/pdf/);
  assert.match(api, /const PAYMENT_RECEIPT_BUCKET = 'payment-receipts'/);
  assert.match(api, /fileSize: 8 \* 1024 \* 1024/);
});

test('la API exige autenticación, valida contenido real y comprueba propiedad del ticket y tienda', () => {
  assert.match(api, /router\.post\('\/renovaciones\/:id\/comprobante', requireSupabaseAuth, checkRateLimit/);
  assert.match(api, /detectRenewalReceiptType\(file\)/);
  assert.match(api, /\.eq\('id', paymentId\)\.eq\('owner_id', req\.user\.id\)/);
  assert.match(api, /\.eq\('id', payment\.store_id\)\.eq\('owner_id', req\.user\.id\)/);
  assert.match(server, /ownerRenewalReceiptUpload = req\.method === 'POST'/);
  assert.match(server, /ownerRenewalReceiptUpload \|\| servicePurchaseOperations \|\| pushOperations/);
});

test('la recepción del comprobante actualiza estado e historial en una sola RPC', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.submit_plan_payment_receipt/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /COALESCE\(v_payment\.configuracion_snapshot->>'tipo_operacion', ''\) NOT IN \('renovacion', 'paquete_imagenes'\)/);
  assert.match(migration, /v_next_status := 'recibido'/);
  assert.match(migration, /v_next_status := 'reenviado'/);
  assert.match(migration, /INSERT INTO public\.payment_receipt_review_events/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.submit_plan_payment_receipt[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.submit_plan_payment_receipt[\s\S]*TO service_role/);
});

test('el propietario consulta sus renovaciones y obtiene enlaces privados temporales', () => {
  assert.match(api, /router\.get\('\/renovaciones', requireSupabaseAuth/);
  assert.match(api, /\.eq\('owner_id', req\.user\.id\)\.eq\('store_id', storeId\)/);
  assert.match(api, /const operationType = payment\.configuracion_snapshot\?\.tipo_operacion/);
  assert.match(api, /return !operationType \|\| \['renovacion', 'paquete_imagenes'\]\.includes\(operationType\)/);
  assert.match(api, /tipo_operacion: snapshot\.tipo_operacion \|\| 'alta_inicial'/);
  assert.match(api, /nivel_nombre: snapshot\.nivel_nombre/);
  assert.match(api, /cantidad: Number\.isSafeInteger\(snapshot\.cantidad\)/);
  assert.match(api, /comprobante_url: receiptUrl/);
  assert.match(api, /return \{[\s\S]*tipo_operacion: snapshot\.tipo_operacion[\s\S]*comprobante_url: receiptUrl[\s\S]*\};/);
  assert.match(ownerPanel, /id="renewalTicketsList"/);
  assert.match(ownerPanel, /Paquete adicional de imágenes/);
  assert.match(ownerPanel, /payment\.paquete_imagenes\?\.cantidad/);
  assert.match(ownerPanel, /Historial de pagos y comprobantes/);
  assert.match(ownerPanel, /enviarComprobanteRenovacion/);
  assert.match(ownerPanel, /accept="\.jpg,\.jpeg,\.png,\.webp,\.pdf/);
});

test('Administración Central puede abrir el comprobante desde el ticket', () => {
  assert.match(server, /createSignedUrl\(payment\.comprobante_storage_path, 300\)/);
  assert.match(adminPanel, /p\.comprobante_url/);
  assert.match(adminPanel, /target="_blank" rel="noopener noreferrer"/);
});


test('la ruta de comprobantes admite renovaciones y paquetes sin aceptar otros tipos de operación', () => {
  assert.match(api, /!\['renovacion', 'paquete_imagenes'\]\.includes\(operationType\)/);
  assert.match(api, /PAYMENT_NOT_RECEIPT_ELIGIBLE/);
  assert.match(migration, /'renovacion', 'paquete_imagenes'/);
  assert.doesNotMatch(migration, /tipo_operacion' IS DISTINCT FROM 'renovacion'/);
});
