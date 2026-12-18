-- P0: private Web Push subscriptions and transactional notification outbox.
-- No push is sent from SQL; only a server worker may claim jobs.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

ALTER TABLE public.crm_pilot_leads
  ADD COLUMN is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES public.profiles(id);
UPDATE public.crm_pilot_leads l SET is_test=true
WHERE l.source='simulador' OR left(l.display_name,12)='[TESTE MUSE]'
   OR EXISTS(SELECT 1 FROM public.crm_muse_lead_details d WHERE d.lead_id=l.id AND d.is_test);

CREATE TABLE public.crm_push_subscriptions(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK(char_length(endpoint) BETWEEN 20 AND 3000),
  p256dh text NOT NULL CHECK(char_length(p256dh) BETWEEN 40 AND 200),
  auth text NOT NULL CHECK(char_length(auth) BETWEEN 16 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_error_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX crm_push_subscriptions_user_active_idx ON public.crm_push_subscriptions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE public.crm_notification_jobs(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN('new_lead','reassigned','stalled')),
  dedupe_key text NOT NULL UNIQUE CHECK(char_length(dedupe_key) BETWEEN 1 AND 250),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','sending','sent','failed','suppressed')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 20),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  accepted_at timestamptz,
  error_code text CHECK(char_length(error_code)<=120),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.crm_notification_jobs.accepted_at IS 'Accepted by push provider; does not assert delivery or reading on the device.';
CREATE INDEX crm_notification_jobs_ready_idx ON public.crm_notification_jobs(next_attempt_at,created_at) WHERE status IN('pending','sending');
CREATE INDEX crm_notification_jobs_lead_idx ON public.crm_notification_jobs(lead_id);
CREATE INDEX crm_notification_jobs_user_idx ON public.crm_notification_jobs(user_id);

ALTER TABLE public.crm_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_notification_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_push_subscriptions,public.crm_notification_jobs FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.crm_push_subscriptions,public.crm_notification_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.crm_enqueue_muse_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE l public.crm_pilot_leads%ROWTYPE;
BEGIN
  UPDATE public.crm_pilot_leads SET is_test=NEW.is_test WHERE id=NEW.lead_id;
  SELECT * INTO STRICT l FROM public.crm_pilot_leads WHERE id=NEW.lead_id;
  IF NEW.is_test OR l.archived_at IS NOT NULL OR l.owner_consultant_id IS NULL
     OR left(l.display_name,12)='[TESTE MUSE]' THEN RETURN NEW; END IF;
  INSERT INTO public.crm_notification_jobs(lead_id,user_id,kind,dedupe_key)
  VALUES(l.id,l.owner_consultant_id,'new_lead','new:'||l.id::text||':'||l.owner_consultant_id::text)
  ON CONFLICT(dedupe_key) DO NOTHING;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_enqueue_muse_notification() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_enqueue_muse_notification() TO service_role;
CREATE TRIGGER crm_muse_new_lead_notification AFTER INSERT ON public.crm_muse_lead_details
FOR EACH ROW EXECUTE FUNCTION public.crm_enqueue_muse_notification();

CREATE OR REPLACE FUNCTION public.crm_enqueue_owner_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_key text;
BEGIN
  IF NEW.owner_consultant_id IS NOT DISTINCT FROM OLD.owner_consultant_id THEN RETURN NEW; END IF;
  UPDATE public.crm_notification_jobs SET status='suppressed',error_code='owner_changed',locked_at=NULL
  WHERE lead_id=NEW.id AND user_id IS DISTINCT FROM NEW.owner_consultant_id AND status IN('pending','sending');
  IF NEW.is_test OR NEW.archived_at IS NOT NULL OR NEW.owner_consultant_id IS NULL
     OR left(NEW.display_name,12)='[TESTE MUSE]' THEN RETURN NEW; END IF;
  v_key:='assigned:'||NEW.id::text||':'||NEW.owner_consultant_id::text||':'||txid_current()::text;
  INSERT INTO public.crm_notification_jobs(lead_id,user_id,kind,dedupe_key)
  VALUES(NEW.id,NEW.owner_consultant_id,'reassigned',v_key) ON CONFLICT(dedupe_key) DO NOTHING;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_enqueue_owner_notification() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_enqueue_owner_notification() TO service_role;
CREATE TRIGGER crm_lead_owner_notification AFTER UPDATE OF owner_consultant_id ON public.crm_pilot_leads
FOR EACH ROW EXECUTE FUNCTION public.crm_enqueue_owner_notification();

CREATE OR REPLACE FUNCTION public.crm_claim_notification_jobs(p_limit integer DEFAULT 20,p_lead_id uuid DEFAULT NULL)
RETURNS SETOF public.crm_notification_jobs LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  -- Ownership and test/archive status are rechecked at delivery time.
  UPDATE public.crm_notification_jobs j SET status='suppressed',error_code='lead_unavailable',locked_at=NULL
  FROM public.crm_pilot_leads l
  WHERE j.lead_id=l.id AND j.status IN('pending','sending')
    AND (p_lead_id IS NULL OR j.lead_id=p_lead_id)
    AND (l.is_test OR l.archived_at IS NOT NULL OR l.owner_consultant_id IS DISTINCT FROM j.user_id
      OR left(l.display_name,12)='[TESTE MUSE]');
  RETURN QUERY
  WITH claimed AS(
    SELECT j.id FROM public.crm_notification_jobs j
    JOIN public.crm_pilot_leads l ON l.id=j.lead_id
    WHERE (p_lead_id IS NULL OR j.lead_id=p_lead_id)
      AND ((j.status='pending' AND j.next_attempt_at<=now())
        OR (j.status='sending' AND j.locked_at<now()-interval '5 minutes'))
      AND j.attempts<20 AND NOT l.is_test AND l.archived_at IS NULL
      AND l.owner_consultant_id=j.user_id
      AND EXISTS(SELECT 1 FROM public.crm_push_subscriptions s WHERE s.user_id=j.user_id AND s.revoked_at IS NULL)
    ORDER BY j.created_at,j.id FOR UPDATE OF j SKIP LOCKED
    LIMIT greatest(1,least(coalesce(p_limit,20),100))
  ) UPDATE public.crm_notification_jobs j SET status='sending',attempts=j.attempts+1,locked_at=now()
    FROM claimed c WHERE j.id=c.id RETURNING j.*;
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_claim_notification_jobs(integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_claim_notification_jobs(integer,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
