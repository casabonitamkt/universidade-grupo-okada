BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_muse_assignment_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  actor_name text,
  prior_owner_id uuid NOT NULL,
  prior_owner_name text,
  new_owner_id uuid NOT NULL CHECK (new_owner_id<>prior_owner_id),
  new_owner_name text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_muse_assignment_lead_idx ON public.crm_muse_assignment_log(lead_id,id DESC);
ALTER TABLE public.crm_muse_assignment_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_muse_assignment_log FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON TABLE public.crm_muse_assignment_log TO service_role;
GRANT USAGE ON SEQUENCE public.crm_muse_assignment_log_id_seq TO service_role;

CREATE FUNCTION public.crm_muse_master_assignment(
  p_lead uuid, p_actor uuid, p_target uuid DEFAULT NULL, p_expected_owner uuid DEFAULT NULL,
  p_request_id uuid DEFAULT NULL, p_expected_move uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  lead public.crm_pilot_leads%ROWTYPE;
  receipt public.crm_muse_assignment_log%ROWTYPE;
  latest_move uuid;
  actor_name text;
  target_name text;
  candidates jsonb;
  history jsonb;
BEGIN
  SELECT p.full_name INTO actor_name FROM public.profiles p WHERE p.id=p_actor AND p.role='admin';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING MESSAGE='forbidden', ERRCODE='P0001';
  END IF;

  IF p_target IS NOT NULL THEN
    SELECT l.* INTO lead FROM public.crm_pilot_leads l WHERE l.id=p_lead FOR UPDATE;
  ELSE
    SELECT l.* INTO lead FROM public.crm_pilot_leads l WHERE l.id=p_lead;
  END IF;
  IF lead.id IS NULL OR lead.source<>'muse' OR lead.archived_at IS NOT NULL THEN
    RAISE EXCEPTION USING MESSAGE='lead_not_found', ERRCODE='P0001';
  END IF;

  IF p_target IS NOT NULL THEN
    IF p_expected_owner IS NULL OR p_request_id IS NULL THEN
      RAISE EXCEPTION USING MESSAGE='invalid_routing', ERRCODE='P0001';
    END IF;
    SELECT a.* INTO receipt FROM public.crm_muse_assignment_log a WHERE a.request_id=p_request_id;
    IF FOUND THEN
      IF receipt.lead_id<>p_lead OR receipt.actor_id<>p_actor
         OR receipt.prior_owner_id<>p_expected_owner OR receipt.new_owner_id<>p_target THEN
        RAISE EXCEPTION USING MESSAGE='idempotency_conflict', ERRCODE='P0001';
      END IF;
    ELSE
      SELECT a.request_id INTO latest_move FROM public.crm_muse_assignment_log a
      WHERE a.lead_id=p_lead ORDER BY a.id DESC LIMIT 1;
      IF lead.owner_consultant_id IS DISTINCT FROM p_expected_owner
         OR latest_move IS DISTINCT FROM p_expected_move THEN
        RAISE EXCEPTION USING MESSAGE='assignment_conflict', ERRCODE='P0001';
      END IF;
      IF p_target<>lead.owner_consultant_id THEN
        SELECT p.full_name INTO target_name
        FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
        WHERE c.consultant_id=p_target AND c.store_id='casa_bonita' AND c.active
          AND p.role='consultant' AND p.store=lead.store;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
        END IF;
        UPDATE public.crm_pilot_leads SET owner_consultant_id=p_target WHERE id=p_lead;
        INSERT INTO public.crm_muse_assignment_log(
          request_id,lead_id,actor_id,actor_name,prior_owner_id,prior_owner_name,new_owner_id,new_owner_name
        ) VALUES(p_request_id,p_lead,p_actor,actor_name,lead.owner_consultant_id,
          (SELECT p.full_name FROM public.profiles p WHERE p.id=lead.owner_consultant_id),p_target,target_name);
        lead.owner_consultant_id:=p_target;
      END IF;
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.consultant_id,'full_name',p.full_name)
    ORDER BY c.sort_order),'[]'::jsonb) INTO candidates
  FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
  WHERE c.store_id='casa_bonita' AND c.active AND p.role='consultant' AND p.store=lead.store;

  SELECT coalesce(jsonb_agg(jsonb_build_object('changed_at',a.changed_at,'actor_name',a.actor_name,
    'prior_owner_name',a.prior_owner_name,'new_owner_name',a.new_owner_name) ORDER BY a.id DESC),'[]'::jsonb)
    INTO history
  FROM (SELECT * FROM public.crm_muse_assignment_log WHERE lead_id=p_lead ORDER BY id DESC LIMIT 10) a;
  RETURN jsonb_build_object('owner_consultant_id',lead.owner_consultant_id,'candidates',candidates,'history',history,
    'revision',(SELECT a.request_id FROM public.crm_muse_assignment_log a WHERE a.lead_id=p_lead ORDER BY a.id DESC LIMIT 1));
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_muse_master_assignment(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_muse_master_assignment(uuid,uuid,uuid,uuid,uuid,uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
