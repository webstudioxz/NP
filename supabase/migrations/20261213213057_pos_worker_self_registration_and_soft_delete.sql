alter table public.pos_workers
    add column if not exists deleted_at timestamptz;

create index if not exists pos_workers_store_active_created_idx
    on public.pos_workers (store_id, created_at desc)
    where deleted_at is null;
