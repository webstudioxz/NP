-- Aprobación independiente de paquetes de imágenes.
-- No modifica el plan, la fecha de vencimiento ni los módulos contratados.
CREATE OR REPLACE FUNCTION public.approve_store_image_package(
  p_payment_id integer,
  p_store_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_payment public.pagos_planes%ROWTYPE;
  v_store public.stores%ROWTYPE;
  v_payment_snapshot jsonb;
  v_subscription_snapshot jsonb;
  v_packages jsonb;
  v_package jsonb;
  v_quantity integer;
  v_period integer;
  v_total numeric;
  v_plan_id text;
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
  IF v_payment.owner_id IS NULL
     OR v_payment.store_id IS DISTINCT FROM p_store_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'IMAGE_PACKAGE_STORE_MISMATCH';
  END IF;
  IF v_payment.comprobante_estado IS DISTINCT FROM 'validado' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_RECEIPT_NOT_VALIDATED';
  END IF;

  v_payment_snapshot := v_payment.configuracion_snapshot;
  IF v_payment_snapshot IS NULL
     OR v_payment_snapshot->>'tipo_operacion' IS DISTINCT FROM 'paquete_imagenes' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_NOT_IMAGE_PACKAGE';
  END IF;

  IF jsonb_typeof(v_payment_snapshot->'cantidad') IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_payment_snapshot->'duracion_meses') IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_payment_snapshot->'total') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_SNAPSHOT';
  END IF;

  IF (v_payment_snapshot->>'cantidad')::numeric <> trunc((v_payment_snapshot->>'cantidad')::numeric)
     OR (v_payment_snapshot->>'duracion_meses')::numeric <> trunc((v_payment_snapshot->>'duracion_meses')::numeric) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_TERMS';
  END IF;

  v_quantity := (v_payment_snapshot->>'cantidad')::integer;
  v_period := (v_payment_snapshot->>'duracion_meses')::integer;
  v_total := (v_payment_snapshot->>'total')::numeric;
  v_plan_id := v_payment_snapshot->>'plan_id';

  IF v_quantity NOT IN (5, 20, 40, 80, 100)
     OR v_period NOT IN (1, 3, 6, 12)
     OR v_total <= 0 OR v_total > 100000000
     OR v_payment.meses IS DISTINCT FROM v_period
     OR v_payment.total IS NULL
     OR abs(v_payment.total - v_total) > 0.01
     OR v_plan_id IS NULL OR v_plan_id !~ '^[a-zA-Z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_TERMS';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STORE_NOT_FOUND';
  END IF;
  IF v_store.owner_id IS DISTINCT FROM v_payment.owner_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PAYMENT_OWNER_MISMATCH';
  END IF;
  IF v_store.plan IS DISTINCT FROM v_plan_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'IMAGE_PACKAGE_PLAN_MISMATCH';
  END IF;

  v_subscription_snapshot := COALESCE(v_store.suscripcion_snapshot, '{}'::jsonb);
  v_packages := COALESCE(v_subscription_snapshot->'paquetes_imagenes', '[]'::jsonb);
  IF jsonb_typeof(v_packages) IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_packages) >= 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_HISTORY';
  END IF;

  -- Los contratos nuevos conservan su modelo base de 5 imágenes.
  -- Los históricos se identifican sin convertirlos al modelo nuevo ni reducir su cuota previa.
  IF v_subscription_snapshot->>'modelo_imagenes' IS NULL THEN
    v_subscription_snapshot := jsonb_set(
      v_subscription_snapshot, '{modelo_imagenes}', '"legacy_mas_paquetes"'::jsonb, true
    );
  ELSIF v_subscription_snapshot->>'modelo_imagenes' NOT IN ('base_5_mas_paquetes', 'legacy_mas_paquetes') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'UNSUPPORTED_IMAGE_ENTITLEMENT_MODEL';
  END IF;

  v_package := jsonb_build_object(
    'payment_id', p_payment_id,
    'cantidad', v_quantity,
    'precio_total', v_total,
    'duracion_meses', v_period,
    'aprobado_at', pg_catalog.now()
  );
  v_packages := v_packages || jsonb_build_array(v_package);
  v_subscription_snapshot := jsonb_set(
    v_subscription_snapshot, '{paquetes_imagenes}', v_packages, true
  );

  UPDATE public.stores
  SET suscripcion_snapshot = v_subscription_snapshot,
      updated_at = pg_catalog.now()
  WHERE id = p_store_id;

  UPDATE public.pagos_planes
  SET estado = 'aprobado',
      aprobado_at = pg_catalog.now()
  WHERE id = p_payment_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'store_id', p_store_id,
    'cantidad_agregada', v_quantity,
    'total_paquetes', jsonb_array_length(v_packages),
    'modelo_imagenes', v_subscription_snapshot->>'modelo_imagenes'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_store_image_package(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_store_image_package(integer, text) TO service_role;
