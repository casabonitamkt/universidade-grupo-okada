'use strict';

// Receptor do webhook da WhatsApp Cloud API (número oficial da loja).
// Nasce desligado (WHATSAPP_WEBHOOK_ENABLED) e o adaptador da ponte nasce
// restrito aos telefones de teste. Nenhum conteúdo de cliente é registrado.
const { createHmac, createHash, timingSafeEqual } = require('node:crypto');
// 4 MB: os payloads de history da coexistência (180 dias) podem trazer
// milhares de mensagens num único webhook. O fluxo do número oficial usa
// corpos pequenos e não muda com este limite maior.
const MAX_BODY = 4 * 1024 * 1024;

function sameToken(actual, expected) {
  if (typeof actual !== 'string' || actual.length > 512) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY) throw new RangeError('body_too_large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const logDelivery = reason => {
    if (req.method === 'POST') console.info('whatsapp_cloud_webhook_delivery', reason);
  };
  const env = process.env;
  if (env.WHATSAPP_WEBHOOK_ENABLED !== 'true') {
    logDelivery('disabled');
    return res.status(503).end();
  }

  // O segredo é o do app "Casa Bonita CRM" (o mesmo do Direct); a variável
  // própria tem prioridade e o fallback evita duplicar o segredo na Vercel.
  const secret = env.WHATSAPP_APP_SECRET || env.INSTAGRAM_APP_SECRET;
  if (!secret || !env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || !/^\d{5,30}$/.test(env.WHATSAPP_PHONE_NUMBER_ID || '')) {
    logDelivery('configuration_invalid');
    return res.status(503).end();
  }

  if (req.method === 'GET') {
    const query = req.query || {};
    if (query['hub.mode'] !== 'subscribe' ||
      !sameToken(query['hub.verify_token'], env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)) return res.status(403).end();
    const challenge = query['hub.challenge'];
    if (typeof challenge !== 'string' || challenge.length > 128) return res.status(400).end();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).end(challenge);
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).end();
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (error) {
    logDelivery('body_unreadable');
    return res.status(error instanceof RangeError ? 413 : 400).end();
  }
  const signature = req.headers['x-hub-signature-256'];
  if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
    logDelivery('signature_missing_or_malformed');
    return res.status(401).end();
  }
  const expected = createHmac('sha256', secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) {
    logDelivery('signature_mismatch');
    return res.status(401).end();
  }

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    logDelivery('json_invalid');
    return res.status(400).end();
  }

  const { extractItems } = require('../lib/whatsapp-cloud-bridge.cjs');
  const items = extractItems(event, env);
  if (items.length) {
    console.info('whatsapp_cloud_message_received', items.length);
    try {
      const { maybeWhatsAppCloudReply } = require('../lib/whatsapp-cloud-bridge.cjs');
      const bridgeStatus = await maybeWhatsAppCloudReply(event, env);
      console.info('whatsapp_cloud_bridge_result', bridgeStatus);
    } catch {
      console.error('whatsapp_cloud_bridge_failed', 'adapter_error');
    }
  } else {
    logDelivery('signed_without_actionable_messages');
  }

  // Coexistência das consultoras (Fase 0): roteador multicanal por
  // metadata.phone_number_id. Este gancho roda DEPOIS do fluxo do número
  // oficial, sem alterá-lo: o módulo lib/consultant-coexistence.cjs só
  // ingere os campos dos números cadastrados em crm_consultant_channels,
  // atrás da flag BRIDGE_CONSULTANT_COEX_ENABLED (desligada por padrão —
  // sem a flag, devolve 'disabled' sem tocar em rede nem em banco) e é
  // SÓ-INGESTÃO: nunca responde nesses números.
  try {
    const coex = require('../lib/consultant-coexistence.cjs');
    const coexStatus = await coex.maybeIngestConsultantEvent(event, env);
    if (coexStatus !== 'disabled' && coexStatus !== 'no_consultant_items') {
      console.info('whatsapp_consultant_coex_result', coexStatus);
    }
  } catch {
    console.error('whatsapp_consultant_coex_failed', 'adapter_error');
  }
  return res.status(200).end();
};
