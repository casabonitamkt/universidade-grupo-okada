\set ON_ERROR_STOP on

-- Disposable PostgreSQL. Start with the same empty prerequisites observed
-- in the Supabase preview, leaving profiles unprovisioned.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  full_name text NOT NULL,
  role text NOT NULL,
  store text NOT NULL
);
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean NOT NULL,
  file_size_limit bigint,
  allowed_mime_types text[]
);

-- Exact historical DDL recovered from the Supabase migration ledger.
\ir fixtures/20261026194408_crm_zapi_piloto.sql
\ir ../supabase/migrations/20261217192557_consultant_coexistence.sql

BEGIN;
INSERT INTO public.crm_pilot_leads (source, phone, display_name)
VALUES ('zapi', '00000000000', 'Cliente fictício Zappy');
INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, body)
SELECT id, 'zapi', 'test-instance', 'test-message', 'entrada', 'Histórico fictício'
FROM public.crm_pilot_leads WHERE source = 'zapi';

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_pilot_messages WHERE source = 'zapi') <> 1 THEN
    RAISE EXCEPTION 'Não foi possível registrar o histórico fictício';
  END IF;
  IF (SELECT count(*) FROM public.crm_consultant_channels) <> 3
     OR EXISTS (SELECT 1 FROM public.crm_consultant_channels
                WHERE status <> 'pending' OR phone_number_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Os três canais deveriam iniciar pendentes de cadastro';
  END IF;
END
$test$;
ROLLBACK;
