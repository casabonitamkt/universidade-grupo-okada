-- Liberação TEMPORÁRIA do crm-piloto para o Thiago concluir a homologação
-- do Copiloto 0.3.53 (decisão do Bruno em 21/12/2026: "Libera o CRM dele
-- só para a sessão do teste e reverte no fim do dia").
--
-- Desde 19/12/2026 o Thiago é arquiteto orçamentista (role='arquiteto'):
-- o crm-piloto o redireciona para arquiteto-tarefas.html e as policies de
-- clientes exigem role='consultant'. Sem acesso à tela ele não alcança os
-- contatos de teste nem o retorno da homologação (cenários 8–11).
--
-- O mecanismo é o mais estreito possível:
--   1. Coluna profiles.pilot_test_until (timestamptz, nula por padrão):
--      a exceção só existe enquanto o relógio estiver antes dela.
--   2. Função crm_pilot_test_access() no padrão de crm_is_admin(): true
--      apenas para papel 'arquiteto' com a expiração no futuro. É ela que
--      as telas (redirecionamento) e as policies abaixo consultam.
--   3. O card "Homologação do Copiloto 0.3.53" é um card de teste criado
--      pela Muse (source='muse', sem telefone): ele é classificado como
--      is_test = true, para a condição única "lead de teste do próprio
--      Thiago" cobrir também o retorno que está nele — sem exceção
--      especial por id em policy nenhuma.
--   4. Policies permissivas NOVAS, todas com a função no USING/WITH CHECK:
--      leitura/edição só de leads is_test = true do próprio Thiago,
--      leitura das mensagens desses leads e leitura dos retornos deles.
--      Lead de cliente (is_builder = false, is_test = false) continua
--      invisível para ele — inclusive os 95 que um dia foram dele; o
--      corte de clientes de 22/12/2026 segue intacto. A frente de
--      construtoras (migração 20261221110000) não muda.
--   5. A conclusão do retorno usa o RPC crm_complete_return_task
--      (SECURITY DEFINER, só confere dono e data) — nenhuma policy de
--      UPDATE em crm_return_tasks é necessária.
--   6. Ele NÃO volta ao rodízio da ponte: crm_muse_consultants.active
--      dele segue false e esta migração não toca nela. O papel dele
--      continua 'arquiteto' — nada aqui muda papel de forma permanente.
--
-- Validade desta liberação: até 21/12/2026 às 19:00 (America/Sao_Paulo)
-- — depois do fechamento da loja (18h) e da sessão do teste. Passado o
-- instante, a função volta a false sozinha (expiração por timestamp) e o
-- job de conferência das 19:00 limpa o campo e reporta ao Bruno.
--
-- Aplicado em produção em 21/12/2026 (Management API), junto do PR que
-- faz o redirecionamento do crm-piloto e do index honrarem a expiração.
-- Este arquivo é o registro versionado da mudança.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Coluna de expiração no perfil ---------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pilot_test_until timestamptz;

-- 2. Função da exceção (padrão crm_is_admin) ------------------------------
CREATE OR REPLACE FUNCTION public.crm_pilot_test_access()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = (SELECT auth.uid())
       AND role = 'arquiteto'
       AND pilot_test_until IS NOT NULL
       AND pilot_test_until > now()
  )
$$;

-- 3. Card da homologação classificado como teste --------------------------
UPDATE public.crm_pilot_leads
   SET is_test = true
 WHERE id = '2766ffe1-b5a1-4127-a282-292541620d30'
   AND source = 'muse'
   AND is_test = false;

-- 4. Policies temporárias: só leads de teste do próprio Thiago ------------
DROP POLICY IF EXISTS crm_pilot_leads_test_read ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_test_read ON public.crm_pilot_leads
  FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND is_test
         AND public.crm_pilot_test_access());

DROP POLICY IF EXISTS crm_pilot_leads_test_update ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_test_update ON public.crm_pilot_leads
  FOR UPDATE TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND is_test
         AND public.crm_pilot_test_access())
  WITH CHECK (owner_consultant_id = (SELECT auth.uid())
         AND is_test
         AND public.crm_pilot_test_access());

DROP POLICY IF EXISTS crm_pilot_messages_test_read ON public.crm_pilot_messages;
CREATE POLICY crm_pilot_messages_test_read ON public.crm_pilot_messages
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.crm_pilot_leads l
                  WHERE l.id = crm_pilot_messages.lead_id
                    AND l.owner_consultant_id = (SELECT auth.uid())
                    AND l.is_test)
         AND public.crm_pilot_test_access());

DROP POLICY IF EXISTS crm_return_tasks_test_read ON public.crm_return_tasks;
CREATE POLICY crm_return_tasks_test_read ON public.crm_return_tasks
  FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND EXISTS (SELECT 1 FROM public.crm_pilot_leads l
                      WHERE l.id = crm_return_tasks.lead_id
                        AND l.owner_consultant_id = (SELECT auth.uid())
                        AND l.is_test)
         AND public.crm_pilot_test_access());

-- 5. A liberação de hoje (só o Thiago, só até as 19:00 de 21/12/2026) -----
UPDATE public.profiles
   SET pilot_test_until = '2026-12-21 19:00:00-03:00'::timestamptz
 WHERE id = 'c6e732c0-30d8-4d70-85b1-573a853f71e8'
   AND role = 'arquiteto';

COMMIT;
