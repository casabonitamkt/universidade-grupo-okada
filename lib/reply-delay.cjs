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
// row: { channel, recipient, text, send_after (Date ou string ISO),
//        send_as_audio?, client_name? } — send_as_audio só entra no
// corpo quando true (áudio bidirecional, 23/12/2026) e client_name só
// quando presente (porta do nome da síntese, 26/12/2026): linhas sem
// essas marcas gravam exatamente o mesmo corpo de sempre.
async function enqueuePendingSend(integrationModule, row) {
  const mod = integrationModule || integration;
  const sendAfter = row.send_after instanceof Date ? row.send_after.toISOString() : String(row.send_after);
  const body = {
    channel: row.channel,
    recipient: row.recipient,
    text: row.text,
    send_after: sendAfter,
  };
  if (row.send_as_audio) body.send_as_audio = true;
  if (row.client_name) body.client_name = String(row.client_name).slice(0, 120);
  await mod.rest(mod.cfg(), PENDING_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(body),
  });
  return true;
}

// Porta de entrada dos adaptadores: se o atraso está ligado (> 0),
// enfileira e devolve true; se está desligado, devolve false e o adaptador
// envia na hora, como sempre fez. Erros de gravação sobem para o chamador
// (os adaptadores tratam caindo para o envio imediato — melhor uma
// resposta rápida do que nenhuma).
async function enqueueReply(integrationModule, env, { channel, recipient, text, send_as_audio = false, client_name = null }) {
  const { delayMs } = replyDelayConfig(env);
  if (delayMs <= 0) return false;
  await enqueuePendingSend(integrationModule, {
    channel,
    recipient,
    text,
    send_as_audio: Boolean(send_as_audio),
    client_name: client_name || null,
    send_after: computeSendAfter(env),
  });
  return true;
}

// ---------------------------------------------------------------------------
// Despachante com juízo (item 3 da Fase 1, 18/12/2026)
// ---------------------------------------------------------------------------
// Evidência: no caso Cláudinéya (18/12), 13 respostas geradas = 13 enviadas,
// incluindo uma pergunta gerada DEPOIS de a cliente já ter respondido — a
// fila era cega: nada cancelava um envio cuja conversa já tinha andado.
// As funções abaixo dão ao despachante (api/bridge-dispatch.js) e ao
// handoff (lib/muse-bridge.cjs) o vocabulário para NÃO enviar o que ficou
// obsoleto. Convenção: recipient da fila == external_conversation_id da
// conversa em TODOS os canais (whatsapp/zappy: o telefone; instagram:
// "<accountId>:<senderId>" — verificado nos adaptadores).

// Normalização para comparação de quase-duplicata: minúsculas, sem
// acentos, sem pontuação, espaços colapsados.
function normalizeForDedup(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Quase-duplicata: textos normalizados iguais, um contido no outro, ou
// similaridade de Jaccard dos conjuntos de palavras >= 0.8.
function textsNearDuplicate(a, b) {
  const na = normalizeForDedup(a);
  const nb = normalizeForDedup(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [shorter, longer] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (shorter.length >= 20 && longer.includes(shorter)) return true;
  const setA = new Set(na.split(' '));
  const setB = new Set(nb.split(' '));
  let intersection = 0;
  for (const token of setA) if (setB.has(token)) intersection += 1;
  const union = setA.size + setB.size - intersection;
  return union > 0 && intersection / union >= 0.8;
}

// A chave da conversa de uma linha da fila é o próprio recipient.
function conversationKeyForRow(row) {
  return String(row?.recipient || '');
}

// Cancela TODOS os envios pendentes de uma conversa (usado no momento do
// handoff: nada do que estava na fila pode sair depois que a consultora
// assume — exceto o encerramento, que o adaptador enfileira DEPOIS deste
// cancelamento). Devolve quantas linhas foram canceladas. Status novo
// 'cancelled' (migration 20261218233000_bridge_pending_sends_cancelled).
async function cancelPendingSends(integrationModule, { recipients, reason = 'conversation_handed_off' } = {}) {
  const mod = integrationModule || integration;
  const config = mod.cfg();
  let cancelled = 0;
  for (const recipient of recipients || []) {
    if (!recipient) continue;
    const rows = await mod.rest(config, mod.query(PENDING_TABLE, {
      select: 'id',
      recipient: 'eq.' + recipient,
      status: 'eq.pending',
    }));
    for (const row of Array.isArray(rows) ? rows : []) {
      await mod.rest(config, PENDING_TABLE + '?id=eq.' + row.id, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'cancelled', last_error: String(reason).slice(0, 120) }),
      });
      cancelled += 1;
    }
  }
  return cancelled;
}

module.exports = {
  PENDING_TABLE,
  DEFAULT_DELAY_MS,
  DEFAULT_JITTER_MS,
  replyDelayConfig,
  computeSendAfter,
  enqueuePendingSend,
  enqueueReply,
  normalizeForDedup,
  textsNearDuplicate,
  conversationKeyForRow,
  cancelPendingSends,
};
