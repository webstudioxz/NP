import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildOrderStatusNotification } from '../src/workers/orderStatusNotification.js';

const worker = readFileSync(new URL('../src/workers/communicationWorker.js', import.meta.url), 'utf8');

function makeEvent(status = 'confirmado') {
  return { event_type: 'order.status_changed', store_id: 'tienda-demo', order_id: 42, payload: { status } };
}

function makeOrder() {
  return { id: 42, tienda: 'tienda-demo', store_order_number: 27 };
}

test('construye avisos de confirmado, enviado y entregado usando el número visible de tienda', () => {
  for (const status of ['confirmado', 'enviado', 'entregado']) {
    const notification = buildOrderStatusNotification(makeEvent(status), makeOrder());
    assert.equal(notification.orderNumber, 27);
    assert.equal(notification.status, status);
    assert.match(notification.title, /#27/);
    assert.match(notification.url, /^\/?\?tienda=tienda-demo$/);
    assert.doesNotMatch(JSON.stringify(notification), /telefono|direcci[oó]n|codigo_cliente|tracking/i);
  }
});

test('usa el ID como respaldo cuando el pedido aún no tiene número visible', () => {
  const notification = buildOrderStatusNotification(makeEvent(), { ...makeOrder(), store_order_number: null });
  assert.equal(notification.orderNumber, 42);
  assert.match(notification.title, /#42/);
});

test('rechaza estados iniciales, referencias inválidas y pedidos de otra tienda', () => {
  assert.equal(buildOrderStatusNotification(makeEvent('pendiente'), makeOrder()), null);
  assert.equal(buildOrderStatusNotification(makeEvent('cancelado'), makeOrder()), null);
  assert.equal(buildOrderStatusNotification({ ...makeEvent(), store_id: '../otra' }, makeOrder()), null);
  assert.equal(buildOrderStatusNotification(makeEvent(), { ...makeOrder(), tienda: 'otra-tienda' }), null);
  assert.equal(buildOrderStatusNotification(makeEvent(), { ...makeOrder(), store_order_number: -1 }), null);
});

test('el trabajador reconoce cambios de estado y los deriva al canal exclusivo del comprador', () => {
  assert.match(worker, /event\.event_type === 'order\.status_changed'/);
  assert.match(worker, /deliverBuyerOrderStatus\(event, order\)/);
  assert.match(worker, /select\(orderFields\)/);
});

const pushUtils = readFileSync(new URL('../src/utils/pushNotifications.js', import.meta.url), 'utf8');

test('el emisor de compradores consulta solo suscripciones del pedido y la tienda exactos', () => {
  const senderStart = pushUtils.indexOf('export async function sendPushToOrderSubscribers');
  assert.notEqual(senderStart, -1);
  const sender = pushUtils.slice(senderStart);
  assert.match(sender, /from\('order_push_subscriptions'\)/);
  assert.match(sender, /\.eq\('order_id', orderId\)/);
  assert.match(sender, /\.eq\('store_id', storeId\)/);
  assert.doesNotMatch(sender, /from\('push_subscriptions'\)/);
});

test('el emisor elimina endpoints vencidos solo de la suscripción y pedido afectados', () => {
  const sender = pushUtils.slice(pushUtils.indexOf('export async function sendPushToOrderSubscribers'));
  assert.match(sender, /statusCode === 410 \|\| error\?\.statusCode === 404/);
  assert.match(sender, /\.delete\(\)\.eq\('id', sub\.id\)\.eq\('order_id', orderId\)\.eq\('store_id', storeId\)/);
});

test('el emisor valida la referencia y limita el tamaño del contenido enviado', () => {
  const sender = pushUtils.slice(pushUtils.indexOf('export async function sendPushToOrderSubscribers'));
  assert.match(sender, /Number\.isSafeInteger\(orderId\)/);
  assert.match(sender, /\.slice\(0, 100\)/);
  assert.match(sender, /\.slice\(0, 240\)/);
  assert.match(sender, /\.slice\(0, 500\)/);
});


const buyerDelivery = readFileSync(new URL('../src/workers/orderStatusDelivery.js', import.meta.url), 'utf8');

test('el procesamiento registra buyer_push con clave idempotente propia', () => {
  assert.match(buyerDelivery, /channel: 'buyer_push'/);
  assert.match(buyerDelivery, /outbox:\$\{event\.id\}:buyer_push/);
  assert.match(buyerDelivery, /from\('communication_deliveries'\)/);
});

test('el primer registro de entrega puede enviar sin esperar a que venza su propia reserva', () => {
  assert.match(buyerDelivery, /let deliveryCreated = false/);
  assert.match(buyerDelivery, /deliveryCreated = true/);
  assert.match(buyerDelivery, /if \(!deliveryCreated && delivery\.status === 'processing'\)/);
  assert.match(buyerDelivery, /if \(!deliveryCreated && \['pending', 'failed'\]\.includes\(delivery\.status\)\)/);
});

test('el procesamiento omite estados superados y no reenvía entregas ya registradas', () => {
  assert.match(buyerDelivery, /ORDER_STATUS_SUPERSEDED/);
  assert.match(buyerDelivery, /No repetir una llamada externa/);
  assert.match(buyerDelivery, /delivery\.status/);
  assert.match(buyerDelivery, /\['pending', 'failed'\]/);
  assert.match(buyerDelivery, /status: 'uncertain'/);
  assert.match(buyerDelivery, /status === 'processing'/);
});

const buyerRoutes = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const mainServer = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('la suscripción del comprador exige seguimiento válido y queda limitada por IP y código', () => {
  const routeStart = buyerRoutes.indexOf("router.post('/pedidos/:id/push-subscription'");
  assert.notEqual(routeStart, -1);
  const route = buyerRoutes.slice(routeStart, buyerRoutes.indexOf("router.post('/renovar-plan'", routeStart));
  assert.match(route, /limitOrderTracking/);
  assert.match(route, /\.eq\('id', orderId\)\.eq\('tienda', tienda\)\.eq\('codigo_cliente', codigo\)/);
  assert.match(route, /from\('order_push_subscriptions'\)\.upsert/);
  assert.match(route, /onConflict: 'order_id,endpoint'/);
  assert.doesNotMatch(route, /console\.(?:log|info|error)\([^\n]*(?:codigo|endpoint)/i);
});

test('el servidor permite solo la ruta POST específica para registrar avisos de compradores', () => {
  assert.match(mainServer, /\\\/api\\\/pedidos\\\/\[0-9\]\{1,12\}\\\/push-subscription\$/);
  assert.match(mainServer, /const customerOperations = req\.method === 'POST'/);
});

test('Mis pedidos ofrece activar avisos y registra la suscripción con el pedido y tienda correctos', () => {
  const storefront = readFileSync(new URL('../public/js/store/app.js', import.meta.url), 'utf8');
  assert.match(storefront, /Activar avisos/);
  assert.match(storefront, /async activarAvisosPedido\(button\)/);
  assert.match(storefront, /Notification\.requestPermission\(\)/);
  assert.match(storefront, /pushManager\.subscribe\(\{ userVisibleOnly: true, applicationServerKey \}\)/);
  assert.match(storefront, /\/api\/pedidos\/\$\{orderId\}\/push-subscription\?/);
  assert.match(storefront, /JSON\.stringify\(\{ subscription: subscription\.toJSON\(\) \}\)/);
});

test('el push del comprador identifica el pedido para no reemplazar avisos de otras compras', () => {
  const sender = readFileSync(new URL('../src/utils/pushNotifications.js', import.meta.url), 'utf8');
  const serviceWorker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sender, /orderId,\s*status: String\(payload\.status/);
  assert.match(serviceWorker, /tienda-fg-order-\$\{payload\.orderId\}/);
  assert.match(serviceWorker, /sameStore && 'focus' in client/);
  assert.match(serviceWorker, /new URL\(targetUrl, self\.location\.origin\)/);
});

test('el endpoint de suscripción limita destinos HTTPS a proveedores push conocidos', () => {
  const routeStart = buyerRoutes.indexOf("router.post('/pedidos/:id/push-subscription'");
  const route = buyerRoutes.slice(routeStart, buyerRoutes.indexOf("router.post('/renovar-plan'", routeStart));
  assert.match(route, /pushHost === 'fcm\.googleapis\.com'/);
  assert.match(route, /pushHost === 'web\.push\.apple\.com'/);
  assert.match(route, /pushHost\.endsWith\('\.push\.services\.mozilla\.com'\)/);
  assert.match(route, /pushHost\.endsWith\('\.notify\.windows\.com'\)/);
  assert.match(route, /!trustedPushHost/);
});
