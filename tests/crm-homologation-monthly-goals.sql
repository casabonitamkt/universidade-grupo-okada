\set ON_ERROR_STOP on

-- This check runs only in the disposable database with the CRM foundation.
BEGIN;
INSERT INTO public.profiles (id,full_name,role,store) VALUES
  ('33333333-3333-4333-8333-333333333333','Consultora fictícia A','consultant','Loja fictícia'),
  ('44444444-4444-4444-8444-444444444444','Consultora fictícia B','consultant','Loja fictícia'),
  ('66666666-6666-4666-8666-666666666666','Diretora fictícia','admin','Loja fictícia');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '66666666-6666-4666-8666-666666666666';
INSERT INTO public.crm_monthly_goals
  (scope,consultant_id,consultant_slug,reference_month,metric,monthly_target,daily_target)
VALUES
  ('loja',NULL,NULL,'2028-01-01','leads_atendidos',35,NULL),
  ('consultora','33333333-3333-4333-8333-333333333333','aline','2028-01-01','valor_vendas',4250,250),
  ('consultora','44444444-4444-4444-8444-444444444444','juliana','2028-01-01','valor_vendas',5200,NULL);

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_monthly_goals WHERE reference_month='2028-01-01') <> 3
     OR NOT EXISTS (
       SELECT 1 FROM public.crm_monthly_goals
       WHERE reference_month='2028-01-01' AND consultant_slug='aline'
         AND metric='valor_vendas' AND monthly_target=4250 AND daily_target=250
     ) THEN
    RAISE EXCEPTION 'O Master deve ler as metas da equipe e distinguir os valores diário e mensal';
  END IF;
END
$test$;

SET LOCAL request.jwt.claim.sub = '33333333-3333-4333-8333-333333333333';
DO $test$
BEGIN
  IF (SELECT array_agg(monthly_target ORDER BY monthly_target)
      FROM public.crm_monthly_goals WHERE reference_month='2028-01-01') IS DISTINCT FROM ARRAY[35,4250] THEN
    RAISE EXCEPTION 'A consultora deve ler a meta própria e a da loja';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_monthly_goals WHERE reference_month='2028-01-01')
     OR NOT EXISTS (
       SELECT 1 FROM public.crm_monthly_goals
       WHERE scope='loja' AND reference_month='2027-01-01'
         AND metric='leads_atendidos' AND daily_target IS NULL
     ) THEN
    RAISE EXCEPTION 'O rollback deve remover as metas fictícias e preservar a meta da loja carregada pela migração';
  END IF;
END
$test$;
