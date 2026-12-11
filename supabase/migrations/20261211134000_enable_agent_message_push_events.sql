-- Permite que el mismo outbox durable procese pedidos y mensajes entrantes del agente.
-- Los eventos de agente no tienen pedido asociado; la entrega sigue aislada por store_id.
alter table public.communication_outbox
  alter column order_id drop not null;

alter table public.communication_outbox
  drop constraint if exists communication_outbox_event_type_check;

alter table public.communication_outbox
  add constraint communication_outbox_event_type_check
  check (event_type in ('order.created', 'agent.message.received'));

alter table public.communication_deliveries
  alter column order_id drop not null;
