-- Inventário da Global, lido pela API do CRM Master depois da autorização da diretoria.
create table if not exists public.gdv_listings (
  listing_key text primary key check (listing_key ~ '^[a-z0-9][a-z0-9:_-]{0,159}$'),
  title text not null check (length(trim(title)) > 0),
  kind text not null check (kind in ('proprio','afiliado','editorial')),
  channel text not null check (length(trim(channel)) > 0),
  market text not null check (length(trim(market)) > 0),
  status text not null check (status in ('ativo','adicional','sob_consulta','guia','pausado','encerrado')),
  destination_url text not null check (destination_url ~ '^https://[^/[:space:]]+'),
  source_url text not null check (source_url ~ '^https://[^/[:space:]]+'),
  commission_note text,
  checked_at timestamptz not null
);
alter table public.gdv_listings enable row level security;
revoke all privileges on table public.gdv_listings from public, anon, authenticated;
grant select, insert, update on table public.gdv_listings to service_role;
