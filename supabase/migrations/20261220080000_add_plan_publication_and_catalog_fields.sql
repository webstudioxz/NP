alter table public.plans
  add column if not exists descripcion text not null default '',
  add column if not exists orden integer not null default 100,
  add column if not exists estado_publicacion text not null default 'publicado',
  add column if not exists condiciones_comerciales jsonb not null default '{}'::jsonb,
  add column if not exists publicado_at timestamptz;

update public.plans
set orden = case id
  when 'prueba' then 0
  when 'basico' then 10
  when 'pro' then 20
  when 'premium' then 30
  else 100
end
where orden = 100;

update public.plans
set publicado_at = coalesce(publicado_at, created_at, now())
where estado_publicacion = 'publicado' and publicado_at is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.plans'::regclass
      and conname = 'plans_publication_status_valid'
  ) then
    alter table public.plans
      add constraint plans_publication_status_valid
      check (estado_publicacion in ('borrador', 'publicado', 'archivado'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.plans'::regclass
      and conname = 'plans_commercial_terms_object'
  ) then
    alter table public.plans
      add constraint plans_commercial_terms_object
      check (jsonb_typeof(condiciones_comerciales) = 'object');
  end if;
end;
$$;
