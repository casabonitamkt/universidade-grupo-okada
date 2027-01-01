\set ON_ERROR_STOP on

CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('crm_fixture.user_id', true), '')::uuid;
$$;
GRANT USAGE ON SCHEMA auth TO authenticated;

CREATE TYPE public.app_role AS ENUM ('consultant', 'arquiteto');
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  role public.app_role NOT NULL
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.profiles TO authenticated;
CREATE POLICY profiles_self_read ON public.profiles FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()));

CREATE TABLE public.crm_pilot_leads (
  id integer PRIMARY KEY,
  owner_consultant_id uuid NOT NULL
);
CREATE TABLE public.crm_pilot_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id integer NOT NULL REFERENCES public.crm_pilot_leads,
  source text NOT NULL,
  direction text NOT NULL,
  kind text NOT NULL,
  event_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_pilot_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_pilot_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.crm_pilot_leads, public.crm_pilot_messages TO authenticated;
CREATE POLICY crm_pilot_leads_owner_read ON public.crm_pilot_leads FOR SELECT TO authenticated
  USING (owner_consultant_id = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'
  ));
CREATE POLICY crm_pilot_messages_owner_read ON public.crm_pilot_messages FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.crm_pilot_leads l
    WHERE l.id = crm_pilot_messages.lead_id AND l.owner_consultant_id = (SELECT auth.uid())
  ) AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = (SELECT auth.uid()) AND p.role = 'consultant'
  ));

\ir ../migrations/2026-11-27-crm-ultima-direcao.sql
CREATE TEMP TABLE crm_direction_before AS
  SELECT pg_get_functiondef('public.crm_last_message_direction(public.crm_pilot_leads)'::regprocedure) AS definition;
\ir ../supabase/migrations/20261216030000_crm_latest_commercial_direction.sql

INSERT INTO public.profiles VALUES
  ('11111111-1111-4111-8111-111111111111', 'consultant'),
  ('22222222-2222-4222-8222-222222222222', 'consultant'),
  ('33333333-3333-4333-8333-333333333333', 'consultant');
INSERT INTO public.crm_pilot_leads VALUES
  (1, '11111111-1111-4111-8111-111111111111'),
  (2, '11111111-1111-4111-8111-111111111111'),
  (3, '22222222-2222-4222-8222-222222222222'),
  (4, '22222222-2222-4222-8222-222222222222'),
  (5, '11111111-1111-4111-8111-111111111111'),
  (6, '22222222-2222-4222-8222-222222222222'),
  (7, '33333333-3333-4333-8333-333333333333'),
  (8, '33333333-3333-4333-8333-333333333333');
INSERT INTO public.crm_pilot_messages (lead_id, source, direction, kind, event_at) VALUES
  (1, 'zapi', 'entrada', 'text', '2026-12-16 12:00Z'),
  (1, 'zapi', 'saida', 'reaction', '2026-12-16 12:01Z'),
  (1, 'zapi', 'saida', 'unknown', '2026-12-16 12:02Z'),
  (1, 'zapi', 'saida', 'protocol', '2026-12-16 12:03Z'),
  (1, 'simulador', 'saida', 'text', '2026-12-16 12:04Z'),
  (2, 'zapi', 'saida', 'text', '2026-12-16 12:00Z'),
  (2, 'zapi', 'entrada', 'reaction', '2026-12-16 12:01Z'),
  (2, 'zapi', 'entrada', 'unknown', '2026-12-16 12:02Z'),
  (3, 'zapi', 'entrada', 'protocol', '2026-12-16 12:01Z'),
  -- Uma saída técnica isolada não indica atendimento.
  (5, 'zapi', 'saida', 'protocol', '2026-12-17 12:45Z'),
  -- O total da nova carteira empata, mas a fila precisa trocar os contatos.
  (7, 'zapi', 'entrada', 'button_response', '2026-12-18 16:00Z'),
  (7, 'zapi', 'saida', 'protocol', '2026-12-18 16:01Z'),
  (8, 'zapi', 'saida', 'text', '2026-12-18 16:00Z'),
  (8, 'zapi', 'entrada', 'protocol', '2026-12-18 16:01Z');

-- No mesmo segundo do provedor, o UUID mais alto pode ter sido gravado antes.
-- Se a gravação também empatar, o UUID apenas estabiliza a escolha.
INSERT INTO public.crm_pilot_messages (id, lead_id, source, direction, kind, event_at, created_at) VALUES
  ('ffffffff-ffff-4fff-8fff-fffffffffff1', 4, 'zapi', 'saida', 'text',
    '2026-12-16 12:00Z', '2026-12-16 12:00:01Z'),
  ('00000000-0000-4000-8000-000000000001', 4, 'zapi', 'entrada', 'video',
    '2026-12-16 12:00Z', '2026-12-16 12:00:02Z'),
  ('ffffffff-ffff-4fff-8fff-fffffffffff2', 6, 'zapi', 'saida', 'text',
    '2026-12-16 12:00Z', '2026-12-16 12:00:01Z'),
  ('00000000-0000-4000-8000-000000000002', 6, 'zapi', 'entrada', 'text',
    '2026-12-16 12:00Z', '2026-12-16 12:00:01Z');


DO $$
DECLARE
  actual text[];
BEGIN
  SELECT array_agg(public.crm_last_message_direction(lead) ORDER BY lead.id)
  INTO actual FROM public.crm_pilot_leads AS lead;

  IF actual IS DISTINCT FROM ARRAY['entrada', 'saida', NULL, 'entrada', NULL, 'saida', 'entrada', 'saida']::text[] THEN
    RAISE EXCEPTION 'Unexpected CRM directions: %', actual;
  END IF;

  IF has_function_privilege('anon', 'public.crm_last_message_direction(public.crm_pilot_leads)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.crm_last_message_direction(public.crm_pilot_leads)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.crm_last_message_direction(public.crm_pilot_leads)'::regprocedure) THEN
    RAISE EXCEPTION 'The migration changed access to the computed direction';
  END IF;
END;
$$;

SET ROLE authenticated;
DO $$
DECLARE
  scenario record;
  actual text[];
BEGIN
  FOR scenario IN
    SELECT * FROM (VALUES
      ('11111111-1111-4111-8111-111111111111', ARRAY['1:entrada', '2:saida', '5:sem histórico']),
      ('22222222-2222-4222-8222-222222222222', ARRAY['3:sem histórico', '4:entrada', '6:saida']),
      ('33333333-3333-4333-8333-333333333333', ARRAY['7:entrada', '8:saida'])
    ) AS cases(user_id, expected)
  LOOP
    PERFORM set_config('crm_fixture.user_id', scenario.user_id, true);
    SELECT array_agg(lead.id || ':' || coalesce(public.crm_last_message_direction(lead), 'sem histórico') ORDER BY lead.id)
    INTO actual FROM public.crm_pilot_leads AS lead;
    IF actual IS DISTINCT FROM scenario.expected THEN
      RAISE EXCEPTION 'Unexpected directions for the authenticated portfolio: %', actual;
    END IF;
  END LOOP;
END;
$$;
RESET ROLE;

-- A função preserva o novo perfil mesmo quando a carteira histórica ainda
-- contém leads e mensagens desse usuário.
UPDATE public.profiles
SET role = 'arquiteto'
WHERE id = '33333333-3333-4333-8333-333333333333';

SET ROLE authenticated;
DO $$
BEGIN
  PERFORM set_config('crm_fixture.user_id', '33333333-3333-4333-8333-333333333333', true);
  IF EXISTS (SELECT 1 FROM public.crm_pilot_leads)
     OR EXISTS (SELECT 1 FROM public.crm_pilot_messages) THEN
    RAISE EXCEPTION 'The architect profile can still read its former CRM portfolio';
  END IF;
END;
$$;
RESET ROLE;

DO $$
DECLARE
  actual text[];
BEGIN
  EXECUTE (SELECT definition FROM crm_direction_before);
  SELECT array_agg(public.crm_last_message_direction(lead) ORDER BY lead.id)
  INTO actual FROM public.crm_pilot_leads AS lead;
  IF actual IS DISTINCT FROM ARRAY['saida', 'entrada', 'entrada', 'saida', 'saida', 'saida', 'saida', 'entrada']::text[] THEN
    RAISE EXCEPTION 'Rollback did not restore the previous directions: %', actual;
  END IF;
END;
$$;
