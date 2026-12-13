-- Toda tienda nueva recibe empresa y sucursal principal sin requerir cambios en el flujo actual.
create or replace function public.ensure_store_company_branch()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  company_uuid uuid;
  branch_uuid uuid;
begin
  if new.company_id is not null and new.branch_id is not null then
    return new;
  end if;
  insert into public.companies (legacy_store_id, owner_id, trade_name)
  values (new.id, new.owner_id, coalesce(nullif(new.nombre, ''), new.id))
  on conflict (legacy_store_id) do update
    set owner_id = excluded.owner_id,
        trade_name = coalesce(public.companies.trade_name, excluded.trade_name)
  returning id into company_uuid;
  insert into public.branches (company_id, legacy_store_id, code, name, is_main)
  values (company_uuid, new.id, 'PRINCIPAL', coalesce(nullif(new.nombre, ''), 'Sucursal principal'), true)
  on conflict (legacy_store_id) do update
    set company_id = excluded.company_id, name = excluded.name
  returning id into branch_uuid;
  update public.stores
    set company_id = coalesce(new.company_id, company_uuid),
        branch_id = coalesce(new.branch_id, branch_uuid)
    where id = new.id;
  return new;
end;
$$;
drop trigger if exists trg_ensure_store_company_branch on public.stores;
create trigger trg_ensure_store_company_branch after insert on public.stores
for each row execute function public.ensure_store_company_branch();
revoke all on function public.ensure_store_company_branch() from public, anon, authenticated;
