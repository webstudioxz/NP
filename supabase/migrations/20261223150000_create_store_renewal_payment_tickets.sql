-- Correct paid subscription periods during initial approval and explicit renewals.
-- Renewal tickets must carry configuracion_snapshot.tipo_operacion = "renovacion".
-- All payment validation and store/payment updates remain in one transaction.
CREATE OR REPLACE FUNCTION public.approve_plan_payment(p_payment_id integer, p_store_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment public.pagos_planes%ROWTYPE;
  v_store public.stores%ROWTYPE;
  v_snapshot jsonb;
  v_config jsonb;
  v_expiry date;
  v_was_pending boolean := false;
  v_trial_started_at timestamptz;
  v_trial_ends_at timestamptz;
  v_initial_release boolean := false;
  v_is_renewal boolean := false;
BEGIN
  IF p_payment_id IS NULL OR p_payment_id < 1
     OR p_store_id IS NULL
     OR p_store_id !~ '^[a-zA-Z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_OR_STORE';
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

  IF v_payment.owner_id IS NOT NULL
     AND v_payment.comprobante_estado IS DISTINCT FROM 'validado' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_RECEIPT_NOT_VALIDATED';
  END IF;

  IF v_payment.meses IS NULL OR v_payment.meses < 1 OR v_payment.meses > 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_DURATION';
  END IF;

  IF v_payment.owner_id IS NOT NULL
     AND (v_payment.store_id IS NULL OR v_payment.store_id IS DISTINCT FROM p_store_id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_STORE_NOT_LINKED';
  END IF;

  IF v_payment.store_id IS NOT NULL AND v_payment.store_id IS DISTINCT FROM p_store_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_STORE_MISMATCH';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STORE_NOT_FOUND';
  END IF;

  IF v_payment.owner_id IS NOT NULL
     AND v_store.owner_id IS DISTINCT FROM v_payment.owner_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_OWNER_MISMATCH';
  END IF;

  v_snapshot := v_payment.configuracion_snapshot;
  v_config := COALESCE(v_store.configuracion, '{}'::jsonb);
  v_is_renewal := COALESCE(v_snapshot->>'tipo_operacion', '') = 'renovacion';

  IF v_payment.owner_id IS NOT NULL AND NOT v_is_renewal
     AND (v_payment.codigo IS NULL OR v_config->>'_codigo_pago' IS DISTINCT FROM v_payment.codigo) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_CODE_MISMATCH';
  END IF;

  IF v_is_renewal THEN
    IF v_payment.owner_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RENEWAL_OWNER_REQUIRED';
    END IF;
    IF v_store.fecha_vencimiento IS NULL OR v_store.fecha_vencimiento >= DATE '9999-01-01' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PERMANENT_SUBSCRIPTION_CANNOT_RENEW';
    END IF;
    IF v_snapshot->>'plan_id' IS DISTINCT FROM v_store.plan THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RENEWAL_PLAN_MISMATCH';
    END IF;

    -- An early renewal extends from the existing expiry. An overdue renewal
    -- starts from today, so expired days are not added to the paid period.
    v_expiry := (
      GREATEST(v_store.fecha_vencimiento, CURRENT_DATE)
      + make_interval(months => v_payment.meses)
    )::date;
    v_was_pending := false;
  ELSE
    v_initial_release := v_payment.owner_id IS NOT NULL
      AND v_store.activa IS DISTINCT FROM true
      AND v_store.fecha_vencimiento IS NULL
      AND v_store.trial_started_at IS NULL;

    IF v_config ? '_pausa_mensaje'
       AND (v_payment.owner_id IS NULL OR v_store.activa IS TRUE OR v_initial_release) THEN
      v_config := jsonb_set(v_config, '{_pausa_mensaje}', 'null'::jsonb, true);
    END IF;
    IF v_snapshot IS NOT NULL AND v_snapshot->>'modalidad' IN ('tienda', 'reserva') THEN
      v_config := jsonb_set(v_config, '{tipo}', to_jsonb(v_snapshot->>'modalidad'), true);
    END IF;
    IF v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'modulos') = 'array' THEN
      v_config := jsonb_set(v_config, '{_plan_modulos}', v_snapshot->'modulos', true);
    END IF;
    IF v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'complemento_ids') = 'array' THEN
      v_config := jsonb_set(v_config, '{_plan_complemento_ids}', v_snapshot->'complemento_ids', true);
    END IF;
    IF v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'capacidades') = 'array' THEN
      v_config := jsonb_set(v_config, '{_plan_capacidades}', v_snapshot->'capacidades', true);
    END IF;
    IF v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'servicios') = 'array' THEN
      v_config := jsonb_set(v_config, '{_plan_servicios}', v_snapshot->'servicios', true);
    END IF;

    v_was_pending := v_initial_release
      OR (v_payment.owner_id IS NULL AND v_store.activa IS DISTINCT FROM true);

    IF v_payment.owner_id IS NULL THEN
      -- Historical central-admin tickets keep their original activation behavior.
      v_expiry := (CURRENT_DATE + make_interval(months => v_payment.meses))::date;
    ELSE
      -- Owner tickets for additional services never change the base-plan expiry.
      v_expiry := v_store.fecha_vencimiento;
      IF v_initial_release THEN
        v_trial_started_at := pg_catalog.now();
        v_trial_ends_at := v_trial_started_at + interval '30 days';
        -- The paid term begins after the 30-day introductory trial.
        v_expiry := ((CURRENT_DATE + 30) + make_interval(months => v_payment.meses))::date;
      END IF;
    END IF;
  END IF;

  UPDATE public.stores
  SET activa = CASE
        WHEN v_is_renewal OR v_payment.owner_id IS NULL OR v_initial_release THEN true
        ELSE v_store.activa
      END,
      pausada = CASE
        WHEN v_is_renewal OR v_payment.owner_id IS NULL OR v_initial_release THEN false
        ELSE v_store.pausada
      END,
      estado_pago = CASE
        WHEN v_is_renewal OR v_payment.owner_id IS NULL OR v_initial_release THEN 'activo'
        ELSE v_store.estado_pago
      END,
      fecha_vencimiento = v_expiry,
      trial_started_at = COALESCE(v_trial_started_at, trial_started_at),
      trial_ends_at = COALESCE(v_trial_ends_at, trial_ends_at),
      configuracion = v_config,
      plan = CASE
        WHEN NOT v_is_renewal AND v_snapshot IS NOT NULL
             AND jsonb_typeof(v_snapshot->'plan_id') = 'string'
          THEN v_snapshot->>'plan_id'
        ELSE plan
      END,
      max_productos = CASE
        WHEN NOT v_is_renewal AND v_snapshot IS NOT NULL
             AND jsonb_typeof(v_snapshot->'max_productos') = 'number'
          THEN (v_snapshot->>'max_productos')::integer
        ELSE max_productos
      END,
      suscripcion_snapshot = CASE
        WHEN NOT v_is_renewal AND v_snapshot IS NOT NULL THEN v_snapshot
        ELSE suscripcion_snapshot
      END,
      pausada_por = CASE
        WHEN v_is_renewal OR v_payment.owner_id IS NULL OR v_initial_release THEN NULL
        ELSE pausada_por
      END,
      pausada_mensaje = CASE
        WHEN v_is_renewal OR v_payment.owner_id IS NULL OR v_initial_release THEN NULL
        ELSE pausada_mensaje
      END,
      updated_at = pg_catalog.now()
  WHERE id = p_store_id;

  UPDATE public.pagos_planes
  SET estado = 'aprobado',
      store_id = p_store_id,
      aprobado_at = pg_catalog.now()
  WHERE id = p_payment_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'store_id', p_store_id,
    'store_name', v_store.nombre,
    'was_pending', v_was_pending,
    'is_renewal', v_is_renewal,
    'fecha_vencimiento', v_expiry,
    'trial_started_at', COALESCE(v_trial_started_at, v_store.trial_started_at),
    'trial_ends_at', COALESCE(v_trial_ends_at, v_store.trial_ends_at),
    'legacy_without_snapshot', v_snapshot IS NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_plan_payment(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_plan_payment(integer, text) TO service_role;


-- Create renewal tickets atomically after verifying store ownership and contract.
CREATE OR REPLACE FUNCTION public.create_store_renewal_payment_ticket(
  p_store_id text,
  p_owner_id uuid,
  p_code text,
  p_months integer,
  p_total numeric,
  p_snapshot jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_store public.stores%ROWTYPE;
  v_payment public.pagos_planes%ROWTYPE;
BEGIN
  IF p_store_id IS NULL OR p_store_id !~ '^[a-zA-Z0-9_-]{1,80}$'
     OR p_owner_id IS NULL
     OR p_code IS NULL OR p_code !~ '^PAY-[A-F0-9]{16}$'
     OR p_months NOT IN (1, 3, 6, 12)
     OR p_total IS NULL OR p_total <= 0 OR p_total > 9007199254740991
     OR p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object'
     OR p_snapshot->>'tipo_operacion' IS DISTINCT FROM 'renovacion'
     OR p_snapshot->>'plan_id' IS NULL
     OR (p_snapshot->>'duracion_meses')::integer IS DISTINCT FROM p_months
     OR abs((p_snapshot->>'total')::numeric - p_total) > 0.01 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RENEWAL_TICKET';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id AND owner_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STORE_OWNER_MISMATCH';
  END IF;
  IF v_store.fecha_vencimiento IS NULL OR v_store.fecha_vencimiento >= DATE '9999-01-01' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PERMANENT_SUBSCRIPTION_CANNOT_RENEW';
  END IF;
  IF p_snapshot->>'plan_id' IS DISTINCT FROM v_store.plan THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'RENEWAL_PLAN_MISMATCH';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pagos_planes
    WHERE owner_id = p_owner_id AND store_id = p_store_id AND estado = 'pendiente'
      AND configuracion_snapshot->>'tipo_operacion' = 'renovacion'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'RENEWAL_PAYMENT_ALREADY_PENDING';
  END IF;

  INSERT INTO public.pagos_planes (
    codigo, owner_id, store_id, nombre_cliente, telefono, plan, meses, total,
    configuracion_snapshot, estado, comprobante_estado
  ) VALUES (
    p_code, p_owner_id, p_store_id,
    COALESCE(NULLIF(v_store.nombre, ''), p_store_id),
    NULL, v_store.plan, p_months, p_total,
    p_snapshot, 'pendiente', 'pendiente_envio'
  )
  RETURNING * INTO v_payment;

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment.id,
    'codigo', v_payment.codigo,
    'total', v_payment.total,
    'plan', v_payment.plan,
    'meses', v_payment.meses,
    'estado', v_payment.estado
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_store_renewal_payment_ticket(text, uuid, text, integer, numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_store_renewal_payment_ticket(text, uuid, text, integer, numeric, jsonb) TO service_role;

