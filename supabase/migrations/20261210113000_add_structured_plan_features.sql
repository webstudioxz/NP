alter table public.plans
  add column if not exists features jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.plans'::regclass
      and conname = 'plans_features_object'
  ) then
    alter table public.plans
      add constraint plans_features_object
      check (jsonb_typeof(features) = 'object');
  end if;
end;
$$;
