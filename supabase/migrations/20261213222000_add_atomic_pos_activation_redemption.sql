alter table public.pos_devices alter column device_token_hash set not null;
create or replace function public.redeem_pos_activation_code(p_store_id varchar,p_code_hash text,p_device_name varchar,p_device_token_hash text) returns uuid
language plpgsql security definer set search_path = pg_catalog,public as $$
declare v_activation public.pos_activation_codes%rowtype; v_device_id uuid; v_store_type text;
begin
 if p_store_id is null or p_code_hash !~ '^[a-f0-9]{64}$' or p_device_token_hash !~ '^[a-f0-9]{64}$' then return null; end if;
 select coalesce(s.configuracion->>'tipo',s.tipo,'venta') into v_store_type from public.stores s where s.id=p_store_id;
 if not found or v_store_type='reserva' then return null; end if;
 select * into v_activation from public.pos_activation_codes where store_id=p_store_id and code_hash=p_code_hash and used_at is null and expires_at>now() for update;
 if not found then return null; end if;
 insert into public.pos_devices(store_id,device_name,device_token_hash) values(p_store_id,left(coalesce(nullif(trim(p_device_name),''),'Dispositivo POS'),120),p_device_token_hash) returning id into v_device_id;
 update public.pos_activation_codes set used_at=now(),activated_device_id=v_device_id where id=v_activation.id and used_at is null;
 if not found then raise exception 'POS_ACTIVATION_CODE_ALREADY_USED'; end if;
 insert into public.pos_audit_log(store_id,device_id,actor_owner_id,event_type,details) values(p_store_id,v_device_id,v_activation.owner_user_id,'device_activated',jsonb_build_object('activation_id',v_activation.id));
 return v_device_id;
end; $$;
revoke execute on function public.redeem_pos_activation_code(varchar,text,varchar,text) from public,anon,authenticated;
grant execute on function public.redeem_pos_activation_code(varchar,text,varchar,text) to service_role;
