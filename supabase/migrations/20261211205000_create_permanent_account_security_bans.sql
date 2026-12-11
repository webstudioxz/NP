-- Persist permanent account-level containment for verified high-confidence attacks.
-- The table is server-only: no browser role can read or modify it.
create table if not exists public.security_account_bans (
  user_id uuid primary key references auth.users(id) on delete restrict,
  reason text not null,
  detection_types text[] not null default '{}',
  evidence_log_id bigint references public.security_log(id) on delete set null,
  banned_at timestamptz not null default now(),
  banned_by text not null default 'sentinela-auto',
  active boolean not null default true,
  revoked_at timestamptz,
  revoked_by text,
  constraint security_account_bans_reason_length check (char_length(reason) between 1 and 500),
  constraint security_account_bans_revocation_consistency check (
    (active and revoked_at is null) or (not active and revoked_at is not null)
  )
);

alter table public.security_account_bans enable row level security;
revoke all on table public.security_account_bans from anon, authenticated;
grant all on table public.security_account_bans to service_role;

drop policy if exists service_role_full_access_account_bans on public.security_account_bans;
create policy service_role_full_access_account_bans
  on public.security_account_bans
  for all
  to service_role
  using (true)
  with check (true);

create index if not exists security_account_bans_active_idx
  on public.security_account_bans (active, banned_at desc);
