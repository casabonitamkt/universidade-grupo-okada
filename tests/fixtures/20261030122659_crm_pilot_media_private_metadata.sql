-- Historical migration from the Supabase ledger, for disposable database tests.
create table if not exists public.crm_pilot_media (
  message_id uuid primary key references public.crm_pilot_messages(id) on delete cascade,
  media_type text not null,
  mime_type text,
  filename text,
  file_length bigint,
  download_metadata jsonb not null,
  created_at timestamptz not null default now(),
  constraint crm_pilot_media_known_type check (media_type in ('image','audio','video','document','sticker')),
  constraint crm_pilot_media_file_length check (file_length is null or (file_length >= 0 and file_length <= 52428800))
);
alter table public.crm_pilot_media enable row level security;
revoke all on public.crm_pilot_media from anon,authenticated;
comment on table public.crm_pilot_media is 'Metadados privados recebidos em webhook assinado; nunca expor chaves de mídia pelo Data API ao navegador.';
