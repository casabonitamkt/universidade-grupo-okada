\set ON_ERROR_STOP on

-- Reuse the disposable database after replaying the historical Muse seed.
-- Start with the enum values currently present in the Supabase preview.
CREATE TYPE public.app_role AS ENUM ('admin', 'consultant');
ALTER TABLE public.profiles ALTER COLUMN role TYPE public.app_role USING role::public.app_role;
CREATE TABLE public.allowed_users (email text PRIMARY KEY, role public.app_role NOT NULL);
GRANT SELECT ON public.profiles TO authenticated;

CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

-- Historical owner read access (migration 20261029182545).
GRANT SELECT ON public.crm_pilot_leads, public.crm_pilot_messages TO authenticated;
CREATE POLICY crm_pilot_leads_owner_read ON public.crm_pilot_leads
  FOR SELECT TO authenticated USING (owner_consultant_id = (SELECT auth.uid()));
CREATE POLICY crm_pilot_messages_owner_read ON public.crm_pilot_messages
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.crm_pilot_leads l
            WHERE l.id = lead_id AND l.owner_consultant_id = (SELECT auth.uid()))
  );

\ir fixtures/20261030121800_crm_pilot_consultant_workflow.sql
\ir ../migrations/2026-11-25-crm-agenda-retornos.sql
\ir ../migrations/2026-12-01-crm-execucao-retornos.sql

INSERT INTO public.crm_pilot_leads
  (source, phone, display_name, owner_consultant_id, next_contact_on, next_contact_action)
SELECT 'zapi', test.phone, 'Cliente fictício', p.id, CURRENT_DATE, 'Retorno fictício'
FROM (VALUES
  ('c6e732c0-30d8-4d70-85b1-573a853f71e8'::uuid, '00000000001'),
  ('26a3b44c-39ad-44c7-a053-4a22043f9ece'::uuid, '00000000002')
) AS test(id, phone)
JOIN public.profiles p USING (id);

INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, body, event_at)
SELECT id, 'zapi', 'test-instance', 'test-role-' || phone, 'entrada', 'Histórico fictício',
       '2026-12-10T12:00:00Z'::timestamptz
FROM public.crm_pilot_leads WHERE phone IN ('00000000001', '00000000002');

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = 'c6e732c0-30d8-4d70-85b1-573a853f71e8';
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_pilot_leads) <> 1
     OR (SELECT count(*) FROM public.crm_pilot_messages) <> 1
     OR (SELECT count(*) FROM public.crm_return_tasks) <> 1 THEN
    RAISE EXCEPTION 'O perfil anterior deveria enxergar a própria carteira fictícia';
  END IF;
END
$test$;
ROLLBACK;
