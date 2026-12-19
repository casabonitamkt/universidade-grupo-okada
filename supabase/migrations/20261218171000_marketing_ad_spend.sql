-- Gerenciamento de Gastos do marketing: gastos diários de tráfego (Meta Ads) das lojas.
-- Fonte: rotina diária da Muse (leitura real do Gerenciador de Anúncios) — a tela NUNCA inventa número:
-- sem linha na tabela = "sem leitura" na aba.
-- Referências de verba (meta/teto) ficam em tabela SEPARADA (mkt_ad_budgets), só para comparação,
-- e nunca são somadas como gasto.

CREATE TABLE IF NOT EXISTS public.mkt_ad_spend (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  spend_date date NOT NULL,
  store text NOT NULL CHECK (store IN ('casa_bonita','sierra')),
  campaign_name text NOT NULL DEFAULT '',
  amount numeric(12,2) NOT NULL DEFAULT 0,
  impressions integer,
  clicks integer,
  conversations integer,
  source text NOT NULL DEFAULT 'meta_ads',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (spend_date, store, campaign_name)
);

CREATE INDEX IF NOT EXISTS mkt_ad_spend_date_idx
  ON public.mkt_ad_spend (spend_date, store);

CREATE TABLE IF NOT EXISTS public.mkt_ad_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store text NOT NULL CHECK (store IN ('casa_bonita','sierra','geral')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount numeric(12,2) NOT NULL,
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store, period_start, period_end)
);

ALTER TABLE public.mkt_ad_spend ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_ad_budgets ENABLE ROW LEVEL SECURITY;

-- Leitura: só quem é marketing ou admin (dado da equipe de marketing, não é pessoal).
DROP POLICY IF EXISTS mkt_ad_spend_select_marketing ON public.mkt_ad_spend;
CREATE POLICY mkt_ad_spend_select_marketing ON public.mkt_ad_spend
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = (SELECT auth.uid()) AND p.role IN ('marketing','admin')));

DROP POLICY IF EXISTS mkt_ad_budgets_select_marketing ON public.mkt_ad_budgets;
CREATE POLICY mkt_ad_budgets_select_marketing ON public.mkt_ad_budgets
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = (SELECT auth.uid()) AND p.role IN ('marketing','admin')));

-- Sem políticas de INSERT/UPDATE/DELETE para authenticated:
-- a escrita é da rotina diária (Management API) — a tela só lê.

-- Referências de verba conhecidas (meta/teto, NUNCA gasto):
INSERT INTO public.mkt_ad_budgets (store, period_start, period_end, amount, label) VALUES
  ('casa_bonita','2027-01-01','2027-01-31',5000,'Verba de janeiro/2027 — Casa Bonita'),
  ('sierra','2027-01-01','2027-01-31',2000,'Verba de janeiro/2027 — Sierra'),
  ('geral','2026-12-21','2027-01-03',600,'Teto do tráfego do recesso (21/12–03/01)')
ON CONFLICT (store, period_start, period_end) DO NOTHING;
