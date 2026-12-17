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
//   "has_audio": false,          // true quando a mensagem é um áudio de voz (sem texto)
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
// A orquestração vive em lib/muse-bridge.cjs (processEvent) e é a mesma
// usada pelos adaptadores de canal (zappy-inbound, instagram-inbound).

const m = require('../lib/muse-integration.cjs');
const bridge = require('../lib/muse-bridge.cjs');

function validateEvent(input) {
  const event = {
    channel: input?.channel,
    channel_account_id: String(input?.channel_account_id || ''),
    external_contact_id: String(input?.external_contact_id || ''),
    external_conversation_id: String(input?.external_conversation_id || ''),
    text: typeof input?.text === 'string' ? input.text.slice(0, 4000) : '',
    profile_name: typeof input?.profile_name === 'string' && input.profile_name.trim() ? input.profile_name.trim().slice(0, 120) : null,
    has_media: Boolean(input?.has_media),
    has_audio: Boolean(input?.has_audio),
    project_described: Boolean(input?.project_described),
    phone: typeof input?.phone === 'string' ? input.phone : null,
    is_test: Boolean(input?.is_test),
  };
  if (!['whatsapp', 'instagram'].includes(event.channel)) throw new m.ApiError(400, 'invalid_channel');
  if (!event.channel_account_id || !event.external_contact_id || !event.external_conversation_id) {
    throw new m.ApiError(400, 'invalid_event_ids');
  }
  if (!event.text && !event.has_media && !event.has_audio) throw new m.ApiError(400, 'empty_message');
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
    const result = await bridge.processEvent(config, event);
    return m.reply(res, 200, result);
  } catch (error) {
    if (error && error.code === 'anthropic_not_configured') return m.reply(res, 503, { error: 'anthropic_not_configured' });
    return m.fail(res, error);
  }
};
module.exports.config = { api: { bodyParser: false } };
