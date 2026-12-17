'use strict';
// Adaptador WhatsApp API oficial (Cloud API) -> ponte do pré-atendimento.
// Caminho B (decisão do Bruno, 16/12/2026): a ponte atende no MESMO número
// oficial 44 9133-1133, na mesma WABA da LeadBox/VectaX, preservando os
// templates e os disparos oficiais.
//
// SEGURANÇA (nasce desligado, proposital):
// - Só roda com BRIDGE_WHATSAPP_CLOUD_ENABLED=true.
// - Modo teste (padrão): só responde aos números de
//   BRIDGE_WHATSAPP_CLOUD_TEST_PHONES e toda conversa entra is_test=true.
// - Modo ao vivo só com BRIDGE_WHATSAPP_CLOUD_LIVE=true (liberação explícita
//   na janela de ativação, depois do teste completo no número real).
// - Só processa mensagens endereçadas ao nosso phone_number_id
//   (WHATSAPP_PHONE_NUMBER_ID).
// - O envio usa a API oficial da Meta (Graph API) com WHATSAPP_ACCESS_TOKEN
//   (cadastrado na Vercel pela equipe; nunca passa pelo chat).
// - Nunca lança exceção para o webhook: falha vira log de código, sem
//   conteúdo de mensagem, número ou credencial.

const bridge = require('./muse-bridge.cjs');
const integration = require('./muse-integration.cjs');
const replyDelay = require('./reply-delay.cjs');

const GRAPH_VERSION = 'v21.0';

function testPhones(env = process.env) {
  return String(env.BRIDGE_WHATSAPP_CLOUD_TEST_PHONES || '')
    .split(',')
    .map(s => s.replace(/\D/g, ''))
    .filter(s => s.length >= 10);
}

function liveMode(env = process.env) {
  return env.BRIDGE_WHATSAPP_CLOUD_LIVE === 'true';
}

function bridgeEnabled(env = process.env) {
  if (env.BRIDGE_WHATSAPP_CLOUD_ENABLED !== 'true') return false;
  if (!env.WHATSAPP_ACCESS_TOKEN || !/^\d{5,30}$/.test(env.WHATSAPP_PHONE_NUMBER_ID || '')) return false;
  return liveMode(env) || testPhones(env).length > 0;
}

// Extrai os itens acionáveis do payload do webhook da Cloud API:
// mensagens de texto ou imagem endereçadas ao nosso número, com o nome do
// perfil do contato quando a Meta envia. Status (sent/delivered/read) e
// demais campos são ignorados.
function extractItems(event, env = process.env) {
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID || '';
  const entries = event && event.object === 'whatsapp_business_account' && Array.isArray(event.entry) ? event.entry : [];
  const items = [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      if (change?.field !== 'messages') continue;
      const value = change.value || {};
      if (value.metadata?.phone_number_id !== phoneNumberId) continue;
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const message of messages) {
        if (typeof message?.from !== 'string' || typeof message?.id !== 'string') continue;
        const contact = contacts.find(c => c?.wa_id === message.from);
        const isText = message.type === 'text' && typeof message.text?.body === 'string';
        const isImage = message.type === 'image';
        if (!isText && !isImage) continue;
        items.push({
          phone: message.from.replace(/\D/g, ''),
          text: isText ? message.text.body.slice(0, 4000) : '',
          hasMedia: isImage,
          profileName: typeof contact?.profile?.name === 'string' && contact.profile.name.trim()
            ? contact.profile.name.trim().slice(0, 120)
            : null,
        });
      }
    }
  }
  return items;
}

async function sendCloudText(env, to, text) {
  const response = await fetch(
    'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) {
    let detail = '';
    try {
      const data = await response.json();
      const graphError = (data && data.error) || {};
      detail = 'graph_' + response.status
        + (graphError.code ? '_' + graphError.code : '')
        + (graphError.error_subcode ? '_' + graphError.error_subcode : '')
        + (graphError.type ? '_' + graphError.type : '')
        + (graphError.message ? ' ' + String(graphError.message).slice(0, 180) : '');
    } catch { /* corpo ilegível: mantém só o status */ detail = 'graph_' + response.status; }
    throw Object.assign(new Error(detail), { code: 'graph_send_failed' });
  }
  return response.json().catch(() => ({}));
}

// Retorna um código curto de resultado; nunca lança.
async function maybeWhatsAppCloudReply(event, env = process.env) {
  try {
    if (!bridgeEnabled(env)) return 'disabled';
    const items = extractItems(event, env);
    if (!items.length) return 'no_items';
    const live = liveMode(env);
    const allowed = testPhones(env);
    let last = 'no_items';
    for (const item of items) {
      if (!live && !allowed.includes(item.phone)) { last = 'not_allowlisted'; continue; }
      const bridgeEvent = {
        channel: 'whatsapp',
        channel_account_id: String(env.WHATSAPP_PHONE_NUMBER_ID),
        external_contact_id: item.phone,
        external_conversation_id: item.phone,
        text: item.text,
        profile_name: item.profileName,
        has_media: item.hasMedia,
        project_described: false,
        phone: item.phone,
        is_test: !live,
      };
      if (!bridgeEvent.text && !bridgeEvent.has_media) { last = 'empty_message'; continue; }
      const result = await bridge.processEvent(integration.cfg(), bridgeEvent);
      if (!result.reply) { last = 'no_reply'; continue; }
      // Atraso humanizado (lib/reply-delay.cjs): com BRIDGE_REPLY_DELAY_MS
      // > 0, a resposta é enfileirada em crm_bridge_pending_sends e o
      // despachante (api/bridge-dispatch.js) a envia ~1 min depois. Se a
      // gravação da fila falhar, cai para o envio imediato. Com o atraso
      // desligado (0), envio imediato como sempre.
      let queued = false;
      try {
        queued = await replyDelay.enqueueReply(integration, env, {
          channel: 'whatsapp_cloud',
          recipient: item.phone,
          text: result.reply,
        });
      } catch { queued = false; }
      if (queued) {
        last = 'queued';
      } else {
        await sendCloudText(env, item.phone, result.reply);
        last = result.ready ? 'replied_ready' : 'replied';
      }
    }
    return last;
  } catch (error) {
    console.error('whatsapp_cloud_bridge_failed', error.message || error.code || 'unknown');
    return 'failed';
  }
}

// sendCloudText é exportado para o despachante do atraso humanizado
// (api/bridge-dispatch.js) reutilizar exatamente o mesmo envio.
module.exports = { maybeWhatsAppCloudReply, bridgeEnabled, testPhones, liveMode, extractItems, sendCloudText };
