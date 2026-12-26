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
// - Idempotência por ID da mensagem de entrada (26/12/2026): a Meta
//   pode entregar o MESMO webhook mais de uma vez (no teste ao vivo, o
//   único áudio do Bruno virou dois turnos idênticos e duas respostas
//   em áudio). Cada mensagem é reivindicada em
//   crm_bridge_inbound_messages (único por canal+ID) ANTES de processar;
//   reivindicação repetida = entrega duplicada, ignorada sem turno e
//   sem resposta. Falha ao reivindicar (ex.: migration pendente) NÃO
//   trava o atendimento: processa como sempre (fail-open) e loga o
//   código. Se o processamento falhar depois da reivindicação, ela é
//   liberada para a reentrega da Meta poder tentar de novo — nesse
//   caminho de falha, o turno do cliente pode ficar registrado 2× no
//   histórico interno (a 1ª tentativa o grava antes de quebrar), mas a
//   RESPOSTA sai uma única vez; perder a mensagem seria pior.
// - Nunca lança exceção para o webhook: falha vira log de código, sem
//   conteúdo de mensagem, número ou credencial.

const bridge = require('./muse-bridge.cjs');
const integration = require('./muse-integration.cjs');
const replyDelay = require('./reply-delay.cjs');
const consultantNotify = require('./consultant-notify.cjs');
const bridgeAudio = require('./bridge-audio.cjs');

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
// mensagens de texto, imagem ou ÁUDIO/VOZ endereçadas ao nosso número, com
// o nome do perfil do contato quando a Meta envia. Status (sent/delivered/
// read) e demais campos são ignorados. Áudio é item válido desde
// 17/12/2026 (é o formato mais comum do cliente brasileiro): antes era
// descartado em silêncio; agora o turno segue para a ponte com has_audio e
// é registrado como "[áudio do cliente]". Sem transcrição, a agente pede
// a mensagem por escrito, sem travar o funil; com a flag BRIDGE_AUDIO_IN
// (áudio bidirecional, 23/12/2026), o adaptador baixa a mídia pelo id e
// transcreve antes de montar o evento — ver maybeWhatsAppCloudReply.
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
        const isAudio = message.type === 'audio' || message.type === 'voice';
        if (!isText && !isImage && !isAudio) continue;
        items.push({
          phone: message.from.replace(/\D/g, ''),
          // ID da mensagem na Meta (wamid): a chave da idempotência —
          // a mesma entrega repetida do webhook traz o mesmo ID.
          messageId: message.id,
          text: isText ? message.text.body.slice(0, 4000) : '',
          hasMedia: isImage,
          hasAudio: isAudio,
          // Áudio bidirecional (23/12/2026): o id da mídia é o que permite
          // baixar o arquivo de voz para transcrever (lib/bridge-audio.cjs).
          audioId: isAudio && typeof message.audio?.id === 'string' ? message.audio.id : null,
          audioMime: isAudio && typeof message.audio?.mime_type === 'string' ? message.audio.mime_type : null,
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

async function sendCloudText(env, to, text) {
  return postMessages(env, { messaging_product: 'whatsapp', to, type: 'text', text: { body: text } });
}

// Upload de mídia para a Cloud API (POST /{phone_number_id}/media,
// multipart): devolve o media id ou null. Usado pela nota de voz da
// Parte 2 do áudio bidirecional. Nunca lança.
async function uploadWhatsAppMedia(env, buffer, mimeType) {
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([buffer], { type: mimeType }), 'reply.ogg');
    const response = await fetch(
      'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID) + '/media',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN },
        body: form,
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    return typeof data?.id === 'string' && data.id ? data.id : null;
  } catch {
    return null;
  }
}

// Envio da reply como NOTA DE VOZ de verdade (Parte 2 do áudio
// bidirecional): sintetiza o texto (OGG/Opus), sobe a mídia e envia
// type=audio com voice=true — no WhatsApp do cliente aparece como
// mensagem de voz, não como anexo de arquivo. Devolve true/false e
// NUNCA lança: false = o chamador cai para o sendCloudText de sempre.
// options.clientName: nome do cliente para a porta do nome da síntese
// (ajuste pós-teste de 26/12/2026 — "Bruno" saiu "Brune" no ao vivo).
async function sendCloudVoiceNote(env, to, text, options = {}) {
  let ok = false;
  try {
    const audio = await bridgeAudio.synthesizeSpeech(env, text, 'opus', fetch, {
      expectedName: options.clientName || undefined,
    });
    if (audio) {
      const mediaId = await uploadWhatsAppMedia(env, audio.buffer, audio.mimeType);
      if (mediaId) {
        await postMessages(env, {
          messaging_product: 'whatsapp',
          to,
          type: 'audio',
          audio: { id: mediaId, voice: true },
        });
        ok = true;
      }
    }
  } catch {
    ok = false;
  }
  // Relatório diário da etapa piloto (áudios enviados × falhados).
  bridgeAudio.noteAudioOutSend(ok);
  return ok;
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

// ---------------------------------------------------------------------------
// Idempotência por ID da mensagem de entrada (26/12/2026)
// ---------------------------------------------------------------------------
// A reivindicação é um INSERT com ignore-duplicates sobre a chave única
// (channel, external_message_id) de crm_bridge_inbound_messages: a
// primeira entrega grava e devolve a linha ('claimed'); a repetida não
// grava nada e devolve vazio ('duplicate'). Erro de banco (inclui a
// migration ainda não aplicada) vira 'unavailable' e o chamador segue
// SEM a proteção — o atendimento nunca depende desta tabela.
const INBOUND_TABLE = 'crm_bridge_inbound_messages';

async function claimInboundMessage(item) {
  try {
    const rows = await integration.rest(integration.cfg(),
      INBOUND_TABLE + '?on_conflict=channel,external_message_id', {
        method: 'POST',
        headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
        body: JSON.stringify({
          channel: 'whatsapp',
          external_message_id: String(item.messageId).slice(0, 200),
          external_conversation_id: item.phone,
        }),
      });
    return rows && rows[0] ? 'claimed' : 'duplicate';
  } catch {
    return 'unavailable';
  }
}

// Libera a reivindicação quando o processamento falha depois dela: a
// reentrega da Meta (mesmo ID) precisa poder processar de verdade.
// Best-effort: nunca lança.
async function releaseInboundMessage(item) {
  try {
    await integration.rest(integration.cfg(),
      INBOUND_TABLE + '?channel=eq.whatsapp&external_message_id=eq.'
        + encodeURIComponent(String(item.messageId).slice(0, 200)), {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
      });
  } catch { /* liberação é best-effort */ }
}

// Retorna um código curto de resultado; nunca lança.
async function maybeWhatsAppCloudReply(event, env = process.env) {
  // Item reivindicado e ainda em processamento: se algo lançar, o
  // catch libera a reivindicação para a reentrega poder processar.
  // (Declarado FORA do try para o catch enxergar.)
  let pendingClaimItem = null;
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
        has_audio: item.hasAudio,
        project_described: false,
        phone: item.phone,
        is_test: !live,
      };
      if (!bridgeEvent.text && !bridgeEvent.has_media && !bridgeEvent.has_audio) { last = 'empty_message'; continue; }
      // Idempotência (26/12/2026): reivindica o ID da mensagem ANTES de
      // qualquer processamento (transcrição, ponte, envio). Entrega
      // repetida do mesmo webhook = mesmo ID = 'duplicate' → ignora
      // sem gerar turno nem resposta. Sem ID ou com a reivindicação
      // indisponível, segue o fluxo de sempre.
      if (item.messageId) {
        const claim = await claimInboundMessage(item);
        if (claim === 'duplicate') { last = 'duplicate_message'; continue; }
        if (claim === 'claimed') pendingClaimItem = item;
        else console.error('whatsapp_cloud_inbound_claim_unavailable');
      }
      // Áudio bidirecional, Parte 1 (23/12/2026): com a flag BRIDGE_AUDIO_IN
      // ativa para esta conversa, baixa a mídia de voz e transcreve ANTES
      // da ponte — a transcrição vira o texto do evento e a coleta a
      // enxerga como mensagem escrita. Qualquer falha (download, STT,
      // transcrição vazia) deixa o evento como está: o fallback é o
      // comportamento atual (marcador + pedir por escrito). Sem a flag,
      // nenhuma chamada nova acontece.
      if (item.hasAudio && !item.text && item.audioId
        && bridgeAudio.audioInActive(env, bridgeEvent.is_test)) {
        const media = await bridgeAudio.downloadWhatsAppMedia(env, item.audioId);
        const transcript = media
          ? await bridgeAudio.transcribeAudio(env, media.buffer, { mimeType: media.mimeType })
          : null;
        if (transcript) {
          bridgeEvent.text = transcript.slice(0, 4000);
          bridgeEvent.audio_transcribed = true;
        }
      }
      const result = await bridge.processEvent(integration.cfg(), bridgeEvent);
      if (!result.reply) { last = 'no_reply'; pendingClaimItem = null; continue; }
      // Atraso humanizado (lib/reply-delay.cjs): com BRIDGE_REPLY_DELAY_MS
      // > 0, a resposta é enfileirada em crm_bridge_pending_sends e o
      // despachante (api/bridge-dispatch.js) a envia ~1 min depois. Se a
      // gravação da fila falhar, cai para o envio imediato. Com o atraso
      // desligado (0), envio imediato como sempre.
      // Áudio bidirecional, Parte 2: a ponte decidiu que ESTA reply pode
      // sair como nota de voz (result.reply_audio) e a flag
      // BRIDGE_AUDIO_OUT está ativa para a conversa → a fila carrega a
      // marca send_as_audio e o despachante entrega a voz; no envio
      // imediato, sendCloudVoiceNote tenta a voz e, falhando, o texto
      // sai como sempre. Com a flag desligada, nada muda.
      // Portão do áudio de saída (conserto de 26/12/2026): em produção
      // (LIVE), TODA conversa entra is_test=false — sem isto, o áudio de
      // saída nunca ligaria para o teste (nem com BRIDGE_AUDIO_OUT=true)
      // e a única alternativa seria BRIDGE_AUDIO_OUT_LIVE, que abriria a
      // voz para todos os clientes. Os números de
      // BRIDGE_WHATSAPP_CLOUD_TEST_PHONES contam como "teste" SOMENTE
      // para este portão; a semântica de is_test da coleta/ingestão
      // (bridgeEvent.is_test) NÃO muda.
      const wantAudio = Boolean(result.reply_audio)
        && bridgeAudio.audioOutActive(env, bridgeEvent.is_test || allowed.includes(item.phone));
      let queued = false;
      try {
        queued = await replyDelay.enqueueReply(integration, env, {
          channel: 'whatsapp_cloud',
          recipient: item.phone,
          text: result.reply,
          send_as_audio: wantAudio,
          // Porta do nome da síntese (26/12/2026): o nome viaja na fila
          // para o despachante repassar à síntese da nota de voz.
          client_name: result.client_name || null,
        });
      } catch { queued = false; }
      if (queued) {
        last = 'queued';
      } else if (wantAudio && await sendCloudVoiceNote(env, item.phone, result.reply, { clientName: result.client_name || null })) {
        last = result.ready ? 'replied_ready' : 'replied';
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
      // Item concluído (resposta enviada/enfileirada ou sem reply): a
      // reivindicação fica — a mensagem FOI processada.
      pendingClaimItem = null;
    }
    return last;
  } catch (error) {
    // Falha no meio do processamento de um item reivindicado: libera a
    // reivindicação para a reentrega da Meta processar de verdade.
    if (pendingClaimItem) await releaseInboundMessage(pendingClaimItem);
    console.error('whatsapp_cloud_bridge_failed', error.message || error.code || 'unknown');
    return 'failed';
  }
}

// sendCloudText é exportado para o despachante do atraso humanizado
// (api/bridge-dispatch.js) reutilizar exatamente o mesmo envio, e
// sendCloudTemplate para o aviso à consultora (lib/consultant-notify.cjs).
// sendCloudVoiceNote idem: o despachante entrega a nota de voz das linhas
// marcadas send_as_audio pela mesma função do envio imediato.
module.exports = { maybeWhatsAppCloudReply, bridgeEnabled, testPhones, liveMode, extractItems, sendCloudText, sendCloudTemplate, sendCloudVoiceNote, uploadWhatsAppMedia };
