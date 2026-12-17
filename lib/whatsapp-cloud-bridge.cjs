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
const consultantNotify = require('./consultant-notify.cjs');

const GRAPH_VERSION = 'v21.0';
const GRAPH_TYPES = new Set(['OAuthException', 'GraphMethodException', 'APIException']);
const GRAPH_DIAGNOSTIC = Symbol('graphDiagnostic');
const BRIDGE_ERRORS = new Set([
  'anthropic_error', 'anthropic_not_configured', 'anthropic_invalid_output',
  'integration_not_configured', 'idempotency_conflict',
]);

function whatsappCloudFailure(error) {
  return error?.[GRAPH_DIAGNOSTIC] ?? {
    reason: BRIDGE_ERRORS.has(error?.code) ? error.code : 'adapter_error',
  };
}

function formatWhatsAppCloudFailure({ reason, status, code, subcode, type }) {
  return [
    reason,
    status === undefined ? null : 'http_' + status,
    code === undefined ? null : 'code_' + code,
    subcode === undefined ? null : 'subcode_' + subcode,
    type,
  ].filter(Boolean).join(':');
}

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

// POST único para o endpoint /messages da Cloud API: concentra a chamada
// Graph e o tratamento de erro dela (detalhe com status/código/subcódigo/
// tipo, sem credencial nem conteúdo) para o envio de texto e o de template
// — quem chama novo não duplica essa lógica.
async function postMessages(env, payload) {
  const response = await fetch(
    'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) {
    const diagnostic = { reason: 'graph_send_failed', status: response.status };
    try {
      const graphError = (await response.json())?.error;
      if (Number.isSafeInteger(graphError?.code)) diagnostic.code = graphError.code;
      if (Number.isSafeInteger(graphError?.error_subcode)) diagnostic.subcode = graphError.error_subcode;
      if (GRAPH_TYPES.has(graphError?.type)) diagnostic.type = graphError.type;
    } catch { /* corpo ilegível: mantém só o status */ }
    throw Object.assign(new Error(formatWhatsAppCloudFailure(diagnostic)), {
      code: diagnostic.reason, [GRAPH_DIAGNOSTIC]: diagnostic,
    });
  }
  return response.json().catch(() => ({}));
}

async function sendCloudText(env, to, text) {
  return postMessages(env, { messaging_product: 'whatsapp', to, type: 'text', text: { body: text } });
}

// Envio de mensagem de template (fora da janela de 24h é o único formato
// que a Meta aceita). Usado pelo aviso à consultora
// (lib/consultant-notify.cjs): bodyParams viram os parâmetros de texto do
// corpo do template, na ordem em que foram passados.
async function sendCloudTemplate(env, to, templateName, languageCode, bodyParams) {
  return postMessages(env, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: templateName,
      language: { code: languageCode },
      components: [{
        type: 'body',
        parameters: (bodyParams || []).map(value => ({ type: 'text', text: String(value) })),
      }],
    },
  });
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
      // Aviso à consultora no WhatsApp (lib/consultant-notify.cjs): com o
      // handoff concluído (card criado e consultora definida pelo rodízio),
      // ela recebe o resumo do cliente no WhatsApp pessoal dela. Flag
      // própria BRIDGE_CONSULTANT_NOTIFY_ENABLED, desligada por padrão; o
      // módulo nunca lança — falha vira log e o atendimento segue.
      if (result.ready && result.handoff && !result.duplicate) {
        try {
          await consultantNotify.maybeNotifyConsultant({ env }, result.handoff);
        } catch { /* o aviso nunca quebra o atendimento */ }
      }
    }
    return last;
  } catch (error) {
    console.error('whatsapp_cloud_bridge_failed', whatsappCloudFailure(error));
    return 'failed';
  }
}

// sendCloudText é exportado para o despachante do atraso humanizado
// (api/bridge-dispatch.js) reutilizar exatamente o mesmo envio, e
// sendCloudTemplate para o aviso à consultora (lib/consultant-notify.cjs).
module.exports = {
  maybeWhatsAppCloudReply, bridgeEnabled, testPhones, liveMode, extractItems,
  sendCloudText, sendCloudTemplate, whatsappCloudFailure, formatWhatsAppCloudFailure,
};
