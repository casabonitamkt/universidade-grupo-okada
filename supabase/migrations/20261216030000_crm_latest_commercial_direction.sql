BEGIN;

-- Replace the deployed function in place so its existing privileges are kept.
DO $$
BEGIN
  PERFORM 'public.crm_last_message_direction(public.crm_pilot_leads)'::regprocedure;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_last_message_direction(lead public.crm_pilot_leads)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT m.direction::text
  FROM public.crm_pilot_messages m
  WHERE m.lead_id = lead.id AND m.source = 'zapi'
    AND m.kind NOT IN ('protocol', 'reaction', 'unknown')
  -- Zappy can use the same event timestamp for messages received separately.
  ORDER BY m.event_at DESC, m.created_at DESC, m.id DESC
  LIMIT 1;
$$;

COMMIT;
