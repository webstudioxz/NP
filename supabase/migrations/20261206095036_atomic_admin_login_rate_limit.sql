-- Atomic, server-only rate limiting for the central admin login.
-- Keep these limits aligned with src/controllers/authController.js.
create index if not exists idx_failed_attempts_admin_login_ip_created
  on public.failed_attempts (ip, created_at)
  where action = 'admin_login_failed';

create index if not exists idx_failed_attempts_admin_login_created
  on public.failed_attempts (created_at)
  where action = 'admin_login_failed';

create or replace function public.record_admin_login_attempt(
  p_ip text,
  p_password_valid boolean,
  p_details jsonb default '{}'::jsonb
)
returns table (
  allowed boolean,
  retry_after_seconds integer,
  attempts_remaining integer,
  limit_scope text
)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_ip_count integer := 0;
  v_ip_first timestamptz;
  v_global_count integer := 0;
  v_global_first timestamptz;
  v_retry integer;
begin
  if p_ip is null or pg_catalog.length(p_ip) = 0 or pg_catalog.length(p_ip) > 64
     or p_password_valid is null then
    raise exception 'Invalid login attempt parameters';
  end if;

  -- A transaction-scoped lock makes the IP and global counters atomic
  -- across requests, processes, and Render instances.
  perform pg_catalog.pg_advisory_xact_lock(178344121, 1);

  select pg_catalog.count(*)::integer, pg_catalog.min(f.created_at)
    into v_ip_count, v_ip_first
    from public.failed_attempts as f
   where f.ip = p_ip
     and f.action = 'admin_login_failed'
     and f.created_at >= v_now - interval '15 minutes';

  if v_ip_count >= 5 then
    v_retry := greatest(
      1,
      ceil(extract(epoch from (v_ip_first + interval '15 minutes' - v_now)))::integer
    );
    return query select false, v_retry, 0, 'ip'::text;
    return;
  end if;

  select pg_catalog.count(*)::integer, pg_catalog.min(f.created_at)
    into v_global_count, v_global_first
    from public.failed_attempts as f
   where f.action = 'admin_login_failed'
     and f.created_at >= v_now - interval '15 minutes';

  -- The global cap slows distributed guessing without blocking a valid password.
  if not p_password_valid and v_global_count >= 50 then
    v_retry := greatest(
      1,
      ceil(extract(epoch from (v_global_first + interval '15 minutes' - v_now)))::integer
    );
    return query select false, v_retry, 0, 'global'::text;
    return;
  end if;

  if p_password_valid then
    delete from public.failed_attempts
     where ip = p_ip
       and action = 'admin_login_failed';

    return query select true, 0, 5, 'none'::text;
    return;
  end if;

  insert into public.failed_attempts (ip, action, details, created_at)
  values (p_ip, 'admin_login_failed', coalesce(p_details, '{}'::jsonb), v_now);

  return query select true, 0, greatest(0, 4 - v_ip_count), 'none'::text;
end;
$function$;

-- Only the backend service role may invoke this function.
revoke all on function public.record_admin_login_attempt(text, boolean, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_admin_login_attempt(text, boolean, jsonb)
  to service_role;
