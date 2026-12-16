-- Direct assignments and existing leads continue to use active.
-- round_robin_enabled applies only when assigning a new contact automatically.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.crm_muse_consultants
  ADD COLUMN round_robin_enabled boolean NOT NULL DEFAULT true;

UPDATE public.crm_muse_consultants
SET round_robin_enabled=false
WHERE store_id='casa_bonita' AND slug='thiago';

COMMENT ON COLUMN public.crm_muse_consultants.round_robin_enabled IS
  'Eligible for automatic assignment of new Muse contacts. Direct routing and current owners use active.';

CREATE OR REPLACE FUNCTION public.crm_muse_ingest(
  p_payload jsonb, p_event_id text, p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  v_event public.crm_muse_events%ROWTYPE;
  v_details public.crm_muse_lead_details%ROWTYPE;
  v_lead public.crm_pilot_leads%ROWTYPE;
  v_upload public.crm_muse_uploads%ROWTYPE;
  v_contact jsonb;
  v_qualification jsonb;
  v_routing jsonb;
  v_attachments jsonb;
  v_upload_ids uuid[] := ARRAY[]::uuid[];
  v_upload_id uuid;
  v_name text;
  v_phone text;
  v_channel text;
  v_account text;
  v_external text;
  v_conversation text;
  v_city text;
  v_state text;
  v_product text;
  v_room text;
  v_summary text;
  v_store text;
  v_test boolean;
  v_key text;
  v_requested_id uuid;
  v_requested_slug text;
  v_owner uuid;
  v_slug text;
  v_consultant_name text;
  v_order smallint;
  v_last_order smallint;
  v_lead_id uuid;
  v_created boolean := false;
  v_response jsonb;
  v_constraint text;
BEGIN
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
     OR p_payload->>'schema_version' IS DISTINCT FROM '1.0'
     OR p_event_id IS NULL
     OR p_event_id !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$'
     OR p_payload->>'external_event_id' IS DISTINCT FROM p_event_id
     OR p_request_hash IS NULL OR p_request_hash !~ '^[a-f0-9]{64}$'
     OR octet_length(p_payload::text)>65536 THEN
    RAISE EXCEPTION USING MESSAGE='invalid_payload', ERRCODE='P0001';
  END IF;

  -- The event lock spans the full transaction. A lost HTTP response can be
  -- retried safely; failures roll back lead/details/upload/event together.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('muse:event:'||p_event_id,0));
  SELECT * INTO v_event FROM public.crm_muse_events WHERE event_id=p_event_id;
  IF FOUND THEN
    IF v_event.request_hash<>p_request_hash THEN
      RAISE EXCEPTION USING MESSAGE='idempotency_conflict', ERRCODE='P0001';
    END IF;
    RETURN v_event.response || jsonb_build_object('duplicate',true,'created',false);
  END IF;

  v_contact:=p_payload->'contact';
  v_qualification:=p_payload->'qualification';
  v_routing:=p_payload->'routing';
  v_attachments:=coalesce(p_payload->'attachments','[]'::jsonb);
  IF jsonb_typeof(v_contact) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_qualification) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_routing) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_attachments) IS DISTINCT FROM 'array'
     OR (p_payload ? 'is_test' AND jsonb_typeof(p_payload->'is_test') IS DISTINCT FROM 'boolean') THEN
    RAISE EXCEPTION USING MESSAGE='invalid_payload', ERRCODE='P0001';
  END IF;
  IF jsonb_array_length(v_attachments)>5 THEN
    RAISE EXCEPTION USING MESSAGE='invalid_attachments', ERRCODE='P0001';
  END IF;
  v_test:=coalesce((p_payload->>'is_test')::boolean,false);
  v_store:=v_routing->>'store_id';
  IF v_store IS DISTINCT FROM 'casa_bonita'
     OR coalesce(p_payload#>>'{handoff,status}','ready_for_human')<>'ready_for_human' THEN
    RAISE EXCEPTION USING MESSAGE='invalid_routing', ERRCODE='P0001';
  END IF;

  FOREACH v_key IN ARRAY ARRAY['name','phone','city','state'] LOOP
    IF v_contact ? v_key AND jsonb_typeof(v_contact->v_key) NOT IN ('string','null') THEN
      RAISE EXCEPTION USING MESSAGE='invalid_contact', ERRCODE='P0001';
    END IF;
  END LOOP;
  v_name:=btrim(v_contact->>'name');
  v_phone:=nullif(btrim(v_contact->>'phone'),'');
  v_city:=nullif(btrim(v_contact->>'city'),'');
  v_state:=nullif(btrim(v_contact->>'state'),'');
  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 160
     OR (v_phone IS NOT NULL AND v_phone !~ '^[0-9]{10,15}$')
     OR char_length(v_city)>160
     OR (v_state IS NOT NULL AND v_state !~ '^[A-Z]{2}$') THEN
    RAISE EXCEPTION USING MESSAGE='invalid_contact', ERRCODE='P0001';
  END IF;
  FOREACH v_key IN ARRAY ARRAY['product_interest','room','summary'] LOOP
    IF v_qualification ? v_key AND jsonb_typeof(v_qualification->v_key) NOT IN ('string','null') THEN
      RAISE EXCEPTION USING MESSAGE='invalid_qualification', ERRCODE='P0001';
    END IF;
  END LOOP;
  v_product:=nullif(btrim(v_qualification->>'product_interest'),'');
  v_room:=nullif(btrim(v_qualification->>'room'),'');
  v_summary:=btrim(v_qualification->>'summary');
  IF v_summary IS NULL OR char_length(v_summary) NOT BETWEEN 1 AND 5000
     OR char_length(v_product)>500 OR char_length(v_room)>160
     OR octet_length(v_qualification::text)>20000 THEN
    RAISE EXCEPTION USING MESSAGE='invalid_qualification', ERRCODE='P0001';
  END IF;

  FOREACH v_key IN ARRAY ARRAY['channel','channel_account_id','external_contact_id','external_conversation_id'] LOOP
    IF p_payload ? v_key AND jsonb_typeof(p_payload->v_key) NOT IN ('string','null') THEN
      RAISE EXCEPTION USING MESSAGE='invalid_payload', ERRCODE='P0001';
    END IF;
  END LOOP;
  v_channel:=p_payload->>'channel';
  v_account:=btrim(p_payload->>'channel_account_id');
  v_external:=btrim(p_payload->>'external_contact_id');
  v_conversation:=nullif(btrim(p_payload->>'external_conversation_id'),'');
  IF v_channel IS NULL OR v_channel NOT IN ('whatsapp','instagram')
     OR v_account IS NULL OR char_length(v_account) NOT BETWEEN 1 AND 160
     OR v_external IS NULL OR char_length(v_external) NOT BETWEEN 1 AND 200
     OR char_length(v_conversation)>200 THEN
    RAISE EXCEPTION USING MESSAGE='invalid_payload', ERRCODE='P0001';
  END IF;
  IF v_test THEN
    IF v_phone IS NOT NULL OR p_event_id NOT LIKE 'test-%'
       OR v_account NOT LIKE 'test-%' OR v_external NOT LIKE 'test-%'
       OR (v_conversation IS NOT NULL AND v_conversation NOT LIKE 'test-%') THEN
      RAISE EXCEPTION USING MESSAGE='invalid_test_contact', ERRCODE='P0001';
    END IF;
    IF left(v_name,12)<>'[TESTE MUSE]' THEN
      v_name:='[TESTE MUSE] '||v_name;
    END IF;
  END IF;

  IF nullif(v_routing->>'requested_consultant_id','') IS NOT NULL THEN
    IF jsonb_typeof(v_routing->'requested_consultant_id')<>'string'
       OR v_routing->>'requested_consultant_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING MESSAGE='invalid_routing', ERRCODE='P0001';
    END IF;
    v_requested_id:=(v_routing->>'requested_consultant_id')::uuid;
  END IF;
  v_requested_slug:=nullif(v_routing->>'consultant','');
  IF v_requested_slug IS NOT NULL AND v_requested_slug NOT IN ('aline','juliana','grasiele','thiago') THEN
    RAISE EXCEPTION USING MESSAGE='invalid_routing', ERRCODE='P0001';
  END IF;

  -- A second lock serializes distinct events for the same external identity.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'muse:contact:'||jsonb_build_array(v_store,v_channel,v_account,v_external,v_test)::text,0));
  SELECT * INTO v_details FROM public.crm_muse_lead_details
  WHERE store_id=v_store AND channel=v_channel AND channel_account_id=v_account
    AND external_contact_id=v_external AND is_test=v_test FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO STRICT v_lead FROM public.crm_pilot_leads WHERE id=v_details.lead_id FOR UPDATE;
    IF v_lead.source<>'muse' THEN
      RAISE EXCEPTION USING MESSAGE='invalid_existing_contact', ERRCODE='P0001';
    END IF;
    v_lead_id:=v_lead.id;
    v_owner:=v_lead.owner_consultant_id;
  END IF;

  -- An inactive consultant remains eligible only for updates to their own card.
  IF v_requested_id IS NOT NULL OR v_requested_slug IS NOT NULL THEN
    SELECT c.consultant_id INTO v_requested_id
    FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
    WHERE c.store_id=v_store AND (c.active OR c.consultant_id=v_owner)
      AND p.role='consultant' AND p.store='Casa Bonita Móveis'
      AND (v_requested_id IS NULL OR c.consultant_id=v_requested_id)
      AND (v_requested_slug IS NULL OR c.slug=v_requested_slug);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
    END IF;
  END IF;

  IF v_lead_id IS NOT NULL THEN
    IF v_requested_id IS NOT NULL AND v_requested_id<>v_owner THEN
      RAISE EXCEPTION USING MESSAGE='assignment_conflict', ERRCODE='P0001';
    END IF;
  ELSE
    v_created:=true;
    IF v_requested_id IS NOT NULL THEN
      v_owner:=v_requested_id;
    ELSE
      SELECT last_order INTO STRICT v_last_order FROM public.crm_muse_routing_state
      WHERE store_id=v_store AND is_test=v_test FOR UPDATE;
      SELECT c.consultant_id,c.sort_order INTO v_owner,v_order
      FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
      WHERE c.store_id=v_store AND c.active AND c.round_robin_enabled AND p.role='consultant'
        AND p.store='Casa Bonita Móveis'
      ORDER BY CASE WHEN c.sort_order>v_last_order THEN 0 ELSE 1 END,c.sort_order LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
      END IF;
      UPDATE public.crm_muse_routing_state SET last_order=v_order,updated_at=now()
      WHERE store_id=v_store AND is_test=v_test;
    END IF;
  END IF;
  SELECT c.slug,p.full_name INTO v_slug,v_consultant_name
  FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
  WHERE c.consultant_id=v_owner AND c.store_id=v_store
    AND p.role='consultant' AND p.store='Casa Bonita Móveis';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
  END IF;

  IF v_phone IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.crm_pilot_leads l WHERE l.source='muse'
      AND l.phone=v_phone AND (v_lead_id IS NULL OR l.id<>v_lead_id)
  ) THEN
    RAISE EXCEPTION USING MESSAGE='contact_phone_conflict', ERRCODE='P0001';
  END IF;

  FOR v_key IN SELECT item->>'upload_id' FROM jsonb_array_elements(v_attachments) item LOOP
    IF v_key IS NULL OR v_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING MESSAGE='invalid_attachments', ERRCODE='P0001';
    END IF;
    v_upload_id:=v_key::uuid;
    IF v_upload_id=ANY(v_upload_ids) THEN
      RAISE EXCEPTION USING MESSAGE='invalid_attachments', ERRCODE='P0001';
    END IF;
    v_upload_ids:=array_append(v_upload_ids,v_upload_id);
  END LOOP;
  -- Stable lock order prevents deadlocks when requests reference overlapping
  -- upload sets. Uploads remain private after their claim deadline expires.
  FOR v_upload_id IN SELECT u FROM unnest(v_upload_ids) u ORDER BY u LOOP
    SELECT * INTO v_upload FROM public.crm_muse_uploads WHERE id=v_upload_id FOR UPDATE;
    IF NOT FOUND OR v_upload.integration_id<>'muse' OR v_upload.status<>'ready'
       OR (v_upload.lead_id IS NULL AND v_upload.expires_at<=now()) THEN
      RAISE EXCEPTION USING MESSAGE='upload_unavailable', ERRCODE='P0001';
    END IF;
    IF v_upload.lead_id IS NOT NULL AND (v_lead_id IS NULL OR v_upload.lead_id<>v_lead_id) THEN
      RAISE EXCEPTION USING MESSAGE='upload_already_assigned', ERRCODE='P0001';
    END IF;
  END LOOP;

  IF v_created THEN
    INSERT INTO public.crm_pilot_leads(source,phone,display_name,store,owner_consultant_id,stage)
    VALUES('muse',v_phone,v_name,'Casa Bonita Móveis',v_owner,'novo') RETURNING id INTO v_lead_id;
    INSERT INTO public.crm_muse_lead_details(
      lead_id,store_id,channel,channel_account_id,external_contact_id,
      external_conversation_id,city,state,product_interest,room,
      qualification_summary,qualification,is_test
    ) VALUES(v_lead_id,v_store,v_channel,v_account,v_external,v_conversation,
      v_city,v_state,v_product,v_room,v_summary,v_qualification,v_test);
  ELSE
    UPDATE public.crm_pilot_leads SET display_name=v_name,phone=coalesce(v_phone,phone)
    WHERE id=v_lead_id AND source='muse';
    UPDATE public.crm_muse_lead_details SET
      external_conversation_id=coalesce(v_conversation,external_conversation_id),
      city=v_city,state=v_state,product_interest=v_product,room=v_room,
      qualification_summary=v_summary,qualification=v_qualification,updated_at=now()
    WHERE lead_id=v_lead_id;
  END IF;
  UPDATE public.crm_muse_uploads SET lead_id=v_lead_id WHERE id=ANY(v_upload_ids);

  v_response:=jsonb_build_object('lead_id',v_lead_id,'owner_consultant_id',v_owner,
    'consultant',v_slug,'consultant_name',v_consultant_name,'store_id',v_store,
    'status','assigned','event_id',p_event_id,'duplicate',false,
    'created',v_created,'is_test',v_test);
  INSERT INTO public.crm_muse_events(event_id,request_hash,lead_id,response)
  VALUES(p_event_id,p_request_hash,v_lead_id,v_response);
  RETURN v_response;
EXCEPTION WHEN unique_violation THEN
  GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME;
  IF v_constraint='crm_pilot_leads_source_phone_key' THEN
    RAISE EXCEPTION USING MESSAGE='contact_phone_conflict', ERRCODE='P0001';
  END IF;
  RAISE;
END
$fn$;

COMMIT;
