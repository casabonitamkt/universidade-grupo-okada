-- Muse intake v1. Source 'muse' is independent from the WhatsApp/Zappy pilot.
-- Only the server service_role can read/write these integration tables or call
-- the RPC. Consultant/Master access is mediated by the authenticated API.
-- No outbound message, existing Zappy lead, or existing assignment is changed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.crm_pilot_leads
  DROP CONSTRAINT crm_pilot_leads_source_check;
ALTER TABLE public.crm_pilot_leads
  ADD CONSTRAINT crm_pilot_leads_source_check
  CHECK (source IN ('simulador', 'zapi', 'muse'));
ALTER TABLE public.crm_pilot_leads ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE public.crm_pilot_leads
  ADD CONSTRAINT crm_pilot_leads_legacy_phone_required
  CHECK (source = 'muse' OR phone IS NOT NULL),
  ADD CONSTRAINT crm_pilot_leads_muse_phone_format
  CHECK (source <> 'muse' OR phone IS NULL OR phone ~ '^[0-9]{10,15}$'),
  ADD CONSTRAINT crm_pilot_leads_muse_owner_required
  CHECK (source <> 'muse' OR owner_consultant_id IS NOT NULL);
-- Keep crm_pilot_leads_source_phone_key unchanged for existing integrations.

CREATE TABLE public.crm_muse_consultants (
  slug text PRIMARY KEY CHECK (slug IN ('aline','juliana','grasiele','thiago')),
  consultant_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id),
  store_id text NOT NULL CHECK (store_id = 'casa_bonita'),
  active boolean NOT NULL DEFAULT true,
  sort_order smallint NOT NULL UNIQUE CHECK (sort_order BETWEEN 1 AND 4)
);

DO $seed_check$
BEGIN
  IF (SELECT count(*) FROM public.profiles p
      JOIN (VALUES
        ('b3ccd23e-905b-49fa-b9f2-a8679f031a58'::uuid, 'Aline Aguiar'),
        ('26a3b44c-39ad-44c7-a053-4a22043f9ece'::uuid, 'Juliana Miguel'),
        ('af95dee3-e9fe-44d3-b599-ce6a771992fe'::uuid, 'Grasiele Cristina'),
        ('c6e732c0-30d8-4d70-85b1-573a853f71e8'::uuid, 'Thiago Gomes')
      ) AS expected(id,full_name) ON expected.id=p.id
      WHERE p.full_name=expected.full_name AND p.role='consultant'
        AND p.store='Casa Bonita Móveis') <> 4 THEN
    RAISE EXCEPTION 'muse_consultant_seed_mismatch';
  END IF;
END
$seed_check$;

INSERT INTO public.crm_muse_consultants(slug,consultant_id,store_id,sort_order)
VALUES
 ('aline','b3ccd23e-905b-49fa-b9f2-a8679f031a58','casa_bonita',1),
 ('juliana','26a3b44c-39ad-44c7-a053-4a22043f9ece','casa_bonita',2),
 ('grasiele','af95dee3-e9fe-44d3-b599-ce6a771992fe','casa_bonita',3),
 ('thiago','c6e732c0-30d8-4d70-85b1-573a853f71e8','casa_bonita',4);

CREATE TABLE public.crm_muse_routing_state (
  store_id text NOT NULL CHECK (store_id='casa_bonita'),
  is_test boolean NOT NULL,
  last_order smallint NOT NULL DEFAULT 0 CHECK(last_order BETWEEN 0 AND 4),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(store_id,is_test)
);
INSERT INTO public.crm_muse_routing_state(store_id,is_test)
VALUES ('casa_bonita',false),('casa_bonita',true);

CREATE TABLE public.crm_muse_lead_details (
  lead_id uuid PRIMARY KEY REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  store_id text NOT NULL CHECK (store_id='casa_bonita'),
  channel text NOT NULL CHECK (channel IN ('whatsapp','instagram')),
  channel_account_id text NOT NULL CHECK(char_length(channel_account_id) BETWEEN 1 AND 160),
  external_contact_id text NOT NULL CHECK(char_length(external_contact_id) BETWEEN 1 AND 200),
  external_conversation_id text CHECK(char_length(external_conversation_id) BETWEEN 1 AND 200),
  city text CHECK(char_length(city) BETWEEN 1 AND 160),
  state text CHECK(state ~ '^[A-Z]{2}$'),
  product_interest text CHECK(char_length(product_interest) BETWEEN 1 AND 500),
  room text CHECK(char_length(room) BETWEEN 1 AND 160),
  qualification_summary text NOT NULL CHECK(char_length(qualification_summary) BETWEEN 1 AND 5000),
  qualification jsonb NOT NULL CHECK(jsonb_typeof(qualification)='object' AND octet_length(qualification::text)<=20000),
  handoff_status text NOT NULL DEFAULT 'ready_for_human' CHECK(handoff_status='ready_for_human'),
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,channel,channel_account_id,external_contact_id,is_test)
);

CREATE TABLE public.crm_muse_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_path text NOT NULL UNIQUE CHECK(char_length(object_path) BETWEEN 1 AND 300 AND position('..' IN object_path)=0),
  mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
  filename text NOT NULL CHECK(char_length(filename) BETWEEN 1 AND 180),
  byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 3145728),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready')),
  lead_id uuid REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  integration_id text NOT NULL DEFAULT 'muse' CHECK(integration_id='muse'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT(now()+interval '24 hours'),
  CHECK(expires_at>created_at)
);
CREATE INDEX crm_muse_uploads_lead_idx ON public.crm_muse_uploads(lead_id);

CREATE TABLE public.crm_muse_events (
  event_id text PRIMARY KEY CHECK(event_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$'),
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  response jsonb NOT NULL CHECK(jsonb_typeof(response)='object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_muse_events_lead_idx ON public.crm_muse_events(lead_id);

ALTER TABLE public.crm_muse_consultants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_muse_routing_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_muse_lead_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_muse_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_muse_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_muse_consultants,public.crm_muse_routing_state,
  public.crm_muse_lead_details,public.crm_muse_uploads,public.crm_muse_events
  FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.crm_muse_consultants,
  public.crm_muse_routing_state,public.crm_muse_lead_details,
  public.crm_muse_uploads,public.crm_muse_events TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('crm-muse-photos','crm-muse-photos',false,3145728,
  ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT(id) DO NOTHING;
DO $bucket_check$
DECLARE b storage.buckets%ROWTYPE;
BEGIN
  SELECT * INTO STRICT b FROM storage.buckets WHERE id='crm-muse-photos';
  IF b.name<>'crm-muse-photos' OR b.public IS DISTINCT FROM false
     OR b.file_size_limit IS DISTINCT FROM 3145728
     OR b.allowed_mime_types IS NULL
     OR NOT(b.allowed_mime_types @> ARRAY['image/jpeg','image/png','image/webp']
            AND b.allowed_mime_types <@ ARRAY['image/jpeg','image/png','image/webp']) THEN
    RAISE EXCEPTION 'muse_bucket_config_mismatch';
  END IF;
END
$bucket_check$;
-- No storage.objects policy is added: only the server service_role accesses
-- this private bucket. The API verifies lead owner/Master before serving bytes.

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
  IF v_requested_id IS NOT NULL OR v_requested_slug IS NOT NULL THEN
    SELECT c.consultant_id INTO v_requested_id
    FROM public.crm_muse_consultants c JOIN public.profiles p ON p.id=c.consultant_id
    WHERE c.store_id=v_store AND c.active AND p.role='consultant'
      AND p.store='Casa Bonita Móveis'
      AND (v_requested_id IS NULL OR c.consultant_id=v_requested_id)
      AND (v_requested_slug IS NULL OR c.slug=v_requested_slug);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING MESSAGE='consultant_unavailable', ERRCODE='P0001';
    END IF;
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
      WHERE c.store_id=v_store AND c.active AND p.role='consultant'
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
  WHERE c.consultant_id=v_owner AND c.store_id=v_store AND c.active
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
REVOKE ALL ON FUNCTION public.crm_muse_ingest(jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.crm_muse_ingest(jsonb,text,text) TO service_role;

COMMENT ON TABLE public.crm_muse_events IS 'Server-only Muse idempotency receipts; successful events committed atomically with their lead.';
COMMENT ON TABLE public.crm_muse_uploads IS 'Server-only private photo metadata; unclaimed uploads expire after 24h; linked photos remain private.';
COMMENT ON TABLE public.crm_muse_lead_details IS 'Muse qualification and external identity; existing WhatsApp pilot records are independent.';
COMMENT ON FUNCTION public.crm_muse_ingest(jsonb,text,text) IS 'Server-only Muse intake; event/contact locks, validated assignment, separate test routing, no channel sends.';
NOTIFY pgrst, 'reload schema';
COMMIT;
