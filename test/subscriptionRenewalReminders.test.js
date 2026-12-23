import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildSubscriptionReminderNotification } from '../src/workers/subscriptionReminder.js';

const migration = readFileSync(new URL('../supabase/migrations/20261223100000_schedule_subscription_renewal_reminders.sql', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../src/workers/communicationWorker.js', import.meta.url), 'utf8');

function event(reminderType, expiryDate = '2027-01-08') {
  return {
    event_type: 'subscription.renewal.reminder',
    store_id: 'tienda-demo',
    payload: { reminder_type: reminderType, expiry_date: expiryDate }
  };
}

const store = { id: 'tienda-demo', fecha_vencimiento: '2027-01-08' };

test('genera los avisos de 7, 3 y 0 días con el destino del panel del propietario', () => {
  const cases = [
    ['7', '2027-01-01', 'Renovación próxima'],
    ['3', '2027-01-05', 'Tu plan está por vencer'],
    ['0', '2027-01-08', 'Tu plan vence hoy']
  ];
  for (const [type, today, title] of cases) {
    const notification = buildSubscriptionReminderNotification(event(type), store, new Date(today + 'T12:00:00.000Z'));
    assert.equal(notification?.title, title);
    assert.equal(notification?.tienda, 'tienda-demo');
    assert.match(notification?.url || '', /admin-cliente/);
  }
});

test('genera un único tipo de aviso posterior al vencimiento', () => {
  const notification = buildSubscriptionReminderNotification(
    event('expired'), store, new Date('2027-01-09T12:00:00.000Z')
  );
  assert.equal(notification?.title, 'Tu plan ha vencido');
  assert.match(notification?.body || '', /período de gracia/);
});

test('descarta avisos obsoletos cuando el cliente ya renovó o cambió la fecha', () => {
  const renewedStore = { ...store, fecha_vencimiento: '2027-04-08' };
  assert.equal(buildSubscriptionReminderNotification(event('7'), renewedStore, new Date('2027-01-01T12:00:00.000Z')), null);
});

test('no genera recordatorios para tiendas permanentes o datos de fecha inválidos', () => {
  assert.equal(buildSubscriptionReminderNotification(event('7'), { ...store, fecha_vencimiento: null }, new Date('2027-01-01T12:00:00.000Z')), null);
  assert.equal(buildSubscriptionReminderNotification(event('7', '2027-02-30'), store, new Date('2027-01-01T12:00:00.000Z')), null);
});

test('la migración registra cuatro avisos con clave idempotente y programa la revisión diaria', () => {
  assert.match(migration, /CREATE EXTENSION IF NOT EXISTS pg_cron/);
  assert.ok(migration.includes("'subscription.renewal.reminder'"));
  assert.match(migration, /'subscription:' \|\| s\.id \|\| ':' \|\| s\.fecha_vencimiento::text \|\| ':' \|\| reminder\.reminder_type/);
  assert.match(migration, /'7'::text, 7[\s\S]*?'3'::text, 3[\s\S]*?'0'::text, 0[\s\S]*?'expired'::text, -1/);
  assert.match(migration, /'0 14 \* \* \*'/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.enqueue_subscription_renewal_reminders\(\) FROM PUBLIC, anon, authenticated/);
});

test('el trabajador mantiene los eventos existentes y valida avisos de suscripción antes de enviarlos', () => {
  assert.match(worker, /event\.event_type === 'order\.created'/);
  assert.match(worker, /event\.event_type === 'agent\.message\.received'/);
  assert.match(worker, /buildSubscriptionReminderNotification\(event, store\)/);
  assert.match(worker, /isSubscriptionReminder \|\| notificationMode === 'admin'/);
});
