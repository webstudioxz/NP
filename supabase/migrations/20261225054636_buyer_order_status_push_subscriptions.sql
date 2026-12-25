-- Buyer order-status push: private subscriptions and durable status-change events.
-- No customer PII or tracking codes are stored in the outbox payload.

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_event_type_check;
ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_event_type_check
  CHECK (event_type IN (
    'order.created',
    'agent.message.received',
    'subscription.renewal.reminder',
    'order.status_changed'
  ));

ALTER TABLE public.communication_deliveries
  DROP CONSTRAINT IF EXISTS communication_deliveries_channel_check;
ALTER TABLE public.communication_deliveries
  ADD CONSTRAINT communication_deliveries_channel_check
  CHECK (channel IN ('owner_push', 'whatsapp_manual', 'whatsapp_cloud', 'buyer_push'));

CREATE TABLE IF NOT EXISTS public.order_push_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id varchar(80) NOT NULL,
  order_id integer NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent varchar(512),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_push_subscriptions_endpoint_https
    CHECK (endpoint ~ '^https://[^[:space:]]+$' AND length(endpoint) <= 2048),
  CONSTRAINT order_push_subscriptions_p256dh_valid
    CHECK (length(p256dh) BETWEEN 16 AND 256),
  CONSTRAINT order_push_subscriptions_auth_valid
    CHECK (length(auth) BETWEEN 8 AND 128),
  CONSTRAINT order_push_subscriptions_user_agent_valid
    CHECK (user_agent IS NULL OR length(user_agent) <= 512),
  CONSTRAINT order_push_subscriptions_order_endpoint_key UNIQUE (order_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_order_push_subscriptions_store_order
  ON public.order_push_subscriptions (store_id, order_id);

ALTER TABLE public.order_push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.order_push_subscriptions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.order_push_subscriptions_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.validate_order_push_subscription_store()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_store_id text;
BEGIN
  SELECT o.tienda INTO v_store_id
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;

  IF v_store_id IS NULL OR v_store_id <> NEW.store_id THEN
    RAISE EXCEPTION 'ORDER_PUSH_SUBSCRIPTION_STORE_MISMATCH'
      USING ERRCODE = '23514';
  END IF;

  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_order_push_subscription_store() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_order_push_subscription_store
  ON public.order_push_subscriptions;
CREATE TRIGGER trg_validate_order_push_subscription_store
BEFORE INSERT OR UPDATE OF store_id, order_id
ON public.order_push_subscriptions
FOR EACH ROW
EXECUTE FUNCTION public.validate_order_push_subscription_store();

CREATE OR REPLACE FUNCTION public.enqueue_order_status_changed_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF OLD.estado IS DISTINCT FROM NEW.estado
     AND NEW.estado IN ('confirmado', 'enviado', 'entregado') THEN
    INSERT INTO public.communication_outbox (
      store_id,
      order_id,
      event_type,
      channel,
      status,
      idempotency_key,
      payload
    ) VALUES (
      NEW.tienda,
      NEW.id,
      'order.status_changed',
      'orchestrator',
      'pending',
      'order:' || NEW.id::text || ':status:' || pg_catalog.gen_random_uuid()::text,
      pg_catalog.jsonb_build_object('status', NEW.estado)
    );
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enqueue_order_status_changed_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_enqueue_status_changed_event ON public.orders;
CREATE TRIGGER trg_orders_enqueue_status_changed_event
AFTER UPDATE OF estado ON public.orders
FOR EACH ROW
WHEN (OLD.estado IS DISTINCT FROM NEW.estado)
EXECUTE FUNCTION public.enqueue_order_status_changed_event();
