-- Planejamento Mensal pessoal do marketing (Kauã e Gesiel): camada PESSOAL, ao lado da oficial.
-- NÃO toca em mkt_task_plans nem mkt_tasks: a Tarefa geral e as tarefas oficiais continuam intactas.
-- Molde: marketing_tasks.sql — RLS por dono (assignee_id = auth.uid()) e escrita só via RPC SECURITY DEFINER.

CREATE TABLE IF NOT EXISTS public.mkt_personal_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month date NOT NULL,
  content text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignee_id, month)
);

ALTER TABLE public.mkt_personal_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mkt_personal_plans_select_own ON public.mkt_personal_plans;
CREATE POLICY mkt_personal_plans_select_own ON public.mkt_personal_plans
  FOR SELECT TO authenticated
  USING (assignee_id = (SELECT auth.uid()));

-- Sem políticas de INSERT/UPDATE/DELETE para authenticated:
-- escrita é só via RPC abaixo (o dono vem de auth.uid(), nunca de parâmetro).

CREATE OR REPLACE FUNCTION public.mkt_save_personal_plan(p_month date, p_content text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF p_month IS NULL THEN RAISE EXCEPTION 'invalid_month'; END IF;
  IF p_content IS NOT NULL AND length(p_content) > 20000 THEN RAISE EXCEPTION 'content_too_long'; END IF;
  INSERT INTO public.mkt_personal_plans (assignee_id, month, content)
  VALUES (v_uid, date_trunc('month', p_month)::date, COALESCE(p_content, ''))
  ON CONFLICT (assignee_id, month)
  DO UPDATE SET content = EXCLUDED.content, updated_at = now();
  RETURN true;
END
$function$;

REVOKE ALL ON FUNCTION public.mkt_save_personal_plan(date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mkt_save_personal_plan(date, text) TO authenticated;
