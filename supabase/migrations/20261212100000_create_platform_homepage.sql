create table if not exists public.platform_homepage (
  id smallint primary key default 1 check (id = 1),
  eyebrow varchar(100) not null default 'PLATAFORMA COMERCIAL TIENDA NP',
  hero_title varchar(180) not null default 'Impulsa tu negocio con tu propia tienda online',
  hero_description varchar(500) not null default 'La plataforma empresarial para crear tiendas de venta directa y sistemas de reserva profesional en minutos.',
  hero_image_url text,
  featured_store_ids text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.platform_homepage enable row level security;
revoke all on public.platform_homepage from public, anon, authenticated;
grant select, insert, update on public.platform_homepage to service_role;

insert into public.platform_homepage (id)
values (1)
on conflict (id) do nothing;
