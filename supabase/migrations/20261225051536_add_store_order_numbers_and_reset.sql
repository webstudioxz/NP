-- Numeración visible e independiente por tienda para pedidos.
-- Reutiliza order_counters, ya existente y vinculada a stores(id).
-- El identificador interno de orders permanece intacto.
ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS store_order_number bigint;

-- El contador es interno; mantenerlo fuera del acceso directo de clientes.
ALTER TABLE public.order_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.order_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.order_counters TO service_role;

-- Inicializar la numeración de pedidos existentes por tienda.
WITH numbered AS (
    SELECT id,
           row_number() OVER (
               PARTITION BY tienda
               ORDER BY created_at ASC NULLS FIRST, id ASC
           ) AS visible_number
    FROM public.orders
)
UPDATE public.orders AS target
SET store_order_number = numbered.visible_number
FROM numbered
WHERE target.id = numbered.id
  AND target.store_order_number IS NULL;

INSERT INTO public.order_counters (tienda, counter)
SELECT tienda, COALESCE(MAX(store_order_number), 0)::integer
FROM public.orders
GROUP BY tienda
ON CONFLICT (tienda) DO UPDATE
SET counter = GREATEST(public.order_counters.counter, EXCLUDED.counter),
    updated_at = now();

CREATE OR REPLACE FUNCTION public.assign_store_order_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF NEW.store_order_number IS NULL THEN
        INSERT INTO public.order_counters (tienda, counter)
        VALUES (NEW.tienda, 1)
        ON CONFLICT (tienda) DO UPDATE
        SET counter = public.order_counters.counter + 1,
            updated_at = now()
        RETURNING counter INTO NEW.store_order_number;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_assign_store_order_number ON public.orders;
CREATE TRIGGER trg_assign_store_order_number
BEFORE INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.assign_store_order_number();

-- El parámetro es el ID/slug almacenado en orders.tienda y stores.id.
-- El bloqueo serializa el borrado con las inserciones nuevas de esa tienda.
CREATE OR REPLACE FUNCTION public.delete_store_orders_and_reset_counter(p_store_id text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    deleted_count integer;
BEGIN
    IF p_store_id IS NULL OR p_store_id !~ '^[A-Za-z0-9_-]{1,80}$' THEN
        RAISE EXCEPTION 'INVALID_STORE_ID';
    END IF;

    INSERT INTO public.order_counters (tienda, counter)
    VALUES (p_store_id, 0)
    ON CONFLICT (tienda) DO NOTHING;

    PERFORM 1
    FROM public.order_counters
    WHERE tienda = p_store_id
    FOR UPDATE;

    DELETE FROM public.orders WHERE tienda = p_store_id;
    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    UPDATE public.order_counters
    SET counter = 0, updated_at = now()
    WHERE tienda = p_store_id;

    RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_store_orders_and_reset_counter(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_store_orders_and_reset_counter(text) TO service_role;
