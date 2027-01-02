\set ON_ERROR_STOP on

-- The preceding Copilot replay provides crm_is_admin() for the daily summary.
\ir ../supabase/migrations/20261216233000_crm_daily_consultant_summaries.sql

BEGIN;
INSERT INTO public.profiles (id,full_name,role,store) VALUES
  ('33333333-3333-4333-8333-333333333333','Consultora fictícia C','consultant','Loja fictícia'),
  ('44444444-4444-4444-8444-444444444444','Consultora fictícia D','consultant','Loja fictícia'),
  ('66666666-6666-4666-8666-666666666666','Diretora fictícia','admin','Loja fictícia');

SET LOCAL ROLE service_role;
INSERT INTO public.crm_daily_consultant_summaries
  (summary_date,consultant_id,consultant_slug,returns_planned,returns_done,clients_attended,has_activity)
VALUES
  ('2026-12-20','33333333-3333-4333-8333-333333333333','aline',1,1,1,true),
  ('2026-12-21','33333333-3333-4333-8333-333333333333','aline',2,1,4,true),
  ('2026-12-21','44444444-4444-4444-8444-444444444444','juliana',1,0,2,true);

INSERT INTO public.crm_daily_consultant_summaries
  (summary_date,consultant_id,consultant_slug,returns_planned,returns_done,clients_attended,has_activity)
VALUES ('2026-12-21','33333333-3333-4333-8333-333333333333','aline',2,2,5,true)
ON CONFLICT (summary_date,consultant_id) DO UPDATE
SET returns_done = excluded.returns_done, clients_attended = excluded.clients_attended;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '66666666-6666-4666-8666-666666666666';
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_daily_consultant_summaries) <> 3
     OR (SELECT sum(returns_done) FROM public.crm_daily_consultant_summaries
         WHERE summary_date='2026-12-21') IS DISTINCT FROM 2::bigint
     OR (SELECT sum(clients_attended) FROM public.crm_daily_consultant_summaries
         WHERE summary_date='2026-12-21') IS DISTINCT FROM 7::bigint
     OR (SELECT sum(clients_attended) FROM public.crm_daily_consultant_summaries
         WHERE summary_date='2026-12-20') IS DISTINCT FROM 1::bigint THEN
    RAISE EXCEPTION 'O Master deve ler os dois períodos sem duplicar o resumo reprocessado';
  END IF;
END
$test$;

SET LOCAL request.jwt.claim.sub = '33333333-3333-4333-8333-333333333333';
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_daily_consultant_summaries) <> 2
     OR (SELECT clients_attended FROM public.crm_daily_consultant_summaries
         WHERE summary_date='2026-12-21') IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'A consultora deve ler os dois resumos da própria carteira';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_daily_consultant_summaries) THEN
    RAISE EXCEPTION 'O rollback deve remover todos os resumos fictícios';
  END IF;
END
$test$;
