'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const bridge = require('../lib/muse-bridge.cjs');
const integration = require('../lib/muse-integration.cjs');
const { maybeWhatsAppCloudReply } = require('../lib/whatsapp-cloud-bridge.cjs');
const consultantNotify = require('../lib/consultant-notify.cjs');

const officialAccount = '100000000000001';
const pilotAccount = 'instancia-piloto-ficticia';
const fixturePhone = '5500000000000';
const event = {
  channel: 'whatsapp',
  channel_account_id: officialAccount,
  external_contact_id: fixturePhone,
  external_conversation_id: fixturePhone,
  is_test: true,
  text: 'Estou escolhendo uma mesa para um projeto fictício.',
  project_described: true,
};
const leadFields = {
  name: 'Contato Fictício',
  city: 'Cidade de Teste',
  product_interest: 'Mesa',
};

test('o WhatsApp oficial qualifica na própria conta mesmo com recibo legado do piloto', async t => {
  const cloud = { ...event, id: 'conversa-oficial', status: 'collecting', collected: { project_described: true } };
  const pilot = {
    ...event, channel_account_id: pilotAccount, id: 'conversa-piloto',
    status: 'handed_off', lead_id: 'card-piloto',
  };
  const live = { ...event, is_test: false, id: 'conversa-ao-vivo', status: 'handed_off', lead_id: 'card-ao-vivo' };
  const conversations = [cloud, pilot, live];
  const legacy = {
    ...bridge.buildLeadPayload(pilot, leadFields),
    external_event_id: 'test-bridge-whatsapp-' + fixturePhone,
  };
  const receipts = new Map([[legacy.external_event_id, {
    hash: integration.payloadHash(integration.normalizePayload(legacy, legacy.external_event_id)),
    lead: pilot.lead_id,
  }]]);
  const reads = [];
  const writes = [];
  const scheduled = [];
  const savedKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'chave-simulada';
  t.after(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  });
  const provider = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    return Response.json({ content: [{ type: 'text', text: JSON.stringify({
      reply: 'Vou encaminhar a conversa fictícia.', collected: leadFields,
    }) }] });
  });
  t.mock.method(integration, 'cfg', () => ({}));
  const notify = t.mock.method(consultantNotify, 'maybeNotifyConsultant', async () => {});
  t.mock.method(integration, 'rest', async (_config, path, options) => {
    const [table, query] = path.split('?');
    const filters = new URLSearchParams(query);
    const matching = row => ['channel', 'channel_account_id', 'external_conversation_id', 'is_test']
      .every(field => !filters.has(field) || filters.get(field) === 'eq.' + row[field]);
    if (table === 'crm_bridge_conversations' && !options) {
      reads.push(filters);
      return conversations.filter(matching).slice(0, 1);
    }
    if (table === 'crm_bridge_messages' && !options) {
      assert.equal(filters.get('conversation_id'), 'eq.conversa-oficial');
      return [];
    }
    if (table === 'crm_bridge_messages' && options?.method === 'POST') {
      assert.equal(JSON.parse(options.body).conversation_id, cloud.id);
      return null;
    }
    if (table === 'rpc/crm_muse_ingest') {
      const { p_payload, p_event_id, p_request_hash } = JSON.parse(options.body);
      const previous = receipts.get(p_event_id);
      if (previous && previous.hash !== p_request_hash) {
        throw new integration.ApiError(409, 'idempotency_conflict');
      }
      assert.equal(p_payload.channel_account_id, 'test-' + officialAccount);
      assert.equal(p_payload.contact.phone, null);
      if (!previous) receipts.set(p_event_id, { hash: p_request_hash, lead: 'card-oficial' });
      return { lead_id: receipts.get(p_event_id).lead, consultant: 'consultora-ficticia', duplicate: Boolean(previous) };
    }
    if (table === 'crm_bridge_conversations' && options?.method === 'PATCH') {
      assert.equal(filters.get('id'), 'eq.conversa-oficial');
      const change = JSON.parse(options.body);
      Object.assign(cloud, change);
      writes.push(change);
      return null;
    }
    if (table === 'crm_bridge_pending_sends' && options?.method === 'POST') {
      scheduled.push(JSON.parse(options.body));
      return null;
    }
    assert.fail('Operação inesperada no Supabase simulado: ' + path);
  });

  const env = {
    BRIDGE_WHATSAPP_CLOUD_ENABLED: 'true', BRIDGE_WHATSAPP_CLOUD_LIVE: 'false',
    BRIDGE_WHATSAPP_CLOUD_TEST_PHONES: fixturePhone, BRIDGE_REPLY_DELAY_MS: '60000',
    WHATSAPP_PHONE_NUMBER_ID: officialAccount, WHATSAPP_ACCESS_TOKEN: 'token-ficticio',
  };
  const delivery = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: officialAccount },
      messages: [{ id: 'evento-ficticio', from: fixturePhone, type: 'text', text: { body: event.text } }],
    } }] }],
  };

  assert.equal(await maybeWhatsAppCloudReply(delivery, env), 'queued');
  assert.equal(cloud.lead_id, 'card-oficial');
  assert.equal(await maybeWhatsAppCloudReply(delivery, env), 'no_reply');
  const repeat = await bridge.processEvent({}, event);
  const priorPilot = await bridge.processEvent({}, pilot);
  const realMode = await bridge.processEvent({}, live);

  assert.equal(repeat.lead_id, 'card-oficial');
  assert.equal(repeat.already_handed_off, true);
  assert.equal(priorPilot.lead_id, 'card-piloto');
  assert.equal(realMode.lead_id, 'card-ao-vivo');
  assert.equal(receipts.size, 2);
  assert.equal(receipts.get(legacy.external_event_id).lead, 'card-piloto');
  assert.equal(writes.length, 1);
  assert.deepEqual(scheduled.map(row => [row.channel, row.recipient]), [['whatsapp_cloud', fixturePhone]]);
  assert.equal(notify.mock.callCount(), 1);
  assert.equal(notify.mock.calls[0].arguments[1].consultant, 'consultora-ficticia');
  assert.equal(provider.mock.callCount(), 1);
  assert.deepEqual(reads.map(row => [row.get('channel_account_id'), row.get('is_test')]), [
    ['eq.' + officialAccount, 'eq.true'],
    ['eq.' + officialAccount, 'eq.true'],
    ['eq.' + officialAccount, 'eq.true'],
    ['eq.' + pilotAccount, 'eq.true'],
    ['eq.' + officialAccount, 'eq.false'],
  ]);
});

test('a reserva da conversa usa a mesma chave composta quando outra entrega chega primeiro', async t => {
  let reads = 0;
  const provider = t.mock.method(globalThis, 'fetch', () => assert.fail('O ensaio não usa a rede'));
  t.mock.method(integration, 'rest', async (_config, path, options) => {
    const [table, query] = path.split('?');
    const filters = new URLSearchParams(query);
    assert.equal(table, 'crm_bridge_conversations');
    if (options?.method === 'POST') {
      assert.equal(filters.get('on_conflict'), 'channel,channel_account_id,external_conversation_id,is_test');
      assert.match(options.headers.Prefer, /resolution=ignore-duplicates/);
      return [];
    }
    assert.equal(filters.get('channel_account_id'), 'eq.' + officialAccount);
    assert.equal(filters.get('is_test'), 'eq.true');
    return reads++ ? [{ id: 'conversa-oficial', lead_id: 'card-oficial', status: 'handed_off' }] : [];
  });

  assert.deepEqual(await bridge.processEvent({}, event), {
    reply: null, ready: true, lead_id: 'card-oficial', already_handed_off: true,
  });
  assert.equal(reads, 2);
  assert.equal(provider.mock.callCount(), 0);
});

test('o recibo é estável no mesmo escopo e distingue conta e modo', () => {
  const id = input => bridge.buildLeadPayload(input, leadFields).external_event_id;
  assert.equal(id(event), id({ ...event, text: 'Novo texto fictício.' }));
  const long = { ...event, external_conversation_id: 'z'.repeat(200) };
  const ids = [id(long), id({ ...long, channel_account_id: pilotAccount }), id({ ...long, is_test: false })];
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every(value => value.length <= 160));
  assert.match(ids[0], /^test-/);
});
