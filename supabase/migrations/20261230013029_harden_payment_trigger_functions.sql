-- Hardens trigger-only payment functions: no public RPC execution and no mutable search_path.
-- These triggers are invoked by the trusted server role when it updates payment tickets.

CREATE OR REPLACE FUNCTION public.guard_payment_ticket_expiry_before_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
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

REVOKE ALL ON FUNCTION public.guard_payment_ticket_expiry_before_approval()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_payment_ticket_expiry_before_approval()
  TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_payment_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF OLD.configuracion_snapshot IS NOT NULL
     AND NEW.configuracion_snapshot IS DISTINCT FROM OLD.configuracion_snapshot THEN
    RAISE EXCEPTION 'La fotografía comercial del pago es inmutable';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.prevent_payment_snapshot_mutation()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prevent_payment_snapshot_mutation()
  TO service_role;
