'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { Readable } = require('node:stream');
const { bridgeEnabled, testPhones, maybeBridgeReply } = require('../lib/zappy-bridge.cjs');
const receiveBridgeEcho = require('../api/zappy-bridge-inbound.js');

const PILOT = 'instancia-piloto-ficticia';
const OFFICIAL = 'instancia-oficial-ficticia';
const TEST_PHONE = '5500000000001';
const OTHER_PHONE = '5500000000002';
const testEnv = {
  BRIDGE_WHATSAPP_ENABLED: 'true',
  BRIDGE_TEST_PHONES: TEST_PHONE,
  ZAPPY_INSTANCE_ID: PILOT,
  ZAPPY_API_KEY: 'chave-ficticia',
};
const message = { direction: 'entrada', kind: 'text', body: 'Mensagem fictícia', phone: TEST_PHONE };

test('testPhones normaliza e filtra a lista de teste', () => {
  assert.deepEqual(testPhones({ BRIDGE_TEST_PHONES: '+55 00 00000-0001, 123' }), [TEST_PHONE]);
  assert.deepEqual(testPhones({}), []);
  assert.deepEqual(testPhones({ BRIDGE_TEST_PHONES: 'PENDENTE' }), []);
});

test('bridgeEnabled exige a flag e uma lista de teste preenchida', () => {
  assert.equal(bridgeEnabled(testEnv), true);
  assert.equal(bridgeEnabled({ ...testEnv, BRIDGE_WHATSAPP_ENABLED: 'false' }), false);
  assert.equal(bridgeEnabled({ ...testEnv, BRIDGE_TEST_PHONES: '' }), false);
  assert.equal(bridgeEnabled({ BRIDGE_WHATSAPP_LIVE: 'true', BRIDGE_ZAPPY_INSTANCE_ID: OFFICIAL }), false);
});

test('a ponte encerra mensagens fora das condições de teste antes de consultar serviços', async t => {
  const http = t.mock.method(globalThis, 'fetch', async () => assert.fail('O teste não deve consultar serviços'));
  const examples = [
    [message, { ...testEnv, BRIDGE_WHATSAPP_ENABLED: 'false' }, 'disabled'],
    [{ ...message, direction: 'saida' }, testEnv, 'not_inbound'],
    [{ ...message, kind: 'audio' }, testEnv, 'skipped_kind'],
    [{ ...message, phone: OTHER_PHONE }, { ...testEnv, BRIDGE_WHATSAPP_LIVE: 'true' }, 'not_allowlisted'],
    [message, { ...testEnv, ZAPPY_API_KEY: '' }, 'send_not_configured'],
    [{ ...message, body: '' }, testEnv, 'empty_message'],
  ];
  for (const [input, env, expected] of examples) {
    assert.equal(await maybeBridgeReply(input, env), expected);
  }
  assert.equal(http.mock.callCount(), 0);
});

test('o receptor dedicado reconhece o eco do aplicativo e encerra sem consultar serviços', async t => {
  const env = {
    ...testEnv,
    BRIDGE_ZAPPY_INSTANCE_ID: OFFICIAL,
    BRIDGE_ZAPPY_WEBHOOK_SECRET: 'segredo-ficticio-do-receptor',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const http = t.mock.method(globalThis, 'fetch', async () => assert.fail('Um eco não deve consultar serviços'));
  const raw = Buffer.from(JSON.stringify({
    event: 'message.sent',
    payload: {
      instance_id: OFFICIAL,
      message: {
        id: 'evento-ficticio', is_from_me: true, type: 'text', text: 'Eco fictício',
        to: TEST_PHONE + '@s.whatsapp.net', timestamp: '2026-12-21T14:00:00Z',
      },
    },
  }));
  const signature = createHmac('sha256', env.BRIDGE_ZAPPY_WEBHOOK_SECRET).update(raw).digest('hex');
  const request = Readable.from([raw]);
  request.method = 'POST';
  request.headers = { 'x-webhook-signature': 'sha256=' + signature };
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; return this; },
    end() { return this; },
  };

  await receiveBridgeEcho(request, response);
  assert.equal(response.code, 200);
  assert.deepEqual(response.payload, { received: true, bridge: 'not_inbound' });
  assert.equal(http.mock.callCount(), 0);
});

test('o receptor dedicado trata PENDENTE como não configurado', () => {
  const { configuredValue } = receiveBridgeEcho;
  assert.equal(configuredValue('PENDENTE'), '');
  assert.equal(configuredValue(''), '');
  assert.equal(configuredValue(undefined), '');
  assert.equal(configuredValue(' valor-ficticio '), 'valor-ficticio');
});
