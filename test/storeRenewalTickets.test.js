import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migrations/20261223150000_create_store_renewal_payment_tickets.sql', import.meta.url), 'utf8');

test('la renovación exige autenticación, límite de solicitudes y propiedad de la tienda', () => {
  assert.match(routes, /router\.post\('\/renovar-plan', requireSupabaseAuth, checkRateLimit/);
  assert.match(routes, /\.eq\('id', storeId\)\.eq\('owner_id', req\.user\.id\)/);
  assert.match(server, /ownerRenewalRequest = req\.method === 'POST' && pathname === '\/api\/renovar-plan'/);
  assert.match(server, /ownerRenewalRequest[\s\S]*ownerRenewalReceiptUpload[\s\S]*pushOperations/);
});

test('el historial del propietario recupera el código PAY de alta inicial sin exponer tickets ajenos', () => {
  assert.match(routes, /router\.get\('\/renovaciones', requireSupabaseAuth/);
  assert.match(routes, /\.eq\('owner_id', req\.user\.id\)\.eq\('store_id', storeId\)/);
  assert.match(routes, /const operationType = payment\.configuracion_snapshot\?\.tipo_operacion/);
  assert.match(routes, /return !operationType \|\| \['renovacion', 'paquete_imagenes'\]\.includes\(operationType\)/);
  assert.match(routes, /tipo_operacion: snapshot\.tipo_operacion \|\| 'alta_inicial'/);
  assert.match(panel, /payment\.tipo_operacion === 'alta_inicial' \? 'Pago inicial de la tienda'/);
  assert.match(panel, /Conserva este código PAY y envíalo junto con el comprobante/);
  assert.match(panel, /const canUpload = \['renovacion', 'paquete_imagenes'\]\.includes\(payment\.tipo_operacion\)/);
});

test('el importe de renovación se calcula en servidor desde el precio vigente del plan', () => {
  assert.match(routes, /getPlanBasePrice\(plan, modality\)/);
  assert.match(routes, /const total = monthlyPrice \* months/);
  assert.match(routes, /tipo_operacion: 'renovacion'/);
  assert.match(routes, /create_store_renewal_payment_ticket/);
});

test('la RPC vincula ticket, propietario y tienda de forma atómica y evita duplicados', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.create_store_renewal_payment_ticket/);
  assert.match(migration, /WHERE id = p_store_id AND owner_id = p_owner_id\s+FOR UPDATE/);
  assert.match(migration, /RENEWAL_PAYMENT_ALREADY_PENDING/);
  assert.match(migration, /INSERT INTO public\.pagos_planes/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_store_renewal_payment_ticket[\s\S]*TO service_role/);
});

test('la aprobación identifica la renovación y no exige reutilizar el código de alta inicial', () => {
  assert.match(migration, /v_is_renewal := COALESCE\(v_snapshot->>'tipo_operacion', ''\) = 'renovacion'/);
  assert.match(migration, /IF v_payment\.owner_id IS NOT NULL AND NOT v_is_renewal/);
  assert.match(migration, /GREATEST\(v_store\.fecha_vencimiento, CURRENT_DATE\)/);
});

test('el panel del propietario permite generar un ticket y muestra datos bancarios centrales', () => {
  assert.match(panel, /onclick="renovarPlan\(\)"/);
  assert.match(panel, /ownerApiFetch\('\/api\/renovar-plan'/);
  assert.match(panel, /ownerApiFetch\('\/api\/payment-methods'/);
  assert.match(panel, /paymentMethods\.bank/);
  assert.match(panel, /adjuntar el comprobante desde el apartado de renovaciones/);
});
