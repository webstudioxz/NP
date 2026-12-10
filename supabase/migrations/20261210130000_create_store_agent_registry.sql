create table if not exists public.store_agents (
  agent_id uuid primary key default gen_random_uuid(),
  store_id varchar(80) not null unique references public.stores(id) on delete cascade,
  status text not null default 'registered'
    check (status in ('registered', 'paused', 'suspended', 'disabled')),
  display_name varchar(80) not null,
  agent_version integer not null default 1 check (agent_version > 0),
  runtime_enabled boolean not null default false,
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object'),
  last_activity_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint store_agents_runtime_guard check (runtime_enabled = false)
);

create index if not exists idx_store_agents_status_updated
  on public.store_agents (status, updated_at desc);

alter table public.store_agents enable row level security;
revoke all on table public.store_agents from public, anon, authenticated;
grant select, insert, update, delete on table public.store_agents to service_role;

comment on table public.store_agents is
  'Registro de identidad y ciclo de vida por tienda. No almacena credenciales ni conversaciones; runtime permanece deshabilitado hasta integrar y verificar el agente.';
