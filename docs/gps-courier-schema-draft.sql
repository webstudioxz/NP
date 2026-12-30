-- GPS / courier foundation draft for review.
-- Draft only: do not apply to production until reviewed and promoted to a CLI-generated migration.

CREATE TABLE public.store_couriers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id varchar(80) NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  phone text CHECK (phone IS NULL OR length(phone) <= 32),
  status text NOT NULL DEFAULT 'offline'
    CHECK (status IN ('offline', 'available', 'waiting', 'busy', 'suspended')),
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_couriers_store_id_id_key UNIQUE (store_id, id)
);

CREATE INDEX idx_store_couriers_store_status
  ON public.store_couriers (store_id, status, created_at);

-- Browser sessions for couriers are separate from POS workers/sessions.
-- Only a SHA-256 token digest is stored; raw bearer tokens are returned once by the trusted API.
CREATE TABLE public.courier_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id varchar(80) NOT NULL,
  courier_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE
    CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT courier_sessions_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT courier_sessions_store_courier_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE CASCADE
);

CREATE INDEX idx_courier_sessions_active
  ON public.courier_sessions (store_id, courier_id, expires_at DESC)
  WHERE revoked_at IS NULL;

-- Sessions are server-only: never readable or writable directly from browser roles.
ALTER TABLE public.courier_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.courier_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.courier_sessions TO service_role;

-- One-time owner-issued links. Only the digest is stored; the raw link token
-- must be shown to the owner once and delivered to the courier out-of-band.
CREATE TABLE public.courier_access_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id varchar(80) NOT NULL,
  courier_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE
    CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT courier_access_links_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT courier_access_links_store_courier_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE CASCADE
);

CREATE INDEX idx_courier_access_links_active
  ON public.courier_access_links (store_id, courier_id, expires_at DESC)
  WHERE used_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.courier_access_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.courier_access_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.courier_access_links TO service_role;

-- Redeem and create the courier session in one transaction. The API supplies
-- only SHA-256 digests; the browser never calls this privileged RPC directly.
CREATE OR REPLACE FUNCTION public.redeem_courier_access_link(
  p_link_token_hash char(64),
  p_session_token_hash char(64),
  p_session_expires_at timestamptz
)
RETURNS TABLE (
  session_id uuid,
  store_id varchar,
  courier_id uuid,
  session_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_link public.courier_access_links%ROWTYPE;
  v_courier public.store_couriers%ROWTYPE;
  v_session_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_link_token_hash IS NULL OR p_link_token_hash !~ '^[a-f0-9]{64}$'
     OR p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$'
     OR p_session_expires_at IS NULL
     OR p_session_expires_at <= v_now
     OR p_session_expires_at > v_now + interval '12 hours' THEN
    RAISE EXCEPTION 'INVALID_COURIER_SESSION_INPUT' USING ERRCODE = '22023';
  END IF;

  SELECT l.* INTO v_link
  FROM public.courier_access_links AS l
  WHERE l.token_hash = p_link_token_hash
    AND l.used_at IS NULL
    AND l.revoked_at IS NULL
    AND l.expires_at > v_now
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_ACCESS_LINK_INVALID_OR_EXPIRED' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = v_link.courier_id
    AND c.store_id = v_link.store_id
  FOR UPDATE;
  IF NOT FOUND OR v_courier.is_active IS NOT TRUE OR v_courier.status = 'suspended' THEN
    RAISE EXCEPTION 'COURIER_NOT_ACTIVE' USING ERRCODE = '42501';
  END IF;

  UPDATE public.courier_access_links
  SET used_at = v_now
  WHERE id = v_link.id AND used_at IS NULL AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_ACCESS_LINK_ALREADY_USED' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.courier_sessions
    (store_id, courier_id, token_hash, created_at, expires_at, last_seen_at)
  VALUES
    (v_link.store_id, v_link.courier_id, p_session_token_hash,
     v_now, p_session_expires_at, v_now)
  RETURNING id INTO v_session_id;

  RETURN QUERY SELECT v_session_id, v_link.store_id, v_link.courier_id, p_session_expires_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_courier_access_link(char, char, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_courier_access_link(char, char, timestamptz)
  TO service_role;

CREATE TABLE public.courier_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id varchar(80) NOT NULL,
  courier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'assigned', 'left', 'completed')),
  entered_at timestamptz NOT NULL DEFAULT now(),
  assigned_at timestamptz,
  exited_at timestamptz,
  CONSTRAINT courier_queue_courier_store_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE CASCADE,
  CONSTRAINT courier_queue_time_order_check
    CHECK (
      (assigned_at IS NULL OR assigned_at >= entered_at)
      AND (exited_at IS NULL OR exited_at >= entered_at)
    )
);

-- A courier can have only one current queue membership or assignment.
CREATE UNIQUE INDEX uq_courier_queue_one_active_membership
  ON public.courier_queue (courier_id)
  WHERE status IN ('waiting', 'assigned');

-- FIFO order is server-generated from entered_at and the identity tie-breaker.
CREATE INDEX idx_courier_queue_fifo
  ON public.courier_queue (store_id, entered_at, id)
  WHERE status = 'waiting';

CREATE TABLE public.courier_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id varchar(80) NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  -- Preserve delivery and GPS history if the store owner resets/deletes orders.
  order_id integer REFERENCES public.orders(id) ON DELETE SET NULL (order_id),
  courier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned', 'picked_up', 'in_transit', 'delivered', 'failed', 'cancelled')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  picked_up_at timestamptz,
  started_at timestamptz,
  delivered_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT courier_deliveries_store_id_id_key UNIQUE (store_id, id),
  -- A courier with delivery history must be archived, not physically deleted.
  -- This preserves deliveries and their GPS route; store deletion still cascades.
  CONSTRAINT courier_deliveries_courier_store_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT courier_deliveries_time_order_check
    CHECK (
      (picked_up_at IS NULL OR picked_up_at >= assigned_at)
      AND (started_at IS NULL OR (picked_up_at IS NOT NULL AND started_at >= picked_up_at))
      AND (delivered_at IS NULL OR (started_at IS NOT NULL AND delivered_at >= started_at))
      AND (ended_at IS NULL OR ended_at >= assigned_at)
    )
);

-- A store order and a courier can each have at most one active delivery.
CREATE UNIQUE INDEX uq_courier_deliveries_one_active_order
  ON public.courier_deliveries (order_id)
  WHERE status IN ('assigned', 'picked_up', 'in_transit');

CREATE UNIQUE INDEX uq_courier_deliveries_one_active_courier
  ON public.courier_deliveries (courier_id)
  WHERE status IN ('assigned', 'picked_up', 'in_transit');

CREATE INDEX idx_courier_deliveries_store_created
  ON public.courier_deliveries (store_id, created_at DESC);

-- orders.id is globally unique, but its tienda value must match store_id.
CREATE OR REPLACE FUNCTION public.validate_courier_delivery_store()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_order_store text;
BEGIN
  -- An order may later be removed by the store's reset function. Keep its
  -- delivery/GPS history detached rather than deleting the route.
  IF NEW.order_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT o.tienda INTO v_order_store
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;

  IF v_order_store IS NULL OR v_order_store <> NEW.store_id THEN
    RAISE EXCEPTION 'COURIER_DELIVERY_ORDER_STORE_MISMATCH'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_courier_delivery_store() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_validate_courier_delivery_store
BEFORE INSERT OR UPDATE OF store_id, order_id
ON public.courier_deliveries
FOR EACH ROW
EXECUTE FUNCTION public.validate_courier_delivery_store();

CREATE TABLE public.courier_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id varchar(80) NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  courier_id uuid,
  delivery_id uuid,
  event_type text NOT NULL CHECK (event_type IN (
    'courier_created',
    'courier_updated',
    'courier_suspended',
    'courier_reactivated',
    'courier_deleted',
    'queue_joined',
    'queue_left',
    'delivery_assigned',
    'delivery_picked_up',
    'delivery_started',
    'delivery_delivered',
    'delivery_failed',
    'gps_disconnected',
    'gps_reconnected'
  )),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT courier_events_courier_store_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE SET NULL (courier_id),
  CONSTRAINT courier_events_delivery_store_fk
    FOREIGN KEY (store_id, delivery_id)
    REFERENCES public.courier_deliveries (store_id, id)
    ON DELETE SET NULL (delivery_id)
);

CREATE INDEX idx_courier_events_store_time
  ON public.courier_events (store_id, occurred_at DESC, id DESC);

-- RLS ownership helper. The original draft referenced this function without
-- defining it; create it explicitly so a fresh database can apply the schema.
-- SECURITY DEFINER is limited to this ownership predicate and uses a fixed path.
CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.user_owns_store(p_store_id varchar)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.stores AS s
    WHERE s.id = p_store_id
      AND s.owner_id = (SELECT auth.uid())
  );
$function$;

REVOKE ALL ON FUNCTION private.user_owns_store(varchar) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.user_owns_store(varchar) TO authenticated;

-- All four tables are private to the application. Owners can read only their store.
ALTER TABLE public.store_couriers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.store_couriers, public.courier_queue,
  public.courier_deliveries, public.courier_events
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.store_couriers, public.courier_queue,
  public.courier_deliveries, public.courier_events
TO authenticated;

GRANT ALL ON public.store_couriers, public.courier_queue,
  public.courier_deliveries, public.courier_events
TO service_role;

GRANT USAGE, SELECT ON SEQUENCE public.courier_queue_id_seq,
  public.courier_events_id_seq TO service_role;

CREATE POLICY store_couriers_owner_select
  ON public.store_couriers FOR SELECT TO authenticated
  USING ((SELECT private.user_owns_store(store_id)));

CREATE POLICY courier_queue_owner_select
  ON public.courier_queue FOR SELECT TO authenticated
  USING ((SELECT private.user_owns_store(store_id)));

CREATE POLICY courier_deliveries_owner_select
  ON public.courier_deliveries FOR SELECT TO authenticated
  USING ((SELECT private.user_owns_store(store_id)));

CREATE POLICY courier_events_owner_select
  ON public.courier_events FOR SELECT TO authenticated
  USING ((SELECT private.user_owns_store(store_id)));


-- Atomic dispatch: call only from the trusted server using service_role.
-- The owner API must first verify the GPS/delivery add-on entitlement.
-- The order must already have estado = 'listo_para_recoger'.
CREATE OR REPLACE FUNCTION public.assign_next_courier(
  p_store_id varchar,
  p_order_id integer
)
RETURNS TABLE (delivery_id uuid, courier_id uuid, queue_entry_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order_state varchar;
  v_queue public.courier_queue%ROWTYPE;
  v_delivery_id uuid;
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0
     OR p_order_id IS NULL OR p_order_id <= 0 THEN
    RAISE EXCEPTION 'INVALID_DISPATCH_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Serialize dispatch decisions per store, including simultaneous ready orders.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT o.estado INTO v_order_state
  FROM public.orders AS o
  WHERE o.id = p_order_id AND o.tienda = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002';
  END IF;
  IF v_order_state IS DISTINCT FROM 'listo_para_recoger' THEN
    RAISE EXCEPTION 'ORDER_NOT_READY_FOR_PICKUP' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.courier_deliveries AS d
    WHERE d.order_id = p_order_id
      AND d.status IN ('assigned', 'picked_up', 'in_transit')
  ) THEN
    RAISE EXCEPTION 'ORDER_ALREADY_HAS_ACTIVE_DELIVERY' USING ERRCODE = '23505';
  END IF;

  -- FIFO uses server recorded entry time and identity; GPS distance never jumps the queue.
  SELECT q.* INTO v_queue
  FROM public.courier_queue AS q
  JOIN public.store_couriers AS c
    ON c.id = q.courier_id AND c.store_id = q.store_id
  WHERE q.store_id = p_store_id
    AND q.status = 'waiting'
    AND c.is_active IS TRUE
    AND c.status = 'waiting'
  ORDER BY q.entered_at ASC, q.id ASC
  FOR UPDATE OF q, c SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.courier_deliveries
    (store_id, order_id, courier_id, status, assigned_at)
  VALUES
    (p_store_id, p_order_id, v_queue.courier_id, 'assigned', pg_catalog.now())
  RETURNING id INTO v_delivery_id;

  UPDATE public.courier_queue
  SET status = 'assigned', assigned_at = pg_catalog.now()
  WHERE id = v_queue.id AND status = 'waiting';

  UPDATE public.store_couriers
  SET status = 'busy', updated_at = pg_catalog.now()
  WHERE id = v_queue.courier_id AND store_id = p_store_id
    AND is_active IS TRUE AND status = 'waiting';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COURIER_STATE_CHANGED_DURING_DISPATCH' USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.courier_events
    (store_id, courier_id, delivery_id, event_type, occurred_at, metadata)
  VALUES
    (p_store_id, v_queue.courier_id, v_delivery_id, 'delivery_assigned',
     pg_catalog.now(), pg_catalog.jsonb_build_object('queue_entry_id', v_queue.id));

  RETURN QUERY SELECT v_delivery_id, v_queue.courier_id, v_queue.id;
END;
$function$;

-- Do not expose the privileged dispatcher to browser roles.
REVOKE ALL ON FUNCTION public.assign_next_courier(varchar, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_next_courier(varchar, integer)
  TO service_role;


-- Queue lifecycle functions. Invoke only from trusted server code (service_role).
-- A row lock on the courier serializes join/leave/dispatch/completion for that courier.
CREATE OR REPLACE FUNCTION public.courier_join_queue(
  p_store_id varchar,
  p_courier_id uuid
)
RETURNS TABLE (queue_entry_id bigint, entered_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_courier public.store_couriers%ROWTYPE;
  v_queue public.courier_queue%ROWTYPE;
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0 OR p_courier_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_QUEUE_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = p_courier_id AND c.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND OR v_courier.is_active IS NOT TRUE OR v_courier.status = 'suspended' THEN
    RAISE EXCEPTION 'COURIER_NOT_ACTIVE_FOR_STORE' USING ERRCODE = '42501';
  END IF;

  SELECT q.* INTO v_queue
  FROM public.courier_queue AS q
  WHERE q.courier_id = p_courier_id AND q.status IN ('waiting', 'assigned')
  FOR UPDATE;
  IF FOUND THEN
    IF v_queue.store_id <> p_store_id OR v_queue.status = 'assigned' THEN
      RAISE EXCEPTION 'COURIER_ALREADY_ASSIGNED_OR_QUEUED' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_queue.id, v_queue.entered_at;
    RETURN;
  END IF;

  IF v_courier.status = 'busy' THEN
    RAISE EXCEPTION 'COURIER_HAS_ACTIVE_DELIVERY' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.courier_queue (store_id, courier_id, status, entered_at)
  VALUES (p_store_id, p_courier_id, 'waiting', pg_catalog.clock_timestamp())
  RETURNING * INTO v_queue;

  UPDATE public.store_couriers
  SET status = 'waiting', updated_at = pg_catalog.now()
  WHERE id = p_courier_id AND store_id = p_store_id;

  INSERT INTO public.courier_events (store_id, courier_id, event_type, occurred_at)
  VALUES (p_store_id, p_courier_id, 'queue_joined', pg_catalog.now());

  RETURN QUERY SELECT v_queue.id, v_queue.entered_at;
END;
$function$;

CREATE OR REPLACE FUNCTION public.courier_leave_queue(
  p_store_id varchar,
  p_courier_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_courier public.store_couriers%ROWTYPE;
  v_queue public.courier_queue%ROWTYPE;
BEGIN
  IF p_store_id IS NULL OR p_courier_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_QUEUE_INPUT' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );
  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = p_courier_id AND c.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COURIER_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002'; END IF;

  SELECT q.* INTO v_queue
  FROM public.courier_queue AS q
  WHERE q.courier_id = p_courier_id AND q.store_id = p_store_id AND q.status = 'waiting'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.courier_queue
  SET status = 'left', exited_at = pg_catalog.clock_timestamp()
  WHERE id = v_queue.id AND status = 'waiting';

  UPDATE public.store_couriers
  SET status = CASE WHEN status = 'suspended' THEN 'suspended'
                    WHEN is_active IS TRUE THEN 'available' ELSE 'offline' END,
      updated_at = pg_catalog.now()
  WHERE id = p_courier_id AND store_id = p_store_id AND status = 'waiting';

  INSERT INTO public.courier_events (store_id, courier_id, event_type, occurred_at)
  VALUES (p_store_id, p_courier_id, 'queue_left', pg_catalog.now());
  RETURN true;
END;
$function$;

-- Delivery completion and return-to-tail are one transaction. GPS tracking must stop
-- when this function commits; the caller must verify the delivery token/session first.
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

  -- Keep the customer/store order state in the same transaction as delivery completion.
  -- A reset may already have detached the order (order_id = NULL); in that case
  -- preserve the delivery/GPS history and complete the courier lifecycle normally.
  IF v_delivery.order_id IS NOT NULL THEN
    UPDATE public.orders
    SET estado = 'entregado', updated_at = v_now
    WHERE id = v_delivery.order_id
      AND tienda = p_store_id
      AND estado IN ('listo_para_recoger', 'enviado');

    IF NOT FOUND THEN
      -- Allow a previously completed order, but never overwrite an unrelated state.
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

  -- Close the old queue membership before creating a fresh FIFO turn.
  UPDATE public.courier_queue
  SET status = 'completed', exited_at = v_now
  WHERE courier_id = v_delivery.courier_id
    AND store_id = p_store_id AND status = 'assigned';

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
END;
$function$;

-- Pickup is a separate confirmation. It does not start GPS tracking.
-- The trusted API must validate the courier's short-lived session/token against this delivery.
CREATE OR REPLACE FUNCTION public.courier_confirm_pickup(
  p_store_id varchar,
  p_delivery_id uuid
)
RETURNS TABLE (delivery_id uuid, picked_up_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_delivery public.courier_deliveries%ROWTYPE;
  v_courier public.store_couriers%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0 OR p_delivery_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT d.* INTO v_delivery
  FROM public.courier_deliveries AS d
  WHERE d.id = p_delivery_id AND d.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DELIVERY_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002';
  END IF;
  IF v_delivery.status <> 'assigned' OR v_delivery.picked_up_at IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_NOT_AWAITING_PICKUP' USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = v_delivery.courier_id AND c.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND OR v_courier.is_active IS NOT TRUE OR v_courier.status <> 'busy' THEN
    RAISE EXCEPTION 'COURIER_NOT_ASSIGNED_TO_ACTIVE_DELIVERY' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.courier_queue AS q
    WHERE q.store_id = p_store_id
      AND q.courier_id = v_delivery.courier_id
      AND q.status = 'assigned'
  ) THEN
    RAISE EXCEPTION 'COURIER_ASSIGNMENT_QUEUE_MISSING' USING ERRCODE = '23514';
  END IF;

  UPDATE public.courier_deliveries
  SET status = 'picked_up', picked_up_at = v_now, updated_at = v_now
  WHERE id = p_delivery_id AND store_id = p_store_id;

  INSERT INTO public.courier_events
    (store_id, courier_id, delivery_id, event_type, occurred_at)
  VALUES
    (p_store_id, v_delivery.courier_id, p_delivery_id, 'delivery_picked_up', v_now);

  RETURN QUERY SELECT p_delivery_id, v_now;
END;
$function$;

-- GPS may begin only after this server-side transition succeeds.
-- The trusted API must validate the same courier session/token before calling.
CREATE OR REPLACE FUNCTION public.courier_start_delivery(
  p_store_id varchar,
  p_delivery_id uuid
)
RETURNS TABLE (delivery_id uuid, started_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_delivery public.courier_deliveries%ROWTYPE;
  v_courier public.store_couriers%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0 OR p_delivery_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_INPUT' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT d.* INTO v_delivery
  FROM public.courier_deliveries AS d
  WHERE d.id = p_delivery_id AND d.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DELIVERY_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002';
  END IF;
  IF v_delivery.status <> 'picked_up'
     OR v_delivery.picked_up_at IS NULL
     OR v_delivery.started_at IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_NOT_READY_TO_START' USING ERRCODE = '23514';
  END IF;

  SELECT c.* INTO v_courier
  FROM public.store_couriers AS c
  WHERE c.id = v_delivery.courier_id AND c.store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND OR v_courier.is_active IS NOT TRUE OR v_courier.status <> 'busy' THEN
    RAISE EXCEPTION 'COURIER_NOT_ASSIGNED_TO_ACTIVE_DELIVERY' USING ERRCODE = '42501';
  END IF;

  UPDATE public.courier_deliveries
  SET status = 'in_transit', started_at = v_now, updated_at = v_now
  WHERE id = p_delivery_id AND store_id = p_store_id;

  INSERT INTO public.courier_events
    (store_id, courier_id, delivery_id, event_type, occurred_at)
  VALUES
    (p_store_id, v_delivery.courier_id, p_delivery_id, 'delivery_started', v_now);

  RETURN QUERY SELECT p_delivery_id, v_now;
END;
$function$;

REVOKE ALL ON FUNCTION public.courier_confirm_pickup(varchar, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.courier_start_delivery(varchar, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.courier_confirm_pickup(varchar, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.courier_start_delivery(varchar, uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.courier_join_queue(varchar, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.courier_leave_queue(varchar, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_courier_delivery_and_requeue(varchar, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.courier_join_queue(varchar, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.courier_leave_queue(varchar, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_courier_delivery_and_requeue(varchar, uuid) TO service_role;


-- Atomic owner action: mark an order ready and dispatch the next FIFO courier.
-- The caller must verify store ownership and courier_gps entitlement before invoking.
-- This function runs with the trusted service_role caller's privileges and is never exposed to browser roles.
CREATE OR REPLACE FUNCTION public.mark_order_ready_and_assign_courier(
  p_store_id varchar,
  p_order_id integer
)
RETURNS TABLE (
  order_id integer,
  order_status text,
  delivery_id uuid,
  courier_id uuid,
  queue_entry_id bigint,
  assigned boolean
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_order_state text;
  v_delivery_id uuid;
  v_courier_id uuid;
  v_queue_entry_id bigint;
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0
     OR p_order_id IS NULL OR p_order_id <= 0 THEN
    RAISE EXCEPTION 'INVALID_DISPATCH_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Same per-store lock as queue join/leave/dispatch: simultaneous ready orders
  -- cannot bypass FIFO, even when two owners trigger the action together.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('courier-dispatch:' || p_store_id, 0)
  );

  SELECT o.estado::text INTO v_order_state
  FROM public.orders AS o
  WHERE o.id = p_order_id AND o.tienda = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND_FOR_STORE' USING ERRCODE = 'P0002';
  END IF;

  IF v_order_state IN ('pendiente', 'confirmado') THEN
    UPDATE public.orders
    SET estado = 'listo_para_recoger',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_order_id AND tienda = p_store_id;
    v_order_state := 'listo_para_recoger';
  ELSIF v_order_state IS DISTINCT FROM 'listo_para_recoger' THEN
    RAISE EXCEPTION 'ORDER_CANNOT_BE_MARKED_READY_FROM_CURRENT_STATE'
      USING ERRCODE = '23514';
  END IF;

  -- Idempotency: a retry returns the existing active assignment, never creates
  -- a second delivery or consumes another courier from the queue.
  SELECT d.id, d.courier_id, q.id
  INTO v_delivery_id, v_courier_id, v_queue_entry_id
  FROM public.courier_deliveries AS d
  LEFT JOIN public.courier_queue AS q
    ON q.store_id = d.store_id
   AND q.courier_id = d.courier_id
   AND q.status = 'assigned'
  WHERE d.store_id = p_store_id
    AND d.order_id = p_order_id
    AND d.status IN ('assigned', 'picked_up', 'in_transit')
  LIMIT 1;

  IF v_delivery_id IS NULL THEN
    SELECT a.delivery_id, a.courier_id, a.queue_entry_id
    INTO v_delivery_id, v_courier_id, v_queue_entry_id
    FROM public.assign_next_courier(p_store_id, p_order_id) AS a;
  END IF;

  RETURN QUERY SELECT
    p_order_id,
    'listo_para_recoger'::text,
    v_delivery_id,
    v_courier_id,
    v_queue_entry_id,
    v_delivery_id IS NOT NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_order_ready_and_assign_courier(varchar, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_order_ready_and_assign_courier(varchar, integer)
  TO service_role;


-- GPS route history. Coordinates are written only by the trusted server RPC;
-- browser roles cannot read or write this table directly.
CREATE TABLE public.courier_location_points (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id varchar(80) NOT NULL,
  delivery_id uuid NOT NULL,
  courier_id uuid NOT NULL,
  latitude numeric(10,7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(10,7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m numeric(8,2) NOT NULL CHECK (accuracy_m BETWEEN 0 AND 200),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  -- Route points belong to the store and are deleted with that store or its delivery.
  CONSTRAINT courier_location_delivery_fk
    FOREIGN KEY (store_id, delivery_id)
    REFERENCES public.courier_deliveries (store_id, id)
    ON DELETE CASCADE,
  -- Preserve route points when a courier is archived; hard deletion is restricted.
  CONSTRAINT courier_location_courier_fk
    FOREIGN KEY (store_id, courier_id)
    REFERENCES public.store_couriers (store_id, id)
    ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX idx_courier_location_delivery_time
  ON public.courier_location_points (store_id, delivery_id, recorded_at, id);

ALTER TABLE public.courier_location_points ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.courier_location_points FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.courier_location_points TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.courier_location_points_id_seq TO service_role;

-- A point is accepted only while this exact courier owns an in-transit delivery.
-- The row lock serializes concurrent requests and enforces a minimum 4-second interval.
CREATE OR REPLACE FUNCTION public.record_courier_location(
  p_store_id varchar,
  p_courier_id uuid,
  p_delivery_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision
)
RETURNS TABLE (recorded_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_delivery public.courier_deliveries%ROWTYPE;
  v_last_recorded timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_store_id IS NULL OR length(btrim(p_store_id)) = 0
     OR p_courier_id IS NULL OR p_delivery_id IS NULL
     OR p_latitude IS NULL OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude IS NULL OR p_longitude < -180 OR p_longitude > 180
     OR p_accuracy_m IS NULL OR p_accuracy_m < 0 OR p_accuracy_m > 200 THEN
    RAISE EXCEPTION 'INVALID_COURIER_LOCATION' USING ERRCODE = '22023';
  END IF;

  SELECT d.* INTO v_delivery
  FROM public.courier_deliveries AS d
  WHERE d.id = p_delivery_id
    AND d.store_id = p_store_id
    AND d.courier_id = p_courier_id
  FOR UPDATE;

  IF NOT FOUND OR v_delivery.status <> 'in_transit'
     OR v_delivery.started_at IS NULL OR v_delivery.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'COURIER_DELIVERY_NOT_TRACKABLE' USING ERRCODE = '42501';
  END IF;

  SELECT p.recorded_at INTO v_last_recorded
  FROM public.courier_location_points AS p
  WHERE p.store_id = p_store_id AND p.delivery_id = p_delivery_id
  ORDER BY p.recorded_at DESC, p.id DESC
  LIMIT 1;

  IF v_last_recorded IS NOT NULL AND v_now < v_last_recorded + interval '4 seconds' THEN
    RAISE EXCEPTION 'COURIER_LOCATION_RATE_LIMIT' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.courier_location_points
    (store_id, delivery_id, courier_id, latitude, longitude, accuracy_m, recorded_at)
  VALUES
    (p_store_id, p_delivery_id, p_courier_id,
     p_latitude, p_longitude, p_accuracy_m, v_now);

  RETURN QUERY SELECT v_now;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_courier_location(varchar, uuid, uuid, double precision, double precision, double precision)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_courier_location(varchar, uuid, uuid, double precision, double precision, double precision)
  TO service_role;
