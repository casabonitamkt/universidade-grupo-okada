'use strict';
// Atraso humanizado de resposta (pedido do Bruno, 16/12/2026): a ponte gera
// a resposta na hora, mas o cliente só a recebe ~1 minuto depois, para o
// atendimento não parecer robô.
//
// DESENHO (por que não é um sleep no webhook):
// - Dormir dentro do webhook estouraria o timeout da Meta e da função.
// - Em vez disso, o adaptador GERA a resposta, grava o envio na tabela
//   crm_bridge_pending_sends com send_after = agora + atraso (com jitter),
//   e responde 200 ao webhook na hora.
// - O despachante api/bridge-dispatch.js (cron "* * * * *") acorda a cada
//   minuto e envia o que já venceu.
//
// CONFIG (env):
// - BRIDGE_REPLY_DELAY_MS: atraso base em ms (padrão 60000). 0 = desligado
//   (envio imediato, comportamento original dos adaptadores).
// - BRIDGE_REPLY_DELAY_JITTER_MS: variação aleatória simétrica em ms
//   (padrão 15000), limitada ao próprio atraso para o total nunca ficar
//   negativo: com os padrões, o envio sai entre +45s e +75s.
//
// CONVENÇÃO DO DESTINATÁRIO (coluna recipient da fila):
// - instagram: "<accountId>:<senderId>" (o envio precisa dos dois IDs).
// - whatsapp_cloud / zappy: só o telefone (dígitos com DDI).

const integration = require('./muse-integration.cjs');

const PENDING_TABLE = 'crm_bridge_pending_sends';
const DEFAULT_DELAY_MS = 60000;
const DEFAULT_JITTER_MS = 15000;

function parseMs(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

function replyDelayConfig(env = process.env) {
  return {
    delayMs: parseMs(env.BRIDGE_REPLY_DELAY_MS, DEFAULT_DELAY_MS),
    jitterMs: parseMs(env.BRIDGE_REPLY_DELAY_JITTER_MS, DEFAULT_JITTER_MS),
  };
}

// Calcula quando a resposta pode ser enviada. Com delayMs <= 0 devolve o
// próprio `now` (sem atraso). O jitter é simétrico (+/-) e limitado ao
// atraso, então o resultado nunca é anterior a `now`.
function computeSendAfter(env = process.env, now = new Date()) {
  const { delayMs, jitterMs } = replyDelayConfig(env);
  const base = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(base) || delayMs <= 0) return new Date(base);
  const effectiveJitter = Math.min(jitterMs, delayMs);
  const offset = delayMs + (Math.random() * 2 - 1) * effectiveJitter;
  return new Date(base + Math.max(0, Math.round(offset)));
}

// Grava um envio pendente na fila via o helper REST do muse-integration.
// `integrationModule` é injetável (testes); por padrão, o módulo real.
// row: { channel, recipient, text, send_after (Date ou string ISO) }.
async function enqueuePendingSend(integrationModule, row) {
  const mod = integrationModule || integration;
  const sendAfter = row.send_after instanceof Date ? row.send_after.toISOString() : String(row.send_after);
  await mod.rest(mod.cfg(), PENDING_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      channel: row.channel,
      recipient: row.recipient,
      text: row.text,
      send_after: sendAfter,
    }),
  });
  return true;
}

// Porta de entrada dos adaptadores: se o atraso está ligado (> 0),
// enfileira e devolve true; se está desligado, devolve false e o adaptador
// envia na hora, como sempre fez. Erros de gravação sobem para o chamador
// (os adaptadores tratam caindo para o envio imediato — melhor uma
// resposta rápida do que nenhuma).
async function enqueueReply(integrationModule, env, { channel, recipient, text }) {
  const { delayMs } = replyDelayConfig(env);
  if (delayMs <= 0) return false;
  await enqueuePendingSend(integrationModule, {
    channel,
    recipient,
    text,
    send_after: computeSendAfter(env),
  });
  return true;
}

module.exports = {
  PENDING_TABLE,
  DEFAULT_DELAY_MS,
  DEFAULT_JITTER_MS,
  replyDelayConfig,
  computeSendAfter,
  enqueuePendingSend,
  enqueueReply,
};
