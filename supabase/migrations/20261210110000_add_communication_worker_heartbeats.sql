-- Estado operativo del consumidor de comunicaciones para el panel Centinela.
create table if not exists public.communication_worker_heartbeats (
  worker_id text primary key check (worker_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
  status text not null check (status in ('active','stopped')),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_communication_worker_heartbeats_seen
  on public.communication_worker_heartbeats (status, last_seen_at desc);

alter table public.communication_worker_heartbeats enable row level security;
revoke all on public.communication_worker_heartbeats from public, anon, authenticated;
grant select, insert, update, delete on public.communication_worker_heartbeats to service_role;
