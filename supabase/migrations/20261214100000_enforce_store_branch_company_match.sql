-- Impide asociar una tienda a una sucursal que pertenezca a otra empresa.
create unique index if not exists idx_branches_id_company_unique on public.branches(id, company_id);
alter table public.stores
  add constraint stores_branch_company_fk
  foreign key (branch_id, company_id)
  references public.branches(id, company_id)
  on delete restrict;
