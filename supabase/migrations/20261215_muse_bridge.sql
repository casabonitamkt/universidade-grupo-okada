-- Ponte do pré-atendimento (Proposta B): estado das conversas da Muse.
-- Aplicar no projeto Supabase Universidade Grupo Okada (mjtphztvjnfjlhtxtwjz).
-- Acesso apenas via service_role (a API da ponte roda no servidor); RLS ligado
-- e sem policies públicas de propósito.

create table if not exists public.crm_bridge_conversations (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('whatsapp', 'instagram')),
  channel_account_id text not null,
  external_contact_id text not null,
  external_conversation_id text not null,
  collected jsonb not null default '{}'::jsonb,
  status text not null default 'collecting' check (status in ('collecting', 'handed_off')),
  lead_id uuid,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel, external_conversation_id)
);

create table if not exists public.crm_bridge_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.crm_bridge_conversations (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  text text not null,
  created_at timestamptz not null default now()
);

create index if not exists crm_bridge_messages_conversation_idx
  on public.crm_bridge_messages (conversation_id, created_at);

alter table public.crm_bridge_conversations enable row level security;
alter table public.crm_bridge_messages enable row level security;
