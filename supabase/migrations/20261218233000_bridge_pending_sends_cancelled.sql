-- Ponte do pré-atendimento — despachante com juízo (item 3 da Fase 1,
-- 18/12/2026): a fila crm_bridge_pending_sends ganha o status 'cancelled'
-- para as linhas que NÃO devem mais sair (conversa já entregue à
-- consultora ou quase-duplicata suprimida). Sem este status, o
-- despachante não tem como tirar uma linha da fila sem marcá-la como
-- enviada ou falha. Aplicar no projeto Supabase Universidade Grupo Okada
-- (mjtphztvjnfjlhtxtwjz).

alter table public.crm_bridge_pending_sends
  drop constraint if exists crm_bridge_pending_sends_status_check;

alter table public.crm_bridge_pending_sends
  add constraint crm_bridge_pending_sends_status_check
  check (status in ('pending', 'sent', 'failed', 'cancelled'));
