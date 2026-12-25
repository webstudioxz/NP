-- After completing a courier delivery, dispatch the oldest ready order
-- to the first courier already waiting in this store's FIFO queue.
-- The completion, queue re-entry, and next dispatch share one transaction
-- and the same per-store advisory lock.

CREATE OR REPLACE FUNCTION public.complete_courier_delivery_and_requeue(
  p_store_id varchar,
  p_delivery_id uuid
)
RETURNS TABLE (new_queue_entry_id bigint, entered_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_delivery public.courier_deliveries%ROWTYPE;
  v_courier public.store_couriers%ROWTYPE;
  v_queue public.courier_queue%ROWTYPE;
  v_order_status text;
  v_next_order_id integer;
  v_dispatch_count integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_store_id IS NULL OR p_delivery_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT d.* INTO v_delivery
  FROM public.courier_deliveries AS d
  WHERE d.id = p_delivery_id AND d.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DELIVERY_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002'; END IF;
  IF v_delivery.status <> 'in_transit' OR v_delivery.started_at IS NULL THEN
    RAISE EXCEPTION 'DELIVERY_NOT_IN_TRANSIT' USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = v_delivery.courier_id AND c.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COURIER_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002'; END IF;

  -- Complete the customer order in the same transaction as the delivery.
  -- If a bulk order reset detached it, preserve the GPS/delivery history.
  IF v_delivery.order_id IS NOT NULL THEN
    UPDATE public.orders
    SET estado = 'entregado', updated_at = v_now
    WHERE id = v_delivery.order_id
      AND tienda = p_store_id
      AND estado IN ('listo_para_recoger', 'enviado');

    IF NOT FOUND THEN
      SELECT o.estado::text INTO v_order_status
      FROM public.orders AS o
      WHERE o.id = v_delivery.order_id AND o.tienda = p_store_id
      FOR UPDATE;
      IF NOT FOUND OR v_order_status IS DISTINCT FROM 'entregado' THEN
        RAISE EXCEPTION 'ORDER_NOT_READY_TO_COMPLETE' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  UPDATE public.courier_deliveries
  SET status = 'delivered', delivered_at = v_now, ended_at = v_now, updated_at = v_now
  WHERE id = p_delivery_id AND store_id = p_store_id;

  UPDATE public.courier_queue
  SET status = 'completed', exited_at = v_now
  WHERE courier_id = v_delivery.courier_id
    AND store_id = p_store_id AND status = 'assigned';

  -- The courier returns at the tail of the queue, never ahead of couriers
  -- who were already waiting. Suspended/offline couriers are not requeued.
  IF v_courier.is_active IS TRUE AND v_courier.status <> 'suspended' THEN
    UPDATE public.store_couriers
    SET status = 'waiting', updated_at = v_now
    WHERE id = v_delivery.courier_id AND store_id = p_store_id;

    INSERT INTO public.courier_queue (store_id, courier_id, status, entered_at)
    VALUES (p_store_id, v_delivery.courier_id, 'waiting', v_now)
    RETURNING * INTO v_queue;

    INSERT INTO public.courier_events (store_id, courier_id, delivery_id, event_type, occurred_at, metadata)
    VALUES (p_store_id, v_delivery.courier_id, p_delivery_id, 'queue_joined', v_now,
      pg_catalog.jsonb_build_object('reason', 'delivery_completed', 'queue_entry_id', v_queue.id));

    RETURN QUERY SELECT v_queue.id, v_queue.entered_at;
  ELSE
    UPDATE public.store_couriers
    SET status = CASE WHEN status = 'suspended' THEN 'suspended'
                         WHEN is_active IS TRUE THEN 'available' ELSE 'offline' END,
        updated_at = v_now
    WHERE id = v_delivery.courier_id AND store_id = p_store_id;
  END IF;

  INSERT INTO public.courier_events (store_id, courier_id, delivery_id, event_type, occurred_at)
  VALUES (p_store_id, v_delivery.courier_id, p_delivery_id, 'delivery_delivered', v_now);

  -- Fill available waiting couriers in FIFO order, one active delivery each.
  -- Stop as soon as there are no ready orders or no waiting couriers.
  LOOP
    SELECT o.id INTO v_next_order_id
    FROM public.orders AS o
    WHERE o.tienda = p_store_id
      AND o.estado = 'listo_para_recoger'
      AND NOT EXISTS (
        SELECT 1
        FROM public.courier_deliveries AS active_delivery
        WHERE active_delivery.store_id = p_store_id
          AND active_delivery.order_id = o.id
          AND active_delivery.status IN ('assigned', 'picked_up', 'in_transit')
      )
    ORDER BY o.created_at ASC NULLS LAST, o.id ASC
    FOR UPDATE OF o SKIP LOCKED
    LIMIT 1;

    EXIT WHEN NOT FOUND;

    PERFORM 1
    FROM public.assign_next_courier(p_store_id, v_next_order_id);
    GET DIAGNOSTICS v_dispatch_count = ROW_COUNT;
    -- No waiting courier: leave this order ready and stop without retrying it.
    EXIT WHEN v_dispatch_count = 0;
  END LOOP;
END;
$function$;

-- Preserve the trusted-server-only execution boundary.
REVOKE ALL ON FUNCTION public.complete_courier_delivery_and_requeue(varchar, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_courier_delivery_and_requeue(varchar, uuid)
  TO service_role;
