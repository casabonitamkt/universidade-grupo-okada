BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION public.crm_muse_master_routing(
  p_enabled text[] DEFAULT NULL,
  p_expected text[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  available text[];
  current_members text[];
BEGIN
  IF p_enabled IS NOT NULL OR p_expected IS NOT NULL THEN
    IF p_enabled IS NULL OR cardinality(p_enabled)=0 OR p_expected IS NULL THEN
      RAISE EXCEPTION USING MESSAGE='invalid_routing', ERRCODE='P0001';
    END IF;

    -- Serialize settings edits. Intake reads the complete old or new set.
    LOCK TABLE public.crm_muse_consultants IN SHARE ROW EXCLUSIVE MODE;
    SELECT coalesce(array_agg(c.slug), ARRAY[]::text[]),
           coalesce(array_agg(c.slug) FILTER (WHERE c.round_robin_enabled), ARRAY[]::text[])
      INTO available, current_members
    FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
    WHERE c.store_id='casa_bonita' AND c.active
      AND p.role='consultant' AND p.store='Casa Bonita Móveis';

    IF NOT (p_enabled <@ available) THEN
      RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
    END IF;
    IF NOT (current_members <@ p_enabled AND p_enabled <@ current_members) THEN
      IF NOT (current_members <@ p_expected AND p_expected <@ current_members) THEN
        RAISE EXCEPTION USING MESSAGE='routing_changed', ERRCODE='P0001';
      END IF;
      UPDATE public.crm_muse_consultants c
      SET round_robin_enabled=(c.slug=ANY(p_enabled))
      WHERE c.store_id='casa_bonita' AND c.slug=ANY(available)
        AND c.round_robin_enabled IS DISTINCT FROM (c.slug=ANY(p_enabled));
    END IF;
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object('slug',c.slug,'full_name',p.full_name,
      'round_robin_enabled',c.round_robin_enabled) ORDER BY c.sort_order), '[]'::jsonb)
    FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
    WHERE c.store_id='casa_bonita' AND c.active
      AND p.role='consultant' AND p.store='Casa Bonita Móveis'
  );
END
$fn$;
REVOKE ALL ON FUNCTION public.crm_muse_master_routing(text[],text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_muse_master_routing(text[],text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
