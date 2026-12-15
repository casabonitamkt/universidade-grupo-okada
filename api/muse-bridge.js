'use strict';
// Endpoint da ponte do pré-atendimento (Proposta B).
//
// POST /api/muse-bridge
// Autenticação: a mesma credencial da Muse (Bearer), via authenticateMuse.
// Corpo (JSON):
// {
//   "channel": "whatsapp" | "instagram",
//   "channel_account_id": "id estável da conta do canal",
//   "external_contact_id": "id estável do contato",
//   "external_conversation_id": "id estável da conversa",
//   "text": "mensagem do cliente",
//   "has_media": false,          // true quando a mensagem traz foto do ambiente
//   "project_described": false,  // true quando o cliente já descreveu o projeto
//   "phone": null,               // opcional, quando o canal fornece
//   "is_test": true              // obrigatório true em homologação
// }
// Resposta:
// { "reply": "...", "ready": false, "lead_id": null }
// Quando a qualificação completa: grava o card via rpc crm_muse_ingest
// (mesmo caminho do /api/muse-leads), marca a conversa como handed_off e
// devolve lead_id e consultant.
//
// Os adaptadores de canal (zappy-inbound, instagram-inbound) chamam este
// endpoint (ou a lib) e entregam "reply" pelo canal de origem.

const m = require('../lib/muse-integration.cjs');
const bridge = require('../lib/muse-bridge.cjs');

const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';

async function loadConversation(config, event) {
  const rows = await m.rest(config, m.query(CONV_TABLE, {
    select: 'id,collected,status,lead_id',
    channel: 'eq.' + event.channel,
    external_conversation_id: 'eq.' + event.external_conversation_id,
    limit: '1',
  }));
  return rows?.[0] || null;
}

async function createConversation(config, event) {
  const rows = await m.rest(config, CONV_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      channel: event.channel,
      channel_account_id: event.channel_account_id,
      external_contact_id: event.external_contact_id,
      external_conversation_id: event.external_conversation_id,
      collected: {},
      status: 'collecting',
      is_test: Boolean(event.is_test),
    }),
  });
  return rows?.[0] || null;
}

async function loadHistory(config, conversationId) {
  const rows = await m.rest(config, m.query(MSG_TABLE, {
    select: 'role,text,created_at',
    conversation_id: 'eq.' + conversationId,
    order: 'created_at.desc',
    limit: String(bridge.MAX_HISTORY),
  }));
  return (rows || []).reverse();
}

async function appendMessage(config, conversationId, role, text) {
  await m.rest(config, MSG_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ conversation_id: conversationId, role, text }),
  });
}

async function saveState(config, conversationId, patch) {
  await m.rest(config, CONV_TABLE + '?id=eq.' + conversationId, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
}

function validateEvent(input) {
  const event = {
    channel: input?.channel,
    channel_account_id: String(input?.channel_account_id || ''),
    external_contact_id: String(input?.external_contact_id || ''),
    external_conversation_id: String(input?.external_conversation_id || ''),
    text: typeof input?.text === 'string' ? input.text.slice(0, 4000) : '',
    has_media: input?.has_media === true,
    project_described: Boolean(input?.project_described),
    phone: typeof input?.phone === 'string' ? input.phone : null,
    is_test: Boolean(input?.is_test),
  };
  if (!['whatsapp', 'instagram'].includes(event.channel)) throw new m.ApiError(400, 'invalid_channel');
  if (!event.channel_account_id || !event.external_contact_id || !event.external_conversation_id) {
    throw new m.ApiError(400, 'invalid_event_ids');
  }
  if (!event.text && !event.has_media) throw new m.ApiError(400, 'empty_message');
  return event;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return m.reply(res, 405, { error: 'method_not_allowed' });
  try {
    m.authenticateMuse(req);
    const config = m.cfg();
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new m.ApiError(415, 'json_required');
    const raw = await m.readRaw(req, m.MAX_JSON_BYTES);
    let input; try { input = JSON.parse(raw.toString('utf8')); } catch { throw new m.ApiError(400, 'invalid_json'); }
    const event = validateEvent(input);

    let conversation = await loadConversation(config, event);
    if (!conversation) conversation = await createConversation(config, event);
    if (!conversation?.id) throw new Error('conversation_unavailable');
    if (conversation.status === 'handed_off') {
      return m.reply(res, 200, { reply: null, ready: true, lead_id: conversation.lead_id, already_handed_off: true });
    }

    const history = await loadHistory(config, conversation.id);
    await appendMessage(config, conversation.id, 'user', event.text || '[foto do ambiente]');

    const anthropic = bridge.bridgeConfig();
    const previous = conversation.collected || {};
    const photoReceived = previous.photo_received === true || event.has_media;
    const state = { collected: { ...previous, photo_received: photoReceived } };
    if (event.project_described) state.collected.project_described = true;
    const result = await bridge.callClaude(anthropic, history, state, event);

    // Only a received event can establish that the conversation has an environment photo.
    const collected = { ...state.collected, ...(result.collected || {}), photo_received: photoReceived };
    if (event.project_described) collected.project_described = true;
    await appendMessage(config, conversation.id, 'assistant', result.reply);

    const ready = bridge.isReady(collected, event);
    if (!ready) {
      await saveState(config, conversation.id, { collected });
      return m.reply(res, 200, { reply: result.reply, ready: false, lead_id: null });
    }

    const built = bridge.buildLeadPayload(event, collected);
    const payload = m.normalizePayload(built, built.external_event_id);
    const ingest = await m.rest(config, 'rpc/crm_muse_ingest', {
      method: 'POST',
      body: JSON.stringify({ p_payload: payload, p_event_id: payload.external_event_id, p_request_hash: m.payloadHash(payload) }),
    });
    await saveState(config, conversation.id, { collected, status: 'handed_off', lead_id: ingest?.lead_id || null });
    return m.reply(res, 200, {
      reply: result.reply,
      ready: true,
      lead_id: ingest?.lead_id || null,
      consultant: ingest?.consultant || null,
      duplicate: Boolean(ingest?.duplicate),
    });
  } catch (error) {
    if (error && error.code === 'anthropic_not_configured') return m.reply(res, 503, { error: 'anthropic_not_configured' });
    return m.fail(res, error);
  }
};
module.exports.config = { api: { bodyParser: false } };
