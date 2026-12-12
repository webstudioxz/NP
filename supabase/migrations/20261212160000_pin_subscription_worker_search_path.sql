-- Pin the SECURITY DEFINER worker functions to trusted schemas.
-- Keep signatures, lease behavior, and service_role-only execution unchanged.

create or replace function public.acquire_subscription_worker_lock(
  p_worker_id text,
  p_lease_seconds integer default 240
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  affected bigint := 0;
begin
  if p_worker_id is null
     or pg_catalog.length(p_worker_id) < 1
     or pg_catalog.length(p_worker_id) > 120
     or p_lease_seconds < 30
     or p_lease_seconds > 900 then
    raise exception 'invalid_worker_lease';
  end if;

  update public.subscription_worker_lock
     set locked_by = p_worker_id,
         locked_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
         updated_at = pg_catalog.now()
   where lock_name = 'subscription_lifecycle'
     and (locked_until is null or locked_until <= pg_catalog.now() or locked_by = p_worker_id);

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.release_subscription_worker_lock(p_worker_id text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  affected bigint := 0;
begin
  update public.subscription_worker_lock
     set locked_by = null,
         locked_until = null,
         updated_at = pg_catalog.now()
   where lock_name = 'subscription_lifecycle'
     and locked_by = p_worker_id;

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.acquire_subscription_worker_lock(text, integer) from public, anon, authenticated;
grant execute on function public.acquire_subscription_worker_lock(text, integer) to service_role;

revoke all on function public.release_subscription_worker_lock(text) from public, anon, authenticated;
grant execute on function public.release_subscription_worker_lock(text) to service_role;
