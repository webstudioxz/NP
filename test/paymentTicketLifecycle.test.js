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
