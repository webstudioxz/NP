create table if not exists public.code_delivery_cases (
  id uuid primary key default gen_random_uuid(),
  case_number text not null unique default ('CD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))),
  store_id varchar references public.stores(id) on update cascade on delete restrict,
  company_id uuid references public.companies(id) on update cascade on delete restrict,
  branch_id uuid references public.branches(id) on update cascade on delete restrict,
  buyer_type text not null default 'individual'
    check (buyer_type in ('individual', 'business', 'reseller')),
  buyer_name text not null check (char_length(btrim(buyer_name)) between 2 and 180),
  buyer_legal_name text,
  buyer_email text,
  buyer_phone text,
  buyer_country_code char(2),
  commercial_mode text not null
    check (commercial_mode in (
      'hosted_service',
      'independent_code',
      'code_installation',
      'code_maintenance',
      'code_installation_maintenance'
    )),
  status text not null default 'draft'
    check (status in ('draft', 'pending_payment', 'paid', 'under_review', 'approved', 'delivered', 'cancelled')),
  payment_state text not null default 'unpaid'
    check (payment_state in ('unpaid', 'submitted', 'verified', 'waived', 'refunded')),
  amount numeric(14,2) not null default 0 check (amount >= 0),
  currency char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  payment_method text,
  payment_reference text,
  payment_evidence jsonb not null default '[]'::jsonb
    check (jsonb_typeof(payment_evidence) = 'array'),
  paid_at timestamptz,
  payment_verified_at timestamptz,
  payment_verified_by text,
  license_type text not null default 'not_selected'
    check (license_type in ('not_selected', 'non_exclusive', 'exclusive', 'assignment')),
  rights_scope jsonb not null default '{}'::jsonb
    check (jsonb_typeof(rights_scope) = 'object'),
  contract_version text,
  contract_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(contract_snapshot) = 'object'),
  contract_accepted_at timestamptz,
  installation_included boolean not null default false,
  installation_status text not null default 'not_included'
    check (installation_status in ('not_included', 'pending', 'scheduled', 'in_progress', 'completed', 'cancelled')),
  maintenance_included boolean not null default false,
  maintenance_status text not null default 'not_included'
    check (maintenance_status in ('not_included', 'pending', 'active', 'expired', 'cancelled')),
  maintenance_starts_at timestamptz,
  maintenance_ends_at timestamptz,
  package_version text,
  package_sha256 char(64) check (package_sha256 is null or package_sha256 ~ '^[a-f0-9]{64}$'),
  package_storage_key text,
  delivered_at timestamptz,
  delivered_to text,
  delivery_expires_at timestamptz,
  store_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(store_snapshot) = 'object'),
  internal_notes text,
  created_by text not null default 'superadmin',
  updated_by text not null default 'superadmin',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint code_delivery_paid_state_check
    check (status not in ('paid', 'under_review', 'approved', 'delivered') or payment_state in ('verified', 'waived')),
  constraint code_delivery_delivered_package_check
    check (status <> 'delivered' or (package_version is not null and package_sha256 is not null and delivered_at is not null))
);

create index if not exists code_delivery_cases_status_created_idx
  on public.code_delivery_cases (status, created_at desc);
create index if not exists code_delivery_cases_store_created_idx
  on public.code_delivery_cases (store_id, created_at desc);
create index if not exists code_delivery_cases_buyer_email_idx
  on public.code_delivery_cases (lower(buyer_email))
  where buyer_email is not null;

create table if not exists public.code_delivery_case_events (
  id bigint generated always as identity primary key,
  case_id uuid not null references public.code_delivery_cases(id) on delete restrict,
  event_type text not null check (char_length(btrim(event_type)) between 2 and 80),
  previous_status text,
  new_status text,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  actor_role text not null default 'superadmin',
  actor_identifier text,
  created_at timestamptz not null default now()
);

create index if not exists code_delivery_case_events_case_created_idx
  on public.code_delivery_case_events (case_id, created_at desc);

alter table public.code_delivery_cases enable row level security;
alter table public.code_delivery_case_events enable row level security;

revoke all on public.code_delivery_cases from public, anon, authenticated;
revoke all on public.code_delivery_case_events from public, anon, authenticated;
grant select, insert, update on public.code_delivery_cases to service_role;
grant select, insert on public.code_delivery_case_events to service_role;
grant usage, select on sequence public.code_delivery_case_events_id_seq to service_role;

-- added indexes --
create index if not exists code_delivery_cases_company_idx
  on public.code_delivery_cases (company_id) where company_id is not null;
create index if not exists code_delivery_cases_branch_idx
  on public.code_delivery_cases (branch_id) where branch_id is not null;
create index if not exists code_delivery_cases_company_idx
  on public.code_delivery_cases (company_id) where company_id is not null;
create index if not exists code_delivery_cases_branch_idx
  on public.code_delivery_cases (branch_id) where branch_id is not null;
