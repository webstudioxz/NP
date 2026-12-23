// Construye avisos de renovación solo si el vencimiento sigue vigente.
// La comparación evita enviar recordatorios antiguos después de una renovación.
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REMINDER_TYPES = new Set(['7', '3', '0', 'expired']);

function utcDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

export function buildSubscriptionReminderNotification(event, store, now = new Date()) {
  if (!event || event.event_type !== 'subscription.renewal.reminder' ||
      !store || typeof event.store_id !== 'string' || store.id !== event.store_id) return null;

  const payload = event.payload;
  const expiryDate = utcDate(payload?.expiry_date);
  const currentExpiry = utcDate(store.fecha_vencimiento);
  const today = utcDate(new Date(now).toISOString().slice(0, 10));
  const reminderType = String(payload?.reminder_type ?? '');

  if (!expiryDate || !currentExpiry || !today || !REMINDER_TYPES.has(reminderType)) return null;
  if (expiryDate.getTime() !== currentExpiry.getTime()) return null;

  const daysRemaining = Math.round((expiryDate.getTime() - today.getTime()) / DAY_MS);
  const expectedDays = reminderType === 'expired' ? -1 : Number(reminderType);
  if (daysRemaining !== expectedDays) return null;

  const messages = {
    '7': {
      title: 'Renovación próxima',
      body: 'Tu plan vence en 7 días. Realiza la transferencia a la cuenta indicada en tu panel para mantener tu tienda activa.'
    },
    '3': {
      title: 'Tu plan está por vencer',
      body: 'Quedan 3 días para el vencimiento de tu plan. Revisa los datos de transferencia en tu panel y prepara la renovación.'
    },
    '0': {
      title: 'Tu plan vence hoy',
      body: 'Hoy termina tu período contratado. Realiza la transferencia y espera la verificación del administrador para renovar.'
    },
    expired: {
      title: 'Tu plan ha vencido',
      body: 'Tu plan ya venció y tu tienda se encuentra en el período de gracia. Realiza la transferencia y espera la verificación del administrador.'
    }
  };

  return {
    ...messages[reminderType],
    url: '/admin-cliente?tienda=' + encodeURIComponent(event.store_id),
    tienda: event.store_id
  };
}
