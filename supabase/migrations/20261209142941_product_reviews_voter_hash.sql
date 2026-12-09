-- Identificador seudónimo por navegador para impedir votos repetidos por producto.
alter table public.product_reviews add column if not exists voter_hash text;

-- El índice inicial se sustituye por el índice específico del identificador seudónimo.
drop index if exists public.idx_product_reviews_public_vote_once;
create unique index if not exists idx_product_reviews_voter_hash
on public.product_reviews (product_id, voter_hash)
where voter_hash is not null;
