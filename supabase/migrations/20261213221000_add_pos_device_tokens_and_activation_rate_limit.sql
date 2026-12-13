alter table public.pos_devices add column device_token_hash char(64) unique check (device_token_hash is null or device_token_hash ~ '^[a-f0-9]{64}$');
create table public.pos_activation_attempts (
 bucket_hash char(64) primary key check (bucket_hash ~ '^[a-f0-9]{64}$'), window_started_at timestamptz not null,
 attempt_count integer not null default 0 check (attempt_count >= 0), blocked_until timestamptz, updated_at timestamptz not null default now()
);
alter table public.pos_activation_attempts enable row level security;
revoke all on public.pos_activation_attempts from anon,authenticated,public;
grant all on public.pos_activation_attempts to service_role;
create or replace function public.consume_pos_activation_attempt(p_bucket_hash text,p_now timestamptz default now()) returns boolean
language plpgsql security definer set search_path = pg_catalog,public as $$
declare v_record public.pos_activation_attempts%rowtype;
begin
 if p_bucket_hash !~ '^[a-f0-9]{64}$' then return false; end if;
 insert into public.pos_activation_attempts(bucket_hash,window_started_at,attempt_count,blocked_until,updated_at) values(p_bucket_hash,p_now,1,null,p_now)
 on conflict(bucket_hash) do update set
 window_started_at=case when public.pos_activation_attempts.window_started_at <= p_now-interval '15 minutes' then p_now else public.pos_activation_attempts.window_started_at end,
 attempt_count=case when public.pos_activation_attempts.window_started_at <= p_now-interval '15 minutes' then 1 else public.pos_activation_attempts.attempt_count+1 end,
 blocked_until=case when public.pos_activation_attempts.blocked_until > p_now then public.pos_activation_attempts.blocked_until when public.pos_activation_attempts.window_started_at <= p_now-interval '15 minutes' then null when public.pos_activation_attempts.attempt_count+1 >= 8 then p_now+interval '15 minutes' else null end,
 updated_at=p_now returning * into v_record;
 return v_record.blocked_until is null and v_record.attempt_count <= 8;
end; $$;
revoke execute on function public.consume_pos_activation_attempt(text,timestamptz) from public,anon,authenticated;
grant execute on function public.consume_pos_activation_attempt(text,timestamptz) to service_role;
