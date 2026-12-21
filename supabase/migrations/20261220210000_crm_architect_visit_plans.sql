-- Visitas mensais a arquitetos (pedido do Bruno, 20/12/2026): cada consultora
-- (Aline, Juliana e Grasiele) sai 1x por mês para visitar e prospectar
-- arquitetos presencialmente. Antes do dia 05 de cada mês ela registra o
-- planejamento do mês: a CIDADE e quais ARQUITETOS da própria carteira
-- (public.architect_portfolio) vai visitar, com a data prevista; depois da
-- visita, registra o status (realizado / não realizado) e o resultado.
-- Uma linha por mês x consultora em crm_architect_visit_plans; os arquitetos
-- escolhidos ficam em crm_architect_visit_plan_items (FK para a carteira).
-- "Preencheu o mês" = city preenchida E pelo menos 1 arquiteto marcado.
-- Escrita: a própria consultora, pela tela dela (RLS: só as próprias linhas).
-- Leitura: a consultora lê as suas; a direção (Master) lê tudo (crm_is_admin)
-- e a API /api/crm-master?view=architect-visits lê via service_role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_architect_visit_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month_start date NOT NULL CHECK (month_start = date_trunc('month', month_start)::date),
  consultant_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  consultant_slug text NOT NULL CHECK (consultant_slug IN ('aline','juliana','grasiele')),
  store_id text NOT NULL DEFAULT 'casa_bonita' CHECK (store_id = 'casa_bonita'),
  city text CHECK (city IS NULL OR char_length(city) BETWEEN 1 AND 120),
  planned_date date,
  status text NOT NULL DEFAULT 'planejado'
    CHECK (status IN ('planejado','realizado','nao_realizado')),
  result_notes text CHECK (result_notes IS NULL OR char_length(result_notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (month_start, consultant_id)
);
CREATE INDEX crm_architect_visit_plans_month_idx
  ON public.crm_architect_visit_plans (month_start DESC, consultant_slug);

CREATE TABLE public.crm_architect_visit_plan_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.crm_architect_visit_plans(id) ON DELETE CASCADE,
  architect_id uuid NOT NULL REFERENCES public.architect_portfolio(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, architect_id)
);
CREATE INDEX crm_architect_visit_plan_items_plan_idx
  ON public.crm_architect_visit_plan_items (plan_id);
CREATE INDEX crm_architect_visit_plan_items_architect_idx
  ON public.crm_architect_visit_plan_items (architect_id);

-- --------------------------------------------------------------------- RLS
ALTER TABLE public.crm_architect_visit_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_architect_visit_plans FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_architect_visit_plans TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_architect_visit_plans TO service_role;

CREATE POLICY crm_architect_visit_plans_select ON public.crm_architect_visit_plans
FOR SELECT TO authenticated USING (
  consultant_id = (SELECT auth.uid()) OR public.crm_is_admin()
);
CREATE POLICY crm_architect_visit_plans_insert ON public.crm_architect_visit_plans
FOR INSERT TO authenticated WITH CHECK (
  consultant_id = (SELECT auth.uid())
);
CREATE POLICY crm_architect_visit_plans_update ON public.crm_architect_visit_plans
FOR UPDATE TO authenticated USING (
  consultant_id = (SELECT auth.uid())
) WITH CHECK (
  consultant_id = (SELECT auth.uid())
);
CREATE POLICY crm_architect_visit_plans_delete ON public.crm_architect_visit_plans
FOR DELETE TO authenticated USING (
  consultant_id = (SELECT auth.uid())
);

ALTER TABLE public.crm_architect_visit_plan_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_architect_visit_plan_items FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_architect_visit_plan_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_architect_visit_plan_items TO service_role;

CREATE POLICY crm_architect_visit_plan_items_select ON public.crm_architect_visit_plan_items
FOR SELECT TO authenticated USING (
  EXISTS (
    SELECT 1 FROM public.crm_architect_visit_plans p
     WHERE p.id = plan_id
       AND (p.consultant_id = (SELECT auth.uid()) OR public.crm_is_admin())
  )
);
CREATE POLICY crm_architect_visit_plan_items_insert ON public.crm_architect_visit_plan_items
FOR INSERT TO authenticated WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.crm_architect_visit_plans p
     WHERE p.id = plan_id AND p.consultant_id = (SELECT auth.uid())
  )
);
CREATE POLICY crm_architect_visit_plan_items_delete ON public.crm_architect_visit_plan_items
FOR DELETE TO authenticated USING (
  EXISTS (
    SELECT 1 FROM public.crm_architect_visit_plans p
     WHERE p.id = plan_id AND p.consultant_id = (SELECT auth.uid())
  )
);

COMMIT;
