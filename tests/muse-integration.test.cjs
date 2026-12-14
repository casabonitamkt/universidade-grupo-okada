'use strict';
// Contract/security tests. All calls are isolated with fake credentials and mocked fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');

const leads = require('../api/muse-leads.js');
const upload = require('../api/muse-upload.js');
const photo = require('../api/muse-photo.js');
const routing = require('../api/muse-routing.js');
const assignment = require('../api/muse-assignment.js');

const MUSE_TOKEN = 'muse-test-only-token-abcdefghijklmnopqrstuvwxyz-0123456789';
const OWNER = 'b3ccd23e-905b-49fa-b9f2-a8679f031a58';
const OTHER = '8f819b24-a03e-4e24-a37b-8369db465fd9';
const MASTER = '4215da90-7c48-4c6b-bd96-af504c9557b5';
const LEAD = 'b2a03fa1-aac1-45a1-9d9d-03f096c47efa';
const UPLOAD = 'c2a03fa1-aac1-45a1-9d9d-03f096c47efa';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQ0bABAADMAHm9FcOvAAAAAElFTkSuQmCC', 'base64');
const sha256 = value => createHash('sha256').update(value).digest('hex');

function json(status, value) {
  return new Response(status === 204 ? null : JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json' }
  });
}
function response() {
  return {
    code: 200, headers: {}, chunks: [], body: null,
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; return this; },
    status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; },
    write(value) { this.chunks.push(Buffer.from(value)); return true; },
    end(value) { this.body = value === undefined ? Buffer.concat(this.chunks) : value; return this; }
  };
}
function payload() {
  return {
    schema_version: '1.0', external_event_id: 'test-muse-001', is_test: true,
    channel: 'instagram', channel_account_id: 'test-account',
    external_contact_id: 'test-contact', external_conversation_id: 'test-conversation',
    contact: { name: '[TESTE MUSE] Cliente fictício', phone: null, city: 'Umuarama', state: 'PR' },
    qualification: {
      product_interest: 'Sofá de teste', room: 'Sala fictícia',
      summary: 'Demonstração sem qualquer cliente real.',
      budget_range: null, purchase_timing: null, architect_involved: null
    },
    routing: { store_id: 'casa_bonita', consultant: 'aline', requested_consultant_id: null },
    handoff: { status: 'ready_for_human' }, attachments: []
  };
}
function request(body = payload(), headers = {}) {
  return {
    method: 'POST', query: {}, body,
    headers: {
      authorization: 'Bearer ' + MUSE_TOKEN,
      'content-type': 'application/json',
      'idempotency-key': body?.external_event_id || 'test-muse-001', ...headers
    }
  };
}
function binaryRequest(bytes = PNG, headers = {}) {
  const req = Readable.from([bytes]);
  req.method = 'POST'; req.query = {};
  req.headers = { authorization: 'Bearer ' + MUSE_TOKEN,
    'content-type': 'image/png', 'content-length': String(bytes.length),
    'x-file-name': 'ambiente-teste.png', ...headers };
  return req;
}
function humanRequest(query, token = 'valid-human-session-token') {
  return { method: 'GET', query, headers: { authorization: 'Bearer ' + token } };
}

function runtime(options = {}) {
  const variables = {
    SUPABASE_URL: 'https://mjtphztvjnfjlhtxtwjz.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'unit-service-key-never-real',
    MUSE_API_TOKEN_SHA256: sha256(MUSE_TOKEN), VERCEL_ENV: 'production', ...options.env
  };
  const previous = {};
  for (const [key, value] of Object.entries(variables)) {
    previous[key] = process.env[key]; process.env[key] = value;
  }
  const originalFetch = globalThis.fetch;
  const state = { calls: [], rpcBodies: [], storageWrites: 0, storageReads: 0, uploadRows: [], patches: [] };
  const details = {
    lead_id: LEAD, channel: 'instagram', channel_account_id: 'test-account',
    external_contact_id: 'test-contact', external_conversation_id: 'test-conversation',
    city: 'Umuarama', state: 'PR', product_interest: 'Sofá de teste', room: 'Sala fictícia',
    qualification_summary: 'Demonstração fictícia', qualification: {}, is_test: true,
    store_id: 'casa_bonita'
  };
  const media = {
    id: UPLOAD, object_path: UPLOAD + '.png', mime_type: 'image/png',
    filename: 'ambiente-teste.png', byte_size: PNG.length, sha256: sha256(PNG),
    status: 'ready', lead_id: LEAD, integration_id: 'muse',
    created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString()
  };
  const rpcResult = {
    lead_id: LEAD, owner_consultant_id: OWNER, consultant: 'aline', store_id: 'casa_bonita',
    status: 'assigned', event_id: 'test-muse-001', duplicate: false, created: true, is_test: true
  };
  globalThis.fetch = async (url, args = {}) => {
    const u = new URL(String(url));
    state.calls.push({ path: u.pathname, query: u.search, method: args.method || 'GET' });
    assert.equal(u.origin, 'https://mjtphztvjnfjlhtxtwjz.supabase.co', 'No real provider or external URL may be called');
    if (u.pathname === '/auth/v1/user') {
      const authorization = args.headers?.Authorization || args.headers?.authorization;
      return authorization === 'Bearer ' + MUSE_TOKEN || options.invalidSession
        ? json(401, { message: 'Invalid JWT' })
        : json(200, { id: options.user || OWNER });
    }
    if (u.pathname === '/rest/v1/profiles') {
      return json(200, [{ id: options.user || OWNER,
        role: options.role || ((options.user === MASTER) ? 'admin' : 'consultant') }]);
    }
    if (u.pathname === '/rest/v1/crm_pilot_leads') {
      return json(200, [{ id: LEAD, source: options.leadSource || 'muse', owner_consultant_id: options.leadOwner || OWNER,
        display_name: '[TESTE MUSE] Cliente fictício', store: 'Casa Bonita Móveis' }]);
    }
    if (u.pathname === '/rest/v1/crm_muse_lead_details') return json(200, [details]);
    if (u.pathname === '/rest/v1/crm_muse_events') {
      return json(200, options.existingEvent ? [options.existingEvent] : []);
    }
    if (u.pathname === '/rest/v1/crm_muse_consultants') {
      return json(200, [{ slug: 'aline', consultant_id: OWNER, store_id: 'casa_bonita', active: true }]);
    }
    if (u.pathname === '/rest/v1/rpc/crm_muse_ingest') {
      state.rpcBodies.push(JSON.parse(args.body));
      return options.rpcFailure
        ? json(options.rpcFailure.status || 409, options.rpcFailure.body || { code: 'P0001', message: 'assignment_conflict' })
        : json(200, { ...rpcResult, ...options.rpcResult });
    }
    if (u.pathname === '/rest/v1/rpc/crm_muse_master_routing') {
      state.rpcBodies.push(JSON.parse(args.body));
      if (options.managementRpcError) return json(404, options.managementRpcError);
      if (options.staleRouting) return json(400, { message: 'routing_changed' });
      return json(200, [{ slug: 'aline', full_name: 'Consultora fictícia', round_robin_enabled: true }]);
    }
    if (u.pathname === '/rest/v1/rpc/crm_muse_master_assignment') {
      const rpcArgs = JSON.parse(args.body);
      state.rpcBodies.push(rpcArgs);
      if (options.managementRpcError) return json(404, options.managementRpcError);
      return options.assignmentError
        ? json(400, {message:options.assignmentError})
        : json(200, {owner_consultant_id:rpcArgs.p_target||OWNER,revision:null,candidates:[],history:[]});
    }
    if (u.pathname === '/rest/v1/crm_muse_uploads') {
      if (args.method === 'POST') {
        const row = JSON.parse(args.body); state.uploadRows.push(row);
        return json(201, [row]);
      }
      if (args.method === 'PATCH') {
        state.patches.push(JSON.parse(args.body));
        if (options.patchTimeout) throw new DOMException('simulated timeout', 'TimeoutError');
        if (options.patchEmpty) return json(200, []);
        return json(200, [{ ...media, ...state.uploadRows.at(-1), ...JSON.parse(args.body) }]);
      }
      if (u.searchParams.has('lead_id')) options.onQualificationAttachmentsRead?.();
      return json(200, options.noAttachments ? [] : [{ ...media, ...options.media }]);
    }
    if (u.pathname.startsWith('/storage/v1/object/')) {
      if (args.method === 'POST' || args.method === 'PUT') {
        state.storageWrites++;
        if (options.storageFailure) return json(503, { message: 'temporary storage failure' });
        assert.equal(Buffer.from(args.body).equals(PNG), true);
        return json(200, { Key: u.pathname.slice('/storage/v1/object/'.length) });
      }
      if (args.method === 'DELETE') return json(200, []);
      state.storageReads++;
      options.onStorageRead?.();
      const bytes = options.storageReadBytes || PNG;
      return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(bytes.length) } });
    }
    throw new Error('Unexpected endpoint: ' + u.pathname);
  };
  return {
    state,
    restore() {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  };
}

test('Muse reassignment uses the verified director and validates the expected owner and revision', async () => {
  for (const user of [OWNER, MASTER]) {
    const r = runtime({user});
    try {
      const read=response();await assignment(humanRequest({lead_id:LEAD}),read);
      const req=request({target:OTHER,expected_owner:OWNER,request_id:UPLOAD,revision:null,actor:OTHER},
        {authorization:'Bearer valid-human-session-token'});
      req.query.lead_id=LEAD;
      const saved=response();await assignment(req,saved);
      assert.equal(read.code,user===MASTER?200:403);
      assert.equal(saved.code,user===MASTER?200:403);
      assert.deepEqual(r.state.rpcBodies,user===MASTER?[
        {p_lead:LEAD,p_actor:MASTER},
        {p_lead:LEAD,p_actor:MASTER,p_target:OTHER,p_expected_owner:OWNER,p_request_id:UPLOAD,p_expected_move:null}
      ]:[]);
      assert.equal(r.state.storageWrites,0);
    }finally { r.restore(); }
  }
});

test('Master assignment only returns data for an eligible Muse lead',async()=>{
  const r=runtime({user:MASTER,assignmentError:'lead_not_found'});
  try{
    const lookup=response();await assignment(humanRequest({lead_id:LEAD}),lookup);
    assert.equal(lookup.code,404);
    assert.deepEqual(lookup.body,{error:'lead_not_found'});
    const bad=request({target:OTHER,expected_owner:OWNER,request_id:UPLOAD,revision:'not-a-revision'},
      {authorization:'Bearer valid-human-session-token'});
    bad.query.lead_id=LEAD;
    const result=response();await assignment(bad,result);
    assert.equal(result.code,422);
    assert.equal(r.state.rpcBodies.length,1);
  }finally{r.restore();}
});

test('a move gives the new assignee access to the same private photo and removes the old assignee',async()=>{
  for(const [user,expected] of [[OWNER,404],[OTHER,200],[MASTER,200]]){
    const r=runtime({user,leadOwner:OTHER});
    try{
      const picture=response();await photo(humanRequest({upload_id:UPLOAD}),picture);
      assert.equal(picture.code,expected);
      assert.equal(r.state.storageReads,expected===200?1:0);
      if(expected===200)assert.deepEqual(picture.body,PNG);
    }finally{r.restore();}
  }
});

test('private photo checks the current assignee after reading the image from Storage', async () => {
  const options = { user: OWNER, leadOwner: OWNER };
  options.onStorageRead = () => { options.leadOwner = OTHER; };
  const r = runtime(options);
  try {
    const picture = response();
    await photo(humanRequest({ upload_id: UPLOAD }), picture);
    assert.equal(r.state.storageReads, 1);
    assert.equal(picture.code, 404);
    assert.deepEqual(picture.body, { error: 'lead_not_found' });
    assert.equal(picture.headers['content-disposition'], undefined);
  } finally {
    r.restore();
  }
});

test('Muse routing only accepts Master sessions and delegates verified selections to the database', async () => {
  for (const user of [OWNER, MASTER]) {
    const r = runtime({ user });
    try {
      const read = response(); await routing(humanRequest({}), read);
      const save = response(); await routing(request({ enabled: ['aline'], expected: ['aline','juliana'] },
        { authorization: 'Bearer valid-human-session-token' }), save);
      assert.equal(read.code, user === MASTER ? 200 : 403);
      assert.equal(save.code, user === MASTER ? 200 : 403);
      assert.deepEqual(r.state.rpcBodies, user === MASTER ? [{}, {
        p_enabled: ['aline'], p_expected: ['aline','juliana']
      }] : []);
      assert.equal(r.state.storageWrites, 0);
    } finally { r.restore(); }
  }
});

test('Muse routing rejects invalid sets and reports a conflicting update without retrying it', async () => {
  const r = runtime({ user: MASTER, staleRouting: true });
  try {
    const headers = { authorization: 'Bearer valid-human-session-token' };
    for (const selection of [[], ['aline','aline'], ['unknown'], [null]]) {
      const result = response();
      await routing(request({ enabled: selection, expected: ['aline'] }, headers), result);
      assert.equal(result.code, 422);
    }
    assert.equal(r.state.rpcBodies.length, 0);
    const conflict = response();
    await routing(request({ enabled: ['juliana'], expected: ['aline'] }, headers), conflict);
    assert.equal(conflict.code, 409);
    assert.deepEqual(conflict.body, { error: 'routing_changed' });
    assert.equal(r.state.rpcBodies.length, 1);
  } finally { r.restore(); }
});

test('Master can submit Muse forms from the exact deployment preview after role validation', async () => {
  const previewHost = 'crm-fixture-preview.vercel.app';
  const previewOrigin = 'https://' + previewHost;
  const officialHost = 'universidade-grupo-okada.vercel.app';
  const scenarios = [
    { env: 'preview', host: previewHost, origin: previewOrigin, user: MASTER, expected: 200 },
    { env: 'preview', host: previewHost, origin: previewOrigin, user: OWNER, expected: 403, error: 'forbidden' },
    { env: 'preview', host: previewHost, origin: previewOrigin, user: MASTER, missingToken: true, expected: 401, error: 'authentication_required' },
    { env: 'preview', host: previewHost, origin: 'https://another-preview.vercel.app', user: MASTER, expected: 403, error: 'origin_not_allowed' },
    { env: 'preview', host: 'another-preview.vercel.app', origin: previewOrigin, user: MASTER, expected: 403, error: 'origin_not_allowed' },
    { env: 'production', host: previewHost, origin: previewOrigin, user: MASTER, expected: 403, error: 'origin_not_allowed' },
    { env: 'production', host: officialHost, origin: 'https://' + officialHost, user: MASTER, expected: 200 }
  ];
  for (const [handler, fields] of [
    [assignment, { target: OTHER, expected_owner: OWNER, request_id: UPLOAD, revision: null }],
    [routing, { enabled: ['aline'], expected: ['aline','juliana'] }]
  ]) {
    for (const scenario of scenarios) {
      const r = runtime({ user: scenario.user, env: { VERCEL_ENV: scenario.env, VERCEL_URL: previewHost } });
      try {
        const req = request(fields, { host: scenario.host, origin: scenario.origin,
          authorization: scenario.missingToken ? '' : 'Bearer valid-human-session-token' });
        req.query.lead_id = LEAD;
        const result = response();
        await handler(req, result);
        assert.equal(result.code, scenario.expected, JSON.stringify(scenario));
        assert.equal(result.body.error, scenario.error);
        assert.equal(r.state.rpcBodies.length, scenario.expected === 200 ? 1 : 0);
        if (scenario.error === 'origin_not_allowed') assert.equal(r.state.calls.length, 0);
      } finally { r.restore(); }
    }
  }
});

test('POST requires Muse credential before any upstream request', async () => {
  const r = runtime();
  try {
    for (const auth of ['', 'Bearer wrong-credential', 'Basic invalid']) {
      const res = response(); await leads(request(payload(), { authorization: auth }), res);
      assert.equal(res.code, 401);
    }
    assert.equal(r.state.calls.length, 0);
  } finally { r.restore(); }
});

test('POST fails closed if the configured token hash is absent', async () => {
  const r = runtime();
  try {
    delete process.env.MUSE_API_TOKEN_SHA256;
    const res = response(); await leads(request(), res);
    assert.equal(res.code, 503); assert.equal(r.state.calls.length, 0);
  } finally { r.restore(); }
});

test('invalid JSON and excessive bodies never reach the database', async () => {
  const r = runtime();
  try {
    const invalid = response(); await leads(request('{not-json}'), invalid);
    assert.equal(invalid.code, 400);
    const tooLarge = response(); await leads(request('x'.repeat(256 * 1024 + 1)), tooLarge);
    assert.equal(tooLarge.code, 413);
    assert.equal(r.state.rpcBodies.length, 0);
  } finally { r.restore(); }
});

test('schema, required fields, routing and test identities are validated', async () => {
  const r = runtime();
  try {
    const invalids = [
      p => { p.schema_version = '100'; },
      p => { p.contact.name = ''; },
      p => { p.qualification.summary = ''; },
      p => { p.routing.store_id = 'unknown-store'; },
      p => { p.routing.consultant = 'administrator'; },
      p => { p.routing.requested_consultant_id = 'not-a-uuid'; },
      p => { p.contact.phone = '5544999990000'; },
      p => { p.external_contact_id = 'real-looking-id'; },
      p => { p.channel = 'unsupported'; }
    ];
    for (const mutate of invalids) {
      const p = payload(); mutate(p);
      const res = response(); await leads(request(p), res);
      assert.equal(res.code, 422, JSON.stringify(p));
    }
    assert.equal(r.state.rpcBodies.length, 0);
  } finally { r.restore(); }
});

test('idempotency key must match the supplied event ID', async () => {
  const r = runtime();
  try {
    const res = response(); await leads(request(payload(), { 'idempotency-key': 'test-other' }), res);
    assert.equal(res.code, 422); assert.equal(r.state.rpcBodies.length, 0);
  } finally { r.restore(); }
});

test('a full fictitious identity must explicitly opt in to test intake before reaching the database',async()=>{
  const r=runtime();
  try{
    for(const testFlag of [undefined,false]){
      const p=payload();
      if(testFlag===undefined)delete p.is_test;
      else p.is_test=testFlag;
      const res=response();
      await leads(request(p),res);
      assert.equal(res.code,422);
      assert.deepEqual(res.body,{error:'invalid_test_contact',field:'is_test'});
    }
    assert.equal(r.state.calls.length,0);
  }finally{r.restore()}

  const {normalizePayload}=require('../lib/muse-integration.cjs');
  const commercial={...payload(),external_event_id:'event-ordinary',external_contact_id:'contact-ordinary',contact:{name:'Nome fictício sem marca de teste'}};
  delete commercial.is_test;
  assert.equal(normalizePayload(commercial,commercial.external_event_id).is_test,false);
});

test('valid fictitious lead is assigned by one atomic RPC without messaging', async () => {
  const r = runtime();
  try {
    const res = response(); await leads(request(), res);
    assert.equal(res.code, 201);
    assert.equal(res.body.lead_id, LEAD); assert.equal(res.body.owner_consultant_id, OWNER);
    assert.equal(res.body.is_test, true); assert.equal(r.state.rpcBodies.length, 1);
    assert.equal(r.state.rpcBodies[0].p_payload.contact.phone, null);
    assert.equal(r.state.calls.some(c => /outbox|messages|zappy/.test(c.path)), false);
  } finally { r.restore(); }
});

test('object key order does not change the payload fingerprint', async () => {
  const r = runtime();
  try {
    const p = payload();
    const reversed = Object.fromEntries(Object.entries(p).reverse());
    reversed.contact = Object.fromEntries(Object.entries(p.contact).reverse());
    const a = response(), b = response();
    await leads(request(p), a); await leads(request(reversed), b);
    assert.equal(a.code, 201); assert.equal(b.code, 201);
    assert.equal(r.state.rpcBodies[0].p_request_hash, r.state.rpcBodies[1].p_request_hash);
    assert.match(r.state.rpcBodies[0].p_request_hash, /^[0-9a-f]{64}$/);
  } finally { r.restore(); }
});

test('duplicate RPC result returns the existing lead with HTTP 200', async () => {
  const r = runtime({ rpcResult: { duplicate: true, created: false } });
  try {
    const res = response(); await leads(request(), res);
    assert.equal(res.code, 200); assert.equal(res.body.lead_id, LEAD);
    assert.equal(res.body.duplicate, true); assert.equal(r.state.rpcBodies.length, 1);
  } finally { r.restore(); }
});

test('owner conflicts returned by the database never report success', async () => {
  const r = runtime({ rpcFailure: { status: 409, body: { code: 'P0001', message: 'assignment_conflict' } } });
  try {
    const res = response(); await leads(request(), res);
    assert.equal(res.code, 409); assert.equal(res.body.lead_id, undefined);
    assert.equal(JSON.stringify(res.body).includes('unit-service-key'), false);
  } finally { r.restore(); }
});

test('private lead details require a human session, not the Muse ingest credential', async () => {
  const r = runtime();
  try {
    const res = response(); await leads(humanRequest({ lead_id: LEAD }, MUSE_TOKEN), res);
    assert.equal(res.code, 401); assert.equal(r.state.storageReads, 0);
  } finally { r.restore(); }
});

test('consultant cannot read another consultant lead details or photo', async () => {
  const r = runtime({ user: OTHER });
  try {
    const detail = response(); await leads(humanRequest({ lead_id: LEAD }), detail);
    assert.equal(detail.code, 404);
    const image = response(); await photo(humanRequest({ upload_id: UPLOAD }), image);
    assert.equal(image.code, 404); assert.equal(r.state.storageReads, 0);
    assert.equal(JSON.stringify(detail.body).includes('qualification_summary'), false);
  } finally { r.restore(); }
});

test('qualification checks the current assignee before returning the summary and attachment list', async () => {
  for (const [user, expected] of [[OWNER, 404], [OTHER, 200], [MASTER, 200]]) {
    const options = { user, leadOwner: user === OTHER ? OTHER : OWNER };
    options.onQualificationAttachmentsRead = () => { options.leadOwner = OTHER; };
    const r = runtime(options);
    try {
      const result = response();
      await leads(humanRequest({ lead_id: LEAD }), result);
      assert.ok(r.state.calls.some(call => call.path === '/rest/v1/crm_muse_uploads'));
      assert.equal(result.code, expected);
      if (expected === 404) assert.deepEqual(result.body, { error: 'lead_not_found' });
      else {
        assert.equal(result.body.qualification_summary, 'Demonstração fictícia');
        assert.equal(result.body.attachments[0].upload_id, UPLOAD);
      }
      assert.equal(r.state.storageReads, 0);
      assert.equal(r.state.storageWrites, 0);
    } finally { r.restore(); }
  }
});

test('owner receives only public-facing qualification and attachment metadata', async () => {
  const r = runtime();
  try {
    const res = response(); await leads(humanRequest({ lead_id: LEAD }), res);
    assert.equal(res.code, 200); assert.equal(res.body.city, 'Umuarama');
    assert.equal(res.body.attachments[0].upload_id, UPLOAD);
    assert.equal(JSON.stringify(res.body).includes('object_path'), false);
    assert.equal(JSON.stringify(res.body).includes('sha256'), false);
    assert.equal(JSON.stringify(res.body).includes('unit-service-key'), false);
  } finally { r.restore(); }
});

test('private photo is returned for its owner and approved director', async () => {
  for (const user of [OWNER, MASTER]) {
    const r = runtime({ user });
    try {
      const res = response(); await photo(humanRequest({ upload_id: UPLOAD }), res);
      assert.equal(res.code, 200); assert.equal(res.headers['content-type'], 'image/png');
      assert.match(res.headers['cache-control'], /no-store/);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.deepEqual(Buffer.from(res.body), PNG); assert.equal(r.state.storageReads, 1);
    } finally { r.restore(); }
  }
});

test('generic administrator outside the director allowlist cannot read private photo', async () => {
  const r = runtime({ user: OTHER, role: 'admin' });
  try {
    const res = response(); await photo(humanRequest({ upload_id: UPLOAD }), res);
    assert.equal(res.code, 404); assert.equal(r.state.storageReads, 0);
  } finally { r.restore(); }
});

test('upload authenticates before writing private storage', async () => {
  const r = runtime();
  try {
    const res = response(); await upload(binaryRequest(PNG, { authorization: 'Bearer wrong-credential' }), res);
    assert.equal(res.code, 401); assert.equal(r.state.storageWrites, 0);
    assert.equal(r.state.uploadRows.length, 0);
  } finally { r.restore(); }
});

test('upload rejects unsupported MIME and non-image content', async () => {
  const r = runtime();
  try {
    for (const [bytes, mime] of [[PNG, 'image/svg+xml'], [Buffer.from('<html>not a photo</html>'), 'image/png']]) {
      const res = response(); await upload(binaryRequest(bytes, { 'content-type': mime }), res);
      assert.ok([415, 422].includes(res.code), String(res.code));
    }
    assert.equal(r.state.storageWrites, 0); assert.equal(r.state.uploadRows.length, 0);
  } finally { r.restore(); }
});

test('upload enforces the limit even with an incorrect content-length', async () => {
  const r = runtime();
  try {
    const bytes = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    const res = response(); await upload(binaryRequest(bytes, { 'content-length': '1' }), res);
    assert.equal(res.code, 413); assert.equal(r.state.storageWrites, 0);
  } finally { r.restore(); }
});

test('successful upload reserves metadata, stores private bytes and marks readiness', async () => {
  const r = runtime();
  try {
    const res = response(); await upload(binaryRequest(), res);
    assert.equal(res.code, 201); assert.match(res.body.upload_id, /^[0-9a-f-]{36}$/);
    assert.equal(r.state.uploadRows.length, 1); assert.equal(r.state.storageWrites, 1);
    assert.ok(r.state.patches.some(p => p.status === 'ready'));
    assert.equal(JSON.stringify(res.body).includes('object_path'), false);
    assert.equal(JSON.stringify(res.body).includes('https://'), false);
    const write = r.state.calls.find(c => c.path.startsWith('/storage/v1/object/') && c.method === 'POST');
    assert.ok(write.path.includes('/crm-muse-photos/'));
    assert.equal(write.path.includes('/public/'), false);
  } finally { r.restore(); }
});

test('failed private storage write never returns a usable successful upload', async () => {
  const r = runtime({ storageFailure: true });
  try {
    const res = response(); await upload(binaryRequest(), res);
    assert.equal(res.code, 503); assert.equal(res.body.error, 'upload_not_confirmed');
    assert.match(res.body.upload_id, /^[0-9a-f-]{36}$/);
    assert.equal(res.body.retry, 'upload_again');
    assert.equal(r.state.uploadRows[0].status, 'pending');
    assert.equal(r.state.calls.some(c => c.method === 'DELETE'), false);
    assert.equal(r.state.patches.some(p => p.status === 'ready'), false);
  } finally { r.restore(); }
});


test('all database consistency conflicts retain distinct HTTP 409 errors', async () => {
  for (const conflict of ['idempotency_conflict', 'assignment_conflict', 'contact_phone_conflict', 'upload_already_assigned']) {
    const r = runtime({ rpcFailure: { status: 400, body: { code: 'P0001', message: conflict } } });
    try {
      const res = response(); await leads(request(), res);
      assert.equal(res.code, 409); assert.equal(res.body.error, conflict);
      assert.equal(res.body.lead_id, undefined);
      assert.equal(r.state.rpcBodies.length, 1);
    } finally { r.restore(); }
  }
});

test('unknown fields, duplicate uploads and mismatched eligible consultant IDs are rejected', async () => {
  const r = runtime();
  try {
    for (const mutate of [
      p => { p.debug = true; },
      p => { p.contact.secret = 'not accepted'; },
      p => { p.attachments = [{ upload_id: UPLOAD }, { upload_id: UPLOAD.toUpperCase() }]; },
      p => { p.routing.requested_consultant_id = 'c6e732c0-30d8-4d70-85b1-573a853f71e8'; },
      p => { p.qualification.architect_involved = 'yes'; },
      p => { p.handoff.status = 'send_message'; }
    ]) {
      const p = payload(); mutate(p);
      const res = response(); await leads(request(p), res);
      assert.equal(res.code, 422);
    }
    assert.equal(r.state.calls.length, 0);
  } finally { r.restore(); }
});

test('attachment ordering is canonical while substantive changes change the idempotency hash', async () => {
  const r = runtime();
  try {
    const p = payload();
    p.attachments = [{ upload_id: UPLOAD }, { upload_id: LEAD }];
    const reversed = structuredClone(p); reversed.attachments.reverse();
    const changed = structuredClone(p); changed.qualification.summary += ' Outro resumo.';
    for (const value of [p, reversed, changed]) {
      const res = response(); await leads(request(value), res); assert.equal(res.code, 201);
    }
    assert.equal(r.state.rpcBodies[0].p_request_hash, r.state.rpcBodies[1].p_request_hash);
    assert.notEqual(r.state.rpcBodies[0].p_request_hash, r.state.rpcBodies[2].p_request_hash);
  } finally { r.restore(); }
});

test('wrong methods and compressed bodies do not mutate the database', async () => {
  const r = runtime();
  try {
    for (const handler of [leads, upload, photo]) {
      const req = request(); req.method = 'DELETE';
      const res = response(); await handler(req, res); assert.equal(res.code, 405);
    }
    const compressed = response();
    await leads(request(payload(), { 'content-encoding': 'gzip' }), compressed);
    assert.equal(compressed.code, 415); assert.equal(r.state.calls.length, 0);
  } finally { r.restore(); }
});

test('Muse key cannot read a photo and an unprivileged director session is rejected', async () => {
  const r = runtime({ user: MASTER, role: 'consultant' });
  try {
    const muse = response(); await photo(humanRequest({ upload_id: UPLOAD }, MUSE_TOKEN), muse);
    assert.equal(muse.code, 401);
    const director = response(); await photo(humanRequest({ upload_id: UPLOAD }), director);
    assert.equal(director.code, 404); assert.equal(r.state.storageReads, 0);
  } finally { r.restore(); }
});

test('Muse read routes cannot expose legacy WhatsApp lead metadata', async () => {
  const r = runtime({ leadSource: 'zapi' });
  try {
    const res = response(); await leads(humanRequest({ lead_id: LEAD }), res);
    assert.equal(res.code, 404);
    assert.equal(r.state.calls.some(c => c.path === '/rest/v1/crm_muse_lead_details'), false);
  } finally { r.restore(); }
});

test('photo corruption is rejected without returning image bytes', async () => {
  const corrupt = Buffer.from(PNG); corrupt[25] ^= 1;
  const r = runtime({ storageReadBytes: corrupt });
  try {
    const res = response(); await photo(humanRequest({ upload_id: UPLOAD }), res);
    assert.equal(res.code, 503); assert.equal(res.body.error, 'photo_integrity_error');
    assert.equal(Buffer.isBuffer(res.body), false);
  } finally { r.restore(); }
});

test('private photo rejects unexpected storage paths before contacting Storage', async () => {
  const r = runtime({ media: { object_path: '../another-bucket/private.png' } });
  try {
    const res = response(); await photo(humanRequest({ upload_id: UPLOAD }), res);
    assert.equal(res.code, 404); assert.equal(r.state.storageReads, 0);
  } finally { r.restore(); }
});

test('ambiguous readiness timeout preserves the trace and never deletes potentially committed storage', async () => {
  const r = runtime({ patchTimeout: true });
  try {
    const res = response(); await upload(binaryRequest(), res);
    assert.equal(res.code, 503); assert.equal(res.body.error, 'upload_not_confirmed');
    assert.equal(res.body.retry, 'upload_again');
    assert.equal(res.body.upload_id, r.state.uploadRows[0].id);
    assert.equal(r.state.storageWrites, 1);
    assert.equal(r.state.calls.some(c => c.method === 'DELETE'), false);
    assert.equal(r.state.rpcBodies.length, 0);
  } finally { r.restore(); }
});


test('empty readiness update never reports a confirmed usable upload', async () => {
  const r = runtime({ patchEmpty: true });
  try {
    const res = response(); await upload(binaryRequest(), res);
    assert.equal(res.code, 503); assert.equal(res.body.error, 'upload_not_confirmed');
    assert.equal(res.body.retry, 'upload_again');
    assert.equal(res.body.upload_id, r.state.uploadRows[0].id);
    assert.equal(r.state.storageWrites, 1);
    assert.equal(r.state.calls.some(c => c.method === 'DELETE'), false);
  } finally { r.restore(); }
});

test('Master distinguishes Muse schema readiness from generic database failures', async () => {
  const missingFunction = {code:'PGRST202',message:'Supabase schema cache fixture',details:'fixture internal details'};
  const r = runtime({user:MASTER,managementRpcError:missingFunction,rpcFailure:{status:404,body:missingFunction}});
  try {
    for (const handler of [routing,assignment]) {
      const res = response();
      await handler(humanRequest({lead_id:LEAD}),res);
      assert.equal(res.code,503);
      assert.deepEqual(res.body,{error:'muse_management_schema_unavailable'});
    }
    const intake = response();
    await leads(request(),intake);
    assert.equal(intake.code,503);
    assert.deepEqual(intake.body,{error:'temporarily_unavailable'});
  } finally { r.restore(); }
  const generic = runtime({user:MASTER,managementRpcError:{code:'fixture_OTHER',message:'Fixture service failure'}});
  try {
    const res = response();
    await routing(humanRequest({}),res);
    assert.equal(res.code,503);
    assert.deepEqual(res.body,{error:'temporarily_unavailable'});
  } finally { generic.restore(); }
});
