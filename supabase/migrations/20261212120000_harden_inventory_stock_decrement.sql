-- Harden inventory decrements against invalid quantities and concurrent overselling.
-- Preserve the existing function signature, SECURITY DEFINER mode, search_path and grants.

ALTER TABLE public.inventory
    ADD CONSTRAINT inventory_stock_nonnegative_check
    CHECK (stock >= 0) NOT VALID;

ALTER TABLE public.inventory
    VALIDATE CONSTRAINT inventory_stock_nonnegative_check;

CREATE OR REPLACE FUNCTION public.decrement_stock(
    p_variant_id integer,
    p_quantity integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_updated_rows integer;
BEGIN
    IF p_variant_id IS NULL OR p_variant_id <= 0 THEN
        RAISE EXCEPTION 'Invalid inventory variant id'
            USING ERRCODE = '22023';
    END IF;

    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Quantity must be a positive integer'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.inventory
       SET stock = stock - p_quantity,
           updated_at = pg_catalog.now()
     WHERE id = p_variant_id
       AND stock >= p_quantity;

    GET DIAGNOSTICS v_updated_rows = ROW_COUNT;

    IF v_updated_rows = 1 THEN
        RETURN;
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM public.inventory
         WHERE id = p_variant_id
    ) THEN
        RAISE EXCEPTION 'Inventory variant not found'
            USING ERRCODE = 'P0002';
    END IF;

    RAISE EXCEPTION 'Insufficient inventory stock'
        USING ERRCODE = '23514';
END;
$function$;
