-- Preserva la configuración comercial exacta de cada nuevo ticket.
-- Los registros históricos permanecen NULL porque no se puede reconstruir su contrato original.
alter table public.pagos_planes
  add column if not exists configuracion_snapshot jsonb,
  add column if not exists store_id text,
  add column if not exists aprobado_at timestamptz;

alter table public.pagos_planes
  add constraint pagos_planes_snapshot_object_chk
  check (configuracion_snapshot is null or jsonb_typeof(configuracion_snapshot) = 'object');

create index if not exists pagos_planes_store_id_idx
  on public.pagos_planes (store_id)
  where store_id is not null;

alter table public.stores
  add column if not exists suscripcion_snapshot jsonb;

alter table public.stores
  add constraint stores_suscripcion_snapshot_object_chk
  check (suscripcion_snapshot is null or jsonb_typeof(suscripcion_snapshot) = 'object');

create or replace function public.prevent_payment_snapshot_mutation()
returns trigger
language plpgsql
as $$
begin
  if old.configuracion_snapshot is not null
     and new.configuracion_snapshot is distinct from old.configuracion_snapshot then
    raise exception 'La fotografía comercial del pago es inmutable';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_payment_snapshot_immutable on public.pagos_planes;
create trigger trg_payment_snapshot_immutable
before update on public.pagos_planes
for each row execute function public.prevent_payment_snapshot_mutation();
