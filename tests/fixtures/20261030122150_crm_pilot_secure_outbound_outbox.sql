create table if not exists public.crm_pilot_outbox (
  id uuid primary key default gen_random_uuid(),
  client_request_id uuid not null,
  owner_consultant_id uuid not null references public.profiles(id),
  lead_id uuid not null references public.crm_pilot_leads(id),
  phone text not null,
  content text not null,
  status text not null default 'sending',
  external_message_id text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_pilot_outbox_request_unique unique (owner_consultant_id,client_request_id),
  constraint crm_pilot_outbox_status_allowed check (status in ('sending','sent','unknown','failed')),
  constraint crm_pilot_outbox_body_len check (char_length(content) between 1 and 4000),
  constraint crm_pilot_outbox_phone_valid check (phone ~ '^[0-9]{10,15}$')
);
alter table public.crm_pilot_outbox enable row level security;
-- Nenhum acesso direto de navegador. O receptor autenticado usa service role no servidor.
revoke all on public.crm_pilot_outbox from anon, authenticated;
create index if not exists crm_pilot_outbox_lead_created_idx
  on public.crm_pilot_outbox (lead_id, created_at desc);
