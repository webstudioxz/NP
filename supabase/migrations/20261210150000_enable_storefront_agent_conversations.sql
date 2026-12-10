-- Public storefront conversations use a separate visitor token and remain owned by the store owner.
alter table public.store_agents
  add column if not exists web_chat_enabled boolean not null default false;

alter table public.agent_conversations
  drop constraint if exists agent_conversations_channel_check;
alter table public.agent_conversations
  add constraint agent_conversations_channel_check
  check (channel = any (array['internal_test'::text, 'storefront_web'::text]));

create table if not exists public.agent_visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id varchar(80) not null references public.stores(id) on delete cascade,
  agent_id uuid not null references public.store_agents(agent_id) on delete cascade,
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  token_hash varchar(64) not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  window_started_at timestamptz not null default now(),
  window_message_count integer not null default 0 check (window_message_count between 0 and 20),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists agent_visitor_sessions_store_created_idx
  on public.agent_visitor_sessions (store_id, created_at desc);
create index if not exists agent_visitor_sessions_expiry_idx
  on public.agent_visitor_sessions (expires_at);

alter table public.agent_visitor_sessions enable row level security;
revoke all on public.agent_visitor_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.agent_visitor_sessions to service_role;

create or replace function public.consume_agent_visitor_message_quota(
  p_session_id uuid,
  p_store_id varchar,
  p_token_hash varchar
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  claimed_id uuid;
begin
  update public.agent_visitor_sessions
  set
    window_message_count = case
      when window_started_at <= now() - interval '1 minute' then 1
      else window_message_count + 1
    end,
    window_started_at = case
      when window_started_at <= now() - interval '1 minute' then now()
      else window_started_at
    end,
    last_activity_at = now()
  where id = p_session_id
    and store_id = p_store_id
    and token_hash = p_token_hash
    and expires_at > now()
    and (
      window_started_at <= now() - interval '1 minute'
      or window_message_count < 20
    )
  returning id into claimed_id;
  return claimed_id is not null;
end;
$$;

revoke all on function public.consume_agent_visitor_message_quota(uuid, varchar, varchar) from public, anon, authenticated;
grant execute on function public.consume_agent_visitor_message_quota(uuid, varchar, varchar) to service_role;