'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const inbound = require('../api/whatsapp-inbound.js');
const bridge = require('../lib/muse-bridge.cjs');
const integration = require('../lib/muse-integration.cjs');

const phoneId = '123450000012345';
const testPhone = '5500000000000';
const secret = 'assinatura-ficticia-do-whatsapp';
const verifyToken = 'verificacao-ficticia';

function configure(t, fetchFixture = async () => { throw Error('A simulação não usa a rede'); }) {
  const fixture = {
    WHATSAPP_WEBHOOK_ENABLED: 'true',
    WHATSAPP_APP_SECRET: secret,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: verifyToken,
    WHATSAPP_PHONE_NUMBER_ID: phoneId,
    WHATSAPP_ACCESS_TOKEN: 'acesso-ficticio',
    BRIDGE_WHATSAPP_CLOUD_ENABLED: 'true',
    BRIDGE_WHATSAPP_CLOUD_TEST_PHONES: testPhone,
    BRIDGE_WHATSAPP_CLOUD_LIVE: 'false',
    BRIDGE_REPLY_DELAY_MS: '0',
  };
  const saved = Object.fromEntries(Object.keys(fixture).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  t.mock.method(console, 'info', () => {});
  return t.mock.method(globalThis, 'fetch', fetchFixture);
}

async function receive({ method = 'POST', query, event, signingKey = secret } = {}) {
  const raw = Buffer.from(JSON.stringify(event ?? {}));
  const signature = createHmac('sha256', signingKey).update(raw).digest('hex');
  const req = { method, query, headers: { 'x-hub-signature-256': 'sha256=' + signature },
    async *[Symbol.asyncIterator]() { yield raw; } };
  const res = { setHeader() {}, status(code) { this.code = code; return this; }, end(body) { this.body = body; return this; } };
  await inbound(req, res);
  return res;
}

function eventFor({ account = phoneId, phone = testPhone, statusOnly = false } = {}) {
  const message = { from: phone, id: 'mensagem-ficticia', type: 'text', text: { body: 'Mensagem fictícia' } };
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: account },
    contacts: [{ wa_id: phone, profile: { name: 'Contato fictício' } }],
    ...(statusOnly ? { statuses: [{ status: 'delivered' }] } : { messages: [message] }),
  } }] }] };
}

test('webhook Cloud só confirma a inscrição com a verificação configurada', async t => {
  const network = configure(t);
  const query = { 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'desafio-ficticio' };
  assert.equal((await receive({ method: 'GET' })).code, 403);
  const result = await receive({ method: 'GET', query });
  assert.equal(result.code, 200);
  assert.equal(result.body, query['hub.challenge']);
  assert.equal(network.mock.callCount(), 0);
});

test('webhook Cloud só encaminha mensagem autorizada de homologação para a ponte', async t => {
  const network = configure(t);
  t.mock.method(integration, 'cfg', () => ({}));
  const processEvent = t.mock.method(bridge, 'processEvent', async () => ({}));

  process.env.WHATSAPP_WEBHOOK_ENABLED = 'false';
  assert.equal((await receive({ event: eventFor() })).code, 503);
  process.env.WHATSAPP_WEBHOOK_ENABLED = 'true';
  assert.equal((await receive({ event: eventFor(), signingKey: 'assinatura-de-outro-app-ficticio' })).code, 401);

  process.env.BRIDGE_WHATSAPP_CLOUD_ENABLED = 'false';
  assert.equal((await receive({ event: eventFor() })).code, 200);
  process.env.BRIDGE_WHATSAPP_CLOUD_ENABLED = 'true';
  for (const event of [eventFor({ account: '123450000012346' }), eventFor({ phone: '5500000000001' }), eventFor({ statusOnly: true })]) {
    assert.equal((await receive({ event })).code, 200);
  }
  assert.equal(processEvent.mock.callCount(), 0);

  assert.equal((await receive({ event: eventFor() })).code, 200);
  assert.equal(processEvent.mock.callCount(), 1);
  const event = processEvent.mock.calls[0].arguments[1];
  assert.equal(event.is_test, true);
  assert.equal(event.channel_account_id, phoneId);
  assert.equal(event.external_contact_id, testPhone);
  assert.equal(event.profile_name, 'Contato fictício');
  assert.equal(network.mock.callCount(), 0);
});

test('falha de envio mantém os códigos Graph e exclui texto do log', async t => {
  const responses = [
    Response.json({ error: { code: 10, error_subcode: 123, type: 'OAuthException', message: 'texto-privado-ficticio' } }, { status: 400 }),
    Response.json({ error: { code: 'codigo-ficticio-privado', type: 'tipo-ficticio-privado' } }, { status: 403 }),
    new Response('corpo-ficticio-privado', { status: 502 }),
  ];
  const network = configure(t, async (url, options) => {
    assert.equal(url, 'https://graph.facebook.com/v21.0/' + phoneId + '/messages');
    assert.equal(JSON.parse(options.body).to, testPhone);
    return responses.shift();
  });
  t.mock.method(integration, 'cfg', () => ({}));
  const processEvent = t.mock.method(bridge, 'processEvent', async () => ({ reply: 'Resposta fictícia' }));
  const logs = t.mock.method(console, 'error', () => {});

  for (let call = 0; call < 3; call++) {
    assert.equal((await receive({ event: eventFor() })).code, 200);
  }
  processEvent.mock.mockImplementation(async () => { throw Error('mensagem-ficticia-privada'); });
  assert.equal((await receive({ event: eventFor() })).code, 200);

  assert.equal(network.mock.callCount(), 3);
  const results = console.info.mock.calls.map(call => call.arguments)
    .filter(([name]) => name === 'whatsapp_cloud_bridge_result');
  assert.deepEqual(results.map(([, result]) => result), Array(4).fill('failed'));
  assert.deepEqual(logs.mock.calls.map(call => call.arguments), [
    ['whatsapp_cloud_bridge_failed', { reason: 'graph_send_failed', status: 400, code: 10, subcode: 123, type: 'OAuthException' }],
    ['whatsapp_cloud_bridge_failed', { reason: 'graph_send_failed', status: 403 }],
    ['whatsapp_cloud_bridge_failed', { reason: 'graph_send_failed', status: 502 }],
    ['whatsapp_cloud_bridge_failed', { reason: 'adapter_error' }],
  ]);
});

test('envio aceito pelo Graph simulado tem resultado distinto do ACK do webhook', async t => {
  const network = configure(t, async () => Response.json({
    messages: [{ id: 'resposta-ficticia' }],
  }));
  t.mock.method(integration, 'cfg', () => ({}));
  t.mock.method(bridge, 'processEvent', async () => ({ reply: 'Resposta fictícia' }));
  const errors = t.mock.method(console, 'error', () => {});

  assert.equal((await receive({ event: eventFor() })).code, 200);
  assert.equal(network.mock.callCount(), 1);
  assert.equal(errors.mock.callCount(), 0);
  assert.deepEqual(console.info.mock.calls.map(call => call.arguments), [
    ['whatsapp_cloud_message_received', 1],
    ['whatsapp_cloud_bridge_result', 'replied'],
  ]);
});
