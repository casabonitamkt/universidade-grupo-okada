-- Acesso do Thiago à própria frente corporativa (aprovação do Bruno
-- em 21/12/2026: "edição liberada para o Thiago").
--
-- Desde 19/12/2026 o Thiago é arquiteto orçamentista (role='arquiteto')
-- e as policies de crm_pilot_leads exigem role='consultant': ele não
-- lia nem editava lead nenhum — nem os da frente de construtoras dele.
-- Esta migração abre SOMENTE a frente corporativa dele:
--
--   LEITURA/ESCRITA do Thiago: apenas leads com is_builder = true E
--   dono = ele próprio, e apenas enquanto o papel dele for
--   'arquiteto'. Lead de cliente (is_builder = false) continua
--   inacessível para ele — inclusive os 99 que um dia foram dele
--   (o corte de clientes de 22/12/2026 segue valendo). O WITH CHECK
--   repete as mesmas condições: ele não consegue desmarcar
--   is_builder, trocar o dono nem alcançar outro registro pela
--   policy nova. As colunas editáveis são as que já têm GRANT UPDATE
--   para authenticated (stage, notes, next_contact_on,
--   next_contact_action, attack_position, is_builder).
--
--   LEITURA da direção (role='admin', crm_is_admin()): apenas leads
--   de construtora (is_builder = true), para a supervisão da página
--   arquiteto-tarefas.html mostrar a frente como ele vê. Escrita da
--   direção continua só pelo Master, via service-role.
--
-- As policies das consultoras (crm_pilot_leads_owner_read/update) não
-- mudam: policies permissivas se somam, e a condição role='arquiteto'
-- destas impede qualquer ampliação para quem é consultor.
--
-- Aplicado em produção em 21/12/2026 (Management API), junto do lote
-- do ranking e da carga da frente. Este arquivo é o registro
-- versionado da mudança.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP POLICY IF EXISTS crm_pilot_leads_builder_read ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_builder_read ON public.crm_pilot_leads
  FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND is_builder
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'arquiteto'));

DROP POLICY IF EXISTS crm_pilot_leads_builder_update ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_builder_update ON public.crm_pilot_leads
  FOR UPDATE TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid())
         AND is_builder
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'arquiteto'))
  WITH CHECK (owner_consultant_id = (SELECT auth.uid())
         AND is_builder
         AND EXISTS (SELECT 1 FROM public.profiles p
                      WHERE p.id = (SELECT auth.uid()) AND p.role = 'arquiteto'));

DROP POLICY IF EXISTS crm_pilot_leads_builder_admin_read ON public.crm_pilot_leads;
CREATE POLICY crm_pilot_leads_builder_admin_read ON public.crm_pilot_leads
  FOR SELECT TO authenticated
  USING (is_builder AND public.crm_is_admin());

COMMIT;
