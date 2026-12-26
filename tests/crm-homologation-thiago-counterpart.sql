\set ON_ERROR_STOP on

-- Reuse the disposable CRM database after replaying the architect and Copilot.
\ir ../migrations/2026-11-25-crm-prospeccao-construtoras.sql
\ir ../supabase/migrations/20261212061155_crm_notification_delivery.sql
\ir ../supabase/migrations/20261221120000_thiago_pilot_test_access.sql

BEGIN;
UPDATE public.profiles SET pilot_test_until = now() + interval '15 minutes'
WHERE id = 'c6e732c0-30d8-4d70-85b1-573a853f71e8';

INSERT INTO public.crm_pilot_leads
  (id, source, phone, display_name, owner_consultant_id, is_builder, is_test)
VALUES
  ('66666666-6666-4666-8666-666666666666', 'zapi', '00000000006', 'Primeiro contato fictício',
   'c6e732c0-30d8-4d70-85b1-573a853f71e8', false, true),
  ('77777777-7777-4777-8777-777777777777', 'zapi', '00000000007', 'Segundo contato fictício',
   'c6e732c0-30d8-4d70-85b1-573a853f71e8', false, true);

INSERT INTO public.crm_pilot_messages
  (lead_id, source, instance_id, external_message_id, direction, kind, body)
VALUES
  ('66666666-6666-4666-8666-666666666666', 'zapi', 'test-counterpart', 'test-counterpart-text', 'entrada', 'text', 'Pedido fictício'),
  ('77777777-7777-4777-8777-777777777777', 'zapi', 'test-counterpart', 'test-counterpart-video', 'saida', 'video', 'Vídeo fictício');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = 'c6e732c0-30d8-4d70-85b1-573a853f71e8';
DO $test$
BEGIN
  IF NOT public.crm_pilot_test_access() OR (
    SELECT array_agg(id::text ORDER BY id)
    FROM (
      SELECT id, display_name, phone, stage, next_contact_on, next_contact_action
      FROM public.crm_pilot_leads
      WHERE owner_consultant_id = auth.uid() AND source <> 'muse'
    ) contacts
  ) IS DISTINCT FROM ARRAY['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777'] THEN
    RAISE EXCEPTION 'As duas contrapartes fictícias devem constar na consulta do Copiloto';
  END IF;
  IF (SELECT array_agg(kind ORDER BY lead_id) FROM public.crm_pilot_messages
      WHERE lead_id IN ('66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777')
        AND kind NOT IN ('protocol', 'reaction', 'unknown')) IS DISTINCT FROM ARRAY['text', 'video'] THEN
    RAISE EXCEPTION 'Cada contraparte deve ter seu próprio histórico fictício';
  END IF;
END
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_notification_jobs) THEN
    RAISE EXCEPTION 'As contrapartes de teste não devem agendar avisos';
  END IF;
END
$test$;
ROLLBACK;

DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.crm_pilot_leads WHERE phone IN ('00000000006','00000000007'))
     OR EXISTS (SELECT 1 FROM public.crm_pilot_messages WHERE instance_id='test-counterpart') THEN
    RAISE EXCEPTION 'O rollback deve remover as contrapartes fictícias e seu histórico';
  END IF;
END
$test$;
