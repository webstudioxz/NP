create table public.pos_devices (
 id uuid primary key default gen_random_uuid(), store_id varchar not null references public.stores(id) on delete cascade,
 device_name varchar(120) not null default 'Dispositivo POS', status text not null default 'active' check (status in ('active','revoked')),
 activated_at timestamptz not null default now(), last_seen_at timestamptz, revoked_at timestamptz,
 revoked_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 constraint pos_devices_revocation_state check ((status = 'active' and revoked_at is null) or (status = 'revoked' and revoked_at is not null))
);
create index pos_devices_store_status_idx on public.pos_devices(store_id,status,created_at desc);
create table public.pos_activation_codes (
 id uuid primary key default gen_random_uuid(), store_id varchar not null references public.stores(id) on delete cascade,
 owner_user_id uuid not null references auth.users(id) on delete cascade, code_hash char(64) not null unique check (code_hash ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz not null, used_at timestamptz, activated_device_id uuid references public.pos_devices(id) on delete set null,
 created_at timestamptz not null default now(), constraint pos_activation_use_state check ((used_at is null and activated_device_id is null) or (used_at is not null and activated_device_id is not null))
);
create index pos_activation_store_created_idx on public.pos_activation_codes(store_id,created_at desc);
create index pos_activation_expiry_idx on public.pos_activation_codes(expires_at) where used_at is null;
create table public.pos_workers (
 id uuid primary key default gen_random_uuid(), store_id varchar not null references public.stores(id) on delete cascade,
 username varchar(40) not null, display_name varchar(120) not null, password_hash text not null,
 role text not null default 'cashier' check (role in ('cashier','supervisor')), status text not null default 'active' check (status in ('active','suspended')),
 created_by uuid references auth.users(id) on delete set null, password_changed_at timestamptz not null default now(), last_login_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 constraint pos_workers_username_format check (username ~ '^[a-z0-9._-]{3,40}$'), constraint pos_workers_store_username_unique unique (store_id,username)
);
create index pos_workers_store_status_idx on public.pos_workers(store_id,status);
create table public.pos_sessions (
 id uuid primary key default gen_random_uuid(), store_id varchar not null references public.stores(id) on delete cascade,
 device_id uuid not null references public.pos_devices(id) on delete cascade, worker_id uuid not null references public.pos_workers(id) on delete cascade,
 token_hash char(64) not null unique check (token_hash ~ '^[a-f0-9]{64}$'), expires_at timestamptz not null,
 last_seen_at timestamptz not null default now(), revoked_at timestamptz, created_at timestamptz not null default now()
);
create index pos_sessions_store_idx on public.pos_sessions(store_id,created_at desc);
create index pos_sessions_device_idx on public.pos_sessions(device_id) where revoked_at is null;
create index pos_sessions_worker_idx on public.pos_sessions(worker_id) where revoked_at is null;
create index pos_sessions_expiry_idx on public.pos_sessions(expires_at) where revoked_at is null;
create table public.pos_audit_log (
 id bigint generated always as identity primary key, store_id varchar not null references public.stores(id) on delete cascade,
 device_id uuid references public.pos_devices(id) on delete set null, worker_id uuid references public.pos_workers(id) on delete set null,
 actor_owner_id uuid references auth.users(id) on delete set null, event_type varchar(80) not null,
 details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'), created_at timestamptz not null default now()
);
create index pos_audit_store_created_idx on public.pos_audit_log(store_id,created_at desc);
create index pos_audit_worker_created_idx on public.pos_audit_log(worker_id,created_at desc);
alter table public.pos_devices enable row level security;
alter table public.pos_activation_codes enable row level security;
alter table public.pos_workers enable row level security;
alter table public.pos_sessions enable row level security;
alter table public.pos_audit_log enable row level security;
revoke all on public.pos_devices,public.pos_activation_codes,public.pos_workers,public.pos_sessions,public.pos_audit_log from anon,authenticated,public;
grant all on public.pos_devices,public.pos_activation_codes,public.pos_workers,public.pos_sessions,public.pos_audit_log to service_role;
grant usage,select on sequence public.pos_audit_log_id_seq to service_role;
