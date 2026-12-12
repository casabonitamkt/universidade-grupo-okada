-- P0: rate-limited audit reservation for director-issued recovery links.
-- No token, email, password, or recovery URL is stored here.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE public.crm_access_link_audit(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_user_id uuid NOT NULL REFERENCES public.profiles(id),
 target_user_id uuid NOT NULL REFERENCES public.profiles(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','issued','failed'))
);
CREATE INDEX crm_access_link_target_time_idx ON public.crm_access_link_audit(target_user_id,created_at DESC);
ALTER TABLE public.crm_access_link_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_access_link_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON TABLE public.crm_access_link_audit TO service_role;
CREATE OR REPLACE FUNCTION public.crm_reserve_access_link(p_actor uuid,p_target uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_id uuid;
BEGIN
 IF p_actor NOT IN('4215da90-7c48-4c6b-bd96-af504c9557b5'::uuid,'2846416e-03af-432d-b2d2-26431d5d069f'::uuid)
 OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_target AND role='consultant') THEN RAISE EXCEPTION 'consultant_unavailable'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('crm:access:'||p_target::text,0));
 IF EXISTS(SELECT 1 FROM public.crm_access_link_audit WHERE target_user_id=p_target AND created_at>now()-interval '60 seconds') THEN RAISE EXCEPTION 'access_link_rate_limited'; END IF;
 INSERT INTO public.crm_access_link_audit(actor_user_id,target_user_id) VALUES(p_actor,p_target) RETURNING id INTO v_id;
 RETURN jsonb_build_object('reservation_id',v_id,'status','pending');
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_reserve_access_link(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_reserve_access_link(uuid,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
