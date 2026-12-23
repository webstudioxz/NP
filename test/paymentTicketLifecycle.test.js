import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');

const paymentsRouteStart = server.indexOf("app.get('/api/admin/pagos'");
const paymentsRouteEnd = server.indexOf("\n});", paymentsRouteStart);
const paymentsRoute = server.slice(paymentsRouteStart, paymentsRouteEnd);
const deleteFunctionStart = server.indexOf('async function borrarTodoDeTienda(slug)');
const deleteFunctionEnd = server.indexOf('\n}\n', deleteFunctionStart);
const deleteFunction = server.slice(deleteFunctionStart, deleteFunctionEnd);
const loadPaymentsStart = adminUi.indexOf('async function loadPagos(codigo = \'\')');
const loadPaymentsEnd = adminUi.indexOf('\nasync function buscarPagoPorCodigo()', loadPaymentsStart);
const loadPayments = adminUi.slice(loadPaymentsStart, loadPaymentsEnd);

test('la bandeja de pagos solo lista tickets pendientes y la búsqueda exacta conserva consulta histórica', () => {
    assert.match(paymentsRoute, /if \(codigo\)[\s\S]*?\.eq\('codigo', codigo\)\.limit\(1\)/);
    assert.match(paymentsRoute, /else[\s\S]*?\.eq\('estado', 'pendiente'\)[\s\S]*?\.order\('created_at'/);
});

test('el borrado de una tienda invalida sus tickets pendientes antes de eliminar el registro', () => {
    assert.match(deleteFunction, /\.from\('pagos_planes'\)[\s\S]*?\.update\(\{ estado: 'cancelado' \}\)[\s\S]*?\.eq\('store_id', slug\)[\s\S]*?\.eq\('estado', 'pendiente'\)/);
    assert.ok(deleteFunction.indexOf(".update({ estado: 'cancelado' })") < deleteFunction.indexOf(".from('stores').delete()"));
    assert.match(deleteFunction, /if \(cancelPaymentsError\)[\s\S]*?throw failure/);
});

test('la cancelación no afecta tickets iniciales que todavía no tienen tienda vinculada', () => {
    assert.match(deleteFunction, /Un ticket inicial todavía sin store_id no se toca/);
    assert.match(deleteFunction, /\.eq\('store_id', slug\)/);
});

test('la búsqueda visual distingue cancelados y no los presenta como aprobados', () => {
    assert.match(loadPayments, /paymentCancelled = paymentState === 'cancelado'/);
    assert.match(loadPayments, /Ticket cancelado: la tienda fue eliminada/);
    assert.match(loadPayments, /paymentApproved \? '[\s\S]*?Aprobado/);
    assert.match(loadPayments, /paymentStateLabel/);
    assert.match(loadPayments, /paymentPending &&/);
});

const expiryMigration = readFileSync(new URL('../supabase/migrations/20261223230000_expire_unpaid_payment_tickets.sql', import.meta.url), 'utf8');

test('los tickets sin comprobante caducan a las 72 horas y conservan los que tienen evidencia de recepción', () => {
    assert.match(expiryMigration, /created_at <= pg_catalog\.now\(\) - interval '72 hours'/);
    assert.match(expiryMigration, /comprobante_storage_path IS NULL/);
    assert.match(expiryMigration, /COALESCE\(payment\.comprobante_estado, 'pendiente_envio'\) = 'pendiente_envio'/);
    assert.match(expiryMigration, /NOT EXISTS \([\s\S]*?payment_receipt_review_events/);
    assert.match(expiryMigration, /cron\.schedule\([\s\S]*?'0 \* \* \* \*'/);
});

test('la aprobación rechaza tickets vencidos incluso antes de la próxima ejecución horaria', () => {
    assert.match(expiryMigration, /CREATE TRIGGER trg_guard_payment_ticket_expiry/);
    assert.match(expiryMigration, /OLD\.estado = 'pendiente'[\s\S]*?NEW\.estado = 'aprobado'/);
    assert.match(expiryMigration, /MESSAGE = 'PAYMENT_TICKET_EXPIRED'/);
});

test('la generación reutiliza un ticket inicial y limita nuevas emisiones por cuenta', () => {
    const routeStart = server.indexOf("app.post('/api/pagos/generar'");
    const routeEnd = server.indexOf("\n});", routeStart);
    const route = server.slice(routeStart, routeEnd);
    assert.match(route, /expire_unpaid_payment_tickets/);
    assert.match(route, /\.is\('store_id', null\)/);
    assert.match(route, /reused: true/);
    assert.match(route, /p_action: 'payment-ticket:account'/);
    assert.match(route, /p_window_seconds: 86400/);
    assert.match(route, /p_max_requests: 3/);
});
