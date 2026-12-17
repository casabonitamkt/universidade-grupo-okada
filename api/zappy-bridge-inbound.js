'use strict';
// Receptor Zappy DEDICADO à instância do número oficial (migração do
// 44 9133-1133 para a ponte do pré-atendimento).
//
// Por que um receptor separado: o /api/zappy-inbound é o receptor do
// piloto do Thiago — ele grava tudo no CRM piloto dele e rejeita qualquer
// instância que não seja a dele. As mensagens do número oficial NÃO podem
// passar por lá. Este receptor não grava nada em tabela nenhuma: só valida
// a assinatura, normaliza o evento e entrega ao adaptador da ponte
// (lib/zappy-bridge.cjs), que decide entre modo teste e modo ao vivo.
//
// NASCE INERTE: sem BRIDGE_ZAPPY_INSTANCE_ID e BRIDGE_ZAPPY_WEBHOOK_SECRET
// configurados de verdade (valor 'PENDENTE' não conta), responde 503 e não
// processa nada. Quem responde ao cliente é sempre o adaptador, com os
// gates dele (allowlist no modo teste; BRIDGE_WHATSAPP_LIVE no ao vivo).
const { verifySignature, normalizeEvent } = require('./zappy-inbound.js');
const { maybeBridgeReply } = require('../lib/zappy-bridge.cjs');

const MAX_BODY = 256 * 1024;

function configuredValue(value) {
  const text = String(value || '').trim();
  return text && text !== 'PENDENTE' ? text : '';
}

async function readRaw(req) {
  const parts = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('too_large');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const env = process.env;
  const instanceId = configuredValue(env.BRIDGE_ZAPPY_INSTANCE_ID);
  const hookSecret = configuredValue(env.BRIDGE_ZAPPY_WEBHOOK_SECRET);
  if (!instanceId || !hookSecret) {
    console.warn('zappy_bridge_inbound_not_configured');
    return res.status(503).json({ error: 'bridge_inbound_not_configured' });
  }
  let raw;
  try { raw = await readRaw(req); } catch { console.warn('zappy_bridge_inbound_body_read_failed'); return res.status(413).json({ error: 'body_too_large' }); }
  if (!verifySignature(raw, req.headers['x-webhook-signature'], hookSecret)) {
    console.warn('zappy_bridge_inbound_invalid_signature');
    return res.status(401).json({ error: 'invalid_signature' });
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { console.warn('zappy_bridge_inbound_invalid_json'); return res.status(400).json({ error: 'invalid_json' }); }
  if (event?.payload?.instance_id !== instanceId) {
    console.warn('zappy_bridge_inbound_wrong_instance');
    return res.status(403).json({ error: 'wrong_instance' });
  }
  if (!['message.received', 'message.sent'].includes(event.event)) {
    return res.status(204).end();
  }
  const message = normalizeEvent(event, instanceId);
  if (!message) return res.status(204).end();
  // O adaptador nunca lança; a proteção extra garante que o webhook da
  // instância oficial jamais responda erro por causa da ponte.
  let bridgeStatus = 'failed';
  try {
    bridgeStatus = await maybeBridgeReply(message);
  } catch {
    console.error('zappy_bridge_inbound_adapter_error');
  }
  console.info('zappy_bridge_inbound_result', { status: bridgeStatus, direction: message.direction, kind: message.kind });
  return res.status(200).json({ received: true, bridge: bridgeStatus });
};
module.exports.configuredValue = configuredValue;
