-- Estado persistente del ciclo de vida de suscripciones.
-- No tiene FK a stores: el manifiesto debe sobrevivir mientras se purgan los datos.
create table if not exists public.store_subscription_lifecycle (
  store_id text primary key,
  phase text not null default 'active'
    check (phase in ('active', 'paused_grace', 'purge_pending', 'purging', 'purged', 'purge_failed')),
  expiry_date date,
  grace_started_at timestamptz,
  grace_expires_at timestamptz,
  last_warning_at timestamptz,
  purge_started_at timestamptz,
  purged_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  last_error_code text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_store_subscription_lifecycle_due
  on public.store_subscription_lifecycle (phase, grace_expires_at);

alter table public.store_subscription_lifecycle enable row level security;
revoke all on public.store_subscription_lifecycle from anon, authenticated;
grant select, insert, update, delete on public.store_subscription_lifecycle to service_role;

-- Un único lease global impide que varias instancias procesen el ciclo a la vez.
create table if not exists public.subscription_worker_lock (
  lock_name text primary key,
  locked_by text,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

insert into public.subscription_worker_lock (lock_name)
values ('subscription_lifecycle')
on conflict (lock_name) do nothing;

alter table public.subscription_worker_lock enable row level security;
revoke all on public.subscription_worker_lock from anon, authenticated;
grant select, insert, update, delete on public.subscription_worker_lock to service_role;

create or replace function public.acquire_subscription_worker_lock(
  p_worker_id text,
  p_lease_seconds integer default 240
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected bigint := 0;
begin
  if p_worker_id is null or length(p_worker_id) < 1 or length(p_worker_id) > 120
     or p_lease_seconds < 30 or p_lease_seconds > 900 then
    raise exception 'invalid_worker_lease';
  end if;

  update public.subscription_worker_lock
     set locked_by = p_worker_id,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         updated_at = now()
   where lock_name = 'subscription_lifecycle'
     and (locked_until is null or locked_until <= now() or locked_by = p_worker_id);

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.acquire_subscription_worker_lock(text, integer) from public, anon, authenticated;
grant execute on function public.acquire_subscription_worker_lock(text, integer) to service_role;

create or replace function public.release_subscription_worker_lock(p_worker_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected bigint := 0;
begin
  update public.subscription_worker_lock
     set locked_by = null, locked_until = null, updated_at = now()
   where lock_name = 'subscription_lifecycle' and locked_by = p_worker_id;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.release_subscription_worker_lock(text) from public, anon, authenticated;
grant execute on function public.release_subscription_worker_lock(text) to service_role;
