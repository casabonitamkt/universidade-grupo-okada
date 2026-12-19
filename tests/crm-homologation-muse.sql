\set ON_ERROR_STOP on

-- Disposable database only. Replay the seed with the profiles as they were
-- at the time of the migration.
UPDATE public.profiles SET role = 'consultant' WHERE role = 'arquiteto';
INSERT INTO public.crm_pilot_leads (source, phone, display_name)
VALUES ('zapi', '00000000000', 'Cliente fictício Zappy');
INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, body)
SELECT id, 'zapi', 'test-instance', 'test-message', 'entrada', 'Histórico fictício'
FROM public.crm_pilot_leads WHERE source = 'zapi';

\ir ../supabase/migrations/20261212052604_muse_lead_integration.sql

BEGIN;
UPDATE public.profiles
SET role = 'arquiteto'
WHERE id = (SELECT consultant_id FROM public.crm_muse_consultants WHERE slug = 'thiago');
SET LOCAL ROLE service_role;

DO $test$
DECLARE
  payload jsonb := '{
    "schema_version":"1.0",
    "external_event_id":"test-homologacao-muse",
    "channel":"whatsapp",
    "channel_account_id":"test-conta",
    "external_contact_id":"test-contato",
    "contact":{"name":"Cliente fictício"},
    "qualification":{"summary":"Registro fictício para homologação"},
    "routing":{"store_id":"casa_bonita","consultant":"thiago"},
    "is_test":true
  }';
  event_id text := 'test-homologacao-muse';
  request_hash text := repeat('0', 64);
  created jsonb;
  replayed jsonb;
BEGIN
  BEGIN
    PERFORM public.crm_muse_ingest(payload, event_id, request_hash);
    RAISE EXCEPTION 'O perfil de arquiteto aceitou a triagem';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'consultant_unavailable' THEN
      RAISE;
    END IF;
  END;

  payload := jsonb_set(payload, '{routing,consultant}', '"juliana"');
  created := public.crm_muse_ingest(payload, event_id, request_hash);
  replayed := public.crm_muse_ingest(payload, event_id, request_hash);
  IF created->>'created' IS DISTINCT FROM 'true'
     OR created->>'consultant' IS DISTINCT FROM 'juliana'
     OR replayed->>'duplicate' IS DISTINCT FROM 'true'
     OR replayed->>'lead_id' IS DISTINCT FROM created->>'lead_id'
     OR (SELECT count(*) FROM public.crm_pilot_leads WHERE source = 'muse') <> 1
     OR NOT EXISTS (SELECT 1 FROM public.crm_muse_lead_details WHERE is_test)
     OR (SELECT count(*) FROM public.crm_pilot_messages) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.crm_pilot_messages
                    WHERE external_message_id = 'test-message' AND body = 'Histórico fictício') THEN
    RAISE EXCEPTION 'Falha ao registrar a triagem fictícia ou preservar o histórico Zappy';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_pilot_leads WHERE source = 'muse')
     OR EXISTS (SELECT 1 FROM public.crm_muse_events)
     OR (SELECT count(*) FROM public.crm_pilot_messages) <> 1 THEN
    RAISE EXCEPTION 'A reversão deixou registros do teste ou alterou o histórico';
  END IF;
END
$test$;
