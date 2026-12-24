-- Corrige el nombre del evento de auditoría al validar un comprobante.
-- La tabla admite 'validated', mientras que la acción de la API se llama 'validate'.

CREATE OR REPLACE FUNCTION public.review_plan_payment_receipt(
  p_payment_id integer,
  p_action text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment public.pagos_planes%ROWTYPE;
  v_next_status text;
  v_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
  v_event text;
BEGIN
  IF p_payment_id IS NULL OR p_payment_id < 1 OR
     p_action IS NULL OR p_action NOT IN ('received', 'reject', 'resubmitted', 'validate') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RECEIPT_REVIEW_ACTION';
  END IF;

  IF p_action = 'reject' AND (v_reason IS NULL OR pg_catalog.length(v_reason) NOT BETWEEN 8 AND 500) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REJECTION_REASON_REQUIRED';
  END IF;

  SELECT * INTO v_payment
  FROM public.pagos_planes
  WHERE id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PAYMENT_NOT_FOUND';
  END IF;
  IF v_payment.estado IS DISTINCT FROM 'pendiente' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PAYMENT_NOT_PENDING';
  END IF;

  CASE p_action
    WHEN 'received' THEN
      IF v_payment.comprobante_estado IS DISTINCT FROM 'pendiente_envio' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RECEIPT_STATE_TRANSITION_INVALID';
      END IF;
      v_next_status := 'recibido';
      v_event := 'received';
    WHEN 'reject' THEN
      IF v_payment.comprobante_estado IS NULL OR v_payment.comprobante_estado NOT IN ('recibido', 'reenviado') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RECEIPT_STATE_TRANSITION_INVALID';
      END IF;
      v_next_status := 'rechazado';
      v_event := 'rejected';
    WHEN 'resubmitted' THEN
      IF v_payment.comprobante_estado IS DISTINCT FROM 'rechazado' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RECEIPT_STATE_TRANSITION_INVALID';
      END IF;
      v_next_status := 'reenviado';
      v_event := 'resubmitted';
    WHEN 'validate' THEN
      IF v_payment.comprobante_estado IS NULL OR v_payment.comprobante_estado NOT IN ('recibido', 'reenviado') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RECEIPT_STATE_TRANSITION_INVALID';
      END IF;
      v_next_status := 'validado';
      v_event := 'validated';
  END CASE;

  UPDATE public.pagos_planes
  SET comprobante_estado = v_next_status,
      comprobante_motivo_rechazo = CASE WHEN p_action = 'reject' THEN v_reason ELSE NULL END,
      comprobante_recibido_at = CASE WHEN p_action IN ('received', 'resubmitted') THEN pg_catalog.now() ELSE comprobante_recibido_at END,
      comprobante_validado_at = CASE WHEN p_action = 'validate' THEN pg_catalog.now() ELSE NULL END,
      comprobante_actualizado_at = pg_catalog.now(),
      comprobante_actualizado_por = 'superadmin'
  WHERE id = p_payment_id;

  INSERT INTO public.payment_receipt_review_events(payment_id, event, reason, actor_role)
  VALUES (p_payment_id, v_event, CASE WHEN p_action = 'reject' THEN v_reason ELSE NULL END, 'superadmin');

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'receipt_status', v_next_status,
    'updated_at', pg_catalog.now()
  );
END;
$function$;
