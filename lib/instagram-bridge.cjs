'use strict';
// Adaptador Instagram Direct -> ponte do pré-atendimento.
//
// SEGURANÇA (fase de teste, proposital):
// - Só roda com BRIDGE_INSTAGRAM_ENABLED=true.
// - Só responde aos remetentes pareados com as contas piloto do receptor.
//   Fora desses pares, ignora em silêncio.
// - Toda conversa por este adaptador entra como is_test=true.
// MODO AO VIVO (BRIDGE_INSTAGRAM_LIVE=true, mesmo padrão do adaptador
// WhatsApp Cloud): atende QUALQUER remetente que fale com uma das contas
// configuradas (casa_bonita/sierra/outlet) e a conversa entra como cliente
// real (is_test=false). Sem a flag, o comportamento é exatamente o da
// fase de teste acima.
// - O envio usa a API oficial da Meta (Graph API) com INSTAGRAM_ACCESS_TOKEN
//   (cadastrado na Vercel pela equipe; nunca passa pelo chat).
// - Nunca lança exceção para o webhook: falha vira log de código, sem
//   conteúdo de mensagem, IDs ou credencial.

const bridge = require('./muse-bridge.cjs');
const integration = require('./muse-integration.cjs');
const replyDelay = require('./reply-delay.cjs');
const consultantNotify = require('./consultant-notify.cjs');
const bridgeAudio = require('./bridge-audio.cjs');
const { configuredPilotPairs } = require('./instagram-pilot.cjs');

const GRAPH_VERSION = 'v21.0';
const ACCOUNT_ID = /^\d{1,30}$/;

function pilotPairs(env = process.env) {
  return configuredPilotPairs(env)
    .filter(({ account, tester }) => ACCOUNT_ID.test(account || '') && ACCOUNT_ID.test(tester || ''));
}

function bridgeEnabled(env = process.env) {
  return env.BRIDGE_INSTAGRAM_ENABLED === 'true' && pilotPairs(env).length > 0;
}

// Modo ao vivo: libera o atendimento de clientes reais no Direct.
// Ausente ou diferente de 'true' = modo piloto (só remetentes de teste).
function liveMode(env = process.env) {
  return env.BRIDGE_INSTAGRAM_LIVE === 'true';
}

// A mensagem traz anexo de ÁUDIO de voz? (Direct: attachments com type
// 'audio' — em alguns clientes, 'voice'.) Áudio é item VÁLIDO desde
// 17/12/2026: antes ele era descartado em silêncio (a atendente simplesmente
// não respondia) porque só texto e imagem eram aceitos. O turno segue para
// a ponte com has_audio e é registrado como "[áudio do cliente]" — a agente
// não ouve áudios e pede a mensagem por escrito, sem travar o funil.
function hasAudioAttachment(message) {
  const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
  return attachments.some(a => a && (a.type === 'audio' || a.type === 'voice'));
}

// Extrai os itens de mensagem acionáveis do payload do webhook, com as
// mesmas regras do receptor: conta configurada, sem eco, e com texto, anexo
// de imagem ou anexo de áudio (um áudio pode vir até sem mid — continua
// válido). Com a flag BRIDGE_AUDIO_IN (áudio bidirecional, 23/12/2026), o
// adaptador baixa o anexo pela URL e transcreve antes de montar o evento;
// sem a flag, vale o fluxo de 17/12 (marcador + pedir por escrito).
// No modo piloto, o remetente precisa ser o do par de teste; no
// modo ao vivo (BRIDGE_INSTAGRAM_LIVE=true), qualquer remetente que fale
// com a conta configurada é aceito.
function extractItems(event, env = process.env) {
  const pairs = pilotPairs(env);
  const live = liveMode(env);
  const entries = event && event.object === 'instagram' && Array.isArray(event.entry) ? event.entry : [];
  const items = [];
  for (const entry of entries) {
    const pair = pairs.find(p => p.account === entry?.id);
    if (!pair || !Array.isArray(entry.messaging)) continue;
    for (const item of entry.messaging) {
      if (item?.recipient?.id !== pair.account) continue;
      const hasAudio = hasAudioAttachment(item.message);
      if ((typeof item.message?.mid !== 'string' && !hasAudio) || item.message.is_echo) continue;
      const senderId = item?.sender?.id;
      if (live ? !ACCOUNT_ID.test(senderId || '') : senderId !== pair.tester) continue;
      const attachments = Array.isArray(item.message.attachments) ? item.message.attachments : [];
      // Áudio bidirecional (23/12/2026): a URL pública do anexo de áudio
      // é o que permite baixar o arquivo de voz para transcrever
      // (lib/bridge-audio.cjs) — a Send API entrega o anexo com
      // payload.url assinada da CDN da Meta.
      const audioAttachment = attachments.find(a => a && (a.type === 'audio' || a.type === 'voice'));
      items.push({
        accountId: pair.account,
        senderId: live ? senderId : pair.tester,
        text: typeof item.message.text === 'string' ? item.message.text.slice(0, 4000) : '',
        hasMedia: attachments.some(a => a && a.type === 'image'),
        hasAudio,
        audioUrl: typeof audioAttachment?.payload?.url === 'string' ? audioAttachment.payload.url : null,
      });
    }
  }
  return items;
}

async function graphSend(env, host, accountId, recipientId, text) {
  const response = await fetch(
    'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(accountId) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
      signal: AbortSignal.timeout(10000),
    }
  );
  const body = await response.json().catch(() => null);
  if (response.ok) return { ok: true, body };
  const fb = body && body.error ? body.error : {};
  return { ok: false, status: response.status, fbCode: fb.code, fbSubcode: fb.error_subcode, fbType: fb.type };
}

// O token pode ser de dois sabores oficiais: Instagram Login (host
// graph.instagram.com) ou Facebook Login/Página (graph.facebook.com).
// Erro 190 = token não reconhecido naquele host — e garante que NADA foi
// enviado, então tentar o outro host é seguro. Qualquer outro erro é real
// (permissão, destinatário, janela de 24h) e para na hora.
// Nome do perfil do remetente (regra do Bruno: usar o nome do perfil e só
// perguntar se não encontrar). Melhor esforço: qualquer falha devolve null
// e a conversa segue sem o nome — nunca bloqueia a resposta.
async function fetchProfileName(env, senderId) {
  try {
    const response = await fetch(
      'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(senderId) + '?fields=name,username',
      { headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN }, signal: AbortSignal.timeout(5000) }
    );
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    const name = (body && (body.name || body.username)) || null;
    return typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : null;
  } catch {
    return null;
  }
}

async function sendInstagramText(env, accountId, recipientId, text) {
  const hosts = ['graph.instagram.com', 'graph.facebook.com'];
  let last = null;
  for (const host of hosts) {
    const r = await graphSend(env, host, accountId, recipientId, text);
    if (r.ok) {
      console.info('instagram_send_host', host);
      return r.body || {};
    }
    last = r;
    if (r.fbCode !== 190) break;
  }
  // Diagnóstico seguro: só códigos do erro da Graph (sem token nem conteúdo).
  const code = 'graph_' + last.status + '_' + (last.fbCode || 'x') + '_' + (last.fbSubcode || 'x') + '_' + (last.fbType || 'x');
  throw Object.assign(new Error(code), { code });
}

// POST JSON genérico num dos hosts da Graph (mesma disciplina do
// graphSend, com o corpo livre): devolve { ok, body } ou o erro da Graph.
async function graphPostJson(env, host, path, payload) {
  const response = await fetch(
    'https://' + host + '/' + GRAPH_VERSION + '/' + path,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    }
  );
  const body = await response.json().catch(() => null);
  if (response.ok) return { ok: true, body };
  const fb = body && body.error ? body.error : {};
  return { ok: false, status: response.status, fbCode: fb.code };
}

// Upload do áudio da reply pela Attachment Upload API da Send API
// (POST /{accountId}/message_attachments, multipart com o descritor do
// anexo + o binário): devolve o attachment_id ou null. A Send API aceita
// anexo de ÁUDIO (aac/m4a/wav/mp4 — a síntese sai em mp3, formato que a
// API também aceita na prática de anexos; se um dia rejeitar, o envio
// devolve false e o adaptador cai para o texto, sem gambiarra).
async function uploadInstagramAudio(env, host, accountId, buffer, mimeType) {
  const form = new FormData();
  form.append('message', JSON.stringify({
    attachment: { type: 'audio', payload: { is_reusable: true } },
  }));
  form.append('filedata', new Blob([buffer], { type: mimeType }), 'reply.mp3');
  const response = await fetch(
    'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(accountId) + '/message_attachments',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN },
      body: form,
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const fbCode = body && body.error ? body.error.code : null;
    return { ok: false, status: response.status, fbCode };
  }
  const body = await response.json().catch(() => null);
  const attachmentId = typeof body?.attachment_id === 'string' ? body.attachment_id : null;
  return attachmentId ? { ok: true, attachmentId } : { ok: false, status: response.status, fbCode: null };
}

// Envio da reply como ÁUDIO no Direct (Parte 2 do áudio bidirecional):
// sintetiza (mp3), sobe o anexo e envia a mensagem com o attachment_id —
// no Direct do cliente aparece como mensagem de voz. Mesma regra de
// hosts do texto: 190 num host = token de outro sabor, tenta o outro
// (nada foi enviado); qualquer outro erro para. Devolve true/false e
// NUNCA lança: false = o chamador cai para o sendInstagramText.
async function sendInstagramAudio(env, accountId, recipientId, text, options = {}) {
  let ok = false;
  try {
    const audio = await bridgeAudio.synthesizeSpeech(env, text, 'mp3', fetch, {
      expectedName: options.clientName || undefined,
    });
    if (audio) {
      const hosts = ['graph.instagram.com', 'graph.facebook.com'];
      for (const host of hosts) {
        const upload = await uploadInstagramAudio(env, host, accountId, audio.buffer, audio.mimeType);
        if (!upload.ok) {
          if (upload.fbCode === 190) continue;
          break;
        }
        const sent = await graphPostJson(env, host, encodeURIComponent(accountId) + '/messages', {
          recipient: { id: recipientId },
          message: { attachment: { type: 'audio', payload: { attachment_id: upload.attachmentId } } },
        });
        if (sent.ok) { ok = true; break; }
        if (sent.fbCode !== 190) break;
      }
    }
  } catch {
    ok = false;
  }
  // Relatório diário da etapa piloto (áudios enviados × falhados).
  bridgeAudio.noteAudioOutSend(ok);
  return ok;
}

// event: payload bruto do webhook do Instagram (já validado pelo receptor).
// Retorna um código curto de resultado; nunca lança.
async function maybeInstagramBridgeReply(event, env = process.env) {
  try {
    if (!bridgeEnabled(env)) return 'disabled';
    if (!env.INSTAGRAM_ACCESS_TOKEN) return 'send_not_configured';
    const live = liveMode(env);
    const items = extractItems(event, env);
    if (!items.length) return live ? 'no_items' : 'no_test_items';

    let last = 'no_reply';
    for (const item of items) {
      const bridgeEvent = {
        channel: 'instagram',
        channel_account_id: item.accountId,
        external_contact_id: item.senderId,
        external_conversation_id: item.accountId + ':' + item.senderId,
        text: item.text,
        profile_name: await fetchProfileName(env, item.senderId),
        has_media: item.hasMedia,
        has_audio: item.hasAudio,
        project_described: false,
        phone: null,
        // Piloto: conversa de teste ([TESTE MUSE], sem telefone real).
        // Ao vivo: cliente real — o card entra limpo na carteira.
        is_test: !live,
      };
      if (!bridgeEvent.text && !bridgeEvent.has_media && !bridgeEvent.has_audio) { last = 'empty_message'; continue; }
      // Áudio bidirecional, Parte 1 (23/12/2026): com a flag BRIDGE_AUDIO_IN
      // ativa para esta conversa, baixa o anexo de voz pela URL pública e
      // transcreve ANTES da ponte — a transcrição vira o texto do evento
      // (no Direct, é ela que destrava a coleta do WhatsApp falado).
      // Qualquer falha deixa o evento como está: o fallback é o
      // comportamento atual (marcador + pedir por escrito). Sem a flag,
      // nenhuma chamada nova acontece.
      if (item.hasAudio && !item.text && item.audioUrl
        && bridgeAudio.audioInActive(env, bridgeEvent.is_test)) {
        const media = await bridgeAudio.downloadMediaUrl(item.audioUrl);
        const transcript = media
          ? await bridgeAudio.transcribeAudio(env, media.buffer, { mimeType: media.mimeType })
          : null;
        if (transcript) {
          bridgeEvent.text = transcript.slice(0, 4000);
          bridgeEvent.audio_transcribed = true;
        }
      }
      // Boas-vindas de primeiro contato (lib/instagram-welcome.cjs): flag
      // própria BRIDGE_INSTAGRAM_WELCOME_ENABLED, desligada por padrão.
      // A checagem roda ANTES do processEvent (que cria a conversa) e,
      // com a flag desligada, retorna false sem tocar no banco — o
      // comportamento atual não muda. Falha aqui nunca quebra a resposta.
      let welcomePending = false;
      try {
        const welcome = require('./instagram-welcome.cjs');
        welcomePending = await welcome.checkWelcome(bridgeEvent, env);
      } catch { welcomePending = false; }
      const result = await bridge.processEvent(integration.cfg(), bridgeEvent);
      if (!result.reply) { last = 'no_reply'; continue; }
      let outgoing = result.reply;
      if (welcomePending) {
        try {
          outgoing = require('./instagram-welcome.cjs').applyWelcome(outgoing, true);
        } catch { outgoing = result.reply; }
      }
      // Atraso humanizado (lib/reply-delay.cjs): com BRIDGE_REPLY_DELAY_MS
      // > 0, a resposta — já com a saudação de boas-vindas prefixada, quando
      // houver — é enfileirada em crm_bridge_pending_sends e o despachante
      // (api/bridge-dispatch.js) a envia ~1 min depois. Se a gravação da
      // fila falhar, cai para o envio imediato: melhor uma resposta rápida
      // do que nenhuma. Com o atraso desligado (0), envio imediato como
      // sempre.
      // Áudio bidirecional, Parte 2: a ponte decidiu que ESTA reply pode
      // sair como áudio (result.reply_audio) e a flag BRIDGE_AUDIO_OUT
      // está ativa para a conversa → a fila carrega send_as_audio e o
      // despachante entrega a voz; no envio imediato, sendInstagramAudio
      // tenta a voz e, falhando, o texto sai como sempre. Com
      // boas-vindas pendente, a reply leva o prefixo fixo do sistema —
      // turno de sistema é TEXTO (a saudação nunca sai só em áudio).
      const wantAudio = Boolean(result.reply_audio) && !welcomePending
        && bridgeAudio.audioOutActive(env, bridgeEvent.is_test);
      let queued = false;
      try {
        queued = await replyDelay.enqueueReply(integration, env, {
          channel: 'instagram',
          recipient: item.accountId + ':' + item.senderId,
          text: outgoing,
          send_as_audio: wantAudio,
          client_name: result.client_name || null,
        });
      } catch { queued = false; }
      if (queued) {
        last = 'queued';
      } else if (wantAudio && await sendInstagramAudio(env, item.accountId, item.senderId, result.reply, { clientName: result.client_name || null })) {
        last = result.ready ? 'replied_ready' : 'replied';
      } else {
        await sendInstagramText(env, item.accountId, item.senderId, outgoing);
        last = result.ready ? 'replied_ready' : 'replied';
      }
      // Aviso à consultora no WhatsApp (lib/consultant-notify.cjs): com o
      // handoff concluído (card criado e consultora definida pelo rodízio),
      // ela recebe o resumo do cliente no WhatsApp pessoal dela — no Direct,
      // o telefone do aviso é o WhatsApp coletado na conversa. Flag própria
      // BRIDGE_CONSULTANT_NOTIFY_ENABLED, desligada por padrão; o módulo
      // nunca lança — falha vira log e o atendimento segue.
      if (result.ready && result.handoff && !result.duplicate) {
        try {
          await consultantNotify.maybeNotifyConsultant({ env }, result.handoff);
        } catch { /* o aviso nunca quebra o atendimento */ }
      }
    }
    return last;
  } catch (error) {
    console.error('instagram_bridge_failed', error.code || error.message || 'unknown');
    return 'failed';
  }
}

// sendInstagramText é exportado para o despachante do atraso humanizado
// (api/bridge-dispatch.js) reutilizar exatamente o mesmo envio.
// sendInstagramAudio idem: o despachante entrega o áudio das linhas
// marcadas send_as_audio pela mesma função do envio imediato.
module.exports = { maybeInstagramBridgeReply, bridgeEnabled, liveMode, extractItems, pilotPairs, sendInstagramText, sendInstagramAudio, hasAudioAttachment };
