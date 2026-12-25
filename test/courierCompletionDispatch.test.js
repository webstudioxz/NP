import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(new URL('../supabase/migrations/20261225173000_dispatch_next_order_after_courier_completion.sql', import.meta.url), 'utf8');
const routes = fs.readFileSync(new URL('../src/routes/courierRoutes.js', import.meta.url), 'utf8');
const completion = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION public.complete_courier_delivery_and_requeue'),
    migration.indexOf('-- Preserve the trusted-server-only execution boundary.')
);

test('completion, requeue and next dispatch share one transaction lock per store', () => {
    const lock = completion.indexOf('pg_advisory_xact_lock');
    const complete = completion.indexOf("SET status = 'delivered'");
    const requeue = completion.indexOf("VALUES (p_store_id, v_delivery.courier_id, 'waiting', v_now)");
    const dispatch = completion.indexOf('public.assign_next_courier(p_store_id, v_next_order_id)');
    assert.ok(lock >= 0 && lock < complete);
    assert.ok(complete < requeue && requeue < dispatch);
    assert.match(completion, /hashtextextended\('courier-dispatch:' \|\| p_store_id, 0\)/);
});

test('only the oldest ready order without an active delivery can be dispatched', () => {
    const selectOrder = completion.slice(completion.indexOf('  LOOP\n    SELECT o.id INTO v_next_order_id'));
    assert.match(selectOrder, /o\.tienda = p_store_id/);
    assert.match(selectOrder, /o\.estado = 'listo_para_recoger'/);
    assert.match(selectOrder, /NOT EXISTS[\s\S]*?active_delivery\.status IN \('assigned', 'picked_up', 'in_transit'\)/);
    assert.match(selectOrder, /ORDER BY o\.created_at ASC NULLS LAST, o\.id ASC/);
    assert.match(selectOrder, /FOR UPDATE OF o SKIP LOCKED[\s\S]*?LIMIT 1/);
    assert.match(selectOrder, /LOOP[\s\S]*?SELECT o\.id INTO v_next_order_id/);
    assert.match(selectOrder, /PERFORM 1[\s\S]*?public\.assign_next_courier\(p_store_id, v_next_order_id\)/);
    assert.match(selectOrder, /GET DIAGNOSTICS v_dispatch_count = ROW_COUNT/);
    assert.match(selectOrder, /EXIT WHEN v_dispatch_count = 0/);
});

test('if no courier is waiting, the ready order is not changed or duplicated', () => {
    const dispatch = completion.slice(completion.indexOf('-- Fill available waiting couriers'));
    assert.match(dispatch, /EXIT WHEN NOT FOUND/);
    assert.match(dispatch, /GET DIAGNOSTICS v_dispatch_count = ROW_COUNT/);
    assert.match(dispatch, /EXIT WHEN v_dispatch_count = 0/);
    assert.doesNotMatch(dispatch, /UPDATE public\.orders/);
});

test('the courier is requeued only when active and not suspended', () => {
    assert.match(completion, /IF v_courier\.is_active IS TRUE AND v_courier\.status <> 'suspended' THEN/);
    assert.match(completion, /SET status = 'waiting'[\s\S]*?INSERT INTO public\.courier_queue/);
    assert.match(completion, /SET status = CASE WHEN status = 'suspended' THEN 'suspended'/);
});

test('the completion RPC remains restricted to the trusted server', () => {
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.complete_courier_delivery_and_requeue\(varchar, uuid\)[\s\S]*?FROM PUBLIC, anon, authenticated/);
    assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.complete_courier_delivery_and_requeue\(varchar, uuid\)[\s\S]*?TO service_role/);
    const route = routes.slice(routes.indexOf("router.post('/deliveries/:deliveryId/complete'"), routes.indexOf("router.post('/deliveries/:deliveryId/location'"));
    assert.match(route, /loadCourierSession\(req\)/);
    assert.match(route, /getCourierDeliveryForSession\(active, req\.params\.deliveryId\)/);
    assert.match(route, /complete_courier_delivery_and_requeue/);
});
