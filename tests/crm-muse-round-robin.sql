\set ON_ERROR_STOP on

CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text,
  public boolean,
  file_size_limit bigint,
  allowed_mime_types text[]
);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, role text, store text);
CREATE TABLE public.crm_pilot_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CONSTRAINT crm_pilot_leads_source_check CHECK (source IN ('simulador', 'zapi')),
  phone text NOT NULL,
  display_name text,
  store text,
  owner_consultant_id uuid REFERENCES public.profiles(id),
  stage text,
  CONSTRAINT crm_pilot_leads_source_phone_key UNIQUE (source, phone)
);
GRANT SELECT ON public.profiles TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.crm_pilot_leads TO service_role;

-- Disposable profile records matching the identifiers required by the original migration.
INSERT INTO public.profiles (id, full_name, role, store) VALUES
  ('b3ccd23e-905b-49fa-b9f2-a8679f031a58', 'Aline Aguiar', 'consultant', 'Casa Bonita Móveis'),
  ('26a3b44c-39ad-44c7-a053-4a22043f9ece', 'Juliana Miguel', 'consultant', 'Casa Bonita Móveis'),
  ('af95dee3-e9fe-44d3-b599-ce6a771992fe', 'Grasiele Cristina', 'consultant', 'Casa Bonita Móveis'),
  ('c6e732c0-30d8-4d70-85b1-573a853f71e8', 'Thiago Gomes', 'consultant', 'Casa Bonita Móveis');

\ir ../supabase/migrations/20261212052604_muse_lead_integration.sql

CREATE FUNCTION pg_temp.ingest_muse(event_id text, contact_id text, consultant text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.crm_muse_ingest(
    jsonb_build_object(
      'schema_version', '1.0',
      'is_test', true,
      'external_event_id', event_id,
      'external_contact_id', contact_id,
      'channel', 'instagram',
      'channel_account_id', 'test-rodizio',
      'contact', jsonb_build_object('name', 'Contato fictício'),
      'qualification', jsonb_build_object('summary', 'Teste de distribuição'),
      'routing', jsonb_build_object('store_id', 'casa_bonita', 'consultant', consultant)
    ), event_id, repeat('a', 64)
  );
$$;

-- Seed an existing assignment and a cursor from before the migration.
SET ROLE service_role;
SELECT pg_temp.ingest_muse('test-existing', 'test-existing', 'thiago');
UPDATE public.crm_muse_routing_state SET last_order=4 WHERE NOT is_test;
RESET ROLE;

\ir ../supabase/migrations/20261212160752_muse_round_robin.sql

BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  expected text;
  position integer := 0;
  actual jsonb;
  previous jsonb;
BEGIN
  FOREACH expected IN ARRAY ARRAY['aline', 'juliana', 'grasiele', 'aline'] LOOP
    position := position + 1;
    actual := pg_temp.ingest_muse('test-auto-'||position, 'test-auto-'||position);
    IF actual->>'consultant' IS DISTINCT FROM expected OR actual->>'created' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Posição % do rodízio: esperado %, recebido %', position, expected, actual->>'consultant';
    END IF;
  END LOOP;

  actual := pg_temp.ingest_muse('test-direct', 'test-direct', 'thiago');
  IF actual->>'consultant' IS DISTINCT FROM 'thiago' OR actual->>'created' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Atribuição direta ao Thiago deve continuar disponível';
  END IF;

  previous := pg_temp.ingest_muse('test-existing', 'test-existing', 'thiago');
  actual := pg_temp.ingest_muse('test-update', 'test-existing');
  IF previous->>'duplicate' IS DISTINCT FROM 'true'
     OR actual->>'lead_id' IS DISTINCT FROM previous->>'lead_id'
     OR actual->>'created' IS DISTINCT FROM 'false'
     OR actual->>'consultant' IS DISTINCT FROM 'thiago' THEN
    RAISE EXCEPTION 'Reenvio e atualização devem preservar o lead original do Thiago';
  END IF;

  IF (SELECT last_order FROM public.crm_muse_routing_state WHERE NOT is_test) IS DISTINCT FROM 4
     OR (SELECT last_order FROM public.crm_muse_routing_state WHERE is_test) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Somente atribuições automáticas de teste devem avançar o cursor de teste';
  END IF;

  UPDATE public.crm_muse_consultants SET round_robin_enabled=(slug='thiago');
  actual := pg_temp.ingest_muse('test-config', 'test-config');
  IF actual->>'consultant' IS DISTINCT FROM 'thiago' THEN
    RAISE EXCEPTION 'O rodízio deve respeitar a elegibilidade configurada no banco';
  END IF;

  UPDATE public.crm_muse_consultants SET round_robin_enabled=false;
  BEGIN
    PERFORM pg_temp.ingest_muse('test-empty', 'test-empty');
    RAISE EXCEPTION 'O rodízio vazio aceitou um lead';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'consultant_unavailable' THEN
      RAISE;
    END IF;
  END;
END;
$$;
ROLLBACK;

\ir ../supabase/migrations/20261212210603_muse_master_routing.sql

BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  original text[] := ARRAY['aline','juliana','grasiele'];
  selected text[] := ARRAY['juliana','thiago'];
  preferences jsonb;
BEGIN
  IF has_function_privilege('authenticated','public.crm_muse_master_routing(text[],text[])','execute') THEN
    RAISE EXCEPTION 'A configuração expôs execução direta ao cliente';
  END IF;

  preferences := public.crm_muse_master_routing();
  IF jsonb_array_length(preferences)<>4
     OR NOT preferences @> '[{"slug":"thiago","round_robin_enabled":false}]'::jsonb THEN
    RAISE EXCEPTION 'A leitura deve incluir as quatro opções válidas e os valores atuais';
  END IF;

  preferences := public.crm_muse_master_routing(selected,original);
  IF NOT preferences @> '[{"slug":"aline","round_robin_enabled":false},{"slug":"thiago","round_robin_enabled":true}]'::jsonb
     OR public.crm_muse_master_routing(selected,original) IS DISTINCT FROM preferences THEN
    RAISE EXCEPTION 'A gravação e sua repetição devem confirmar a mesma configuração';
  END IF;

  BEGIN
    PERFORM public.crm_muse_master_routing(ARRAY['grasiele'],original);
    RAISE EXCEPTION 'Uma seleção desatualizada sobrescreveu a configuração';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'routing_changed' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.crm_muse_master_routing(ARRAY[]::text[],selected);
    RAISE EXCEPTION 'O rodízio aceitou a retirada de todos os consultores';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'invalid_routing' THEN RAISE; END IF;
  END;

  IF pg_temp.ingest_muse('test-settings-auto','test-settings-auto')->>'consultant' IS DISTINCT FROM 'juliana'
     OR pg_temp.ingest_muse('test-settings-direct','test-settings-direct','aline')->>'consultant' IS DISTINCT FROM 'aline'
     OR pg_temp.ingest_muse('test-existing','test-existing','thiago')->>'consultant' IS DISTINCT FROM 'thiago'
     OR (SELECT last_order FROM public.crm_muse_routing_state WHERE NOT is_test) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'A configuração deve afetar apenas novos leads automáticos';
  END IF;

  UPDATE public.crm_muse_consultants SET active=false WHERE slug='grasiele';
  BEGIN
    PERFORM public.crm_muse_master_routing(ARRAY['grasiele'],selected);
    RAISE EXCEPTION 'O rodízio aceitou uma pessoa inativa';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'consultant_unavailable' THEN RAISE; END IF;
  END;
END;
$$;
ROLLBACK;
