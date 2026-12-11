BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.crm_record_return_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.next_contact_on IS NOT NULL AND NEW.next_contact_action IS NOT NULL
       AND NEW.owner_consultant_id IS NOT NULL AND NEW.stage NOT IN ('ganho','perdido') THEN
    INSERT INTO public.crm_return_tasks AS task (lead_id,owner_consultant_id,scheduled_on,action)
    VALUES (NEW.id,NEW.owner_consultant_id,NEW.next_contact_on,NEW.next_contact_action)
    ON CONFLICT (lead_id,owner_consultant_id,scheduled_on) DO UPDATE SET action=EXCLUDED.action
    WHERE task.completed_at IS NULL AND task.action IS DISTINCT FROM EXCLUDED.action;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_complete_return_task(task_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  consultant_id uuid := (select auth.uid());
  today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  target_lead_id uuid;
  finished_date date;
  finished_action text;
BEGIN
  -- A edição da agenda bloqueia o contato antes de atualizar a tarefa no gatilho.
  -- A conclusão segue a mesma ordem para não concorrer com um reagendamento.
  SELECT l.id INTO target_lead_id
  FROM public.crm_pilot_leads l
  JOIN public.crm_return_tasks t ON t.lead_id=l.id
  WHERE t.id=task_id AND t.owner_consultant_id=consultant_id
    AND l.owner_consultant_id=consultant_id AND t.scheduled_on<=today
  FOR UPDATE OF l;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.crm_return_tasks t SET completed_at=now()
  WHERE t.id=task_id AND t.lead_id=target_lead_id AND t.owner_consultant_id=consultant_id
    AND t.scheduled_on<=today AND t.completed_at IS NULL
  RETURNING t.scheduled_on,t.action INTO finished_date,finished_action;

  IF FOUND THEN
    UPDATE public.crm_pilot_leads l SET next_contact_on=NULL,next_contact_action=NULL
    WHERE l.id=target_lead_id AND l.owner_consultant_id=consultant_id
      AND l.next_contact_on=finished_date AND l.next_contact_action=finished_action;
  END IF;
  RETURN true;
END;
$$;

COMMIT;
