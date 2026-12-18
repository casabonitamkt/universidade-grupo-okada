'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { bridgeEnabled, testPhones, maybeBridgeReply } = require('../lib/zappy-bridge.cjs');
const cloud = require('../lib/whatsapp-cloud-bridge.cjs');
const integration = require('../lib/muse-integration.cjs');
const { configuredValue } = require('../api/zappy-bridge-inbound.js');

const PILOT = 'instancia-piloto-ficticia';
const TEST_PHONE = '5500000000001';
const OTHER_PHONE = '5500000000002';
const baseEnv = {
  BRIDGE_WHATSAPP_ENABLED: 'true',
  BRIDGE_TEST_PHONES: TEST_PHONE,
  ZAPPY_INSTANCE_ID: PILOT,
  ZAPPY_API_KEY: 'fixture-only',
};

function message(overrides = {}) {
  return { direction: 'entrada', kind: 'text', body: 'Olá', phone: TEST_PHONE, instanceId: PILOT, ...overrides };
}

test('Zappy normaliza a lista de teste e exige a flag exata com lista preenchida', () => {
  assert.deepEqual(testPhones({ BRIDGE_TEST_PHONES: '+55 (00) 00000-0001, 123, PENDENTE' }), [TEST_PHONE]);
  assert.equal(bridgeEnabled(baseEnv), true);
  assert.equal(bridgeEnabled({ ...baseEnv, BRIDGE_WHATSAPP_ENABLED: 'false' }), false);
  assert.equal(bridgeEnabled({ ...baseEnv, BRIDGE_WHATSAPP_ENABLED: 'TRUE' }), false);
  assert.equal(bridgeEnabled({ ...baseEnv, BRIDGE_TEST_PHONES: '' }), false);
});

test('Zappy filtra eco, tipo, lista e configuração antes de acessar a ponte', async t => {
  const request = t.mock.method(globalThis, 'fetch', () => assert.fail('Acesso de rede inesperado'));
  const config = t.mock.method(integration, 'cfg', () => assert.fail('Acesso ao CRM inesperado'));
  const inactive = { ...baseEnv, BRIDGE_WHATSAPP_ENABLED: 'false', BRIDGE_WHATSAPP_LIVE: 'true' };
  assert.equal(await maybeBridgeReply(message(), inactive), 'disabled');
  assert.equal(await maybeBridgeReply(message({ direction: 'saida' }), baseEnv), 'not_inbound');
  assert.equal(await maybeBridgeReply(message({ kind: 'audio' }), baseEnv), 'skipped_kind');
  assert.equal(await maybeBridgeReply(message({ phone: OTHER_PHONE }), {
    ...baseEnv, BRIDGE_WHATSAPP_CLOUD_LIVE: 'true'
  }), 'not_allowlisted');
  assert.equal(await maybeBridgeReply(message(), { ...baseEnv, ZAPPY_API_KEY: '' }), 'send_not_configured');
  assert.equal(await maybeBridgeReply(message({ body: '' }), baseEnv), 'empty_message');
  assert.equal(request.mock.callCount(), 0);
  assert.equal(config.mock.callCount(), 0);
});

test('modo ao vivo do número oficial usa apenas a configuração da Cloud API', () => {
  const credentials = { WHATSAPP_ACCESS_TOKEN: 'fixture-only', WHATSAPP_PHONE_NUMBER_ID: '10000000' };
  assert.equal(cloud.bridgeEnabled({ ...baseEnv, ...credentials, BRIDGE_WHATSAPP_LIVE: 'true' }), false);
  const enabled = { ...credentials, BRIDGE_WHATSAPP_CLOUD_ENABLED: 'true' };
  assert.equal(cloud.bridgeEnabled(enabled), false);
  assert.equal(cloud.bridgeEnabled({ ...enabled, BRIDGE_WHATSAPP_CLOUD_LIVE: 'TRUE' }), false);
  assert.equal(cloud.bridgeEnabled({ ...enabled, BRIDGE_WHATSAPP_CLOUD_TEST_PHONES: TEST_PHONE }), true);
  assert.equal(cloud.bridgeEnabled({ ...enabled, BRIDGE_WHATSAPP_CLOUD_LIVE: 'true' }), true);
});

test('Cloud API considera apenas a conta oficial configurada', () => {
  const officialId = '10000000';
  const change = (account, phone) => ({
    field: 'messages',
    value: {
      metadata: { phone_number_id: account },
      messages: [{ id: 'mensagem-ficticia', from: phone, type: 'text', text: { body: 'Olá' } }],
    },
  });
  const event = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [change('20000000', OTHER_PHONE), change(officialId, TEST_PHONE)] }],
  };
  assert.deepEqual(cloud.extractItems(event, { WHATSAPP_PHONE_NUMBER_ID: officialId }).map(item => item.phone),
    [TEST_PHONE]);
});

test('foto de teste cria um card e enfileira uma única resposta no fluxo simulado', async t => {
  const previousKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture-only';
  t.after(() => {
    if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousKey;
  });
  let conversation;
  const ingestions = [];
  const queue = [];
  const reply = 'Vou encaminhar seu atendimento à equipe.';
  const model = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), 'https://api.anthropic.com/v1/messages');
    return Response.json({ content: [{ type: 'text', text: JSON.stringify({
      reply, collected: { name: 'Cliente fictício', city: 'Umuarama', product_interest: 'Poltrona' }, ready: true
    }) }] });
  });
  t.mock.method(integration, 'cfg', () => ({}));
  t.mock.method(integration, 'rest', async (_config, route, options = {}) => {
    const table = route.split('?')[0];
    const body = options.body ? JSON.parse(options.body) : null;
    if (table === 'crm_bridge_conversations') {
      if (options.method === 'POST') {
        assert.equal(conversation, undefined);
        conversation = { id: 'conversa-ficticia', ...body };
        return [conversation];
      }
      if (options.method === 'PATCH') Object.assign(conversation, body);
      return conversation ? [conversation] : [];
    }
    if (table === 'crm_bridge_messages') return [];
    if (table === 'rpc/crm_muse_ingest') {
      ingestions.push(body.p_payload);
      return { lead_id: 'card-ficticio' };
    }
    if (table === 'crm_bridge_pending_sends') {
      queue.push(body);
      return [];
    }
    assert.fail('Rota de teste inesperada: ' + table);
  });

  const incoming = message({ kind: 'image', body: '' });
  const env = { ...baseEnv, BRIDGE_REPLY_DELAY_MS: '60000', BRIDGE_REPLY_DELAY_JITTER_MS: '0' };
  const before = Date.now();
  assert.equal(await maybeBridgeReply(incoming, env), 'queued');
  assert.equal(await maybeBridgeReply(incoming, env), 'no_reply');
  assert.equal(model.mock.callCount(), 1);
  assert.equal(ingestions.length, 1);
  const [card] = ingestions;
  assert.equal(card.is_test, true);
  assert.equal(card.contact.phone, null);
  assert.match(card.contact.name, /^\[TESTE MUSE\]/);
  for (const id of [card.channel_account_id, card.external_contact_id, card.external_conversation_id, card.external_event_id]) {
    assert.ok(id.startsWith('test-'));
  }
  assert.equal(conversation.lead_id, 'card-ficticio');
  assert.equal(queue.length, 1);
  const [pending] = queue;
  assert.deepEqual([pending.channel, pending.recipient, pending.text], ['zappy', TEST_PHONE, reply]);
  assert.ok(Date.parse(pending.send_after) >= before + 60000);
});

test('receptor dedicado trata PENDENTE como configuração ausente', () => {
  assert.equal(configuredValue('PENDENTE'), '');
  assert.equal(configuredValue(''), '');
  assert.equal(configuredValue(undefined), '');
  assert.equal(configuredValue(' valor-fictício '), 'valor-fictício');
});
