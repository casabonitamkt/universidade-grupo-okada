\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TABLE public.crm_pilot_leads (
  id uuid PRIMARY KEY,
  owner_consultant_id uuid NOT NULL,
  stage text NOT NULL,
  next_contact_on date,
  next_contact_action text
);
ALTER TABLE public.crm_pilot_leads ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.crm_pilot_leads TO authenticated;
CREATE POLICY fixture_lead_read ON public.crm_pilot_leads FOR SELECT TO authenticated
  USING (owner_consultant_id = (select auth.uid()));
\ir ../migrations/2026-12-01-crm-execucao-retornos.sql
\ir ../migrations/2026-12-08-crm-conclusao-retornos.sql

BEGIN;
SET LOCAL TIME ZONE 'America/Sao_Paulo';
INSERT INTO public.crm_pilot_leads (id, owner_consultant_id, stage, next_contact_on, next_contact_action)
VALUES
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000101', 'proposta', current_date, 'Ação inicial'),
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000101', 'proposta', current_date - 1, 'Retorno antigo'),
  ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000102', 'proposta', current_date, 'Retorno de outro consultor');
UPDATE public.crm_pilot_leads SET next_contact_action='Confirmar medidas'
WHERE id='00000000-0000-4000-8000-000000000001';
UPDATE public.crm_pilot_leads SET next_contact_on=current_date+1,next_contact_action='Novo retorno'
WHERE id='00000000-0000-4000-8000-000000000002';
SELECT set_config('fixture.foreign_task', id::text, true) FROM public.crm_return_tasks
WHERE lead_id='00000000-0000-4000-8000-000000000003';
SELECT set_config('fixture.completed_task', id::text, true) FROM public.crm_return_tasks
WHERE lead_id='00000000-0000-4000-8000-000000000001';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000101';
DO $$
DECLARE
  current_task uuid := current_setting('fixture.completed_task')::uuid;
  rescheduled_lead uuid := '00000000-0000-4000-8000-000000000002';
  old_task uuid;
  future_task uuid;
BEGIN
  SELECT id INTO STRICT old_task FROM public.crm_return_tasks WHERE lead_id=rescheduled_lead AND scheduled_on=current_date-1;
  SELECT id INTO STRICT future_task FROM public.crm_return_tasks WHERE lead_id=rescheduled_lead AND scheduled_on=current_date+1;
  IF NOT EXISTS (SELECT 1 FROM public.crm_return_tasks WHERE id=current_task AND action='Confirmar medidas') THEN
    RAISE EXCEPTION 'Ao editar o retorno na mesma data, a ação deve atualizar a tarefa pendente';
  END IF;
  IF NOT public.crm_complete_return_task(current_task) THEN
    RAISE EXCEPTION 'O consultor não conseguiu concluir seu retorno de hoje';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_pilot_leads WHERE id='00000000-0000-4000-8000-000000000001'
      AND next_contact_on IS NULL AND next_contact_action IS NULL) THEN
    RAISE EXCEPTION 'O retorno já concluído continua na agenda do contato';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_return_tasks WHERE id=current_task AND completed_at IS NOT NULL AND action='Confirmar medidas') THEN
    RAISE EXCEPTION 'A conclusão perdeu o histórico da ação executada';
  END IF;
  IF NOT public.crm_complete_return_task(old_task) OR NOT EXISTS (
      SELECT 1 FROM public.crm_pilot_leads WHERE id=rescheduled_lead AND next_contact_on=current_date+1 AND next_contact_action='Novo retorno') THEN
    RAISE EXCEPTION 'Concluir o retorno antigo removeu o retorno já reagendado';
  END IF;
  IF public.crm_complete_return_task(future_task) THEN
    RAISE EXCEPTION 'A função aceitou concluir um retorno de dia futuro';
  END IF;
  IF public.crm_complete_return_task(current_setting('fixture.foreign_task')::uuid) THEN
    RAISE EXCEPTION 'A função aceitou concluir o retorno de outro consultor';
  END IF;
END;
$$;
RESET ROLE;

UPDATE public.crm_pilot_leads SET next_contact_on=current_date,next_contact_action='Novo compromisso na mesma data'
WHERE id='00000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  current_task uuid := current_setting('fixture.completed_task')::uuid;
BEGIN
  IF NOT public.crm_complete_return_task(current_task) OR NOT EXISTS (
    SELECT 1 FROM public.crm_pilot_leads WHERE id='00000000-0000-4000-8000-000000000001'
      AND next_contact_action='Novo compromisso na mesma data' AND next_contact_on=current_date
  ) OR NOT EXISTS (
    SELECT 1 FROM public.crm_return_tasks WHERE id=current_task AND completed_at IS NOT NULL AND action='Confirmar medidas'
  ) THEN
    RAISE EXCEPTION 'Repetir a conclusão alterou um compromisso posterior ou seu histórico';
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF has_function_privilege('anon','public.crm_complete_return_task(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Uma sessão anônima recebeu permissão para concluir retornos';
  END IF;
END;
$$;
ROLLBACK;
