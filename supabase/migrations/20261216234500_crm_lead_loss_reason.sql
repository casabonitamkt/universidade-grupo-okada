-- M2 — Motivo de perda obrigatório (Leva 1 da evolução do CRM, aprovado por
-- Bruno em 16/12/2026): ao mover um atendimento para a etapa 'perdido', a
-- consultora precisa registrar o motivo numa lista fechada; a observação é
-- opcional. A exigência é aplicada na tela da consultora (crm-piloto.html):
-- a mudança de etapa só é gravada depois da seleção do motivo.
-- Sem migração destrutiva e sem preenchimento retroativo: leads antigos
-- (inclusive os já 'perdido') ficam com loss_reason/loss_note nulos.
-- Por isso NÃO há constraint "stage='perdido' exige loss_reason" no banco:
-- ela falharia nos registros históricos. A lista fechada é garantida pelo
-- CHECK abaixo; a obrigatoriedade na movimentação é da interface.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.crm_pilot_leads
  ADD COLUMN loss_reason text,
  ADD COLUMN loss_note text,
  ADD CONSTRAINT crm_pilot_leads_loss_reason_allowed CHECK (
    loss_reason IS NULL OR loss_reason IN (
      'preco', 'concorrente', 'prazo', 'cliente_desistiu', 'sem_resposta', 'outro'
    )
  ),
  ADD CONSTRAINT crm_pilot_leads_loss_note_length CHECK (
    loss_note IS NULL OR char_length(loss_note) <= 1000
  );

COMMENT ON COLUMN public.crm_pilot_leads.loss_reason IS
  'Motivo da perda (M2): preco, concorrente, prazo, cliente_desistiu, sem_resposta, outro. Obrigatório na tela ao mover para perdido; nulo em leads antigos.';
COMMENT ON COLUMN public.crm_pilot_leads.loss_note IS
  'Observação opcional da perda (M2), até 1000 caracteres.';

COMMIT;
