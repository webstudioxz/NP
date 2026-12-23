-- Actualiza la publicación de paquetes para mostrar la equivalencia imagen/producto.
-- Convierte el paquete de 20 de su precio inicial anterior (4.000) al precio confirmado (5.000 CUP/mes).
-- Solo modifica el catálogo Pago (basico); conserva planes históricos, precios personalizados y contratos/tickets existentes.
-- Publica exclusivamente los niveles de paquetes de imágenes de un plan.
-- No modifica precios base, servicios, funciones, borradores ni contratos existentes.
CREATE OR REPLACE FUNCTION public.publish_plan_image_packages(
  p_plan_id text,
  p_levels jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_plan public.plans%ROWTYPE;
  v_conditions jsonb;
  v_capabilities jsonb;
  v_level jsonb;
  v_quantities integer[];
  v_image_capacity_count integer := 0;
BEGIN
  IF p_plan_id IS NULL OR p_plan_id !~ '^[a-zA-Z0-9_-]{1,80}$'
     OR p_levels IS NULL OR jsonb_typeof(p_levels) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_levels) <> 5 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_PUBLICATION';
  END IF;

  SELECT * INTO v_plan
  FROM public.plans
  WHERE id = p_plan_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PLAN_NOT_FOUND';
  END IF;
  IF v_plan.estado_publicacion IS DISTINCT FROM 'publicado' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PLAN_NOT_PUBLISHED';
  END IF;

  SELECT array_agg((item->>'cantidad')::integer ORDER BY (item->>'cantidad')::integer)
  INTO v_quantities
  FROM jsonb_array_elements(p_levels) AS items(item)
  WHERE jsonb_typeof(item) = 'object'
    AND jsonb_typeof(item->'cantidad') = 'number'
    AND (item->>'cantidad') ~ '^[0-9]+$';

  IF v_quantities IS DISTINCT FROM ARRAY[5, 20, 40, 80, 100]::integer[] THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_QUANTITIES';
  END IF;

  FOR v_level IN SELECT value FROM jsonb_array_elements(p_levels)
  LOOP
    IF v_level->>'cantidad' NOT IN ('5', '20', '40', '80', '100')
       OR (v_level->>'id') IS DISTINCT FROM ('imagenes_' || (v_level->>'cantidad'))
       OR (v_level->>'nombre') IS DISTINCT FROM ('Paquete de ' || (v_level->>'cantidad') || ' imágenes/productos')
       OR jsonb_typeof(v_level->'precio') IS DISTINCT FROM 'number'
       OR (v_level->>'precio')::numeric <= 0
       OR (v_level->>'precio')::numeric > 100000000
       OR v_level->'activo' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_IMAGE_PACKAGE_LEVEL';
    END IF;
  END LOOP;

  v_conditions := COALESCE(v_plan.condiciones_comerciales, '{}'::jsonb);
  IF jsonb_typeof(v_conditions) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PLAN_COMMERCIAL_CONDITIONS';
  END IF;
  IF v_conditions ? 'capacidades' AND jsonb_typeof(v_conditions->'capacidades') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'IMAGE_CAPACITY_INVALID';
  END IF;

  v_capabilities := COALESCE(v_conditions->'capacidades', '[]'::jsonb);
  SELECT count(*)
  INTO v_image_capacity_count
  FROM jsonb_array_elements(v_capabilities) AS items(capability)
  WHERE capability->>'id' = 'imagenes_catalogo';

  IF v_image_capacity_count > 1 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'IMAGE_CAPACITY_INVALID';
  END IF;

  IF v_image_capacity_count = 1 THEN
    SELECT jsonb_agg(
      CASE WHEN capability->>'id' = 'imagenes_catalogo'
        THEN jsonb_set(
          jsonb_set(
            jsonb_set(
              jsonb_set(capability, '{niveles}', p_levels, true),
              '{activo}', 'true'::jsonb, true
            ),
            '{nombre}', '"Paquetes de imágenes/productos"'::jsonb, true
          ),
          '{descripcion}', '"Cada imagen equivale a un producto. La cantidad seleccionada define el límite total inicial de imágenes y productos; las 5 imágenes de prueba no se suman."'::jsonb, true
        )
        ELSE capability
      END
      ORDER BY ordinal
    )
    INTO v_capabilities
    FROM jsonb_array_elements(v_capabilities) WITH ORDINALITY AS items(capability, ordinal);
  ELSE
    v_capabilities := v_capabilities || jsonb_build_array(jsonb_build_object(
      'id', 'imagenes_catalogo',
      'nombre', 'Paquetes de imágenes/productos',
      'descripcion', 'Cada imagen equivale a un producto. La cantidad seleccionada define el límite total inicial de imágenes y productos; las 5 imágenes de prueba no se suman.',
      'activo', true,
      'niveles', p_levels
    ));
  END IF;

  v_conditions := jsonb_set(v_conditions, '{capacidades}', v_capabilities, true);

  UPDATE public.plans
  SET condiciones_comerciales = v_conditions,
      updated_at = pg_catalog.now()
  WHERE id = p_plan_id;

  RETURN jsonb_build_object(
    'success', true,
    'plan_id', p_plan_id,
    'packages_published', 5,
    'quantities', to_jsonb(ARRAY[5, 20, 40, 80, 100]::integer[])
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.publish_plan_image_packages(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_plan_image_packages(text, jsonb) TO service_role;


DO $migration$
DECLARE
  v_plan record;
  v_capacity jsonb;
  v_levels jsonb;
BEGIN
  FOR v_plan IN
    SELECT id, condiciones_comerciales
    FROM public.plans
    WHERE id = 'basico'
      AND activo IS TRUE
      AND requiere_pago IS TRUE
      AND estado_publicacion = 'publicado'
    ORDER BY id
  LOOP
    SELECT capability
    INTO v_capacity
    FROM jsonb_array_elements(COALESCE(v_plan.condiciones_comerciales->'capacidades', '[]'::jsonb)) AS items(capability)
    WHERE capability->>'id' = 'imagenes_catalogo'
    LIMIT 1;

    IF v_capacity IS NULL OR jsonb_typeof(v_capacity->'niveles') IS DISTINCT FROM 'array' THEN
      CONTINUE;
    END IF;

    SELECT jsonb_agg(
      jsonb_set(
        jsonb_set(level, '{nombre}', to_jsonb('Paquete de ' || (level->>'cantidad') || ' imágenes/productos'), true),
        '{precio}',
        CASE
          WHEN level->>'cantidad' = '20' AND (level->>'precio')::numeric = 4000 THEN '5000'::jsonb
          ELSE level->'precio'
        END,
        true
      ) ORDER BY ordinal
    )
    INTO v_levels
    FROM jsonb_array_elements(v_capacity->'niveles') WITH ORDINALITY AS items(level, ordinal);

    IF jsonb_typeof(v_levels) = 'array' AND jsonb_array_length(v_levels) = 5 THEN
      PERFORM public.publish_plan_image_packages(v_plan.id, v_levels);
    END IF;
  END LOOP;
END;
$migration$;
