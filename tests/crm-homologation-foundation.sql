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
GRANT SELECT ON public.profiles TO service_role;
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
\ir fixtures/20261030122659_crm_pilot_media_private_metadata.sql
-- Match the backend privileges observed on the Supabase table.
GRANT SELECT, INSERT, UPDATE ON public.crm_pilot_media TO service_role;
\ir ../supabase/migrations/20261217192557_consultant_coexistence.sql

BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO public.crm_pilot_leads (source, phone, display_name)
VALUES ('zapi', '00000000000', 'Cliente fictício Zappy');
INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, kind, body)
SELECT id, 'zapi', 'test-instance', 'test-message', 'entrada', 'video', 'Histórico fictício'
FROM public.crm_pilot_leads WHERE source = 'zapi';

INSERT INTO public.crm_pilot_media (message_id,media_type,mime_type,filename,download_metadata)
SELECT id,'video','video/mp4','demonstracao.mp4','{"direct_path":"/fixture/video","media_key":"fixture"}'::jsonb
FROM public.crm_pilot_messages WHERE external_message_id='test-message';
INSERT INTO public.crm_pilot_media (message_id,media_type,file_length,download_metadata)
SELECT id,'video',1024,'{"direct_path":"/fixture/video","media_key":"fixture"}'::jsonb
FROM public.crm_pilot_messages WHERE external_message_id='test-message'
ON CONFLICT (message_id) DO UPDATE SET file_length=EXCLUDED.file_length;

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_pilot_messages WHERE source = 'zapi') <> 1 THEN
    RAISE EXCEPTION 'Não foi possível registrar o histórico fictício';
  END IF;
  IF (SELECT count(*) FROM public.crm_pilot_media) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.crm_pilot_media a
    JOIN public.crm_pilot_messages m ON m.id=a.message_id
    WHERE m.external_message_id='test-message' AND a.mime_type='video/mp4'
      AND a.filename='demonstracao.mp4' AND a.file_length=1024
  ) THEN
    RAISE EXCEPTION 'O reenvio deveria completar o tamanho do vídeo no mesmo registro';
  END IF;
END
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.crm_pilot_media'::regclass)
     OR has_table_privilege('anon','public.crm_pilot_media','SELECT')
     OR has_table_privilege('authenticated','public.crm_pilot_media','SELECT') THEN
    RAISE EXCEPTION 'Os metadados de download devem continuar privados';
  END IF;
  IF (SELECT count(*) FROM public.crm_consultant_channels) <> 3
     OR EXISTS (SELECT 1 FROM public.crm_consultant_channels
                WHERE status <> 'pending' OR phone_number_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Os três canais deveriam iniciar pendentes de cadastro';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_pilot_media)
     OR EXISTS (SELECT 1 FROM public.crm_pilot_messages) THEN
    RAISE EXCEPTION 'O rollback deveria remover a mídia e a mensagem fictícias';
  END IF;
END
$test$;

-- Local fixtures for the profiles referenced by the original Muse seed.
-- The architect role reflects the current schema before replaying the history.
INSERT INTO public.profiles (id, full_name, role, store) VALUES
  ('b3ccd23e-905b-49fa-b9f2-a8679f031a58', 'Aline Aguiar', 'consultant', 'Casa Bonita Móveis'),
  ('26a3b44c-39ad-44c7-a053-4a22043f9ece', 'Juliana Miguel', 'consultant', 'Casa Bonita Móveis'),
  ('af95dee3-e9fe-44d3-b599-ce6a771992fe', 'Grasiele Cristina', 'consultant', 'Casa Bonita Móveis'),
  ('c6e732c0-30d8-4d70-85b1-573a853f71e8', 'Thiago Gomes', 'arquiteto', 'Casa Bonita Móveis');
