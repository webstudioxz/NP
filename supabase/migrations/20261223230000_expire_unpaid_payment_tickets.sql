-- Expira tickets de pago sin comprobante después de 72 horas.
-- Los tickets con cualquier evidencia de recepción/revisión quedan protegidos.
CREATE OR REPLACE FUNCTION public.expire_unpaid_payment_tickets()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_deleted integer := 0;
BEGIN
  WITH expired AS (
    DELETE FROM public.pagos_planes AS payment
    WHERE payment.estado = 'pendiente'
      AND payment.created_at <= pg_catalog.now() - interval '72 hours'
      AND payment.comprobante_storage_path IS NULL
      AND COALESCE(payment.comprobante_estado, 'pendiente_envio') = 'pendiente_envio'
      AND NOT EXISTS (
        SELECT 1
        FROM public.payment_receipt_review_events AS receipt_event
        WHERE receipt_event.payment_id = payment.id
      )
    RETURNING payment.id
  )
  SELECT pg_catalog.count(*)::integer INTO v_deleted FROM expired;

  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.expire_unpaid_payment_tickets() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_unpaid_payment_tickets() TO service_role;

-- La caducidad también se verifica dentro de la misma transacción de aprobación.
-- Esto impide activar un ticket vencido aunque la tarea horaria aún no haya corrido.
CREATE OR REPLACE FUNCTION public.guard_payment_ticket_expiry_before_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.estado = 'pendiente'
     AND NEW.estado = 'aprobado'
     AND OLD.created_at <= pg_catalog.now() - interval '72 hours'
     AND OLD.comprobante_storage_path IS NULL
     AND COALESCE(OLD.comprobante_estado, 'pendiente_envio') = 'pendiente_envio'
     AND NOT EXISTS (
       SELECT 1
       FROM public.payment_receipt_review_events AS receipt_event
       WHERE receipt_event.payment_id = OLD.id
     ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'PAYMENT_TICKET_EXPIRED';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_payment_ticket_expiry ON public.pagos_planes;
CREATE TRIGGER trg_guard_payment_ticket_expiry
BEFORE UPDATE OF estado ON public.pagos_planes
FOR EACH ROW
EXECUTE FUNCTION public.guard_payment_ticket_expiry_before_approval();

-- Evita que una cuenta acumule múltiples tickets iniciales sin pagar.
CREATE UNIQUE INDEX IF NOT EXISTS pagos_planes_one_pending_initial_ticket_per_owner
ON public.pagos_planes (owner_id)
WHERE owner_id IS NOT NULL
  AND store_id IS NULL
  AND estado = 'pendiente';

-- Una sola tarea horaria; si ya existía con este nombre, se reemplaza.
DO $block$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'expire-unpaid-payment-tickets-hourly'
  LIMIT 1;

  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;

  PERFORM cron.schedule(
    'expire-unpaid-payment-tickets-hourly',
    '0 * * * *',
    'SELECT public.expire_unpaid_payment_tickets();'
  );
END;
$block$;
