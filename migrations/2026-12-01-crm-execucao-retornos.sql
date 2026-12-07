BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.crm_return_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  owner_consultant_id uuid NOT NULL,
  scheduled_on date NOT NULL,
  action text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (lead_id, owner_consultant_id, scheduled_on)
);

ALTER TABLE public.crm_return_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_return_tasks FROM anon, authenticated;
GRANT SELECT ON public.crm_return_tasks TO authenticated, service_role;
CREATE POLICY crm_return_tasks_read_own ON public.crm_return_tasks
  FOR SELECT TO authenticated USING (
    owner_consultant_id = (select auth.uid()) AND EXISTS (
      SELECT 1 FROM public.crm_pilot_leads l
      WHERE l.id = lead_id AND l.owner_consultant_id = (select auth.uid())
    )
  );

CREATE FUNCTION public.crm_record_return_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.next_contact_on IS NOT NULL AND NEW.next_contact_action IS NOT NULL
       AND NEW.owner_consultant_id IS NOT NULL AND NEW.stage NOT IN ('ganho','perdido') THEN
    INSERT INTO public.crm_return_tasks (lead_id,owner_consultant_id,scheduled_on,action)
    VALUES (NEW.id,NEW.owner_consultant_id,NEW.next_contact_on,NEW.next_contact_action)
    ON CONFLICT (lead_id,owner_consultant_id,scheduled_on) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_record_return_task() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER crm_record_return_task
AFTER INSERT OR UPDATE OF next_contact_on, next_contact_action, owner_consultant_id, stage
ON public.crm_pilot_leads FOR EACH ROW EXECUTE FUNCTION public.crm_record_return_task();

CREATE FUNCTION public.crm_complete_return_task(task_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.crm_return_tasks t SET completed_at = COALESCE(t.completed_at, now())
  WHERE t.id = task_id AND t.owner_consultant_id = (select auth.uid())
    AND t.scheduled_on <= (now() AT TIME ZONE 'America/Sao_Paulo')::date
    AND EXISTS (
      SELECT 1 FROM public.crm_pilot_leads l
      WHERE l.id = t.lead_id AND l.owner_consultant_id = (select auth.uid())
    );
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_complete_return_task(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_complete_return_task(uuid) TO authenticated;

-- Start the ledger on rollout. Past work cannot be reconstructed from current schedules.
INSERT INTO public.crm_return_tasks (lead_id,owner_consultant_id,scheduled_on,action)
SELECT id,owner_consultant_id,next_contact_on,next_contact_action
FROM public.crm_pilot_leads
WHERE owner_consultant_id IS NOT NULL AND next_contact_action IS NOT NULL
  AND next_contact_on >= (now() AT TIME ZONE 'America/Sao_Paulo')::date
  AND stage NOT IN ('ganho','perdido')
ON CONFLICT (lead_id,owner_consultant_id,scheduled_on) DO NOTHING;

COMMIT;
