-- Ajustes do áudio da ponte pós-teste ao vivo (26/12/2026):
--
-- 1) crm_bridge_pending_sends.client_name — o nome do cliente viaja na
--    fila do atraso humanizado para o despachante repassar à síntese da
--    nota de voz (porta do nome: a transcrição de conferência precisa
--    conter o nome exato; "Bruno" saiu "Brune" no teste ao vivo).
--    Aditiva e inerte: sem nome gravado, a porta não se aplica.
--
-- 2) crm_bridge_inbound_messages — reivindicação de idempotência por
--    ID da mensagem de entrada (wamid), única por (channel,
--    external_message_id). No teste ao vivo, a Meta entregou o mesmo
--    webhook duas vezes e o único áudio do cliente virou dois turnos
--    idênticos e duas respostas. O adaptador reivindica o ID antes de
--    processar; repetido = duplicado, ignorado.
--
-- ATENÇÃO: aplicar ANTES (ou junto) do merge do PR destes ajustes —
-- o despachante (api/bridge-dispatch.js) passa a selecionar client_name
-- da fila, e o adaptador WhatsApp passa a reivindicar na tabela nova
-- (a reivindicação falha aberta sem a tabela, mas a seleção da fila
-- não). NÃO aplicada em produção na abertura do PR (merge gated).

alter table public.crm_bridge_pending_sends
  add column if not exists client_name text;

comment on column public.crm_bridge_pending_sends.client_name is
  'Nome do cliente da conversa (porta do nome da síntese de voz, 26/12/2026): o despachante o repassa à síntese da nota de voz para conferir o nome falado';

create table if not exists public.crm_bridge_inbound_messages (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  external_message_id text not null,
  external_conversation_id text,
  created_at timestamptz not null default now(),
  constraint crm_bridge_inbound_messages_channel_msg_unique
    unique (channel, external_message_id)
);

comment on table public.crm_bridge_inbound_messages is
  'Idempotência da ponte: uma linha por mensagem de entrada já reivindicada (canal + ID externo/wamid). Entrega repetida do mesmo webhook não gera novo turno nem nova resposta.';
