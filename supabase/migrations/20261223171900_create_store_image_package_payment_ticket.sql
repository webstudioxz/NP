-- Crea tickets de paquetes de imágenes usando exclusivamente el catálogo publicado.
-- El importe y la duración se calculan dentro de PostgreSQL; el cliente no los controla.
CREATE OR REPLACE FUNCTION public.create_store_image_package_payment_ticket(
  p_store_id text,
  p_owner_id uuid,
  p_code text,
  p_level_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_store public.stores%ROWTYPE;
  v_plan public.plans%ROWTYPE;
  v_contract public.pagos_planes%ROWTYPE;
  v_capability jsonb;
  v_level jsonb;
  v_quantity integer;
  v_price numeric;
  v_period integer;
  v_snapshot jsonb;
  v_payment public.pagos_planes%ROWTYPE;
BEGIN
  IF p_store_id IS NULL OR p_store_id !~ '^[a-zA-Z0-9_-]{1,80}$'
     OR p_owner_id IS NULL
     OR p_code IS NULL OR p_code !~ '^PAY-[A-F0-9]{16}$'
     OR p_level_id IS NULL OR p_level_id !~ '^[a-z0-9_-]{1,64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_REQUEST';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id AND owner_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STORE_OWNER_MISMATCH';
  END IF;

  IF v_store.plan IS NULL OR v_store.plan !~ '^[a-zA-Z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'STORE_PLAN_INVALID';
  END IF;

  -- El período del paquete debe coincidir con el último período base pagado/aprobado.
  -- Una tienda que solo está en prueba gratuita aún no tiene período comercial contratado.
  SELECT * INTO v_contract
  FROM public.pagos_planes
  WHERE store_id = p_store_id
    AND owner_id = p_owner_id
    AND estado = 'aprobado'
    AND COALESCE(configuracion_snapshot->>'tipo_operacion', '') IN ('', 'renovacion')
  ORDER BY aprobado_at DESC NULLS LAST, created_at DESC, id DESC
  LIMIT 1;
  IF NOT FOUND OR v_contract.meses NOT IN (1, 3, 6, 12) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'NO_PAID_CONTRACT_PERIOD';
  END IF;
  v_period := v_contract.meses;

  SELECT * INTO v_plan
  FROM public.plans
  WHERE id = v_store.plan;
  IF NOT FOUND OR v_plan.activo IS DISTINCT FROM true
     OR v_plan.estado_publicacion IS DISTINCT FROM 'publicado'
     OR v_plan.requiere_pago IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PLAN_NOT_PUBLISHED';
  END IF;

  SELECT capability INTO v_capability
  FROM jsonb_array_elements(COALESCE(v_plan.condiciones_comerciales->'capacidades', '[]'::jsonb)) AS items(capability)
  WHERE capability->>'id' = 'imagenes_catalogo'
    AND capability->'activo' = 'true'::jsonb;
  IF v_capability IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'IMAGE_CAPACITY_NOT_AVAILABLE';
  END IF;

  SELECT level INTO v_level
  FROM jsonb_array_elements(COALESCE(v_capability->'niveles', '[]'::jsonb)) AS items(level)
  WHERE level->>'id' = p_level_id
    AND level->'activo' = 'true'::jsonb;
  IF v_level IS NULL
     OR jsonb_typeof(v_level->'cantidad') IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_level->'precio') IS DISTINCT FROM 'number'
     OR (v_level->>'cantidad')::numeric <> trunc((v_level->>'cantidad')::numeric) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'IMAGE_PACKAGE_LEVEL_UNAVAILABLE';
  END IF;

  v_quantity := (v_level->>'cantidad')::integer;
  v_price := (v_level->>'precio')::numeric;
  IF v_quantity NOT IN (5, 20, 40, 80, 100)
     OR v_price <= 0 OR v_price > 100000000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_PRICE';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pagos_planes
    WHERE owner_id = p_owner_id AND store_id = p_store_id AND estado = 'pendiente'
      AND configuracion_snapshot->>'tipo_operacion' = 'paquete_imagenes'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'IMAGE_PACKAGE_PAYMENT_ALREADY_PENDING';
  END IF;

  v_snapshot := jsonb_build_object(
    'version', 1,
    'tipo_operacion', 'paquete_imagenes',
    'origen', 'panel_propietario',
    'plan_id', v_store.plan,
    'nivel_id', p_level_id,
    'nivel_nombre', COALESCE(v_level->>'nombre', p_level_id),
    'cantidad', v_quantity,
    'precio_periodo', v_price,
    'duracion_meses', v_period,
    'total', v_price,
    'moneda', 'CUP',
    'creado_at', pg_catalog.now()
  );

  INSERT INTO public.pagos_planes (
    codigo, owner_id, store_id, nombre_cliente, telefono, plan, meses, total,
    configuracion_snapshot, estado, comprobante_estado
  ) VALUES (
    p_code, p_owner_id, p_store_id,
    COALESCE(NULLIF(v_store.nombre, ''), p_store_id),
    NULL, v_store.plan, v_period, v_price,
    v_snapshot, 'pendiente', 'pendiente_envio'
  )
  RETURNING * INTO v_payment;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'payment_id', v_payment.id,
    'codigo', v_payment.codigo,
    'cantidad', v_quantity,
    'duracion_meses', v_period,
    'total', v_price,
    'estado', v_payment.estado
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_store_image_package_payment_ticket(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_store_image_package_payment_ticket(text, uuid, text, text) TO service_role;
