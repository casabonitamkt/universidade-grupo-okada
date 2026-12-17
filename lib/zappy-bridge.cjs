'use strict';
// Adaptador WhatsApp (Zappy) -> ponte do pré-atendimento.
//
// SEGURANÇA (estado inicial, proposital):
// - Só roda com BRIDGE_WHATSAPP_ENABLED=true.
// - Só responde para números listados em BRIDGE_TEST_PHONES (separados por
//   vírgula, só dígitos com DDI). Fora da lista, ignora em silêncio.
// - Toda conversa por este adaptador entra como is_test=true: o card nasce
//   como teste no CRM. O modo ao vivo (cliente real) exige outra liberação
//   explícita no futuro — não basta esvaziar a lista.
// - Nunca lança exceção para o webhook: qualquer falha é só log de código,
//   sem conteúdo de mensagem, número ou credencial.

const { createHash } = require('node:crypto');
const bridge = require('./muse-bridge.cjs');
const integration = require('./muse-integration.cjs');
const replyDelay = require('./reply-delay.cjs');

function testPhones(env = process.env) {
  return String(env.BRIDGE_TEST_PHONES || '')
    .split(',')
    .map(s => s.replace(/\D/g, ''))
    .filter(s => s.length >= 10);
}

function bridgeEnabled(env = process.env) {
  return env.BRIDGE_WHATSAPP_ENABLED === 'true' && testPhones(env).length > 0;
}

async function sendZappyText(env, to, content) {
  const response = await fetch(
    'https://zappy.api.br/v1/instances/' + encodeURIComponent(env.ZAPPY_INSTANCE_ID) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.ZAPPY_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, type: 'text', content }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) throw Object.assign(new Error('zappy_send_' + response.status), { code: 'zappy_send_failed' });
  return response.json().catch(() => ({}));
}

// message: saída de normalizeEvent do zappy-inbound (direction, phone, kind, body...)
// Retorna um código curto de resultado; nunca lança.
async function maybeBridgeReply(message, env = process.env) {
  try {
    if (!bridgeEnabled(env)) return 'disabled';
    if (message.direction !== 'entrada') return 'not_inbound';
    if (!['text', 'image'].includes(message.kind)) return 'skipped_kind';
    const phone = String(message.phone || '').replace(/\D/g, '');
    if (!testPhones(env).includes(phone)) return 'not_allowlisted';
    if (!env.ZAPPY_API_KEY || !env.ZAPPY_INSTANCE_ID) return 'send_not_configured';

    const instance = String(env.ZAPPY_INSTANCE_ID);
    // Keep the destination in this adapter and use stable synthetic identities in the CRM.
    const accountId = createHash('sha256').update(instance).digest('hex');
    const contactId = createHash('sha256').update(JSON.stringify([instance, phone])).digest('hex');
    const event = {
      channel: 'whatsapp',
      channel_account_id: 'test-zappy-' + accountId,
      external_contact_id: 'test-contact-' + contactId,
      external_conversation_id: 'test-conversation-' + contactId,
      text: typeof message.body === 'string' ? message.body.slice(0, 4000) : '',
      profile_name: typeof message.name === 'string' && message.name.trim() ? message.name.trim().slice(0, 120) : null,
      has_media: message.kind === 'image',
      project_described: false,
      phone: null,
      is_test: true,
    };
    if (!event.text && !event.has_media) return 'empty_message';

    // Keep the history of a test started before the adapter adopted synthetic IDs.
    const result = await bridge.processEvent(integration.cfg(), event, { accountId: instance, phone });
    if (!result.reply) return 'no_reply';
    // Atraso humanizado (lib/reply-delay.cjs): com BRIDGE_REPLY_DELAY_MS
    // > 0, a resposta é enfileirada em crm_bridge_pending_sends e o
    // despachante (api/bridge-dispatch.js) a envia ~1 min depois. Se a
    // gravação da fila falhar, cai para o envio imediato. Com o atraso
    // desligado (0), envio imediato como sempre.
    let queued = false;
    try {
      queued = await replyDelay.enqueueReply(integration, env, {
        channel: 'zappy',
        recipient: phone,
        text: result.reply,
      });
    } catch { queued = false; }
    if (queued) return 'queued';
    await sendZappyText(env, phone, result.reply);
    return result.ready ? 'replied_ready' : 'replied';
  } catch (error) {
    console.error('zappy_bridge_failed', error.code || error.message || 'unknown');
    return 'failed';
  }
}

// sendZappyText é exportado para o despachante do atraso humanizado
// (api/bridge-dispatch.js) reutilizar exatamente o mesmo envio.
module.exports = { maybeBridgeReply, bridgeEnabled, testPhones, sendZappyText };
