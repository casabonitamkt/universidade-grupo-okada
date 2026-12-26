'use strict';

// Despachante do atraso humanizado: acorda a cada minuto (cron da Vercel,
// ver vercel.json), busca os envios pendentes que já venceram em
// crm_bridge_pending_sends e entrega cada um pelo seu canal. Sem ele, a
// resposta gerada pela ponte nunca sai da fila.
//
// DESPACHANTE COM JUÍZO (item 3 da Fase 1, 18/12/2026): antes de enviar
// cada linha, o despachante confere o estado ATUAL da conversa —
//   1. conversa já handed_off → a linha só sai se for a própria mensagem
//      de encerramento do handoff (a última mensagem da assistente);
//      qualquer outra é CANCELADA (status 'cancelled',
//      last_error 'conversation_handed_off'). Evidência: caso Cláudinéya
//      (18/12) — 13 geradas = 13 enviadas, incluindo pergunta gerada
//      depois de a cliente já ter respondido.
//   2. quase-duplicata de um envio ao mesmo destinatário há menos de
//      5 minutos → SUPRIMIDA (status 'cancelled',
//      last_error 'duplicate_suppressed').
// Se a conferência falhar (banco indisponível etc.), a linha segue o fluxo
// normal de envio: melhor uma resposta a mais do que silêncio.
//
// PROTEÇÃO: aceita DUAS credenciais (comparação timing-safe), basta uma
// bater:
//   1. header x-bridge-dispatch-secret igual à env BRIDGE_DISPATCH_SECRET
//      (chamadas manuais e cron externo); ou
//   2. header Authorization: Bearer <CRON_SECRET> — é assim que o cron
//      NATIVO da Vercel se autentica quando a env CRON_SECRET existe
//      (ele NÃO envia headers customizados). Sem isso, o cron de 1 em
//      1 minuto do vercel.json receberia 403 e nenhuma resposta
//      enfileirada sairia. Correção de 16/12/2026, antes da ativação.
// Sem credencial válida, 403 — o endpoint não vaza nem a existência da fila.
// Nunca lança: sempre responde JSON com o resumo
// { sent, failed, checked, cancelled, suppressed }.

const { createHash, timingSafeEqual } = require('node:crypto');
const integration = require('../lib/muse-integration.cjs');
const replyDelay = require('../lib/reply-delay.cjs');
const { sendInstagramText, sendInstagramAudio } = require('../lib/instagram-bridge.cjs');
const { sendCloudText, sendCloudVoiceNote } = require('../lib/whatsapp-cloud-bridge.cjs');
const bridgeAudio = require('../lib/bridge-audio.cjs');
const { sendZappyText } = require('../lib/zappy-bridge.cjs');

const PENDING_TABLE = 'crm_bridge_pending_sends';
const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';
const BATCH_LIMIT = 20;
// Depois de 10 tentativas falhas, a linha sai da fila como 'failed' para
// não ficar tentando para sempre (ex.: destinatário inválido).
const MAX_ATTEMPTS = 10;
const ACCOUNT_ID = /^\d{1,30}$/;
const DEDUP_WINDOW_MS = 5 * 60 * 1000;

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}

function json(res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).end(JSON.stringify(payload));
}

async function sendByChannel(env, row) {
  if (row.channel === 'instagram') {
    // recipient = "<accountId>:<senderId>" (convenção da fila).
    const idx = String(row.recipient || '').indexOf(':');
    const accountId = idx > 0 ? row.recipient.slice(0, idx) : '';
    const senderId = idx > 0 ? row.recipient.slice(idx + 1) : '';
    if (!ACCOUNT_ID.test(accountId) || !ACCOUNT_ID.test(senderId)) {
      throw Object.assign(new Error('invalid_recipient'), { code: 'invalid_recipient' });
    }
    // Áudio bidirecional (23/12/2026): linha marcada send_as_audio sai
    // como mensagem de voz; se a síntese ou o envio do áudio falhar, o
    // TEXTO sai — a resposta nunca se perde por causa da voz.
    if (row.send_as_audio && await sendInstagramAudio(env, accountId, senderId, row.text, { clientName: row.client_name || null })) return;
    await sendInstagramText(env, accountId, senderId, row.text);
    return;
  }
  if (row.channel === 'whatsapp_cloud') {
    if (row.send_as_audio && await sendCloudVoiceNote(env, row.recipient, row.text, { clientName: row.client_name || null })) return;
    await sendCloudText(env, row.recipient, row.text);
    return;
  }
  if (row.channel === 'zappy') {
    await sendZappyText(env, row.recipient, row.text);
    return;
  }
  throw Object.assign(new Error('unknown_channel'), { code: 'unknown_channel' });
}

async function markRow(config, id, patch, restImpl) {
  await (restImpl || integration.rest)(config, PENDING_TABLE + '?id=eq.' + id, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });
}

function authorized(req, env) {
  if (sameSecret(req.headers?.['x-bridge-dispatch-secret'], env.BRIDGE_DISPATCH_SECRET)) return true;
  const auth = req.headers?.authorization || req.headers?.Authorization || '';
  const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  return sameSecret(bearer, env.CRON_SECRET);
}

// Juízo pré-envio de uma linha. Devolve:
//   { action: 'send' }                         — pode enviar;
//   { action: 'cancel', reason }               — conversa já entregue;
//   { action: 'suppress', reason }             — quase-duplicata recente.
// Qualquer erro de leitura devolve 'send' (degradação graciosa, acima).
async function judgeRow(deps, config, row, now) {
  const restImpl = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  try {
    const key = replyDelay.conversationKeyForRow(row);
    if (key) {
      const convs = await restImpl(config, query(CONV_TABLE, {
        select: 'id,status',
        external_conversation_id: 'eq.' + key,
        limit: '1',
      }));
      const conv = Array.isArray(convs) ? convs[0] : null;
      if (conv && conv.status === 'handed_off') {
        const msgs = await restImpl(config, query(MSG_TABLE, {
          select: 'text',
          conversation_id: 'eq.' + conv.id,
          role: 'eq.assistant',
          order: 'created_at.desc',
          limit: '1',
        }));
        const lastAssistant = Array.isArray(msgs) ? msgs[0]?.text : null;
        // Só o encerramento do próprio handoff pode sair depois dele.
        if (lastAssistant && row.text === lastAssistant) return { action: 'send' };
        return { action: 'cancel', reason: 'conversation_handed_off' };
      }
    }
    const since = new Date(now.getTime() - DEDUP_WINDOW_MS).toISOString();
    const sentRows = await restImpl(config, query(PENDING_TABLE, {
      select: 'id,text,sent_at',
      recipient: 'eq.' + row.recipient,
      status: 'eq.sent',
      sent_at: 'gte.' + since,
      order: 'sent_at.desc',
      limit: '5',
    }));
    for (const sentRow of Array.isArray(sentRows) ? sentRows : []) {
      if (sentRow.id !== row.id && replyDelay.textsNearDuplicate(row.text, sentRow.text)) {
        return { action: 'suppress', reason: 'duplicate_suppressed' };
      }
    }
  } catch (error) {
    console.error('bridge_dispatch_judge_failed', String(error?.code || error?.message || 'judge_failed').slice(0, 120));
  }
  return { action: 'send' };
}

// Núcleo testável do despachante (deps injetáveis: rest, query, send, now).
async function dispatchDue(env, deps = {}) {
  const restImpl = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const send = deps.send || (row => sendByChannel(env, row));
  const now = deps.now || new Date();
  const config = deps.config || integration.cfg();
  let sent = 0;
  let failed = 0;
  let checked = 0;
  let cancelled = 0;
  let suppressed = 0;
  const rows = await restImpl(config, query(PENDING_TABLE, {
    select: 'id,channel,recipient,text,attempts,send_as_audio,client_name',
    status: 'eq.pending',
    send_after: 'lte.' + now.toISOString(),
    order: 'send_after.asc',
    limit: String(BATCH_LIMIT),
  }));
  const due = Array.isArray(rows) ? rows : [];
  checked = due.length;

  for (const row of due) {
    const verdict = await judgeRow({ rest: restImpl, query }, config, row, now);
    if (verdict.action !== 'send') {
      let patchFailed = false;
      try {
        await markRow(config, row.id, { status: 'cancelled', last_error: verdict.reason }, restImpl);
        if (verdict.action === 'cancel') cancelled += 1; else suppressed += 1;
      } catch {
        // Sem o status 'cancelled' no banco (ex.: migration pendente), a
        // linha NÃO é descartada em silêncio: cai para o envio normal —
        // melhor uma resposta a mais do que nenhuma.
        patchFailed = true;
      }
      if (!patchFailed) continue;
    }
    try {
      await send(row);
      await markRow(config, row.id, { status: 'sent', sent_at: new Date().toISOString() }, restImpl);
      sent += 1;
    } catch (error) {
      failed += 1;
      const attempts = (Number.isInteger(row.attempts) ? row.attempts : 0) + 1;
      // last_error: só o código curto do erro, nunca conteúdo nem credencial.
      const code = String(error?.code || error?.message || 'send_failed').slice(0, 120);
      const patch = { attempts, last_error: code };
      if (attempts >= MAX_ATTEMPTS) patch.status = 'failed';
      try { await markRow(config, row.id, patch, restImpl); } catch { /* a próxima rodada tenta de novo */ }
    }
  }
  return { sent, failed, checked, cancelled, suppressed };
}

module.exports = async function handler(req, res) {
  const env = process.env;
  if (!authorized(req, env)) {
    return json(res, 403, { error: 'forbidden' });
  }

  let summary = { sent: 0, failed: 0, checked: 0, cancelled: 0, suppressed: 0 };
  try {
    summary = await dispatchDue(env);
  } catch (error) {
    console.info('bridge_dispatch_result', 'sent=' + summary.sent, 'failed=' + summary.failed);
    return json(res, 500, { ...summary, error: error?.code || 'dispatch_failed' });
  }

  console.info('bridge_dispatch_result', 'sent=' + summary.sent, 'failed=' + summary.failed, 'cancelled=' + summary.cancelled, 'suppressed=' + summary.suppressed);
  // Relatório diário de áudios da etapa piloto (Etapa 2 da proposta de
  // áudio, 24/12/2026): quando houve qualquer atividade de áudio no
  // dia, o resumo do dia entra na resposta e na linha estruturada de
  // log 'bridge_audio_out_daily' — é o registro diário de áudios
  // sintetizados × falhados × enviados. Sem atividade, nada muda.
  try {
    const audioReport = bridgeAudio.audioOutDailyReport(env);
    if (audioReport.synthesized || audioReport.synthesis_failed || audioReport.send_failed || audioReport.capped) {
      console.info('bridge_audio_out_daily',
        'date=' + audioReport.date,
        'cap=' + audioReport.cap,
        'synthesized=' + audioReport.synthesized,
        'synthesis_failed=' + audioReport.synthesis_failed,
        'sent=' + audioReport.sent,
        'send_failed=' + audioReport.send_failed,
        'capped=' + audioReport.capped);
      summary = { ...summary, audio_out: audioReport };
    }
  } catch { /* relatório nunca quebra o despachante */ }
  return json(res, 200, summary);
};

module.exports.dispatchDue = dispatchDue;
module.exports.judgeRow = judgeRow;
