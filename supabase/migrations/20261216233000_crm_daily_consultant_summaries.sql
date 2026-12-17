-- Resumo diário das consultoras (pedido do Bruno, 16/12/2026): uma linha por
-- dia x consultora com o previsto x feito do dia, gravada pela rotina das
-- 08:00 da Muse via POST /api/muse-daily-summary (service_role) e lida pela
-- aba "Resumo diário consultoras" do Master (/api/crm-master?view=daily-summaries).
-- Definição das métricas (dia em America/Sao_Paulo, fontes reais do CRM):
--   retornos previstos/feitos/não feitos -> public.crm_return_tasks
--     (scheduled_on = dia; feito = completed_at preenchido; não feito =
--      completed_at nulo, nomeado em returns_missed com cliente e ação);
--   clientes atendidos -> clientes distintos da consultora (sem leads de
--     teste) com mensagens em public.crm_pilot_messages naquele dia;
--   leads novos -> public.crm_pilot_leads criados no dia (is_test separados
--     em new_leads_test; detalhe nome/origem em new_leads_detail);
--   próximos passos -> public.crm_return_tasks gravados naquele dia
--     (recorded_at), com cliente, ação e data marcada, em next_steps.
-- has_activity = houve movimento de clientes reais (lead de teste não conta);
-- dia sem movimento aparece no Master como "sem movimento registrado".
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_daily_consultant_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  summary_date date NOT NULL,
  consultant_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  consultant_slug text NOT NULL CHECK (consultant_slug IN ('aline','juliana','grasiele')),
  store_id text NOT NULL DEFAULT 'casa_bonita' CHECK (store_id = 'casa_bonita'),
  returns_planned integer NOT NULL DEFAULT 0 CHECK (returns_planned >= 0),
  returns_done integer NOT NULL DEFAULT 0 CHECK (returns_done >= 0),
  returns_missed jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(returns_missed) = 'array'),
  clients_attended integer NOT NULL DEFAULT 0 CHECK (clients_attended >= 0),
  new_leads integer NOT NULL DEFAULT 0 CHECK (new_leads >= 0),
  new_leads_test integer NOT NULL DEFAULT 0 CHECK (new_leads_test >= 0),
  new_leads_detail jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(new_leads_detail) = 'array'),
  next_steps jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(next_steps) = 'array'),
  has_activity boolean NOT NULL DEFAULT false,
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 2000),
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metrics) = 'object'),
  generated_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (summary_date, consultant_id)
);
CREATE INDEX crm_daily_consultant_summaries_day_idx
  ON public.crm_daily_consultant_summaries (summary_date DESC, consultant_slug);

-- --------------------------------------------------------------------- RLS
-- Escrita só do servidor (service_role, via /api/muse-daily-summary).
-- Leitura: a direção (Master) lê tudo; a consultora lê só os próprios resumos.
ALTER TABLE public.crm_daily_consultant_summaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_daily_consultant_summaries FROM PUBLIC, anon;
GRANT SELECT ON public.crm_daily_consultant_summaries TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_daily_consultant_summaries TO service_role;

CREATE POLICY crm_daily_consultant_summaries_read ON public.crm_daily_consultant_summaries
FOR SELECT TO authenticated USING (
  consultant_id = (SELECT auth.uid()) OR public.crm_is_admin()
);

COMMIT;
