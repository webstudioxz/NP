-- The base plan trial starts only when an administrator releases a new store.
-- New paid service tickets never alter an existing base-plan expiration.
ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS trial_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

CREATE OR REPLACE FUNCTION public.release_store_with_trial(p_store_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_store public.stores%ROWTYPE;
  v_started_at timestamptz;
  v_ends_at timestamptz;
  v_expiry date;
  v_started_now boolean := false;
BEGIN
  IF p_store_id IS NULL OR p_store_id !~ '^[a-zA-Z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_STORE_ID';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STORE_NOT_FOUND';
  END IF;
  IF v_store.estado_pago IS DISTINCT FROM 'activo' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'STORE_PAYMENT_PENDING';
  END IF;

  v_started_at := v_store.trial_started_at;
  v_ends_at := v_store.trial_ends_at;
  v_expiry := v_store.fecha_vencimiento;

  IF v_started_at IS NULL AND v_expiry IS NULL AND v_store.activa IS DISTINCT FROM true THEN
    v_started_at := pg_catalog.now();
    v_ends_at := v_started_at + interval '30 days';
    v_expiry := (CURRENT_DATE + 30)::date;
    v_started_now := true;
  ELSIF v_started_at IS NOT NULL AND v_ends_at IS NULL THEN
    v_ends_at := v_started_at + interval '30 days';
    IF v_expiry IS NULL THEN
      v_expiry := (v_ends_at AT TIME ZONE 'UTC')::date;
    END IF;
  END IF;

  UPDATE public.stores
  SET activa = true,
      pausada = false,
      estado_pago = 'activo',
      fecha_vencimiento = v_expiry,
      trial_started_at = v_started_at,
      trial_ends_at = v_ends_at,
      configuracion = CASE
        WHEN COALESCE(configuracion, '{}'::jsonb) ? '_pausa_mensaje'
        THEN pg_catalog.jsonb_set(COALESCE(configuracion, '{}'::jsonb), '{_pausa_mensaje}', 'null'::jsonb, true)
        ELSE COALESCE(configuracion, '{}'::jsonb)
      END,
      pausada_por = NULL,
      pausada_mensaje = NULL,
      updated_at = pg_catalog.now()
  WHERE id = p_store_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'store_id', p_store_id,
    'store_name', v_store.nombre,
    'trial_started_now', v_started_now,
    'trial_started_at', v_started_at,
    'trial_ends_at', v_ends_at,
    'fecha_vencimiento', v_expiry
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.release_store_with_trial(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_store_with_trial(text) TO service_role;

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
  v_was_pending boolean;
  v_trial_started_at timestamptz;
  v_trial_ends_at timestamptz;
  v_initial_release boolean;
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

  IF v_payment.owner_id IS NOT NULL AND v_payment.comprobante_estado IS DISTINCT FROM 'validado' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_RECEIPT_NOT_VALIDATED';
  END IF;

  IF v_payment.meses IS NULL OR v_payment.meses < 1 OR v_payment.meses > 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_DURATION';
  END IF;

  IF v_payment.owner_id IS NOT NULL AND
     (v_payment.store_id IS NULL OR v_payment.store_id IS DISTINCT FROM p_store_id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_STORE_NOT_LINKED';
  END IF;

  IF v_payment.store_id IS NOT NULL AND v_payment.store_id IS DISTINCT FROM p_store_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_STORE_MISMATCH';
  END IF;

  SELECT * INTO v_store FROM public.stores WHERE id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STORE_NOT_FOUND';
  END IF;

  IF v_payment.owner_id IS NOT NULL AND v_store.owner_id IS DISTINCT FROM v_payment.owner_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_OWNER_MISMATCH';
  END IF;

  v_initial_release := v_payment.owner_id IS NOT NULL
    AND v_store.activa IS DISTINCT FROM true
    AND v_store.fecha_vencimiento IS NULL
    AND v_store.trial_started_at IS NULL;

  v_snapshot := v_payment.configuracion_snapshot;
  v_config := COALESCE(v_store.configuracion, '{}'::jsonb);

  IF v_payment.owner_id IS NOT NULL AND
     (v_payment.codigo IS NULL OR v_config->>'_codigo_pago' IS DISTINCT FROM v_payment.codigo) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_CODE_MISMATCH';
  END IF;

  IF v_config ? '_pausa_mensaje' AND (v_payment.owner_id IS NULL OR v_store.activa IS TRUE OR v_initial_release) THEN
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

  v_was_pending := v_initial_release OR (v_payment.owner_id IS NULL AND v_store.activa IS DISTINCT FROM true);

  IF v_payment.owner_id IS NULL THEN
    -- Compatibilidad con tickets históricos: conservan su duración contratada.
    v_expiry := (CURRENT_DATE + make_interval(months => v_payment.meses))::date;
  ELSE
    -- Los tickets nuevos pagan servicios; nunca reinician ni extienden el plan base.
    v_expiry := v_store.fecha_vencimiento;
    IF v_initial_release THEN
      v_trial_started_at := pg_catalog.now();
      v_trial_ends_at := v_trial_started_at + interval '30 days';
      v_expiry := (CURRENT_DATE + 30)::date;
    END IF;
  END IF;

  UPDATE public.stores
  SET activa = CASE WHEN v_payment.owner_id IS NULL OR v_initial_release THEN true ELSE v_store.activa END,
      pausada = CASE WHEN v_payment.owner_id IS NULL OR v_initial_release THEN false ELSE v_store.pausada END,
      estado_pago = CASE WHEN v_payment.owner_id IS NULL OR v_initial_release THEN 'activo' ELSE v_store.estado_pago END,
      fecha_vencimiento = v_expiry,
      trial_started_at = COALESCE(v_trial_started_at, trial_started_at),
      trial_ends_at = COALESCE(v_trial_ends_at, trial_ends_at),
      configuracion = v_config,
      plan = CASE WHEN v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'plan_id') = 'string' THEN v_snapshot->>'plan_id' ELSE plan END,
      max_productos = CASE WHEN v_snapshot IS NOT NULL AND jsonb_typeof(v_snapshot->'max_productos') = 'number' THEN (v_snapshot->>'max_productos')::integer ELSE max_productos END,
      suscripcion_snapshot = CASE WHEN v_snapshot IS NOT NULL THEN v_snapshot ELSE suscripcion_snapshot END,
      pausada_por = CASE WHEN v_payment.owner_id IS NULL OR v_initial_release THEN NULL ELSE pausada_por END,
      pausada_mensaje = CASE WHEN v_payment.owner_id IS NULL OR v_initial_release THEN NULL ELSE pausada_mensaje END,
      updated_at = pg_catalog.now()
  WHERE id = p_store_id;

  UPDATE public.pagos_planes
  SET estado = 'aprobado', store_id = p_store_id, aprobado_at = pg_catalog.now()
  WHERE id = p_payment_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'payment_id', p_payment_id, 'store_id', p_store_id,
    'store_name', v_store.nombre, 'was_pending', v_was_pending,
    'fecha_vencimiento', v_expiry, 'trial_started_at', COALESCE(v_trial_started_at, v_store.trial_started_at),
    'trial_ends_at', COALESCE(v_trial_ends_at, v_store.trial_ends_at),
    'legacy_without_snapshot', v_snapshot IS NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_plan_payment(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_plan_payment(integer, text) TO service_role;
