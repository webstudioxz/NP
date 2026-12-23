-- Private receipt storage and atomic owner submission for renewal tickets.
ALTER TABLE public.pagos_planes
  ADD COLUMN IF NOT EXISTS comprobante_storage_path text,
  ADD COLUMN IF NOT EXISTS comprobante_mime_type text,
  ADD COLUMN IF NOT EXISTS comprobante_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS comprobante_nombre_archivo text;

ALTER TABLE public.payment_receipt_review_events
  DROP CONSTRAINT IF EXISTS payment_receipt_review_events_actor_role_check;
ALTER TABLE public.payment_receipt_review_events
  ADD CONSTRAINT payment_receipt_review_events_actor_role_check
  CHECK (actor_role IN ('superadmin', 'owner'));

INSERT INTO storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
) VALUES (
  'payment-receipts',
  'payment-receipts',
  false,
  8388608,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']::text[]
)
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.submit_plan_payment_receipt(
  p_payment_id integer,
  p_owner_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_size_bytes bigint,
  p_file_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment public.pagos_planes%ROWTYPE;
  v_next_status text;
  v_event text;
  v_prefix text;
BEGIN
  IF p_payment_id IS NULL OR p_payment_id < 1
     OR p_owner_id IS NULL
     OR p_storage_path IS NULL OR pg_catalog.length(p_storage_path) > 300
     OR p_mime_type IS NULL OR p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
     OR p_size_bytes IS NULL OR p_size_bytes < 1 OR p_size_bytes > 8388608
     OR p_file_name IS NULL OR pg_catalog.length(p_file_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_RECEIPT_UPLOAD';
  END IF;

  SELECT * INTO v_payment
  FROM public.pagos_planes
  WHERE id = p_payment_id AND owner_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_OWNER_MISMATCH';
  END IF;
  IF v_payment.estado IS DISTINCT FROM 'pendiente'
     OR v_payment.configuracion_snapshot->>'tipo_operacion' IS DISTINCT FROM 'renovacion'
     OR v_payment.store_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_NOT_RENEWAL_PENDING';
  END IF;

  v_prefix := p_owner_id::text || '/' || v_payment.store_id || '/' || p_payment_id::text || '/';
  IF pg_catalog.left(p_storage_path, pg_catalog.length(v_prefix)) <> v_prefix
     OR p_storage_path ~ '(^|/)\.\.(/|$)'
     OR p_storage_path !~ '^[0-9a-f-]{36}/[a-zA-Z0-9_-]{1,80}/[0-9]{1,12}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_RECEIPT_PATH';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.stores
    WHERE id = v_payment.store_id AND owner_id = p_owner_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_STORE_OWNER_MISMATCH';
  END IF;

  IF v_payment.comprobante_estado = 'pendiente_envio' THEN
    v_next_status := 'recibido';
    v_event := 'received';
  ELSIF v_payment.comprobante_estado = 'rechazado' THEN
    v_next_status := 'reenviado';
    v_event := 'resubmitted';
  ELSE
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RECEIPT_STATE_TRANSITION_INVALID';
  END IF;

  UPDATE public.pagos_planes
  SET comprobante_storage_path = p_storage_path,
      comprobante_mime_type = p_mime_type,
      comprobante_size_bytes = p_size_bytes,
      comprobante_nombre_archivo = p_file_name,
      comprobante_estado = v_next_status,
      comprobante_motivo_rechazo = NULL,
      comprobante_recibido_at = pg_catalog.now(),
      comprobante_validado_at = NULL,
      comprobante_actualizado_at = pg_catalog.now(),
      comprobante_actualizado_por = 'owner'
  WHERE id = p_payment_id;

  INSERT INTO public.payment_receipt_review_events(payment_id, event, reason, actor_role)
  VALUES (p_payment_id, v_event, NULL, 'owner');

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'receipt_status', v_next_status,
    'updated_at', pg_catalog.now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_plan_payment_receipt(integer, uuid, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_plan_payment_receipt(integer, uuid, text, text, bigint, text) TO service_role;
