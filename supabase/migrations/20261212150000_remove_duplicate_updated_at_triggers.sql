-- Remove duplicate updated_at triggers. Keep one equivalent trigger per table.
DROP TRIGGER IF EXISTS update_orders_updated_at ON public.orders;
DROP TRIGGER IF EXISTS update_products_updated_at ON public.products;
