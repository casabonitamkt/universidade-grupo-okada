-- Copiloto Fase 2 (17/12/2026): análise pós-atendimento com nota (C1 + M4).
-- Uma linha por fechamento/análise de atendimento gerado pela função oficial
-- crm-copiloto (action='fechamento'). A nota é normalizada: score =
-- obtained_points / applicable_points * 100, calculado no servidor a partir
-- dos critérios aplicáveis (critério fora de vigência ou sem objeto sai da
-- conta). `criteria` guarda, por critério: key, label, max_points,
-- applicable, obtained_points e evidence (trecho/momento que sustenta).
-- Sem conteúdo bruto da conversa além das evidências curtas citadas.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.crm_copilot_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  consultant_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  score numeric(5,2) NOT NULL CHECK (score >= 0 AND score <= 100),
  applicable_points integer NOT NULL CHECK (applicable_points > 0),
  obtained_points numeric(6,2) NOT NULL CHECK (obtained_points >= 0),
  criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_copilot_analyses_consultant_idx
  ON public.crm_copilot_analyses (consultant_id, created_at DESC);
CREATE INDEX crm_copilot_analyses_lead_idx
  ON public.crm_copilot_analyses (lead_id, created_at DESC);

ALTER TABLE public.crm_copilot_analyses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_copilot_analyses FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.crm_copilot_analyses TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_copilot_analyses TO service_role;

-- A consultora lê as próprias análises; a direção (admin) lê tudo (M4).
CREATE POLICY crm_copilot_analyses_read ON public.crm_copilot_analyses
FOR SELECT TO authenticated USING (
  consultant_id = (SELECT auth.uid()) OR public.crm_is_admin()
);
-- A consultora só grava análise de lead da própria carteira.
CREATE POLICY crm_copilot_analyses_insert ON public.crm_copilot_analyses
FOR INSERT TO authenticated WITH CHECK (
  consultant_id = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.crm_pilot_leads l
    WHERE l.id = crm_copilot_analyses.lead_id
      AND l.owner_consultant_id = (SELECT auth.uid())
  )
);

COMMIT;
