import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const schema = fs.readFileSync(new URL('../docs/gps-courier-schema-draft.sql', import.meta.url), 'utf8');

test('deleting a store cascades through courier and GPS data', () => {
  const storeRefs = [...schema.matchAll(/REFERENCES public\.stores\(id\) ON DELETE (\w+)/g)];
  assert.equal(storeRefs.length, 3, 'expected store ownership FKs for couriers, deliveries and events');
  assert.ok(storeRefs.every((m) => m[1] === 'CASCADE'));
  assert.match(schema, /courier_deliveries_courier_store_fk[\s\S]{0,180}ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED/);
  assert.match(schema, /courier_location_delivery_fk[\s\S]{0,150}ON DELETE CASCADE/);
  assert.match(schema, /courier_location_courier_fk[\s\S]{0,180}ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED/);
});

test('resetting orders preserves delivery and GPS history', () => {
  assert.match(schema, /order_id integer REFERENCES public\.orders\(id\) ON DELETE SET NULL \(order_id\)/);
  assert.match(schema, /IF NEW\.order_id IS NULL THEN[\s\S]{0,100}RETURN NEW;/);
});
