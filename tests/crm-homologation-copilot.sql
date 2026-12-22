\set ON_ERROR_STOP on

-- Apply the historical feedback table before the Copilot configuration migration.
\ir ../migrations/2026-11-27-crm-feedback-copiloto.sql
\ir ../supabase/migrations/20261216090000_crm_copilot_config.sql
\ir ../supabase/migrations/20261217010000_crm_copilot_analyses.sql

BEGIN;
INSERT INTO auth.users (id) VALUES
  ('33333333-3333-4333-8333-333333333333'),
  ('44444444-4444-4444-8444-444444444444');
INSERT INTO public.profiles (id,full_name,role,store) VALUES
  ('33333333-3333-4333-8333-333333333333','Consultora fictícia C','consultant','Loja fictícia'),
  ('44444444-4444-4444-8444-444444444444','Consultora fictícia D','consultant','Loja fictícia');
INSERT INTO public.crm_pilot_leads (id,source,phone,owner_consultant_id) VALUES
  ('55555555-5555-4555-8555-555555555555','zapi','00000000003','33333333-3333-4333-8333-333333333333');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '33333333-3333-4333-8333-333333333333';
DO $test$
DECLARE
  synthetic_lead CONSTANT uuid := '55555555-5555-4555-8555-555555555555';
  generation_id uuid;
BEGIN
  INSERT INTO public.crm_copilot_generations (lead_id,purpose,outcome,action_type,action_payload)
  VALUES (synthetic_lead,'resposta','gerada','orientacao_manual','{"context_source":"historico_crm"}')
  RETURNING id INTO generation_id;

  UPDATE public.crm_copilot_generations SET outcome='usada' WHERE id=generation_id;
  IF NOT EXISTS (SELECT 1 FROM public.crm_copilot_generations
                 WHERE id=generation_id AND outcome='usada'
                 AND event_type='geracao' AND action_payload->>'context_source'='historico_crm') THEN
    RAISE EXCEPTION 'A consultora deve recuperar a geração fictícia com o resultado atualizado';
  END IF;

  INSERT INTO public.crm_copilot_analyses (lead_id,score,applicable_points,obtained_points,summary)
  VALUES (synthetic_lead,85,20,17,'Resumo fictício');
  IF NOT EXISTS (SELECT 1 FROM public.crm_copilot_analyses
                 WHERE lead_id=synthetic_lead AND score=85) THEN
    RAISE EXCEPTION 'A consultora deve recuperar a análise fictícia';
  END IF;
END
$test$;

SET LOCAL request.jwt.claim.sub = '44444444-4444-4444-8444-444444444444';
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_copilot_generations)
     OR EXISTS (SELECT 1 FROM public.crm_copilot_analyses) THEN
    RAISE EXCEPTION 'A outra consultora deve ver apenas os registros da própria carteira';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_copilot_generations)
     OR EXISTS (SELECT 1 FROM public.crm_copilot_analyses) THEN
    RAISE EXCEPTION 'O rollback deve remover a geração e a análise fictícias';
  END IF;
END
$test$;
