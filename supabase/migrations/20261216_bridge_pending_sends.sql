-- Ponte do pré-atendimento: fila de envios pendentes do atraso humanizado.
-- A resposta é gerada na hora, mas o envio ao cliente é agendado para
-- ~1 minuto depois (pedido do Bruno, 16/12/2026: não parecer robô).
-- O despachante (api/bridge-dispatch.js, cron de 1 em 1 minuto) envia o
-- que venceu. Aplicar no projeto Supabase Universidade Grupo Okada
-- (mjtphztvjnfjlhtxtwjz). Acesso apenas via service_role; RLS ligado e
-- sem policies públicas, mesmo padrão da migration 20261215.

create table if not exists public.crm_bridge_pending_sends (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('instagram', 'whatsapp_cloud', 'zappy')),
  recipient text not null,
  text text not null,
  send_after timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists crm_bridge_pending_sends_due_idx
  on public.crm_bridge_pending_sends (status, send_after);

alter table public.crm_bridge_pending_sends enable row level security;
