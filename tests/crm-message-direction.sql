\set ON_ERROR_STOP on

CREATE TABLE public.crm_pilot_leads (id integer PRIMARY KEY);
CREATE TABLE public.crm_pilot_messages (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id integer NOT NULL REFERENCES public.crm_pilot_leads,
  source text NOT NULL,
  direction text NOT NULL,
  kind text NOT NULL,
  event_at timestamptz NOT NULL
);

\ir ../migrations/2026-11-27-crm-ultima-direcao.sql
\ir ../supabase/migrations/20261216030000_crm_latest_commercial_direction.sql

INSERT INTO public.crm_pilot_leads VALUES (1), (2), (3), (4);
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
  (4, 'zapi', 'saida', 'text', '2026-12-16 12:00Z'),
  (4, 'zapi', 'entrada', 'video', '2026-12-16 12:00Z');

DO $$
DECLARE
  actual text[];
BEGIN
  SELECT array_agg(public.crm_last_message_direction(lead) ORDER BY lead.id)
  INTO actual FROM public.crm_pilot_leads AS lead;

  IF actual IS DISTINCT FROM ARRAY['entrada', 'saida', NULL, 'entrada']::text[] THEN
    RAISE EXCEPTION 'Unexpected CRM directions: %', actual;
  END IF;

  IF has_function_privilege('anon', 'public.crm_last_message_direction(public.crm_pilot_leads)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.crm_last_message_direction(public.crm_pilot_leads)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.crm_last_message_direction(public.crm_pilot_leads)'::regprocedure) THEN
    RAISE EXCEPTION 'The migration changed access to the computed direction';
  END IF;
END;
$$;
