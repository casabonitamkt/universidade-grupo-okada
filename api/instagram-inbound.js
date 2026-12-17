'use strict';

// Receives Direct events for the configured store accounts: controlled
// pilot pairs by default, or any sender on those accounts when
// BRIDGE_INSTAGRAM_LIVE=true. No customer content is stored or logged.
const { createHmac, createHash, timingSafeEqual } = require('node:crypto');
const { configuredPilotPairs } = require('../lib/instagram-pilot.cjs');
const MAX_BODY = 256 * 1024;
const ACCOUNT_ID = /^\d{1,30}$/;

// Item de DM com anexo de ÁUDIO de voz (attachments type 'audio'/'voice'):
// é item VÁLIDO desde 17/12/2026, mesmo quando vem sem mid — antes caía em
// signed_unsupported_message e a conversa morria em silêncio. Mesma regra
// do adaptador (lib/instagram-bridge.cjs).
function hasAudioAttachment(message) {
  const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
  return attachments.some(a => a && (a.type === 'audio' || a.type === 'voice'));
}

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
  const logDelivery = (reason, detail) => {
    if (req.method === 'POST') console.info('instagram_webhook_delivery', reason, detail || '');
  };
  const env = process.env;
  if (env.INSTAGRAM_WEBHOOK_ENABLED !== 'true') {
    logDelivery('disabled');
    return res.status(503).end();
  }

  const pairs = configuredPilotPairs(env);
  const secret = env.INSTAGRAM_APP_SECRET;
  if(!secret||!env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN||!pairs.length||pairs.some(({account,tester})=>
    !ACCOUNT_ID.test(account||'')||!ACCOUNT_ID.test(tester||'')||account===tester)||
    new Set(pairs.map(({account})=>account)).size!==pairs.length){
    logDelivery('configuration_invalid');
    return res.status(503).end();
  }

  if (req.method === 'GET') {
    const query = req.query || {};
    if (query['hub.mode'] !== 'subscribe' ||
      !sameToken(query['hub.verify_token'], env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN)) return res.status(403).end();
    const challenge = query['hub.challenge'];
    if (typeof challenge !== 'string' || !/^\d{1,64}$/.test(challenge)) return res.status(400).end();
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
  const entries = event?.object === 'instagram' && Array.isArray(event.entry) ? event.entry : [];
  // Modo ao vivo (BRIDGE_INSTAGRAM_LIVE=true): qualquer remetente que fale
  // com uma das contas configuradas casa com o par da conta. Sem a flag,
  // só casa o remetente de teste pareado (comportamento original).
  const live = env.BRIDGE_INSTAGRAM_LIVE === 'true';
  let matched=false;
  for(const {account,tester,label} of pairs){
    const received=entries.some(entry=>entry?.id===account&&Array.isArray(entry.messaging)&&
      entry.messaging.some(item=>item?.recipient?.id===account&&
        (typeof item.message?.mid==='string'||hasAudioAttachment(item.message))&&!item.message.is_echo&&
        (live?ACCOUNT_ID.test(item?.sender?.id||''):item?.sender?.id===tester)));
    if(received){
      matched=true;
      console.info(live?'instagram_live_direct_received':'instagram_internal_direct_received',label);
    }
  }
  if(matched){
    // Ponte do pré-atendimento (Direct): nasce desligada e restrita aos
    // remetentes de teste; com BRIDGE_INSTAGRAM_LIVE=true o adaptador
    // atende clientes reais nas contas configuradas. Nunca quebra o
    // receptor.
    try {
      const { maybeInstagramBridgeReply } = require('../lib/instagram-bridge.cjs');
      const bridgeStatus = await maybeInstagramBridgeReply(event);
      console.info('instagram_bridge_result', bridgeStatus);
    } catch {
      console.error('instagram_bridge_failed', 'adapter_error');
    }
  }
  // Comentários (lib/instagram-comments.cjs): eventos chegam em
  // entry[].changes[] com field === 'comments', separados do Direct.
  // O receptor só chama o módulo com BRIDGE_INSTAGRAM_COMMENTS_ENABLED=true
  // (e o módulo também nasce em dry-run: classifica e registra, sem enviar).
  // Nunca quebra o receptor nem o fluxo de Direct acima.
  let commentsHandled=false;
  if(env.BRIDGE_INSTAGRAM_COMMENTS_ENABLED==='true'){
    try {
      const { maybeHandleComment } = require('../lib/instagram-comments.cjs');
      const commentsStatus = await maybeHandleComment(event, env);
      if(commentsStatus!=='no_comment_items'&&commentsStatus!=='disabled'){
        commentsHandled=true;
        console.info('instagram_comments_result', commentsStatus);
      }
    } catch {
      console.error('instagram_comments_failed', 'handler_error');
    }
  }
  if(!matched&&!commentsHandled){
    // Diagnostic categories only: never log message content or raw identifiers.
    if(!entries.length)logDelivery('signed_without_instagram_entries');
    else {
      const known = entries.filter(entry=>pairs.some(pair=>entry?.id===pair.account));
      if(!known.length)logDelivery('signed_unknown_account');
      else {
        const items = known.flatMap(entry=>Array.isArray(entry.messaging)?
          entry.messaging.map(item=>({item,pair:pairs.find(pair=>pair.account===entry.id)})):[]);
        const valid = items.filter(({item,pair})=>item?.recipient?.id===pair.account &&
          typeof item?.sender?.id==='string' && ACCOUNT_ID.test(item.sender.id) &&
          (typeof item?.message?.mid==='string' || hasAudioAttachment(item.message)) && !item.message.is_echo);
        if(valid.length)logDelivery('signed_unauthorized_sender', valid.map(({item,pair})=>pair.label+':'+item.sender.id).join(','));
        else logDelivery('signed_unsupported_message', known.map(entry=>entry.id).join(','));
      }
    }
  }
  return res.status(204).end();
};

