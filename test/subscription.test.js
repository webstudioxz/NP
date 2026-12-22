import test from 'node:test';
import assert from 'node:assert/strict';
import { addCalendarMonths, calculateSubscriptionExpiry, getSubscriptionDaysRemaining, isExpiredSubscription, isPermanentExpiry, isStorePubliclyAvailable, PERMANENT_EXPIRY } from '../src/utils/subscription.js';
test('adds calendar months and clamps month-end dates', () => { const d=addCalendarMonths(new Date('2026-01-31T12:00:00.000Z'),1); assert.equal(d.getUTCMonth(),1); assert.equal(d.getUTCDate(),28); assert.equal(d.getUTCHours(),12); });
test('extends from future expiry, not today', () => { const now=new Date('2026-01-10T12:00:00.000Z'); assert.equal(calculateSubscriptionExpiry('2026-02-15T12:00:00.000Z',1,now).toISOString(),'2026-03-15T12:00:00.000Z'); });
test('starts from today when previous expiry passed', () => { const now=new Date('2026-04-10T12:00:00.000Z'); assert.equal(calculateSubscriptionExpiry('2026-03-01T12:00:00.000Z',1,now).toISOString(),'2026-05-10T12:00:00.000Z'); });
test('date-only expiry on today is still extended from its date', () => { const now=new Date('2026-01-10T18:00:00.000Z'); assert.equal(calculateSubscriptionExpiry('2026-01-10',1,now).toISOString(),'2026-02-10T00:00:00.000Z'); });
test('future date-only expiry preserves its calendar day', () => { const now=new Date('2026-01-10T18:00:00.000Z'); assert.equal(calculateSubscriptionExpiry('2026-02-15',1,now).toISOString(),'2026-03-15T00:00:00.000Z'); });
test('preserves permanent subscriptions', () => { assert.equal(isPermanentExpiry(PERMANENT_EXPIRY),true); assert.equal(calculateSubscriptionExpiry(PERMANENT_EXPIRY,3).toISOString(),PERMANENT_EXPIRY); });
test('rejects invalid durations', () => { assert.throws(()=>addCalendarMonths(new Date(),0),RangeError); assert.throws(()=>addCalendarMonths(new Date(),1201),RangeError); });

test('date-only expiry remains valid through its calendar day', () => { const now = new Date('2026-12-11T18:00:00.000Z'); assert.equal(isExpiredSubscription('2026-12-11', now), false); assert.equal(isExpiredSubscription('2026-12-10', now), true); assert.equal(getSubscriptionDaysRemaining('2026-12-11', now), 0); assert.equal(getSubscriptionDaysRemaining('2026-12-12', now), 1); });
test('does not treat a missing or malformed expiry as expired', () => { assert.equal(isExpiredSubscription(null), false); assert.equal(isExpiredSubscription('not-a-date'), false); assert.equal(getSubscriptionDaysRemaining('not-a-date'), null); });

test('public availability requires active, unpaused and non-cancelled store with valid subscription', () => {
 const valid = { activa: true, pausada: false, estado_pago: 'activo', fecha_vencimiento: '9999-12-31T23:59:59.000Z' };
 assert.equal(isStorePubliclyAvailable(valid, new Date('2026-12-21T12:00:00.000Z')), true);
 assert.equal(isStorePubliclyAvailable({ ...valid, activa: false }), false);
 assert.equal(isStorePubliclyAvailable({ ...valid, pausada: true }), false);
 assert.equal(isStorePubliclyAvailable({ ...valid, estado_pago: 'cancelado' }), false);
 assert.equal(isStorePubliclyAvailable({ ...valid, fecha_vencimiento: '2026-12-20' }, new Date('2026-12-21T12:00:00.000Z')), false);
 assert.equal(isStorePubliclyAvailable(null), false);
});
