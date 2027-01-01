import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const routes = fs.readFileSync(new URL('../src/routes/courierRoutes.js', import.meta.url), 'utf8');
const schema = fs.readFileSync(new URL('../docs/gps-courier-schema-draft.sql', import.meta.url), 'utf8');

test('el directorio de repartidores exige propietario y permiso GPS y filtra por tienda', () => {
    assert.match(routes, /router\.get\('\/stores\/:storeId\/couriers', requireSupabaseAuth/);
    assert.match(routes, /router\.post\('\/stores\/:storeId\/couriers', requireSupabaseAuth, requireSameOrigin/);
    assert.match(routes, /\.eq\('store_id', store\.id\)/);
    assert.match(routes, /entitlements\.features\?\.courier_gps !== true/);
    assert.match(routes, /\.is\('archived_at', null\)/);
});

test('crear y editar repartidores solo aceptan nombre y teléfono validados', () => {
    assert.match(routes, /displayName\.length < 2 \|\| displayName\.length > 120/);
    assert.match(routes, /phone\.length > 32/);
    assert.match(routes, /patch\.display_name = req\.body\.display_name\.trim\(\)/);
    assert.match(routes, /patch\.phone = phone \|\| null/);
    assert.doesNotMatch(routes, /patch\.status\s*=|patch\.is_active\s*=/);
});

test('suspender y archivar bloquea repartidores con entregas activas y revoca sesiones', () => {
    assert.match(routes, /courier_deliveries'[\s\S]*?\.in\('status', \['assigned', 'picked_up', 'in_transit'\]\)/);
    assert.match(routes, /No se puede suspender mientras tenga una entrega activa/);
    assert.match(routes, /No se puede eliminar mientras tenga una entrega activa/);
    assert.match(routes, /courier_sessions'[\s\S]*?\.update\(\{ revoked_at: now \}\)/);
    assert.match(routes, /courier_access_links'[\s\S]*?\.update\(\{ revoked_at: now \}\)/);
});

test('reactivar deja al repartidor fuera de la cola y exige generar un nuevo enlace', () => {
    assert.match(routes, /router\.post\('\/stores\/:storeId\/couriers\/:courierId\/reactivate'/);
    assert.match(routes, /update\(\{ is_active: true, status: 'offline'/);
    assert.match(routes, /router\.post\('\/stores\/:storeId\/couriers\/:courierId\/access-link'/);
});

test('eliminar conserva historial mediante archivo lógico', () => {
    assert.match(schema, /archived_at timestamptz/);
    assert.match(schema, /'courier_deleted'/);
    assert.match(routes, /Archive instead of hard-delete/);
    assert.match(routes, /archived_at: now/);
    assert.match(routes, /event_type: 'courier_deleted'/);
});


test('la vista operativa del propietario exige sesión, propiedad y complemento GPS', () => {
    assert.match(routes, /router\.get\('\/stores\/:storeId\/operations', requireSupabaseAuth/);
    assert.match(routes, /courier_queue'[\s\S]*?\.eq\('store_id', store\.id\)/);
    assert.match(routes, /courier_deliveries'[\s\S]*?\.eq\('store_id', store\.id\)/);
    assert.match(routes, /courier_location_points'[\s\S]*?\.eq\('store_id', store\.id\)/);
    const operations = routes.slice(routes.indexOf("router.get('/stores/:storeId/operations'"), routes.indexOf("router.post('/stores/:storeId/couriers'"));
    assert.match(operations, /courier_queue'[\s\S]*?\.eq\('store_id', store\.id\)\.eq\('status', 'waiting'\)/);
    assert.doesNotMatch(operations, /courier_queue'[\s\S]{0,180}\.in\('status', \['waiting', 'assigned'\]\)/);
    assert.match(routes, /entitlements\.features\?\.courier_gps !== true/);
});
