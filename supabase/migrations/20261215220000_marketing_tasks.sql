-- Marketing de janeiro: área de tarefas do Kauã (Marketing Tráfego) e do Gesiel (Marketing Criativos) no CRM.
-- IMPORTANTE: aplicar ANTES, fora de transação:
--   ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'marketing';
-- Molde: crm_return_tasks (tarefa diária com ✅, RLS por dono, conclusão via RPC).

CREATE TABLE IF NOT EXISTS public.mkt_task_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignee_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  month date NOT NULL,
  area text NOT NULL,
  title text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mkt_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  scheduled_on date NOT NULL,
  title text NOT NULL,
  details text,
  area text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  post_url text,
  completed_at timestamptz,
  completed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignee_id, scheduled_on, title)
);

CREATE INDEX IF NOT EXISTS mkt_tasks_assignee_date_idx
  ON public.mkt_tasks (assignee_id, scheduled_on, sort_order);

ALTER TABLE public.mkt_task_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mkt_plans_select_own ON public.mkt_task_plans;
CREATE POLICY mkt_plans_select_own ON public.mkt_task_plans
  FOR SELECT TO authenticated
  USING (assignee_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS mkt_tasks_select_own ON public.mkt_tasks;
CREATE POLICY mkt_tasks_select_own ON public.mkt_tasks
  FOR SELECT TO authenticated
  USING (assignee_id = (SELECT auth.uid()));

-- Sem políticas de INSERT/UPDATE/DELETE para authenticated:
-- escrita é só via RPC (concluir / link do post) ou service_role (Master/seed).

CREATE OR REPLACE FUNCTION public.mkt_complete_task(task_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.mkt_tasks t
     SET completed_at = COALESCE(t.completed_at, now()),
         completed_by = COALESCE(t.completed_by, (SELECT auth.uid()))
   WHERE t.id = task_id
     AND t.assignee_id = (SELECT auth.uid());
  RETURN FOUND;
END
$function$;

CREATE OR REPLACE FUNCTION public.mkt_reopen_task(task_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.mkt_tasks t
     SET completed_at = NULL, completed_by = NULL
   WHERE t.id = task_id
     AND t.assignee_id = (SELECT auth.uid())
     AND t.completed_at IS NOT NULL;
  RETURN FOUND;
END
$function$;

CREATE OR REPLACE FUNCTION public.mkt_set_post_url(task_id uuid, p_url text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_url IS NOT NULL AND (length(p_url) > 500 OR p_url !~ '^https://') THEN
    RAISE EXCEPTION 'invalid_post_url';
  END IF;
  UPDATE public.mkt_tasks t
     SET post_url = NULLIF(p_url, '')
   WHERE t.id = task_id
     AND t.assignee_id = (SELECT auth.uid());
  RETURN FOUND;
END
$function$;

REVOKE ALL ON FUNCTION public.mkt_complete_task(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mkt_reopen_task(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mkt_set_post_url(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mkt_complete_task(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mkt_reopen_task(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mkt_set_post_url(uuid, text) TO authenticated;

-- Primeiro acesso: o link de uso único passa a aceitar também o papel marketing.
CREATE OR REPLACE FUNCTION public.crm_reserve_access_link(p_actor uuid, p_target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_id uuid;
BEGIN
 IF p_actor NOT IN('4215da90-7c48-4c6b-bd96-af504c9557b5'::uuid,'2846416e-03af-432d-b2d2-26431d5d069f'::uuid)
 OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_target AND role IN ('consultant','marketing')) THEN RAISE EXCEPTION 'consultant_unavailable'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm:access:'||p_target::text,0));
 IF EXISTS(SELECT 1 FROM public.crm_access_link_audit WHERE target_user_id=p_target AND created_at>now()-interval '60 seconds') THEN RAISE EXCEPTION 'access_link_rate_limited'; END IF;
 INSERT INTO public.crm_access_link_audit(actor_user_id,target_user_id) VALUES(p_actor,p_target) RETURNING id INTO v_id;
 RETURN jsonb_build_object('reservation_id',v_id,'status','pending');
END
$function$;
