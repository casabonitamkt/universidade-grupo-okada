'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const bridge = require('../lib/muse-bridge.cjs');
const integration = require('../lib/muse-integration.cjs');

const voice = {
  channel: 'whatsapp',
  channel_account_id: 'conta-ficticia',
  external_contact_id: 'contato-ficticio',
  external_conversation_id: 'conversa-ficticia',
  text: '',
  has_audio: true,
  is_test: true,
};
const profile = { name: 'Contato fictício', city: 'Cidade fictícia', product_interest: 'Mesa' };

function fixture(t, collected, modelFields = {}) {
  const originalKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'chave-ficticia';
  t.after(() => {
    if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalKey;
  });

  const commands = { messages: [], state: [], cards: [], model: [] };
  t.mock.method(integration, 'rest', async (_config, path, options) => {
    const table = path.split('?')[0];
    if (table === 'crm_bridge_conversations' && !options) {
      return [{ id: 'conversa-ficticia', status: 'collecting', collected }];
    }
    if (table === 'crm_bridge_messages' && !options) return [];
    const payload = JSON.parse(options.body);
    if (table === 'crm_bridge_messages' && options.method === 'POST') {
      commands.messages.push([payload.role, payload.text]);
      return null;
    }
    if (table === 'crm_bridge_conversations' && options.method === 'PATCH') {
      commands.state.push(payload);
      return null;
    }
    if (table === 'rpc/crm_muse_ingest' && options.method === 'POST') {
      commands.cards.push(payload.p_payload);
      return { lead_id: 'card-ficticio' };
    }
    assert.fail('Operação inesperada no Supabase simulado: ' + path);
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    commands.model.push(JSON.parse(options.body));
    return Response.json({ content: [{ type: 'text', text: JSON.stringify({
      reply: 'Pode me contar por escrito?',
      collected: modelFields,
    }) }] });
  });
  return commands;
}

test('o áudio sozinho não abre o encaminhamento após dois pedidos de foto ou projeto', async t => {
  const calls = fixture(t, { ...profile, media_asks: 2 });
  const result = await bridge.processEvent({}, voice);

  assert.equal(result.ready, false);
  assert.deepEqual(calls.cards, []);
  assert.equal(calls.state[0].collected.direct_handoff, undefined);
  assert.equal(calls.state[0].collected.media_asks, 2);
  assert.equal(calls.state[0].collected.media_received, undefined);
  assert.deepEqual(calls.messages, [
    ['user', '[áudio do cliente]'],
    ['assistant', 'Pode me contar por escrito?'],
  ]);
  assert.equal(calls.model.length, 1);
  assert.match(JSON.stringify(calls.model[0]), /audio_recebido=sim/);
});

test('o áudio sozinho preserva campos confirmados sem gravar dados inferidos pelo modelo', async t => {
  const calls = fixture(t, { name: profile.name, city: profile.city }, {
    city: 'Outra cidade fictícia',
    product_interest: 'Produto inferido',
    project_described: true,
    direct_handoff: true,
  });
  const result = await bridge.processEvent({}, { ...voice, channel: 'instagram' });

  assert.equal(result.ready, false);
  assert.deepEqual(calls.cards, []);
  const saved = calls.state[0].collected;
  assert.equal(saved.city, profile.city);
  assert.equal(saved.product_interest, undefined);
  assert.equal(saved.project_described, undefined);
  assert.equal(saved.direct_handoff, undefined);
});

test('o pedido explícito em texto junto do áudio continua encaminhando mesmo sem foto', async t => {
  const calls = fixture(t, profile);
  const result = await bridge.processEvent({}, {
    ...voice, text: 'Quero falar com a consultora.',
  });

  assert.equal(result.ready, true);
  assert.equal(result.lead_id, 'card-ficticio');
  assert.equal(calls.cards.length, 1);
  assert.equal(calls.cards[0].contact.phone, null);
  assert.equal(calls.state[0].collected.direct_handoff, true);
});

test('o áudio não apaga a qualificação que já tinha sido confirmada em texto', async t => {
  const calls = fixture(t, { ...profile, project_described: true });
  const result = await bridge.processEvent({}, voice);

  assert.equal(result.ready, true);
  assert.equal(result.lead_id, 'card-ficticio');
  assert.equal(calls.cards.length, 1);
  assert.equal(calls.state[0].collected.project_described, true);
});
