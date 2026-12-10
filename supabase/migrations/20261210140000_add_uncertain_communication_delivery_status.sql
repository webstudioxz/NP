-- A provider call can be accepted even if the worker loses the response.
-- Persist that ambiguity and prohibit automatic resend to avoid duplicate pushes.
alter table public.communication_deliveries
  drop constraint if exists communication_deliveries_status_check;

alter table public.communication_deliveries
  add constraint communication_deliveries_status_check
  check (status in (
    'pending','processing','sent','partial','failed','skipped',
    'prepared','opened','uncertain'
  ));