-- La tabla product_reviews ya existe y está protegida por RLS.
-- Los votos públicos se insertan exclusivamente desde el servidor con service_role.
create unique index if not exists idx_product_reviews_public_vote_once
on public.product_reviews (product_id, cliente_nombre)
where comentario = '__public_rating__';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'product_reviews_rating_range'
      and conrelid = 'public.product_reviews'::regclass
  ) then
    alter table public.product_reviews
      add constraint product_reviews_rating_range check (rating between 1 and 5);
  end if;
end
$$;
