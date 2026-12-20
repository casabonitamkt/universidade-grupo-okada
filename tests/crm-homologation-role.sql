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

BEGIN;
INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, kind, event_at)
SELECT id, 'zapi', 'test-instance', 'test-reading-protocol', 'saida', 'protocol', '2026-12-10T12:05:00Z'
FROM public.crm_pilot_leads WHERE phone = '00000000002';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = '26a3b44c-39ad-44c7-a053-4a22043f9ece';
DO $test$
DECLARE
  lead_uuid uuid;
  registered_at timestamptz;
BEGIN
  SELECT id INTO STRICT lead_uuid FROM public.crm_pilot_leads;
  UPDATE public.crm_pilot_leads
    SET last_read_at = '2026-12-10T12:00:00Z'
    WHERE id = lead_uuid AND last_message_at = '2026-12-10T12:05:00Z' AND last_read_at IS NULL
    RETURNING last_read_at INTO registered_at;
  IF registered_at IS DISTINCT FROM '2026-12-10T12:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'A leitura deveria gravar o horário da entrada exibida';
  END IF;
  UPDATE public.crm_pilot_leads
    SET last_read_at = '2026-12-10T11:59:00Z'
    WHERE id = lead_uuid AND last_message_at = '2026-12-10T12:05:00Z' AND last_read_at IS NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'Uma segunda aba com marcador anterior vazio sobrescreveu a leitura';
  END IF;
END
$test$;

RESET ROLE;
INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, kind, body, event_at)
SELECT id, 'zapi', 'test-instance', 'test-reading-new-incoming', 'entrada', 'text', 'Nova mensagem fictícia',
       '2026-12-10T12:06:00Z'
FROM public.crm_pilot_leads WHERE phone = '00000000002';

SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  lead_uuid uuid;
BEGIN
  SELECT id INTO STRICT lead_uuid FROM public.crm_pilot_leads;
  UPDATE public.crm_pilot_leads
    SET last_read_at = '2026-12-10T12:06:00Z'
    WHERE id = lead_uuid AND last_message_at = '2026-12-10T12:05:00Z' AND last_read_at = '2026-12-10T12:00:00Z';
  IF FOUND OR NOT EXISTS (
    SELECT 1 FROM public.crm_pilot_leads
    WHERE id = lead_uuid AND last_message_at = '2026-12-10T12:06:00Z' AND last_read_at = '2026-12-10T12:00:00Z'
  ) THEN
    RAISE EXCEPTION 'A entrada nova deveria permanecer sem leitura registrada';
  END IF;
END
$test$;
ROLLBACK;
