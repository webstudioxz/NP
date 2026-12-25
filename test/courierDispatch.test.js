import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const schema = fs.readFileSync(new URL('../docs/gps-courier-schema-draft.sql', import.meta.url), 'utf8');
const dispatch = schema.slice(schema.lastIndexOf('CREATE OR REPLACE FUNCTION public.mark_order_ready_and_assign_courier'));

test('marcar listo y asignar FIFO ocurre en una única función transaccional', () => {
    assert.match(dispatch, /FUNCTION public\.mark_order_ready_and_assign_courier/);
    assert.match(dispatch, /FOR UPDATE/);
    assert.match(dispatch, /UPDATE public\.orders[\s\S]*estado = 'listo_para_recoger'/);
    assert.match(dispatch, /public\.assign_next_courier\(p_store_id, p_order_id\)/);
});

test('el despacho respeta el bloqueo por tienda y no adelanta la cola', () => {
    assert.match(dispatch, /pg_advisory_xact_lock/);
    assert.match(schema, /ORDER BY q\.entered_at ASC, q\.id ASC/);
    assert.match(schema, /FOR UPDATE OF q, c SKIP LOCKED/);
});

test('el reintento devuelve la asignación activa y evita duplicados', () => {
    assert.match(dispatch, /Idempotency:[\s\S]*?d\.status IN \('assigned', 'picked_up', 'in_transit'\)/);
    assert.match(dispatch, /IF v_delivery_id IS NULL THEN[\s\S]*?assign_next_courier/);
    assert.match(schema, /uq_courier_deliveries_one_active_order/);
});

test('sin repartidor la orden permanece lista y la respuesta indica assigned=false', () => {
    assert.match(dispatch, /'listo_para_recoger'::text/);
    assert.match(dispatch, /v_delivery_id IS NOT NULL/);
    assert.match(dispatch, /RETURNS TABLE \([\s\S]*?assigned boolean/);
});

test('la función privilegiada solo puede ejecutarla service_role', () => {
    assert.match(dispatch, /SECURITY INVOKER[\s\S]*?SET search_path = ''/);
    assert.match(dispatch, /REVOKE ALL ON FUNCTION public\.mark_order_ready_and_assign_courier\(varchar, integer\)[\s\S]*?FROM PUBLIC, anon, authenticated/);
    assert.match(dispatch, /GRANT EXECUTE ON FUNCTION public\.mark_order_ready_and_assign_courier\(varchar, integer\)[\s\S]*?TO service_role/);
});
