\set ON_ERROR_STOP on

BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = 'c6e732c0-30d8-4d70-85b1-573a853f71e8';
DO $test$
BEGIN
  IF (SELECT role FROM public.profiles WHERE id = auth.uid()) IS DISTINCT FROM 'arquiteto'
     OR EXISTS (SELECT 1 FROM public.crm_pilot_leads)
     OR EXISTS (SELECT 1 FROM public.crm_pilot_messages)
     OR EXISTS (SELECT 1 FROM public.crm_return_tasks) THEN
    RAISE EXCEPTION 'A migração deveria retirar o acesso do arquiteto à carteira anterior';
  END IF;
END
$test$;

SET LOCAL request.jwt.claim.sub = '26a3b44c-39ad-44c7-a053-4a22043f9ece';
DO $test$
BEGIN
  IF (SELECT array_agg(phone) FROM public.crm_pilot_leads) IS DISTINCT FROM ARRAY['00000000002']
     OR (SELECT array_agg(external_message_id) FROM public.crm_pilot_messages)
        IS DISTINCT FROM ARRAY['test-role-00000000002']
     OR (SELECT array_agg(owner_consultant_id) FROM public.crm_return_tasks)
        IS DISTINCT FROM ARRAY[auth.uid()] THEN
    RAISE EXCEPTION 'A consultora deveria continuar enxergando apenas sua própria carteira';
  END IF;
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.crm_pilot_leads WHERE owner_consultant_id IS NOT NULL) <> 2
     OR (SELECT count(*) FROM public.crm_pilot_messages WHERE external_message_id LIKE 'test-role-%') <> 2
     OR (SELECT count(*) FROM public.crm_return_tasks) <> 2 THEN
    RAISE EXCEPTION 'A migração deveria preservar as duas carteiras fictícias no banco';
  END IF;
END
$test$;
ROLLBACK;
