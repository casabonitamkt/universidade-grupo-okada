'use strict';

// Despachante do atraso humanizado: acorda a cada minuto (cron da Vercel,
// ver vercel.json), busca os envios pendentes que já venceram em
// crm_bridge_pending_sends e entrega cada um pelo seu canal. Sem ele, a
// resposta gerada pela ponte nunca sai da fila.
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
// Nunca lança: sempre responde JSON com o resumo { sent, failed, checked }.

const { createHash, timingSafeEqual } = require('node:crypto');
const integration = require('../lib/muse-integration.cjs');
const { sendInstagramText } = require('../lib/instagram-bridge.cjs');
const { sendCloudText, whatsappCloudFailure, formatWhatsAppCloudFailure } = require('../lib/whatsapp-cloud-bridge.cjs');
const { sendZappyText } = require('../lib/zappy-bridge.cjs');

const PENDING_TABLE = 'crm_bridge_pending_sends';
const BATCH_LIMIT = 20;
// Depois de 10 tentativas falhas, a linha sai da fila como 'failed' para
// não ficar tentando para sempre (ex.: destinatário inválido).
const MAX_ATTEMPTS = 10;
const ACCOUNT_ID = /^\d{1,30}$/;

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
    await sendInstagramText(env, accountId, senderId, row.text);
    return;
  }
  if (row.channel === 'whatsapp_cloud') {
    await sendCloudText(env, row.recipient, row.text);
    return;
  }
  if (row.channel === 'zappy') {
    await sendZappyText(env, row.recipient, row.text);
    return;
  }
  throw Object.assign(new Error('unknown_channel'), { code: 'unknown_channel' });
}

async function markRow(config, id, patch) {
  await integration.rest(config, PENDING_TABLE + '?id=eq.' + id, {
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

module.exports = async function handler(req, res) {
  const env = process.env;
  if (!authorized(req, env)) {
    return json(res, 403, { error: 'forbidden' });
  }

  let sent = 0;
  let failed = 0;
  let checked = 0;
  try {
    const config = integration.cfg();
    const nowIso = new Date().toISOString();
    const rows = await integration.rest(config, integration.query(PENDING_TABLE, {
      select: 'id,channel,recipient,text,attempts',
      status: 'eq.pending',
      send_after: 'lte.' + nowIso,
      order: 'send_after.asc',
      limit: String(BATCH_LIMIT),
    }));
    const due = Array.isArray(rows) ? rows : [];
    checked = due.length;

    for (const row of due) {
      try {
        await sendByChannel(env, row);
        await markRow(config, row.id, { status: 'sent', sent_at: new Date().toISOString() });
        sent += 1;
      } catch (error) {
        failed += 1;
        const attempts = (Number.isInteger(row.attempts) ? row.attempts : 0) + 1;
        // last_error: só o código curto do erro, nunca conteúdo nem credencial.
        const code = row.channel === 'whatsapp_cloud'
          ? formatWhatsAppCloudFailure(whatsappCloudFailure(error))
          : String(error?.code || error?.message || 'send_failed');
        const patch = { attempts, last_error: code.slice(0, 120) };
        if (attempts >= MAX_ATTEMPTS) patch.status = 'failed';
        try { await markRow(config, row.id, patch); } catch { /* a próxima rodada tenta de novo */ }
      }
    }
  } catch (error) {
    console.info('bridge_dispatch_result', 'sent=' + sent, 'failed=' + failed);
    return json(res, 500, { sent, failed, checked, error: error?.code || 'dispatch_failed' });
  }

  console.info('bridge_dispatch_result', 'sent=' + sent, 'failed=' + failed);
  return json(res, 200, { sent, failed, checked });
};
