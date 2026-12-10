create table if not exists public.communication_outbox (
  id bigint generated always as identity primary key,
  store_id varchar(80) not null,
  order_id integer not null,
  event_type text not null check (event_type in ('order.created')),
  channel text not null default 'orchestrator' check (channel in ('orchestrator')),
  status text not null default 'pending' check (status in ('pending','processing','completed','failed')),
  idempotency_key text not null unique,
  payload jsonb not null default '{}'::jsonb,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 20),
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  processed_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint communication_outbox_payload_object check (jsonb_typeof(payload) = 'object')
);

create index if not exists idx_communication_outbox_ready
  on public.communication_outbox (status, available_at, id)
  where status in ('pending','processing');

create index if not exists idx_communication_outbox_store_created
  on public.communication_outbox (store_id, created_at desc);

alter table public.communication_outbox enable row level security;
revoke all on public.communication_outbox from public, anon, authenticated;
grant select, insert, update, delete on public.communication_outbox to service_role;
grant usage, select on sequence public.communication_outbox_id_seq to service_role;

create or replace function public.enqueue_order_created_event()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.communication_outbox (
    store_id, order_id, event_type, channel, status, idempotency_key, payload
  ) values (
    new.tienda,
    new.id,
    'order.created',
    'orchestrator',
    'pending',
    'order:' || new.id::text || ':created',
    jsonb_build_object('order_id', new.id, 'store_id', new.tienda)
  )
  on conflict (idempotency_key) do nothing;

  return new;
end;
$$;

revoke all on function public.enqueue_order_created_event() from public, anon, authenticated;

drop trigger if exists trg_orders_enqueue_communication_event on public.orders;
create trigger trg_orders_enqueue_communication_event
after insert on public.orders
for each row execute function public.enqueue_order_created_event();
