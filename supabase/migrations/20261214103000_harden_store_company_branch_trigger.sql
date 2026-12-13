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
  if (new.company_id is null) <> (new.branch_id is null) then
    raise exception 'Company and branch must be assigned together';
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
  update public.stores set company_id = company_uuid, branch_id = branch_uuid where id = new.id;
  return new;
end;
$$;
