-- Ensure a paid ticket can only activate a store owned by the same account.
-- Historical tickets with owner_id IS NULL remain approvable by Admin Central.
create or replace function public.approve_plan_payment(
  p_payment_id integer,
  p_store_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.pagos_planes%rowtype;
  v_store public.stores%rowtype;
  v_snapshot jsonb;
  v_config jsonb;
  v_expiry date;
  v_was_pending boolean;
begin
  if p_payment_id is null or p_payment_id < 1
     or p_store_id is null
     or p_store_id !~ '^[a-zA-Z0-9_-]{1,80}$' then
    raise exception using errcode = '22023', message = 'INVALID_PAYMENT_OR_STORE';
  end if;

  select * into v_payment
  from public.pagos_planes
  where id = p_payment_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'PAYMENT_NOT_FOUND';
  end if;

  if v_payment.estado is distinct from 'pendiente' then
    raise exception using errcode = 'P0001', message = 'PAYMENT_NOT_PENDING';
  end if;

  if v_payment.meses is null or v_payment.meses < 1 or v_payment.meses > 120 then
    raise exception using errcode = '22023', message = 'INVALID_PAYMENT_DURATION';
  end if;

  if v_payment.store_id is not null and v_payment.store_id <> p_store_id then
    raise exception using errcode = '23514', message = 'PAYMENT_STORE_MISMATCH';
  end if;

  select * into v_store
  from public.stores
  where id = p_store_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'STORE_NOT_FOUND';
  end if;

  if v_payment.owner_id is not null
     and v_store.owner_id is distinct from v_payment.owner_id then
    raise exception using errcode = '23514', message = 'PAYMENT_OWNER_MISMATCH';
  end if;

  v_snapshot := v_payment.configuracion_snapshot;
  v_config := coalesce(v_store.configuracion, '{}'::jsonb);

  if v_config ? '_pausa_mensaje' then
    v_config := jsonb_set(v_config, '{_pausa_mensaje}', 'null'::jsonb, true);
  end if;

  if v_snapshot is not null and v_snapshot->>'modalidad' in ('tienda', 'reserva') then
    v_config := jsonb_set(v_config, '{tipo}', to_jsonb(v_snapshot->>'modalidad'), true);
  end if;

  if v_snapshot is not null and jsonb_typeof(v_snapshot->'modulos') = 'array' then
    v_config := jsonb_set(v_config, '{_plan_modulos}', v_snapshot->'modulos', true);
  end if;

  v_expiry := (current_date + make_interval(months => v_payment.meses))::date;
  v_was_pending := v_store.activa is distinct from true;

  update public.stores
  set activa = true,
      pausada = false,
      estado_pago = 'activo',
      fecha_vencimiento = v_expiry,
      configuracion = v_config,
      plan = case
        when v_snapshot is not null and jsonb_typeof(v_snapshot->'plan_id') = 'string'
          then v_snapshot->>'plan_id'
        else plan
      end,
      max_productos = case
        when v_snapshot is not null
          and jsonb_typeof(v_snapshot->'max_productos') = 'number'
          then (v_snapshot->>'max_productos')::integer
        else max_productos
      end,
      suscripcion_snapshot = case
        when v_snapshot is not null then v_snapshot
        else suscripcion_snapshot
      end,
      pausada_por = null,
      pausada_mensaje = null,
      updated_at = now()
  where id = p_store_id;

  update public.pagos_planes
  set estado = 'aprobado',
      store_id = p_store_id,
      aprobado_at = now()
  where id = p_payment_id;

  return jsonb_build_object(
    'success', true,
    'payment_id', p_payment_id,
    'store_id', p_store_id,
    'store_name', v_store.nombre,
    'was_pending', v_was_pending,
    'fecha_vencimiento', v_expiry,
    'legacy_without_snapshot', v_snapshot is null
  );
end;
$$;

revoke all on function public.approve_plan_payment(integer, text) from public;
revoke all on function public.approve_plan_payment(integer, text) from anon;
revoke all on function public.approve_plan_payment(integer, text) from authenticated;
grant execute on function public.approve_plan_payment(integer, text) to service_role;
