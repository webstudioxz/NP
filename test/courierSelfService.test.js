import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const routes = fs.readFileSync(new URL('../src/routes/courierRoutes.js', import.meta.url), 'utf8');

test('el panel del repartidor recibe los datos mínimos del pedido asignado y limita la consulta a su tienda', () => {
    const panel = routes.slice(routes.indexOf("router.get('/me'"), routes.indexOf("router.post('/queue/join'"));
    assert.match(panel, /loadCourierSession\(req\)/);
    assert.match(panel, /\.eq\('store_id', session\.store_id\)/);
    assert.match(panel, /\.eq\('courier_id', courier\.id\)/);
    assert.match(panel, /select\('id,order_id,status,assigned_at,picked_up_at,started_at'\)/);
    assert.match(panel, /from\('orders'\)[\s\S]*?select\('id,codigo_cliente,nombre,telefono,direccion,items,total,moneda'\)/);
    assert.match(panel, /\.eq\('id', delivery\.order_id\)[\s\S]*?\.eq\('tienda', session\.store_id\)/);
    assert.match(panel, /slice\(0, 50\)/);
    assert.match(panel, /name: typeof item\?\.nombre === 'string'/);
    assert.match(panel, /orderId: delivery\.order_id, order/);
});

test('entrar y salir de cola obtiene la identidad desde la cookie de sesión', () => {
    const join = routes.slice(routes.indexOf("router.post('/queue/join'"), routes.indexOf("router.post('/queue/leave'"));
    const leave = routes.slice(routes.indexOf("router.post('/queue/leave'"), routes.indexOf('async function getCourierDeliveryForSession'));
    for (const block of [join, leave]) {
        assert.match(block, /loadCourierSession\(req\)/);
        assert.match(block, /p_store_id: active\.session\.store_id/);
        assert.match(block, /p_courier_id: active\.courier\.id/);
        assert.doesNotMatch(block, /req\.body.*courier|req\.params.*courier/i);
    }
});

test('recogida e inicio verifican que la entrega pertenece al repartidor autenticado', () => {
    assert.match(routes, /\.eq\('store_id', active\.session\.store_id\)[\s\S]*?\.eq\('courier_id', active\.courier\.id\)/);
    const pickup = routes.slice(routes.indexOf("router.post('/deliveries/:deliveryId/pickup'"), routes.indexOf("router.post('/deliveries/:deliveryId/start'"));
    const start = routes.slice(routes.indexOf("router.post('/deliveries/:deliveryId/start'"), routes.indexOf("router.post('/logout'"));
    assert.match(pickup, /delivery\.status !== 'assigned'/);
    assert.match(pickup, /courier_confirm_pickup/);
    assert.match(pickup, /gpsStarted: false/);
    assert.match(start, /delivery\.status !== 'picked_up'/);
    assert.match(start, /courier_start_delivery/);
    assert.match(start, /gpsAllowed: true/);
});

test('todas las mutaciones del repartidor exigen mismo origen y sesión activa', () => {
    for (const route of [
        "router.post('/queue/join', requireSameOrigin",
        "router.post('/queue/leave', requireSameOrigin",
        "router.post('/deliveries/:deliveryId/pickup', requireSameOrigin",
        "router.post('/deliveries/:deliveryId/start', requireSameOrigin",
        "router.post('/deliveries/:deliveryId/complete', requireSameOrigin"
    ]) assert.ok(routes.includes(route), 'Falta protección de origen: ' + route);
});

const panelHtml = fs.readFileSync(new URL('../public/repartidor/index.html', import.meta.url), 'utf8');
const storefrontHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const serviceWorker = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const schema = fs.readFileSync(new URL('../docs/gps-courier-schema-draft.sql', import.meta.url), 'utf8');


test('finalizar entrega exige sesión propia, estado en tránsito y RPC confiable', () => {
    const complete = routes.slice(
        routes.indexOf("router.post('/deliveries/:deliveryId/complete'"),
        routes.indexOf("router.post('/deliveries/:deliveryId/location'")
    );
    assert.match(complete, /requireSameOrigin/);
    assert.match(complete, /loadCourierSession\(req\)/);
    assert.match(complete, /UUID_RE\.test/);
    assert.match(complete, /delivery\.status !== 'in_transit'/);
    assert.match(complete, /!delivery\.started_at/);
    assert.match(complete, /complete_courier_delivery_and_requeue/);
    assert.match(complete, /p_store_id: active\.session\.store_id/);
    assert.match(complete, /p_delivery_id: delivery\.id/);
    assert.doesNotMatch(complete, /req\.body.*courier|req\.params.*courier/i);
});

test('el endpoint GPS exige sesión, entrega propia en tránsito y valida coordenadas', () => {
    const location = routes.slice(routes.indexOf("router.post('/deliveries/:deliveryId/location'"), routes.indexOf("router.post('/logout'" ));
    assert.match(location, /requireSameOrigin/);
    assert.match(location, /loadCourierSession\(req\)/);
    assert.match(location, /delivery\.status !== 'in_transit'/);
    assert.match(location, /Number\.isFinite\(latitude\)/);
    assert.match(location, /Number\.isFinite\(longitude\)/);
    assert.match(location, /accuracy > 200/);
    assert.match(location, /record_courier_location/);
    assert.match(schema, /ALTER TABLE public\.courier_location_points ENABLE ROW LEVEL SECURITY/);
    assert.match(schema, /REVOKE ALL ON public\.courier_location_points FROM PUBLIC, anon, authenticated/);
});

test('el panel del repartidor usa mapa de calles y marcador de vehículo con ruta GPS animada', () => {
    assert.match(panelHtml, /id="courierMapCanvas"/);
    assert.match(panelHtml, /function renderCourierMap\(position\)/);
    assert.match(panelHtml, /NPCourierMap\.update/);
    assert.match(panelHtml, /localGpsRoute\.push/);
    assert.doesNotMatch(panelHtml, /courierMapFrame|export\/embed\.html/);
    assert.match(panelHtml, /renderCourierMap\(position\)/);
    const mapModule = fs.readFileSync(new URL('../public/js/courier-map.js', import.meta.url), 'utf8');
    assert.match(mapModule, /tile\.openstreetmap\.org/);
    assert.match(mapModule, /npCourierVehicleFloat/);
    assert.match(mapModule, /npCourierRouteFlow/);
    assert.match(mapModule, /Mensajero en movimiento/);
});

test('el mapa compartido se carga en la tienda y el panel de reparto y queda precargado en el Service Worker', () => {
    assert.match(storefrontHtml, /courier-map\.js\?v=20270101-courier-map-1/);
    assert.match(panelHtml, /courier-map\.js\?v=20270101-courier-map-1/);
    assert.match(serviceWorker, /\/js\/courier-map\.js\?v=20270101-courier-map-1/);
    assert.match(serviceWorker, /store\/app\.js\?v=20270101-courier-tracking-1/);
});

test('el repartidor solo activa geolocalización durante una entrega en tránsito', () => {
    assert.match(panelHtml, /navigator\.geolocation\.watchPosition/);
    assert.match(panelHtml, /if\(d\?\.status==='in_transit'\) startGpsTracking\(d\.id\)/);
    assert.match(panelHtml, /else stopGpsTracking\(\)/);
    assert.match(panelHtml, /\/location/);
    assert.match(panelHtml, /enableHighAccuracy:true/);
});

test('el borrado masivo de pedidos no elimina el historial de entregas ni sus puntos GPS', () => {
    const deliveries = schema.slice(schema.indexOf('CREATE TABLE public.courier_deliveries'), schema.indexOf('CREATE INDEX idx_courier_deliveries_store_created'));
    const trigger = schema.slice(schema.indexOf('CREATE OR REPLACE FUNCTION public.validate_courier_delivery_store'), schema.indexOf('CREATE TRIGGER trg_validate_courier_delivery_store'));
    assert.match(deliveries, /order_id integer REFERENCES public\.orders\(id\) ON DELETE SET NULL \(order_id\)/);
    assert.match(trigger, /IF NEW\.order_id IS NULL THEN\s+RETURN NEW;/);
    assert.match(schema, /REFERENCES public\.courier_deliveries \(store_id, id\)\s+ON DELETE CASCADE/);
});


test('RLS define y restringe explícitamente la función de propiedad de tienda', () => {
    assert.match(schema, /CREATE OR REPLACE FUNCTION private\.user_owns_store\(p_store_id varchar\)[\s\S]*?s\.owner_id = \(SELECT auth\.uid\(\)\)/);
    assert.match(schema, /SECURITY DEFINER[\s\S]*?SET search_path = ''[\s\S]*?private\.user_owns_store/);
    assert.match(schema, /REVOKE ALL ON FUNCTION private\.user_owns_store\(varchar\) FROM PUBLIC, anon/);
    assert.match(schema, /GRANT EXECUTE ON FUNCTION private\.user_owns_store\(varchar\) TO authenticated/);
});

test('eliminar una tienda borra su historial GPS, pero reiniciar pedidos lo conserva', () => {
    assert.equal((schema.match(/REFERENCES public\.stores\(id\) ON DELETE CASCADE/g)||[]).length,3);
    const gps = schema.slice(schema.indexOf('CREATE TABLE public.courier_location_points'));
    assert.match(gps, /FOREIGN KEY \(store_id, delivery_id\)[\s\S]*?ON DELETE CASCADE/);
    assert.match(gps, /FOREIGN KEY \(store_id, courier_id\)[\s\S]*?ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED/);
    assert.match(schema, /ON DELETE SET NULL \(order_id\)/);
});

test('finalizar entrega actualiza el pedido a entregado en la misma transacción', () => {
    const completion = schema.slice(
        schema.indexOf('CREATE OR REPLACE FUNCTION public.complete_courier_delivery_and_requeue'),
        schema.indexOf('-- Pickup is a separate confirmation.')
    );
    assert.match(completion, /IF v_delivery\.order_id IS NOT NULL THEN/);
    assert.match(completion, /UPDATE public\.orders[\s\S]*SET estado = 'entregado'[\s\S]*tienda = p_store_id/);
    assert.match(completion, /estado IN \('listo_para_recoger', 'enviado'\)/);
    assert.match(completion, /v_order_status IS DISTINCT FROM 'entregado'/);
    assert.ok(completion.indexOf('UPDATE public.orders') < completion.indexOf("SET status = 'delivered'"));
    assert.match(completion, /RAISE EXCEPTION 'ORDER_NOT_READY_TO_COMPLETE'/);
    assert.match(schema, /GRANT EXECUTE ON FUNCTION public\.complete_courier_delivery_and_requeue\(varchar, uuid\) TO service_role/);
});
