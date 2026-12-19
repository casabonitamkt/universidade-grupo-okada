-- Agendas da equipe no Master (pedido do Bruno em 18/12/2026, 21:45):
-- ele quer entrar ELE MESMO na agenda de qualquer pessoa da equipe pelo
-- Master, clicar no dia e criar a tarefa COM HORÁRIO. Antecipa o K1 da
-- Leva 2 (criar tarefas de marketing na tela) e uma versão mínima do C2
-- da Leva 3 (tarefas das consultoras).
--
-- O que esta migração faz, sem mudar o comportamento de nada que já existe:
-- 1. mkt_tasks ganha a coluna scheduled_time (time, nullable): tarefas
--    antigas ficam sem horário e as telas seguem exibindo como hoje.
-- 2. mkt_tasks ganha policies ADITIVAS de SELECT e INSERT para admin
--    (Master) — a policy existente mkt_tasks_select_own não muda e quem
--    não é admin continua vendo/criando exatamente o que via/criava.
-- 3. Nova tabela crm_staff_tasks: tarefas genéricas das consultoras (e do
--    Thiago), que hoje não têm tabela própria. RLS: a pessoa lê as suas;
--    admin lê todas e é o único que cria (created_by = quem criou).
--    Não há policy de UPDATE/DELETE: concluir/reabrir é pelas RPCs
--    crm_complete_staff_task / crm_reopen_staff_task (mesmo desenho de
--    crm_complete_return_task), para a pessoa não editar título/detalhe.
-- 4. RPC staff_agenda (security definer, SOMENTE admin): devolve os
--    compromissos de uma pessoa num período, já unificados — tarefas de
--    marketing (Kauã/Gesiel), tarefas da equipe + retornos com o nome do
--    cliente (consultoras/Thiago). Existe porque crm_pilot_leads e
--    crm_return_tasks não têm leitura de cliente para admin (a leitura
--    gerencial deles é pela API service-role); a RPC evita abrir policy
--    nova nessas tabelas.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Horário nas tarefas de marketing --------------------------------------
ALTER TABLE public.mkt_tasks
  ADD COLUMN IF NOT EXISTS scheduled_time time;

-- 2. Policies aditivas de admin em mkt_tasks --------------------------------
DROP POLICY IF EXISTS mkt_tasks_select_admin ON public.mkt_tasks;
CREATE POLICY mkt_tasks_select_admin ON public.mkt_tasks
  FOR SELECT TO authenticated
  USING (public.crm_is_admin());

DROP POLICY IF EXISTS mkt_tasks_insert_admin ON public.mkt_tasks;
CREATE POLICY mkt_tasks_insert_admin ON public.mkt_tasks
  FOR INSERT TO authenticated
  WITH CHECK (public.crm_is_admin());

-- 3. Tarefas genéricas das consultoras -------------------------------------
CREATE TABLE IF NOT EXISTS public.crm_staff_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.profiles(id),
  title text NOT NULL,
  details text,
  scheduled_on date NOT NULL,
  scheduled_time time,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_staff_tasks_person_day_idx
  ON public.crm_staff_tasks (person_id, scheduled_on);

ALTER TABLE public.crm_staff_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_staff_tasks_select ON public.crm_staff_tasks;
CREATE POLICY crm_staff_tasks_select ON public.crm_staff_tasks
  FOR SELECT TO authenticated
  USING (person_id = (SELECT auth.uid()) OR public.crm_is_admin());

DROP POLICY IF EXISTS crm_staff_tasks_insert_admin ON public.crm_staff_tasks;
CREATE POLICY crm_staff_tasks_insert_admin ON public.crm_staff_tasks
  FOR INSERT TO authenticated
  WITH CHECK (public.crm_is_admin() AND created_by = (SELECT auth.uid()));

GRANT SELECT, INSERT ON public.crm_staff_tasks TO authenticated;

-- 4. Agenda unificada de uma pessoa (somente admin) -------------------------
CREATE OR REPLACE FUNCTION public.staff_agenda(p_person_id uuid, p_from date, p_to date)
 RETURNS TABLE(kind text, ref_id uuid, scheduled_on date, scheduled_time time,
               title text, details text, done_at timestamptz)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_role text;
BEGIN
  IF NOT public.crm_is_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF p_person_id IS NULL OR p_from IS NULL OR p_to IS NULL
     OR p_to < p_from OR (p_to - p_from) > 92 THEN
    RAISE EXCEPTION 'invalid_range';
  END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = p_person_id;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'person_not_found';
  END IF;
  IF v_role = 'marketing' THEN
    RETURN QUERY
      SELECT 'tarefa'::text, t.id, t.scheduled_on, t.scheduled_time,
             t.title, t.details, t.completed_at
        FROM public.mkt_tasks t
       WHERE t.assignee_id = p_person_id
         AND t.scheduled_on BETWEEN p_from AND p_to
       ORDER BY t.scheduled_on, t.scheduled_time NULLS LAST, t.sort_order, t.created_at;
  ELSIF v_role = 'consultant' THEN
    RETURN QUERY
      SELECT s.kind, s.ref_id, s.scheduled_on, s.scheduled_time,
             s.title, s.details, s.done_at
        FROM (
          SELECT 'tarefa'::text AS kind, t.id AS ref_id, t.scheduled_on,
                 t.scheduled_time, t.title, t.details, t.done_at
            FROM public.crm_staff_tasks t
           WHERE t.person_id = p_person_id
             AND t.scheduled_on BETWEEN p_from AND p_to
          UNION ALL
          SELECT 'retorno'::text, r.id, r.scheduled_on, NULL::time,
                 COALESCE(NULLIF(l.display_name, ''), 'Cliente'),
                 r.action, r.completed_at
            FROM public.crm_return_tasks r
            LEFT JOIN public.crm_pilot_leads l ON l.id = r.lead_id
           WHERE r.owner_consultant_id = p_person_id
             AND r.scheduled_on BETWEEN p_from AND p_to
        ) s
       ORDER BY s.scheduled_on, s.scheduled_time NULLS LAST, s.kind, s.title;
  END IF;
END
$function$;

REVOKE ALL ON FUNCTION public.staff_agenda(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_agenda(uuid, date, date) TO authenticated;

-- 5. Concluir / reabrir a própria tarefa (desenho de crm_complete_return_task)
CREATE OR REPLACE FUNCTION public.crm_complete_staff_task(task_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.crm_staff_tasks t
     SET done_at = COALESCE(t.done_at, now())
   WHERE t.id = task_id
     AND t.person_id = (SELECT auth.uid());
  RETURN FOUND;
END
$function$;

CREATE OR REPLACE FUNCTION public.crm_reopen_staff_task(task_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.crm_staff_tasks t
     SET done_at = NULL
   WHERE t.id = task_id
     AND t.person_id = (SELECT auth.uid());
  RETURN FOUND;
END
$function$;

REVOKE ALL ON FUNCTION public.crm_complete_staff_task(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_complete_staff_task(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.crm_reopen_staff_task(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_reopen_staff_task(uuid) TO authenticated;

COMMIT;
