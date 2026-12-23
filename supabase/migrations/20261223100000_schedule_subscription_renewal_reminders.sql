-- Recordatorios de renovación: se generan en la cola durable existente.
-- No confirma pagos ni modifica la activación o vencimiento de ninguna tienda.

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_event_type_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_event_type_check
  CHECK (event_type IN (
    'order.created',
    'agent.message.received',
    'subscription.renewal.reminder'
  ));

CREATE OR REPLACE FUNCTION public.enqueue_subscription_renewal_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_inserted integer := 0;
BEGIN
  INSERT INTO public.communication_outbox (
    store_id,
    order_id,
    event_type,
    channel,
    status,
    idempotency_key,
    payload
  )
  SELECT
    s.id,
    NULL,
    'subscription.renewal.reminder',
    'orchestrator',
    'pending',
    'subscription:' || s.id || ':' || s.fecha_vencimiento::text || ':' || reminder.reminder_type,
    pg_catalog.jsonb_build_object(
      'store_id', s.id,
      'expiry_date', s.fecha_vencimiento::text,
      'reminder_type', reminder.reminder_type,
      'days_remaining', reminder.days_remaining
    )
  FROM public.stores AS s
  CROSS JOIN (
    VALUES
      ('7'::text, 7),
      ('3'::text, 3),
      ('0'::text, 0),
      ('expired'::text, -1)
  ) AS reminder(reminder_type, days_remaining)
  WHERE s.owner_id IS NOT NULL
    AND s.fecha_vencimiento IS NOT NULL
    AND s.fecha_vencimiento - CURRENT_DATE = reminder.days_remaining
  ON CONFLICT (idempotency_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION public.enqueue_subscription_renewal_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_subscription_renewal_reminders() TO service_role;

DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'np-subscription-renewal-reminders'
  LIMIT 1;

  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;

  PERFORM cron.schedule(
    'np-subscription-renewal-reminders',
    '0 14 * * *',
    'SELECT public.enqueue_subscription_renewal_reminders();'
  );
END;
$schedule$;
