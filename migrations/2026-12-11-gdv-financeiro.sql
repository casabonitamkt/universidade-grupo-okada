begin;

create table public.gdv_finance_entries (
  id bigint generated always as identity primary key,
  listing_key text not null references public.gdv_listings(listing_key),
  kind text not null check (kind in ('sale', 'commission')),
  amount_cents integer not null check (amount_cents > 0),
  currency text not null check (currency in ('BRL', 'USD', 'EUR', 'GBP', 'MXN')),
  occurred_on date not null check (occurred_on >= date '1000-01-01'),
  reference text not null check (char_length(reference) between 1 and 120 and reference = btrim(reference)),
  recorded_at timestamptz not null default now(),
  unique (listing_key, kind, reference)
);

create index gdv_finance_entries_occurred_on_idx on public.gdv_finance_entries (occurred_on, id desc);

alter table public.gdv_finance_entries enable row level security;
revoke all on table public.gdv_finance_entries from public, anon, authenticated, service_role;
grant select, insert on table public.gdv_finance_entries to service_role;
revoke all on sequence public.gdv_finance_entries_id_seq from public, anon, authenticated, service_role;
grant usage on sequence public.gdv_finance_entries_id_seq to service_role;

commit;
