'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const {
  bridgeEnabled, testPhones, maybeBridgeReply,
} = require('../lib/zappy-bridge.cjs');
const bridgeInbound = require('../api/zappy-bridge-inbound.js');
const { configuredValue } = bridgeInbound;

const PILOT = 'instancia-piloto-thiago';
const OFFICIAL = 'instancia-oficial-ponte';
const TEST_PHONE = '5500000000000';
const CLIENT_PHONE = '5500000000001';

const baseEnv = {
  BRIDGE_WHATSAPP_ENABLED: 'true',
  BRIDGE_TEST_PHONES: TEST_PHONE,
  ZAPPY_INSTANCE_ID: PILOT,
};
const msg = (over = {}) => ({
  direction: 'entrada', kind: 'text', body: 'Oi', phone: TEST_PHONE, instanceId: PILOT, ...over,
});

test('testPhones normaliza e filtra a allowlist', () => {
  assert.deepEqual(testPhones({ BRIDGE_TEST_PHONES: '+55 (00) 00000-0000, 123' }), [TEST_PHONE]);
  assert.deepEqual(testPhones({}), []);
  assert.deepEqual(testPhones({ BRIDGE_TEST_PHONES: 'PENDENTE' }), []);
});

test('bridgeEnabled exige flag e allowlist não vazia', () => {
  assert.equal(bridgeEnabled(baseEnv), true);
  assert.equal(bridgeEnabled({ ...baseEnv, BRIDGE_WHATSAPP_ENABLED: 'false' }), false);
  assert.equal(bridgeEnabled({ ...baseEnv, BRIDGE_TEST_PHONES: '' }), false);
});

test('Zappy mantém o piloto restrito aos telefones de teste', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('O teste do piloto não usa a rede');
  });
  assert.equal(await maybeBridgeReply(msg(), { ...baseEnv, BRIDGE_WHATSAPP_ENABLED: 'false' }), 'disabled');
  assert.equal(await maybeBridgeReply(msg({ direction: 'saida' }), baseEnv), 'not_inbound');
  assert.equal(await maybeBridgeReply(msg({ kind: 'audio' }), baseEnv), 'skipped_kind');
  assert.equal(await maybeBridgeReply(msg(), baseEnv), 'send_not_configured');
  const legacy = { ...baseEnv, BRIDGE_ZAPPY_INSTANCE_ID: OFFICIAL, BRIDGE_WHATSAPP_LIVE: 'true' };
  const outsideTest = msg({ phone: CLIENT_PHONE, instanceId: OFFICIAL });
  assert.equal(await maybeBridgeReply(outsideTest, legacy), 'not_allowlisted');
  assert.equal(network.mock.callCount(), 0);
});

test('receptor do oficial: configuredValue trata PENDENTE como não configurado', () => {
  assert.equal(configuredValue('PENDENTE'), '');
  assert.equal(configuredValue(''), '');
  assert.equal(configuredValue(undefined), '');
  assert.equal(configuredValue(' valor-real '), 'valor-real');
});

test('receptor oficial valida a instância e preserva o modo de homologação', async t => {
  const secret = 'segredo-ficticio-da-instancia-oficial';
  const env = {
    ...baseEnv,
    BRIDGE_TEST_PHONES: '5500000000000',
    BRIDGE_WHATSAPP_LIVE: 'false',
    BRIDGE_ZAPPY_INSTANCE_ID: OFFICIAL,
    BRIDGE_ZAPPY_WEBHOOK_SECRET: secret,
    ZAPPY_API_KEY: 'chave-ficticia',
  };
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'info', () => {});
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('A homologação deste receptor não usa a rede');
  });

  const message = {
    event: 'message.received',
    payload: {
      instance_id: OFFICIAL,
      message: { id: 'texto-ficticio', from: '5500000000001', type: 'text', text: 'Teste fictício' },
    },
  };
  async function receive(event, signingKey = secret) {
    const body = Buffer.from(JSON.stringify(event));
    const signature = createHmac('sha256', signingKey).update(body).digest('hex');
    const req = {
      method: 'POST',
      headers: { 'x-webhook-signature': 'sha256=' + signature },
      async *[Symbol.asyncIterator]() { yield body; },
    };
    const res = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(data) { this.data = data; return this; },
      end() { return this; },
    };
    await bridgeInbound(req, res);
    return [res.code, res.data];
  }

  process.env.BRIDGE_ZAPPY_INSTANCE_ID = 'PENDENTE';
  assert.deepEqual(await receive(message), [503, { error: 'bridge_inbound_not_configured' }]);
  process.env.BRIDGE_ZAPPY_INSTANCE_ID = OFFICIAL;

  assert.deepEqual(await receive(message, 'segredo-ficticio-do-piloto'), [401, { error: 'invalid_signature' }]);
  assert.deepEqual(await receive({ ...message, payload: { ...message.payload, instance_id: PILOT } }),
    [403, { error: 'wrong_instance' }]);
  assert.deepEqual(await receive({ event: 'connection.update', payload: { instance_id: OFFICIAL } }), [204, undefined]);
  assert.deepEqual(await receive(message), [200, { received: true, bridge: 'not_allowlisted' }]);
  assert.equal(network.mock.callCount(), 0);
});
