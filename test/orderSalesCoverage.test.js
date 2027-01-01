import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const controller = readFileSync(new URL('../src/controllers/orderController.js', import.meta.url), 'utf8');
const publicRoutes = readFileSync(new URL('../src/routes/apiRoutes.js', import.meta.url), 'utf8');
const adminRoutes = readFileSync(new URL('../src/routes/adminRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const outboxMigration = readFileSync(
  new URL('../supabase/migrations/20261210100000_create_communication_outbox_for_orders.sql', import.meta.url),
  'utf8'
);
const worker = readFileSync(new URL('../src/workers/communicationWorker.js', import.meta.url), 'utf8');
const orderNumberMigration = readFileSync(
  new URL('../supabase/migrations/20261225051536_add_store_order_numbers_and_reset.sql', import.meta.url),
  'utf8'
);
const ownerOrderPanelSource = readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8');
const storefrontApp = readFileSync(new URL('../public/js/store/app.js', import.meta.url), 'utf8');
const courierMap = readFileSync(new URL('../public/js/courier-map.js', import.meta.url), 'utf8');

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, 'No se encontró el inicio del bloque esperado: ' + startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, 'No se encontró el final del bloque esperado: ' + endMarker);
  return source.slice(start, end);
}

const createOrder = extractBetween(controller, 'export const createOrder =', 'async function requireSalesMode');
const adminOrderStatus = extractBetween(controller, 'export const updateOrderStatus =', 'export const deleteOrder =');
const ownerOrders = extractBetween(server, "app.get('/api/mis-pedidos'", '// ============ RESERVAS ============');
const ownerOrderStatus = extractBetween(ownerOrders, "app.patch('/api/mis-pedidos/:id/estado'", "app.delete('/api/mis-pedidos/:id'");
const ownerOrderPanel = extractBetween(readFileSync(new URL('../public/admin-cliente.html', import.meta.url), 'utf8'), 'async function actualizarEstadoPedido', 'async function eliminarPedidoIndividual');

test('el endpoint de compra exige autenticación Supabase antes de aplicar el límite', () => {
  assert.match(publicRoutes, /router\.post\('\/pedidos',\s*requireSupabaseAuth,\s*checkRateLimit,\s*createOrder\)/);
});

test('la compra valida identificador de tienda y disponibilidad en servidor', () => {
  assert.match(createOrder, /Identificador de tienda inválido/);
  assert.match(createOrder, /isStorePubliclyAvailable\(store\)/);
  assert.match(createOrder, /Esta tienda gestiona reservas, no pedidos/);
});

test('la compra consulta los productos dentro de la tienda solicitada', () => {
  assert.match(createOrder, /\.from\('products'\)[\s\S]*?\.select\('id, tienda, nombre, precio, descuento, imagen, disponible'\)[\s\S]*?\.eq\('tienda', tienda\)\.in\('id', ids\)/);
  assert.match(createOrder, /Uno o más productos no pertenecen a esta tienda/);
});

test('el servidor limita cantidades y no utiliza el precio enviado por el navegador', () => {
  assert.match(createOrder, /qty < 1 \|\| qty > 3/);
  assert.match(createOrder, /totalQty > 3/);
  assert.match(createOrder, /const price = Number\(product\.precio\)/);
  assert.match(createOrder, /const discount = Number\(product\.descuento \|\| 0\)/);
  assert.match(createOrder, /const finalPrice = Math\.round\(price \* \(1 - discount \/ 100\)/);
});

test('la compra valida método de pago, moneda y límites de los datos personales', () => {
  assert.match(createOrder, /allowedMethods\.includes\(metodoPago\)/);
  assert.match(createOrder, /\['CUP', 'USD', 'EUR'\]\.includes\(req\.body\.moneda\)/);
  assert.match(createOrder, /nombre\.length > 60 \|\| telefono\.length > 20 \|\| direccion\.length > 200/);
});

test('la creación usa código único y comprueba que un reintento corresponda a la misma solicitud', () => {
  assert.match(createOrder, /insert\(orderDataToInsert\)\.select\(\)\.single\(\)/);
  assert.match(createOrder, /insertError\?\.code === '23505'/);
  assert.match(createOrder, /existingOrder\.tienda === tienda/);
  assert.match(createOrder, /JSON\.stringify\(existingOrder\.items\) === JSON\.stringify\(items\)/);
  assert.match(createOrder, /order_idempotency_conflict/);
});

test('cada tienda recibe numeración visible propia y el contador se asigna de forma concurrente segura', () => {
  assert.match(orderNumberMigration, /ALTER TABLE public\.order_counters ENABLE ROW LEVEL SECURITY/i);
  assert.match(orderNumberMigration, /PARTITION BY tienda/i);
  assert.match(orderNumberMigration, /PARTITION BY tienda/i);
  assert.match(orderNumberMigration, /FOR EACH ROW/i);
  assert.match(orderNumberMigration, /ON CONFLICT \(tienda\) DO UPDATE/i);
  assert.match(orderNumberMigration, /RETURNING counter INTO NEW\.store_order_number/i);
  assert.match(ownerOrderPanelSource, /o\.store_order_number/);
});

test('borrar todos los pedidos valida acceso y reinicia el contador en una operación transaccional', () => {
  const deleteAll = ownerOrders.slice(ownerOrders.indexOf("app.delete('/api/mis-pedidos',"));
  assert.match(deleteAll, /getAccessibleStore\(req, tiendaId\)/);
  assert.match(deleteAll, /supabase\.rpc\('delete_store_orders_and_reset_counter'/);
  assert.match(deleteAll, /p_store_id: tiendaId/);
  assert.match(orderNumberMigration, /DELETE FROM public\.orders WHERE tienda = p_store_id/i);
  assert.match(orderNumberMigration, /SET counter = 0/i);
  assert.match(orderNumberMigration, /GRANT EXECUTE ON FUNCTION public\.delete_store_orders_and_reset_counter\(text\) TO service_role/i);
});

test('la migración encola automáticamente un evento al insertar un pedido', () => {
  assert.match(outboxMigration, /CREATE TABLE IF NOT EXISTS public\.communication_outbox/i);
  assert.match(outboxMigration, /CREATE OR REPLACE FUNCTION public\.enqueue_order_created_event/i);
  assert.match(outboxMigration, /'order\.created'/);
  assert.match(outboxMigration, /'order:' \|\| new\.id::text \|\| ':created'/);
  assert.match(outboxMigration, /AFTER INSERT ON public\.orders/i);
  assert.match(outboxMigration, /ON CONFLICT \(idempotency_key\) DO NOTHING/i);
});

test('el trabajador reclama eventos de forma atómica y reconoce pedidos nuevos', () => {
  assert.match(worker, /claim_communication_outbox_event/);
  assert.match(worker, /event\.event_type === 'order\.created'/);
});

test('el propietario consulta pedidos solo después de verificar acceso a la tienda', () => {
  assert.match(ownerOrders, /app\.get\('\/api\/mis-pedidos',\s*requireOwnerOrAdmin/);
  assert.match(ownerOrders, /getAccessibleStore\(req, tiendaId\)/);
  assert.match(ownerOrders, /if \(!store\) return res\.status\(403\)/);
  assert.match(ownerOrders, /\.from\('orders'\)\.select\('\*'\)[\s\S]*?\.eq\('tienda', tiendaId\)/);
});

test('el propietario elimina un pedido individual tras verificar su tienda y limita el borrado por tienda', () => {
  const deleteOne = extractBetween(ownerOrders, "app.delete('/api/mis-pedidos/:id'", "app.delete('/api/mis-pedidos',");
  assert.match(deleteOne, /requireOwnerOrAdmin/);
  assert.match(deleteOne, /\.eq\('id', req\.params\.id\)\.maybeSingle\(\)/);
  assert.match(deleteOne, /getAccessibleStore\(req, order\.tienda\)/);
  assert.match(deleteOne, /\.delete\(\)\.eq\('id', order\.id\)\.eq\('tienda', order\.tienda\)/);
});

test('el propietario actualiza el estado mediante una ruta PATCH protegida por autenticación y propiedad de tienda', () => {
  assert.match(ownerOrderStatus, /requireOwnerOrAdmin/);
  assert.match(ownerOrderStatus, /getAccessibleStore\(req, tiendaId, 'id,owner_id,configuracion'\)/);
  assert.match(ownerOrderStatus, /\.eq\('id', Number\(orderIdText\)\)\.eq\('tienda', store\.id\)/);
  assert.match(ownerOrderPanel, /\/api\/mis-pedidos\/\$\{encodeURIComponent\(id\)\}\/estado/);
  assert.match(ownerOrderPanel, /method: 'PATCH'/);
  assert.match(ownerOrderPanel, /JSON\.stringify\(\{ estado, tienda: myStore\.id \}\)/);
});

test('el panel permite marcar listo para recoger y comunica el resultado de la asignación', () => {
  assert.match(ownerOrderPanelSource, /<option value="listo_para_recoger"/);
  assert.match(ownerOrderPanel, /'listo_para_recoger'/);
  assert.match(ownerOrderPanel, /dispatch\?\.asignado === true/);
  assert.match(ownerOrderPanel, /No hay repartidores disponibles/);
});

test('la actualización rechaza estados no permitidos, tiendas de reservas y errores de Supabase', () => {
  assert.match(ownerOrderStatus, /new Set\(\['pendiente', 'confirmado', 'listo_para_recoger', 'enviado', 'entregado'\]\)/);
  assert.match(ownerOrderStatus, /if \(!allowedStatuses\.has\(estado\)\)/);
  assert.match(ownerOrderStatus, /store\.configuracion\?\.tipo === 'reserva'/);
  assert.ok(ownerOrderStatus.includes('!/^[a-zA-Z0-9_-]{1,80}$/.test(tiendaId)'));
  assert.match(ownerOrderStatus, /if \(updateError\) throw updateError/);
  assert.match(ownerOrderStatus, /if \(!updatedOrder\) return res\.status\(404\)/);
});
test('una tienda con GPS activo no puede marcar manualmente una entrega como entregada', () => {
  assert.match(ownerOrderStatus, /if \(estado === 'entregado'\)[\s\S]*?getStorePlanEntitlements\([\s\S]*?entitlements\.features\?\.courier_gps === true[\s\S]*?return res\.status\(409\)[\s\S]*?COURIER_DELIVERY_COMPLETION_REQUIRED/);
  assert.ok(ownerOrderStatus.indexOf('COURIER_DELIVERY_COMPLETION_REQUIRED') < ownerOrderStatus.indexOf("supabase.from('orders')\n            .update({ estado"));
});

test('marcar un pedido listo exige GPS activo y usa el RPC transaccional sin actualizar directamente la orden', () => {
  assert.match(ownerOrderStatus, /estado === 'listo_para_recoger'/);
  assert.match(ownerOrderStatus, /getStorePlanEntitlements\([\s\S]*?req\.isAdminSession \? null : req\.user\?\.id/);
  assert.match(ownerOrderStatus, /entitlements\.active !== true \|\| entitlements\.features\?\.courier_gps !== true/);
  assert.match(ownerOrderStatus, /supabase\.rpc\([\s\S]*?'mark_order_ready_and_assign_courier'/);
  assert.match(ownerOrderStatus, /COURIER_DISPATCH_UNAVAILABLE/);
  assert.match(ownerOrderStatus, /result\.assigned === true/);
});

test('Admin Central valida el estado y comprueba el resultado real de Supabase al actualizar pedidos', () => {
  assert.match(adminRoutes, /router\.put\('\/pedidos\/:id', updateOrderStatus\)/);
  assert.match(adminOrderStatus, /new Set\(\['pendiente', 'confirmado', 'enviado', 'entregado'\]\)/);
  assert.match(adminOrderStatus, /if \(error\) throw error/);
  assert.match(adminOrderStatus, /if \(!data\) return res\.status\(404\)/);
  assert.match(adminOrderStatus, /\.eq\('id', Number\(orderIdText\)\)[\s\S]*?\.eq\('tienda', req\.body\.tienda\)/);
});

test('el seguimiento público exige código criptográfico y tienda, limita consultas y no expone datos personales', () => {
  const tracking = extractBetween(publicRoutes, "router.get('/seguimiento-pedido'", "router.post('/renovar-plan'");
  assert.match(publicRoutes, /async function limitOrderTracking\(req, res, next\)/);
  assert.match(publicRoutes, /p_action: 'order-tracking:' \+ kind/);
  assert.match(publicRoutes, /p_max_requests: kind === 'ip' \? 60 : 20/);
  assert.match(tracking, /\.eq\('tienda', tienda\)\.eq\('codigo_cliente', codigo\)/);
  assert.match(tracking, /select\('id,store_order_number,estado,created_at,updated_at'\)/);
  assert.doesNotMatch(tracking, /select\([^)]*(nombre|telefono|direccion|carnet)/i);
  assert.match(tracking, /Cache-Control', 'no-store/);
  assert.match(tracking, /from\('courier_deliveries'\)[\s\S]*?\.eq\('store_id', tienda\)[\s\S]*?\.eq\('order_id', data\.id\)[\s\S]*?\.eq\('status', 'in_transit'\)/);
  assert.match(tracking, /from\('courier_location_points'\)[\s\S]*?\.eq\('delivery_id', delivery\.id\)[\s\S]*?\.order\('recorded_at', \{ ascending: false \}\)/);
  assert.match(tracking, /\.limit\(120\)/);
  assert.match(tracking, /recorrido = .*\.reverse\(\)/);
  assert.match(tracking, /recorrido\n/);
  assert.match(tracking, /latitud: Number\(point\.latitude\)/);
  assert.match(tracking, /ubicacion/);
  assert.doesNotMatch(tracking, /courier_id|display_name|phone/);
});

test('el comprador conserva el código completo de 64 bits y puede consultar el estado desde Mis pedidos', () => {
  assert.match(storefrontApp, /code: trackingCode, store: this\.currentStore/);
  assert.match(storefrontApp, /Código de seguimiento: \$\{trackingCode/);
  assert.match(storefrontApp, /async consultarEstadoPedido\(button\)/);
  assert.match(storefrontApp, /\/api\/seguimiento-pedido\?/);
  assert.match(storefrontApp, /Estado: ' \+ label/);
});

test('el seguimiento del comprador muestra calles, recorrido y vehículo animado sin exceder la cuota pública', () => {
  assert.match(storefrontApp, /3 \* 60 \* 1000/);
  assert.match(storefrontApp, /Array\.isArray\(order\.recorrido\)/);
  assert.match(storefrontApp, /NPCourierMap\.update/);
  assert.match(storefrontApp, /np-courier-map-canvas/);
  assert.match(courierMap, /tile\.openstreetmap\.org/);
  assert.match(courierMap, /npCourierVehicleFloat/);
  assert.match(courierMap, /npCourierRouteFlow/);
  assert.match(courierMap, /state\.marker\.setLatLng\(\[/);
  assert.match(courierMap, /requestAnimationFrame\(animate\)/);
});

test.todo('la notificación push del pedido se verifica de extremo a extremo con un proveedor simulado');

