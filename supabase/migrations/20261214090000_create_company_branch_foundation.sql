-- Base empresarial multiempresa/multisucursal. Aditiva: conserva tiendas y datos existentes.
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  legacy_store_id varchar(80) unique,
  owner_id uuid,
  legal_name varchar(180),
  trade_name varchar(180) not null,
  country_code char(2) not null default 'CU',
  base_currency char(3) not null default 'CUP',
  timezone varchar(80) not null default 'America/Havana',
  accounting_standard varchar(40) not null default 'CUBA',
  status varchar(20) not null default 'active' check (status in ('active','suspended','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.branches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  legacy_store_id varchar(80) unique,
  code varchar(40) not null,
  name varchar(180) not null,
  address text,
  timezone varchar(80),
  status varchar(20) not null default 'active' check (status in ('active','suspended','closed')),
  is_main boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, code)
);

alter table public.stores
  add column if not exists company_id uuid references public.companies(id) on delete restrict,
  add column if not exists branch_id uuid references public.branches(id) on delete restrict;

-- Cada tienda existente se convierte en la empresa inicial y su primera sucursal.
-- El legacy_store_id hace que la migración sea segura al reejecutarse.
do $$
declare
  store_row record;
  company_uuid uuid;
  branch_uuid uuid;
begin
  for store_row in select id, owner_id, nombre from public.stores loop
    insert into public.companies (legacy_store_id, owner_id, trade_name)
    values (store_row.id, store_row.owner_id, coalesce(nullif(store_row.nombre, ''), store_row.id))
    on conflict (legacy_store_id) do update
      set owner_id = excluded.owner_id,
          trade_name = coalesce(public.companies.trade_name, excluded.trade_name)
    returning id into company_uuid;

    insert into public.branches (company_id, legacy_store_id, code, name, is_main)
    values (company_uuid, store_row.id, 'PRINCIPAL', coalesce(nullif(store_row.nombre, ''), 'Sucursal principal'), true)
    on conflict (legacy_store_id) do update
      set company_id = excluded.company_id,
          name = excluded.name
    returning id into branch_uuid;

    update public.stores
      set company_id = company_uuid, branch_id = branch_uuid
      where id = store_row.id;
  end loop;
end;
$$;

create index if not exists idx_companies_owner_id on public.companies(owner_id);
create index if not exists idx_branches_company_id on public.branches(company_id);
create index if not exists idx_stores_company_id on public.stores(company_id);
create index if not exists idx_stores_branch_id on public.stores(branch_id);

alter table public.companies enable row level security;
alter table public.branches enable row level security;
revoke all on public.companies, public.branches from anon, authenticated;
grant all on public.companies, public.branches to service_role;
