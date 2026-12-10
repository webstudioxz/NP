create table if not exists public.agent_conversations (
  id uuid primary key default gen_random_uuid(),
  store_id varchar(80) not null references public.stores(id) on delete cascade,
  agent_id uuid not null references public.store_agents(agent_id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null default 'internal_test' check (channel = 'internal_test'),
  status text not null default 'active' check (status in ('active','closed')),
  title varchar(120) not null default 'Prueba de conversación',
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists agent_conversations_store_activity_idx
  on public.agent_conversations (store_id, last_message_at desc nulls last, created_at desc);
create index if not exists agent_conversations_agent_activity_idx
  on public.agent_conversations (agent_id, last_message_at desc nulls last);

create table if not exists public.agent_messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  store_id varchar(80) not null references public.stores(id) on delete cascade,
  agent_id uuid not null references public.store_agents(agent_id) on delete cascade,
  request_id uuid not null,
  sender_role text not null check (sender_role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 3000),
  intent varchar(60),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  unique (conversation_id, request_id, sender_role)
);

create index if not exists agent_messages_conversation_created_idx
  on public.agent_messages (conversation_id, created_at asc, id asc);
create index if not exists agent_messages_store_created_idx
  on public.agent_messages (store_id, created_at desc);

alter table public.agent_conversations enable row level security;
alter table public.agent_messages enable row level security;

revoke all on table public.agent_conversations from public, anon, authenticated;
revoke all on table public.agent_messages from public, anon, authenticated;
grant select, insert, update, delete on table public.agent_conversations to service_role;
grant select, insert, update, delete on table public.agent_messages to service_role;
