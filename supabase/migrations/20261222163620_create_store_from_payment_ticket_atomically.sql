-- Create a paid store and link its payment ticket in one database transaction.
-- The API calls this RPC only after authenticating the owner and validating the
-- commercial snapshot on the server. Historical tickets with owner_id NULL remain
-- claimable by the authenticated owner, matching the existing compatibility path.

CREATE OR REPLACE FUNCTION public.create_store_from_payment_ticket(
    p_owner_id uuid,
    p_payment_code text,
    p_store_data jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
    v_payment public.pagos_planes%ROWTYPE;
    v_store public.stores%ROWTYPE;
    v_existing public.stores%ROWTYPE;
BEGIN
    IF p_owner_id IS NULL
       OR p_payment_code IS NULL
       OR p_payment_code !~* '^PAY-[A-F0-9]{16}$' THEN
        RAISE EXCEPTION 'Invalid owner or payment code' USING ERRCODE = '22023';
    END IF;

    IF p_store_data IS NULL OR pg_catalog.jsonb_typeof(p_store_data) <> 'object' THEN
        RAISE EXCEPTION 'Store data must be a JSON object' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_object_keys(p_store_data) AS supplied(key)
        WHERE supplied.key NOT IN (
            'id', 'nombre', 'descripcion', 'icono', 'categorias',
            'configuracion', 'plan', 'fecha_vencimiento', 'estado_pago',
            'max_productos', 'suscripcion_snapshot', 'activa', 'pausada',
            'es_superadmin'
        )
    ) THEN
        RAISE EXCEPTION 'Store data contains unsupported fields' USING ERRCODE = '22023';
    END IF;

    IF pg_catalog.jsonb_typeof(p_store_data->'id') IS DISTINCT FROM 'string'
       OR COALESCE(p_store_data->>'id', '') !~ '^[a-z0-9-]{1,100}$'
       OR pg_catalog.jsonb_typeof(p_store_data->'nombre') IS DISTINCT FROM 'string'
       OR pg_catalog.length(pg_catalog.btrim(COALESCE(p_store_data->>'nombre', ''))) NOT BETWEEN 1 AND 160
       OR pg_catalog.jsonb_typeof(p_store_data->'plan') IS DISTINCT FROM 'string'
       OR COALESCE(p_store_data->>'plan', '') !~ '^[a-zA-Z0-9_-]{1,80}$'
       OR pg_catalog.jsonb_typeof(p_store_data->'estado_pago') IS DISTINCT FROM 'string'
       OR p_store_data->>'estado_pago' <> 'pendiente'
       OR pg_catalog.jsonb_typeof(p_store_data->'categorias') IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_typeof(p_store_data->'configuracion') IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(p_store_data->'suscripcion_snapshot') IS DISTINCT FROM 'object'
       OR pg_catalog.jsonb_typeof(p_store_data->'max_productos') IS DISTINCT FROM 'number'
       OR pg_catalog.jsonb_typeof(p_store_data->'activa') IS DISTINCT FROM 'boolean'
       OR (p_store_data->>'activa')::boolean IS TRUE
       OR pg_catalog.jsonb_typeof(p_store_data->'pausada') IS DISTINCT FROM 'boolean'
       OR pg_catalog.jsonb_typeof(p_store_data->'es_superadmin') IS DISTINCT FROM 'boolean'
       OR EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_array_elements(
                CASE
                    WHEN pg_catalog.jsonb_typeof(p_store_data->'categorias') = 'array'
                    THEN p_store_data->'categorias'
                    ELSE '[]'::jsonb
                END
            ) AS category(value)
            WHERE pg_catalog.jsonb_typeof(category.value) IS DISTINCT FROM 'string'
       ) THEN
        RAISE EXCEPTION 'Store data is incomplete or has invalid types' USING ERRCODE = '22023';
    END IF;

    IF (p_store_data->>'max_productos')::numeric < 1
       OR (p_store_data->>'max_productos')::numeric > 1000000
       OR (p_store_data->>'max_productos')::numeric <> pg_catalog.trunc((p_store_data->>'max_productos')::numeric) THEN
        RAISE EXCEPTION 'Invalid product limit' USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_payment
      FROM public.pagos_planes
     WHERE codigo = p_payment_code
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment ticket not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_payment.owner_id IS NOT NULL AND v_payment.owner_id <> p_owner_id THEN
        RAISE EXCEPTION 'Payment ticket belongs to another owner' USING ERRCODE = '42501';
    END IF;

    -- Defense in depth: the store plan and embedded payment reference must
    -- match the locked ticket, even though the API validates the full snapshot.
    IF v_payment.plan IS DISTINCT FROM p_store_data->>'plan'
       OR p_store_data->'configuracion'->>'_codigo_pago' IS DISTINCT FROM p_payment_code THEN
        RAISE EXCEPTION 'Store data does not match the payment ticket' USING ERRCODE = '23514';
    END IF;

    -- Safe retry after a network timeout: return only the store already linked
    -- to this exact ticket and owner. Never create a second store.
    IF v_payment.store_id IS NOT NULL THEN
        SELECT *
          INTO v_existing
          FROM public.stores
         WHERE id = v_payment.store_id
         FOR UPDATE;

        IF FOUND
           AND v_existing.owner_id = p_owner_id
           AND v_existing.configuracion->>'_codigo_pago' = p_payment_code THEN
            RETURN pg_catalog.jsonb_build_object(
                'created', false,
                'store', pg_catalog.to_jsonb(v_existing)
            );
        END IF;

        RAISE EXCEPTION 'Payment ticket is already linked' USING ERRCODE = '23505';
    END IF;

    IF v_payment.estado <> 'pendiente' THEN
        RAISE EXCEPTION 'Payment ticket is not pending' USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.stores (
        id, nombre, descripcion, icono, categorias, configuracion,
        owner_id, plan, fecha_vencimiento, estado_pago, max_productos,
        suscripcion_snapshot, activa, pausada, es_superadmin
    ) VALUES (
        p_store_data->>'id',
        p_store_data->>'nombre',
        COALESCE(p_store_data->>'descripcion', ''),
        COALESCE(p_store_data->>'icono', '🛒'),
        ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_store_data->'categorias')),
        p_store_data->'configuracion',
        p_owner_id,
        p_store_data->>'plan',
        NULLIF(p_store_data->>'fecha_vencimiento', '')::date,
        p_store_data->>'estado_pago',
        (p_store_data->>'max_productos')::integer,
        p_store_data->'suscripcion_snapshot',
        (p_store_data->>'activa')::boolean,
        (p_store_data->>'pausada')::boolean,
        (p_store_data->>'es_superadmin')::boolean
    )
    RETURNING * INTO v_store;

    UPDATE public.pagos_planes
       SET store_id = v_store.id
     WHERE id = v_payment.id
       AND estado = 'pendiente'
       AND store_id IS NULL;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment ticket could not be linked' USING ERRCODE = '40001';
    END IF;

    -- Any failure above or in the store trigger rolls back both records.
    RETURN pg_catalog.jsonb_build_object(
        'created', true,
        'store', pg_catalog.to_jsonb(v_store)
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_store_from_payment_ticket(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_store_from_payment_ticket(uuid, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_store_from_payment_ticket(uuid, text, jsonb) TO service_role;
