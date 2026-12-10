create table if not exists public.communication_deliveries (
  id bigint generated always as identity primary key,
  outbox_id bigint not null references public.communication_outbox(id) on delete cascade,
  store_id varchar(80) not null,
  order_id integer not null,
  channel text not null check (channel in ('owner_push','whatsapp_manual','whatsapp_cloud')),
  status text not null default 'pending' check (status in ('pending','processing','sent','partial','failed','skipped','prepared','opened')),
  idempotency_key text not null unique,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  target_count integer not null default 0 check (target_count >= 0),
  success_count integer not null default 0 check (success_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint communication_deliveries_counts_valid check (
    success_count <= target_count and failed_count <= target_count
  )
);

create unique index if not exists idx_communication_deliveries_outbox_channel
  on public.communication_deliveries(outbox_id, channel);
create index if not exists idx_communication_deliveries_store_created
  on public.communication_deliveries(store_id, created_at desc);
create index if not exists idx_communication_deliveries_status_updated
  on public.communication_deliveries(status, updated_at desc);

alter table public.communication_deliveries enable row level security;
revoke all on public.communication_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.communication_deliveries to service_role;
grant usage, select on sequence public.communication_deliveries_id_seq to service_role;
