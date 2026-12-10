-- Atomic lease-based queue operations for the Centinela communication worker.
-- Only service_role can claim, complete, or fail queue events.

create or replace function public.claim_communication_outbox_event(
  p_worker_id text,
  p_lease_seconds integer default 120
)
returns setof public.communication_outbox
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_worker_id is null or p_worker_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'INVALID_WORKER_ID' using errcode = '22023';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 300 then
    raise exception 'INVALID_LEASE' using errcode = '22023';
  end if;

  update public.communication_outbox
  set status = 'failed',
      locked_at = null,
      locked_by = null,
      processed_at = coalesce(processed_at, now()),
      last_error_code = 'MAX_ATTEMPTS_EXCEEDED',
      updated_at = now()
  where attempt_count >= max_attempts
    and (
      (status = 'pending' and available_at <= now())
      or
      (status = 'processing' and (locked_at is null or locked_at <= now() - make_interval(secs => p_lease_seconds)))
    );

  return query
  with candidate as (
    select id
    from public.communication_outbox
    where attempt_count < max_attempts
      and (
        (status = 'pending' and available_at <= now())
        or
        (status = 'processing' and (locked_at is null or locked_at <= now() - make_interval(secs => p_lease_seconds)))
      )
    order by available_at asc, id asc
    for update skip locked
    limit 1
  )
  update public.communication_outbox as event
  set status = 'processing',
      attempt_count = event.attempt_count + 1,
      locked_at = now(),
      locked_by = p_worker_id,
      updated_at = now()
  from candidate
  where event.id = candidate.id
  returning event.*;
end;
$$;

create or replace function public.complete_communication_outbox_event(
  p_event_id bigint,
  p_worker_id text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_event_id is null or p_worker_id is null then
    raise exception 'INVALID_COMPLETION_INPUT' using errcode = '22023';
  end if;

  update public.communication_outbox
  set status = 'completed',
      processed_at = now(),
      locked_at = null,
      locked_by = null,
      last_error_code = null,
      updated_at = now()
  where id = p_event_id
    and status = 'processing'
    and locked_by = p_worker_id;

  return found;
end;
$$;

create or replace function public.fail_communication_outbox_event(
  p_event_id bigint,
  p_worker_id text,
  p_error_code text,
  p_retryable boolean default true
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  final_status text;
begin
  if p_event_id is null or p_worker_id is null then
    raise exception 'INVALID_FAILURE_INPUT' using errcode = '22023';
  end if;

  if p_error_code is null or p_error_code !~ '^[A-Z0-9_]{1,48}$' then
    p_error_code := 'PROCESSING_FAILED';
  end if;

  update public.communication_outbox
  set status = case
        when p_retryable and attempt_count < max_attempts then 'pending'
        else 'failed'
      end,
      available_at = case
        when p_retryable and attempt_count < max_attempts
          then now() + make_interval(secs => least(3600, 5 * power(2, greatest(attempt_count - 1, 0)))::integer)
        else available_at
      end,
      processed_at = case
        when p_retryable and attempt_count < max_attempts then null
        else now()
      end,
      locked_at = null,
      locked_by = null,
      last_error_code = p_error_code,
      updated_at = now()
  where id = p_event_id
    and status = 'processing'
    and locked_by = p_worker_id
  returning status into final_status;

  return final_status;
end;
$$;

revoke all on function public.claim_communication_outbox_event(text, integer) from public, anon, authenticated;
revoke all on function public.complete_communication_outbox_event(bigint, text) from public, anon, authenticated;
revoke all on function public.fail_communication_outbox_event(bigint, text, text, boolean) from public, anon, authenticated;

grant execute on function public.claim_communication_outbox_event(text, integer) to service_role;
grant execute on function public.complete_communication_outbox_event(bigint, text) to service_role;
grant execute on function public.fail_communication_outbox_event(bigint, text, text, boolean) to service_role;
