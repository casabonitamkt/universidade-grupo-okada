'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const handler = require('../api/muse-renotify.js');

const TOKEN = 'unit-muse-token';
const GRASIELE_ID = 'af95dee3-e9fe-44d3-b599-ce6a771992fe';
const LEAD_REAL = '9c1fb5f2-4c77-4277-9a70-1b8e8d7ee6a4';
const LEAD_TEST = '1c1fb5f2-4c77-4277-9a70-1b8e8d7ee6a4';
const LEAD_MISSING = '2c1fb5f2-4c77-4277-9a70-1b8e8d7ee6a4';
const EVENT_REAL = 'bridge-whatsapp-5511915958986';
const PRODUCT = 'Cadeira Greta linho Marrom Claro ref. 3.650.2495 — 10 unidades';
const EXPECTED_PARAMS = [
  'Grasiele', 'Janaina', 'não informada', PRODUCT, '+55 11 91595-8986', '5511915958986',
];

const vars = {
  SUPABASE_URL: 'https://mjtphztvjnfjlhtxtwjz.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-unit',
  MUSE_API_TOKEN_SHA256: createHash('sha256').update(TOKEN).digest('hex'),
  BRIDGE_CONSULTANT_NOTIFY_ENABLED: 'true',
  WHATSAPP_PHONE_NUMBER_ID: '5511999999999',
  WHATSAPP_ACCESS_TOKEN: 'unit-wa-token',
};

const response = (status, data) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => (data === undefined ? '' : JSON.stringify(data)),
});
const res = () => ({
  code: 200,
  headers: {},
  setHeader(name, value) { this.headers[name] = value; return this; },
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});

function setup(overrides = {}) {
  const oldEnv = {};
  for (const [key, value] of Object.entries({ ...vars, ...overrides })) {
    oldEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const previousFetch = globalThis.fetch;
  const state = { graphPosts: 0, graphBodies: [], graphMode: 'ok' };
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.startsWith('https://graph.facebook.com/')) {
      state.graphPosts++;
      state.graphBodies.push(JSON.parse(options.body));
      if (state.graphMode === 'refused') {
        return response(400, {
          error: {
            message: '(#131050) Message content would violate WhatsApp policy',
            type: 'OAuthException',
            code: 131050,
            error_subcode: 0,
            fbtrace_id: 'unit-trace',
          },
        });
      }
      return response(200, { messaging_product: 'whatsapp', messages: [{ id: 'wamid.UNIT123' }] });
    }
    if (path.includes('/rest/v1/crm_muse_events?')) {
      return response(200, path.includes('event_id=eq.' + EVENT_REAL)
        ? [{ event_id: EVENT_REAL, lead_id: LEAD_REAL }]
        : []);
    }
    if (path.includes('/rest/v1/crm_pilot_leads?')) {
      if (path.includes('id=eq.' + LEAD_REAL)) {
        return response(200, [{
          id: LEAD_REAL, source: 'muse', phone: '5511915958986', display_name: 'Janaina',
          owner_consultant_id: GRASIELE_ID, is_test: false, archived_at: null,
        }]);
      }
      if (path.includes('id=eq.' + LEAD_TEST)) {
        return response(200, [{
          id: LEAD_TEST, source: 'muse', phone: null, display_name: '[TESTE MUSE] Exemplo',
          owner_consultant_id: GRASIELE_ID, is_test: true, archived_at: null,
        }]);
      }
      return response(200, []);
    }
    if (path.includes('/rest/v1/crm_muse_lead_details?')) {
      return response(200, [{ city: null, product_interest: PRODUCT }]);
    }
    if (path.includes('/rest/v1/crm_muse_consultants?')) {
      if (path.includes('consultant_id=eq.')) return response(200, [{ slug: 'grasiele' }]);
      if (path.includes('slug=eq.grasiele')) {
        return response(200, [{
          slug: 'grasiele', consultant_id: GRASIELE_ID, notify_phone: '5544997730208',
        }]);
      }
      return response(200, []);
    }
    if (path.includes('/rest/v1/profiles?')) {
      return response(200, [{ full_name: 'Grasiele Cristina' }]);
    }
    throw Error('unexpected fetch ' + path);
  };
  const makeReq = (body, headers = {}) => ({
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + TOKEN,
      'content-type': 'application/json',
      ...headers,
    },
    body: Buffer.from(JSON.stringify(body)),
  });
  return {
    makeReq,
    state,
    restore() {
      globalThis.fetch = previousFetch;
      for (const [key, value] of Object.entries(oldEnv)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    },
  };
}

test('autenticação inválida é recusada antes de qualquer leitura ou envio', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_REAL }, { authorization: 'Bearer token-errado' }), x);
    assert.equal(x.code, 401);
    assert.equal(x.body.error, 'authentication_required');
    assert.equal(s.state.graphPosts, 0);
  } finally { s.restore(); }
});

test('método diferente de POST é recusado', async () => {
  const s = setup();
  try {
    const x = res();
    await handler({ method: 'GET', headers: {} }, x);
    assert.equal(x.code, 405);
    assert.equal(x.body.error, 'method_not_allowed');
  } finally { s.restore(); }
});

test('dois seletores ao mesmo tempo são recusados', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_REAL, external_event_id: EVENT_REAL }), x);
    assert.equal(x.code, 400);
    assert.equal(x.body.error, 'ambiguous_selector');
    assert.equal(s.state.graphPosts, 0);
  } finally { s.restore(); }
});

test('lead inexistente retorna erro limpo e não envia nada', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_MISSING }), x);
    assert.equal(x.code, 404);
    assert.equal(x.body.error, 'lead_not_found');
    assert.equal(s.state.graphPosts, 0);
  } finally { s.restore(); }
});

test('lead de teste nunca é re-avisado', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_TEST }), x);
    assert.equal(x.code, 422);
    assert.equal(x.body.error, 'test_lead_refused');
    assert.equal(s.state.graphPosts, 0);
  } finally { s.restore(); }
});

test('lead real por lead_id: um único envio, parâmetros do fluxo e message id', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_REAL }), x);
    assert.equal(x.code, 200);
    assert.equal(x.body.notified, true);
    assert.equal(x.body.lead_id, LEAD_REAL);
    assert.equal(x.body.consultant, 'grasiele');
    assert.equal(x.body.message_id, 'wamid.UNIT123');
    assert.deepEqual(x.body.params, EXPECTED_PARAMS);
    assert.equal(s.state.graphPosts, 1);
    const sent = s.state.graphBodies[0];
    assert.equal(sent.to, '5544997730208');
    assert.equal(sent.template.name, 'novo_lead_consultora');
    assert.equal(sent.template.language.code, 'pt_BR');
    assert.deepEqual(
      sent.template.components[0].parameters.map((p) => p.text),
      EXPECTED_PARAMS,
    );
  } finally { s.restore(); }
});

test('lead real por external_event_id resolve pelo crm_muse_events', async () => {
  const s = setup();
  try {
    const x = res();
    await handler(s.makeReq({ external_event_id: EVENT_REAL }), x);
    assert.equal(x.code, 200);
    assert.equal(x.body.notified, true);
    assert.equal(x.body.lead_id, LEAD_REAL);
    assert.equal(s.state.graphPosts, 1);
  } finally { s.restore(); }
});

test('recusa da Meta (131050) volta como 502 com o erro exato, sem nova tentativa', async () => {
  const s = setup();
  s.state.graphMode = 'refused';
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_REAL }), x);
    assert.equal(x.code, 502);
    assert.equal(x.body.error, 'consultant_notify_failed');
    assert.match(x.body.detail, /131050/);
    assert.equal(s.state.graphPosts, 1);
  } finally { s.restore(); }
});

test('sem a flag do aviso, nada sai e o endpoint avisa o porquê', async () => {
  const s = setup({ BRIDGE_CONSULTANT_NOTIFY_ENABLED: 'false' });
  try {
    const x = res();
    await handler(s.makeReq({ lead_id: LEAD_REAL }), x);
    assert.equal(x.code, 503);
    assert.equal(x.body.error, 'consultant_notify_disabled');
    assert.equal(s.state.graphPosts, 0);
  } finally { s.restore(); }
});
