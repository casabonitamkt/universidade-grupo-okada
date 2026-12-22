-- Thiago vira ARQUITETO ORÇAMENTISTA (decisão do Bruno em 19/12/2026).
-- Ele não é mais consultor de vendas: sai das listas de consultores do
-- Master (que filtram role='consultant'), sai da visão de clientes e fica
-- só com duas frentes, em crm_staff_tasks: CONSTRUTORAS (prospecção
-- corporativa) e LICITAÇÕES (orçamento/precificação de editais).
--
-- IMPORTANTE: aplicar ANTES, fora de transação:
--   ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'arquiteto';
--
-- Aplicado em produção em 19/12/2026 (Management API), junto do PR que
-- cria arquiteto-tarefas.html e roteia o papel novo. Este arquivo é o
-- registro versionado da mudança.
--
-- NENHUM dado de cliente foi apagado: os 99 leads que estavam com o
-- Thiago continuam no banco, visíveis ao Master pela API service-role.
-- O que muda é o acesso DELE (papel + policies abaixo).

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Papel novo no perfil e na lista de acessos ---------------------------
UPDATE public.profiles
   SET role = 'arquiteto'
 WHERE id = 'c6e732c0-30d8-4d70-85b1-573a853f71e8'; -- Thiago Gomes

UPDATE public.allowed_users
   SET role = 'arquiteto'
 WHERE email = 'thiagocasabonitamoveis@gmail.com';

-- 2. Retorno de cliente aberto dele é encerrado ---------------------------
-- (continuação da homologação do Copiloto 0.3.53, 21/12/2026 — tarefa de
-- teste com consultora; encerrada sem disparar mensagem a ninguém, com o
-- motivo registrado em audit_log.)
UPDATE public.crm_return_tasks
   SET completed_at = now()
 WHERE id = '04854640-7cdf-4b68-b453-df34b3bbd958'
   AND completed_at IS NULL;

-- 3. staff_agenda: ramo 'arquiteto' só com tarefas genéricas --------------
-- (sem retornos e sem nome de cliente — definição completa aplicada em
-- produção; ver corpo da função no banco.)
-- CREATE OR REPLACE FUNCTION public.staff_agenda(...) — ramo novo:
--   ELSIF v_role = 'arquiteto' THEN
--     RETURN QUERY SELECT 'tarefa', ... FROM public.crm_staff_tasks ...

-- 4. Policies de clientes exigem role='consultant' ------------------------
-- Quem não é mais consultor deixa de ler/mexer em qualquer dado de
-- cliente pela própria sessão, mesmo sendo o dono antigo dos leads.
-- As consultoras (role='consultant') não mudam; o Master usa service-role.
DROP POLICY IF EXISTS crm_pilot_leads_owner_read ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_owner_read ON public.crm_pilot_leads
  FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'));

DROP POLICY IF EXISTS crm_pilot_leads_owner_update ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_owner_update ON public.crm_pilot_leads
  FOR UPDATE TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'))
  WITH CHECK (owner_consultant_id = (SELECT auth.uid())
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'));

DROP POLICY IF EXISTS crm_pilot_messages_owner_read ON public.crm_pilot_messages;
CREATE POLICY crm_pilot_messages_owner_read ON public.crm_pilot_messages
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.crm_pilot_leads l
                  WHERE l.id = crm_pilot_messages.lead_id
                    AND l.owner_consultant_id = (SELECT auth.uid()))
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'));

DROP POLICY IF EXISTS crm_return_tasks_read_own ON public.crm_return_tasks;
CREATE POLICY crm_return_tasks_read_own ON public.crm_return_tasks
  FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND EXISTS (SELECT 1 FROM public.crm_pilot_leads l
                      WHERE l.id = crm_return_tasks.lead_id
                        AND l.owner_consultant_id = (SELECT auth.uid()))
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'));

-- 5. Tarefas iniciais das duas frentes (crm_staff_tasks) ------------------
-- Convenção de frente: prefixo no título ("Construtoras —", "Licitações —",
-- "Geral —"), que a página arquiteto-tarefas.html usa para separar as
-- frentes. A rotina de varredura (segundas e quintas) cria as próximas
-- tarefas seguindo a mesma convenção, sem duplicar estas.
-- (INSERTs aplicados em produção em 19/12/2026 com created_by = Bruno:
--  orientação da nova função; Pérola d'Oeste Lote 12 até 22/12; Ibaiti
--  lotes 1–20 até 26/12; lista de licitações compatíveis em 04/01/2027;
--  Paseo nº 1 em 05/01/2027; Top 10/OG3 em 07/01/2027.)

COMMIT;
