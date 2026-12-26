-- Metas mensais e diárias do CRM (M3 da Leva 1, pedido do Bruno, 16/12/2026):
-- uma linha por escopo (loja ou consultora) x mês x métrica, com meta MENSAL
-- e meta DIÁRIA em campos próprios e separados, ambos editáveis no CRUD da
-- seção "Metas mensais" do Master (crm-master.html). A estrutura já aceita
-- os valores do ano inteiro de 2027, que o Bruno vai passar depois; fora o
-- seed autorizado abaixo, nenhum valor nasce preenchido.
--
-- Métricas e como o realizado é contado (das tabelas reais de leads,
-- public.crm_pilot_leads, sempre excluindo leads de teste is_test = true e
-- usando o fuso America/Sao_Paulo; consultora = owner_consultant_id, loja =
-- todos os leads):
--   leads_atendidos   -> leads CRIADOS no período (mês ou dia);
--   propostas_enviadas-> leads criados no período cujo estágio ATUAL está em
--                        proposta, followup, negociacao ou ganho (já receberam
--                        proposta). Limitação honesta: o CRM guarda o estágio
--                        atual, sem histórico de datas de mudança de etapa;
--   vendas            -> leads criados no período com estágio atual 'ganho'.
--
-- Seed ÚNICO autorizado (fato conhecido): meta da LOJA de janeiro/2027 de
-- 60 leads de WhatsApp. Como "leads de WhatsApp" não é uma das três métricas
-- do escopo, ela é registrada em leads_atendidos com a observação de origem:
-- no CRM os leads reais chegam pelos canais de WhatsApp (fontes zapi/muse),
-- então leads_atendidos da loja em jan/2027 é exatamente essa contagem.
-- A meta diária do seed fica NULA de propósito: o Bruno só informou o total
-- mensal; a diária ele preenche na tela se quiser.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_monthly_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('loja','consultora')),
  consultant_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  consultant_slug text CHECK (consultant_slug IN ('aline','juliana','grasiele')),
  reference_month date NOT NULL
    CHECK (reference_month = date_trunc('month', reference_month)::date),
  metric text NOT NULL CHECK (metric IN ('leads_atendidos','propostas_enviadas','vendas')),
  monthly_target integer NOT NULL CHECK (monthly_target >= 0),
  daily_target integer CHECK (daily_target IS NULL OR daily_target >= 0),
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (scope = 'loja' AND consultant_id IS NULL AND consultant_slug IS NULL)
    OR (scope = 'consultora' AND consultant_id IS NOT NULL AND consultant_slug IS NOT NULL)
  )
);
CREATE UNIQUE INDEX crm_monthly_goals_unique_idx
  ON public.crm_monthly_goals (reference_month, metric, COALESCE(consultant_slug, 'loja'));
CREATE INDEX crm_monthly_goals_month_idx
  ON public.crm_monthly_goals (reference_month DESC, scope, consultant_slug);

-- --------------------------------------------------------------------- RLS
-- Leitura: a direção (Master) lê tudo; a consultora lê as próprias metas e
-- as metas da loja (para o Início dela mostrar a meta da loja quando não há
-- meta individual). Escrita: só a direção, pelo cliente autenticado do
-- Master com public.crm_is_admin() (mesmo padrão de crm_copilot_topics /
-- crm_copilot_arguments), e o service_role.
ALTER TABLE public.crm_monthly_goals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_monthly_goals FROM PUBLIC, anon;
GRANT SELECT ON public.crm_monthly_goals TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.crm_monthly_goals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_monthly_goals TO service_role;

CREATE POLICY crm_monthly_goals_read ON public.crm_monthly_goals
FOR SELECT TO authenticated USING (
  scope = 'loja' OR consultant_id = (SELECT auth.uid()) OR public.crm_is_admin()
);
CREATE POLICY crm_monthly_goals_insert ON public.crm_monthly_goals
FOR INSERT TO authenticated WITH CHECK (public.crm_is_admin());
CREATE POLICY crm_monthly_goals_update ON public.crm_monthly_goals
FOR UPDATE TO authenticated USING (public.crm_is_admin())
WITH CHECK (public.crm_is_admin());
CREATE POLICY crm_monthly_goals_delete ON public.crm_monthly_goals
FOR DELETE TO authenticated USING (public.crm_is_admin());

-- -------------------------------------------------------------------- seed
-- Único seed autorizado: loja, janeiro/2027, 60 leads (WhatsApp).
INSERT INTO public.crm_monthly_goals
  (scope, consultant_id, consultant_slug, reference_month, metric,
   monthly_target, daily_target, note)
SELECT 'loja', NULL, NULL, DATE '2027-01-01', 'leads_atendidos', 60, NULL,
       'Meta da loja de leads de WhatsApp de janeiro/2027 (fato conhecido informado pelo Bruno). Registrada em leads_atendidos: no CRM, os leads reais chegam pelos canais de WhatsApp (fontes zapi/muse). Meta diária não informada — fica para preenchimento na tela.'
WHERE NOT EXISTS (
  SELECT 1 FROM public.crm_monthly_goals
  WHERE scope = 'loja' AND reference_month = DATE '2027-01-01'
    AND metric = 'leads_atendidos'
);

COMMIT;
