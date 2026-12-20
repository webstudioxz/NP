alter table public.plans
  add column if not exists borrador jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.plans'::regclass
      and conname = 'plans_draft_object'
  ) then
    alter table public.plans
      add constraint plans_draft_object
      check (borrador is null or jsonb_typeof(borrador) = 'object');
  end if;
end;
$$;
