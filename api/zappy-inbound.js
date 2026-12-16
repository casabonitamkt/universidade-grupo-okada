'use strict';
// Recepção unilateral Zappy -> CRM piloto. Nunca envia WhatsApp nem altera esquema/RLS.
// ATIVAÇÃO: somente Vercel, flag explícita e segredos reais configurados no servidor.
const { createHmac, timingSafeEqual } = require('node:crypto');

const MAX_BODY = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function verifySignature(raw, signature, secret) {
  if (!secret || typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const provided = Buffer.from(signature.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(raw).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
function isGroupMessage(payload) {
  const message = payload.message || {};
  const chats = [message.from, message.to, message.chat, message.remote_jid, payload.to, payload.chat, payload.remote_jid];
  return payload.is_group === true || Boolean(message.is_group) ||
    chats.some(chat => typeof chat === 'string' && chat.trim().endsWith('@g.us'));
}
function eventTime(...candidates) {
  for (const value of candidates) {
    if (!value || (typeof value !== 'string' && typeof value !== 'number')) continue;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric <= 1000000000) continue;
    const timestamp = Number.isFinite(numeric)
      ? new Date(numeric < 100000000000 ? numeric * 1000 : numeric).getTime()
      : Date.parse(value);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return new Date().toISOString();
}
function normalizeEvent(event, expectedInstance) {
  if (!event || !['message.received','message.sent'].includes(event.event)) return null;
  const p = event.payload || {}, m = p.message || {};
  if (p.instance_id !== expectedInstance || isGroupMessage(p)) return null;
  const sent = event.event === 'message.sent';
  const hasConfirmedText = sent && p.type === 'text' && typeof p.content === 'string' && Boolean(p.content.trim());
  const nestedText = typeof m.text === 'string' ? m.text : null;
  // O conteúdo confirmado em message.sent pode vir com um espelho incompleto.
  const useConfirmedText = hasConfirmedText && (m.type === 'unknown' || !nestedText?.trim());
  const rawKind = useConfirmedText && m.type === 'unknown' ? 'text' : m.type || p.type;
  if (rawKind === 'protocol') return null;
  const outbound = m.is_from_me === true || sent;
  const rawMessageId = sent ? (p.message_id || m.id) : m.id;
  if (typeof rawMessageId !== 'string' || !/^[\w.-]{1,128}$/.test(rawMessageId)) return null;
  // En message.sent, Zappy coloca message_id, to, type e content diretamente em payload.
  // Em message.received, os mesmos dados ficam em payload.message.
  function phoneNumber(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{10,15})(?:@s\.whatsapp\.net|@c\.us)?$/.exec(value.trim());
    return match ? match[1] : null;
  }
  // A mensagem própria sincronizada pelo dispositivo pode identificar o destinatário em chat.
  const contact = (outbound
    ? [p.to, m.recipient_pn, m.to, m.chat, m.remote_jid, p.chat]
    : [m.sender_pn, m.from, m.chat]
  ).map(phoneNumber).find(Boolean);
  if (!contact) return null;
  const kind = typeof rawKind === 'string' ? rawKind.slice(0, 32) : 'unknown';
  const rawBody = kind === 'text'
    ? (useConfirmedText ? p.content : nestedText ?? p.content)
    : (typeof m.caption === 'string' ? m.caption : p.caption);
  const body = typeof rawBody === 'string' ? rawBody.slice(0, kind === 'text' ? 10000 : 2000) : '';
  const rawName = m.filename || p.filename;
  const mediaName = typeof rawName === 'string' ? rawName.slice(0, 180) : null;
  let mediaDownload = null;
  if (['image','audio','video','document','sticker'].includes(kind) &&
      typeof m.direct_path === 'string' && m.direct_path.startsWith('/') && m.direct_path.length <= 4096 &&
      typeof m.media_key === 'string' && m.media_key.length > 0 && m.media_key.length <= 1024) {
    mediaDownload = {
      direct_path:m.direct_path,media_key:m.media_key,
      file_sha256:typeof m.file_sha256 === 'string' ? m.file_sha256.slice(0,512) : null,
      file_enc_sha256:typeof m.file_enc_sha256 === 'string' ? m.file_enc_sha256.slice(0,512) : null,
      url:typeof m.url === 'string' ? m.url.slice(0,4096) : null
    };
  }
  // For outbound events the push name belongs to the sender, not the lead.
  const customerName = !outbound && typeof m.push_name === 'string' ? m.push_name.trim().slice(0, 100) : '';
  return {
    phone: contact, direction: outbound ? 'saida' : 'entrada',
    name: customerName || 'Cliente',
    messageId: rawMessageId, instanceId: p.instance_id, kind, body, mediaName, mediaDownload,
    mimeType:typeof (m.mimetype || p.mime_type) === 'string' ? (m.mimetype || p.mime_type).slice(0,128) : null,
    mediaLength:Number.isFinite(Number(m.file_length || p.file_length)) && Number(m.file_length || p.file_length) >= 0 && Number(m.file_length || p.file_length) <= 52428800
      ? Number(m.file_length || p.file_length) : null,
    eventAt: eventTime(m.timestamp, p.timestamp, event.timestamp)
  };
}
function phoneFormat(value) {
  if (typeof value !== 'string') return 'missing';
  if (/^\d{10,15}$/.test(value)) return 'digits';
  if (/^\d{10,15}@s\.whatsapp\.net$/.test(value)) return 'pn_jid';
  if (/^\d{10,15}@c\.us$/.test(value)) return 'c_us';
  if (/^\d+@lid$/.test(value)) return 'lid';
  if (value.endsWith('@g.us')) return 'group';
  return 'other';
}
function typeFormat(value) {
  if (value == null || value === '') return 'missing';
  if (value === 'unknown') return 'unknown';
  return typeof value === 'string' ? 'other_string' : 'non_string';
}
function describeUnknownType(payload) {
  const message = payload.message || {};
  const hasText = value => typeof value === 'string' && Boolean(value.trim());
  return {
    message_type: typeFormat(message.type),
    payload_type: typeFormat(payload.type),
    message_has_text: hasText(message.text),
    payload_has_text: hasText(payload.content),
    has_media_metadata: hasText(message.direct_path) && hasText(message.media_key)
  };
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
async function supabase(path, options, config) {
  const response = await fetch(config.url + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: config.key, Authorization: 'Bearer ' + config.key,
      'Content-Type': 'application/json', ...options?.headers
    },
    signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) { const error = new Error('crm_storage_error_' + response.status); error.status = response.status; throw error; }
  // PostgREST pode responder HTTP 201 com corpo vazio quando Prefer: return=minimal.
  // A gravação já foi concluída; não tentar JSON.parse() de uma resposta vazia.
  const prefer = options?.headers?.Prefer || '';
  if (response.status === 204 || /(?:^|,)\s*return=minimal(?:,|$)/i.test(prefer)) return [];
  return response.json();
}
async function findLead(message, config) {
  return supabase('crm_pilot_leads?' + new URLSearchParams({
    select: 'id,owner_consultant_id', source: 'eq.zapi', phone: 'eq.' + message.phone, limit: '1'
  }), { method: 'GET' }, config);
}
function assertOwner(lead, config) {
  if (!lead || lead.owner_consultant_id !== config.owner) throw new Error('crm_owner_mismatch');
  return lead.id;
}
async function findMessage(message, config) {
  return supabase('crm_pilot_messages?' + new URLSearchParams({
    select: 'id,lead_id,direction,kind', source: 'eq.zapi', instance_id: 'eq.' + message.instanceId,
    external_message_id: 'eq.' + message.messageId, limit: '1'
  }), { method: 'GET' }, config);
}
async function completeUnknownMessage(record, message, leadId, config) {
  const hasConfirmedText = message.kind === 'text' && message.body.trim().length > 0;
  if ((!hasConfirmedText && !message.mediaDownload) || record.kind !== 'unknown' ||
      record.lead_id !== leadId || record.direction !== message.direction) return 'duplicate';
  // A later event can confirm the text or media of the original message.
  const changed = await supabase('crm_pilot_messages?' + new URLSearchParams({
    id: 'eq.' + record.id, lead_id: 'eq.' + leadId, direction: 'eq.' + message.direction,
    kind: 'eq.unknown', select: 'id'
  }), {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      kind: message.kind,
      ...(message.mediaName ? { media_name: message.mediaName } : {}),
      ...(message.body ? { body: message.body } : {})
    })
  }, config);
  return changed.length ? 'enriched' : 'duplicate';
}
async function persistMediaMetadata(message, config, leadId) {
  if (!message.mediaDownload) return;
  const [record] = await findMessage(message, config);
  if (!record?.id) throw new Error('crm_media_message_missing');
  if (record.lead_id !== leadId || record.direction !== message.direction || record.kind !== message.kind) return;
  // Nunca expor download_metadata no frontend. RLS bloqueia anon/authenticated.
  // O upsert atualiza só as colunas enviadas. Um eco parcial pode omitir esses campos.
  await supabase('crm_pilot_media?on_conflict=message_id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      message_id: record.id,
      media_type: message.kind,
      ...(message.mimeType ? { mime_type: message.mimeType } : {}),
      ...(message.mediaName ? { filename: message.mediaName } : {}),
      ...(message.mediaLength !== null ? { file_length: message.mediaLength } : {}),
      download_metadata: message.mediaDownload
    })
  }, config);
}
async function persist(message, config) {
  const leads = await findLead(message, config);
  let leadId;
  if (leads.length) {
    // A chave unica no banco e (source,phone), nao inclui consultor.
    // Nunca reassociar silenciosamente um contato de outro consultor.
    leadId = assertOwner(leads[0], config);
  } else {
    try {
      const inserted = await supabase('crm_pilot_leads', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          source: 'zapi', phone: message.phone, display_name: message.name,
          store: 'Casa Bonita - piloto', owner_consultant_id: config.owner, stage: 'novo'
        })
      }, config);
      leadId = assertOwner(inserted[0], config);
    } catch (error) {
      if (error.status !== 409) throw error;
      // Outro evento pode ter criado o mesmo lead; confirmar proprietario.
      const concurrent = await findLead(message, config);
      leadId = assertOwner(concurrent[0], config);
    }
  }
  const [existing] = await findMessage(message, config);
  if (existing) return { leadId, status: await completeUnknownMessage(existing, message, leadId, config) };
  try {
    await supabase('crm_pilot_messages', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        lead_id: leadId, source: 'zapi', instance_id: message.instanceId,
        external_message_id: message.messageId, direction: message.direction,
        kind: message.kind, body: message.body, media_name: message.mediaName, event_at: message.eventAt
      })
    }, config);
  } catch (error) {
    if (error.status !== 409) throw error;
    // UNIQUE(source,instance_id,external_message_id) impede duplicata em corrida.
    const [concurrent] = await findMessage(message, config);
    if (!concurrent) throw error;
    return { leadId, status: await completeUnknownMessage(concurrent, message, leadId, config) };
  }
  return { leadId, status: 'stored' };
}
function webhookOrigin(requestUrl = '') {
  const query = requestUrl.split('?')[1] || '';
  return /(?:^|&)origem=(cima|baixo)(?:&|$)/.exec(query)?.[1] || 'sem_identificador';
}

module.exports = async function handler(req, res) {
  // The URL label is diagnostic only. Authentication still uses the HMAC.
  const webhook_origin = webhookOrigin(req.url);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const env = process.env;
  if (!['production', 'preview'].includes(env.VERCEL_ENV) || env.ZAPPY_INBOUND_ENABLED !== 'true') {
    console.warn('zappy_inbound_disabled');
    return res.status(503).json({ error: 'inbound_disabled' });
  }
  const config = {
    url: env.SUPABASE_URL?.replace(/\/$/, ''), key: env.SUPABASE_SERVICE_ROLE_KEY,
    owner: env.CRM_THIAGO_USER_ID, instance: env.ZAPPY_INSTANCE_ID,
    secret: env.ZAPPY_WEBHOOK_SECRET
  };
  if (!config.url?.startsWith('https://') || !config.key || !UUID.test(config.owner || '') ||
      !config.instance || !config.secret) {
    console.error('zappy_inbound_not_configured');
    return res.status(503).json({ error: 'inbound_not_configured' });
  }
  let raw;
  try { raw = await readRaw(req); } catch { console.warn('zappy_inbound_body_read_failed'); return res.status(413).json({ error: 'body_too_large' }); }
  if (!raw.length) console.warn('zappy_inbound_empty_body');
  if (!verifySignature(raw, req.headers['x-webhook-signature'], config.secret)) {
    // Diagnóstico sem revelar segredo, assinatura, corpo, número ou mensagem.
    const signature = req.headers['x-webhook-signature'];
    const signatureFormatOk = typeof signature === 'string' && /^sha256=[0-9a-f]{64}$/i.test(signature);
    let signatureMatchesReserializedJson = false;
    try {
      if (signatureFormatOk) {
        const normalized = Buffer.from(JSON.stringify(JSON.parse(raw.toString('utf8'))), 'utf8');
        signatureMatchesReserializedJson = verifySignature(normalized, signature, config.secret);
      }
    } catch (_) { /* JSON inválido continua não autenticado */ }
    // Diferenciar eventos recentes de retries antigos sem expor dados do cliente.
    let age_bucket = 'unknown';
    try {
      const envelope = JSON.parse(raw.toString('utf8'));
      const eventSeconds = Number(envelope.timestamp);
      const eventMs = Number.isFinite(eventSeconds) && eventSeconds > 1000000000 && eventSeconds < 10000000000
        ? eventSeconds * 1000
        : Date.parse(envelope.payload?.message?.timestamp || '');
      if (Number.isFinite(eventMs)) {
        const diff = Date.now() - eventMs;
        age_bucket = diff < -60000 ? 'future' : diff <= 120000 ? 'fresh_2m'
          : diff <= 900000 ? 'recent_15m' : 'old_over_15m';
      }
    } catch (_) { /* não autenticado; nunca logar o payload */ }
    console.warn('zappy_inbound_invalid_signature', {
      webhook_origin,
      // Apenas sinais de formatação; nunca registrar valor, tamanho ou hash do segredo.
      secret_outer_whitespace: config.secret !== config.secret.trim(),
      secret_wrapping_quotes: /^(?:"[\s\S]*"|'[\s\S]*')$/.test(config.secret),
      secret_is_variable_name: config.secret === 'ZAPPY_WEBHOOK_SECRET',
      event_age_bucket: age_bucket,
      signature_present: Boolean(signature),
      signature_format_ok: signatureFormatOk,
      signature_matches_reserialized_json: signatureMatchesReserializedJson,
      content_length_matches: typeof req.headers['content-length'] === 'string'
        ? Number(req.headers['content-length']) === raw.length : null,
      empty_body: raw.length === 0
    });
    return res.status(401).json({ error: 'invalid_signature' });
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { console.warn('zappy_inbound_invalid_json'); return res.status(400).json({ error: 'invalid_json' }); }
  if (event?.payload?.instance_id !== config.instance) {
    console.warn('zappy_inbound_wrong_instance');
    return res.status(403).json({ error: 'wrong_instance' });
  }
  if (event.event === 'message.ack') {
    // A confirmação traz os sinalizadores em payload, fora de payload.message.
    const {is_from_me, is_group, chat} = event.payload;
    const group = is_group === true || phoneFormat(chat) === 'group' ? true : is_group === false ? false : null;
    console.info('zappy_inbound_ignored_event', {
      webhook_origin, event_type: event.event,
      is_from_me: typeof is_from_me === 'boolean' ? is_from_me : null, group
    });
    return res.status(204).end();
  }
  if (event.event === 'connection.update') {
    const {status} = event.payload;
    const recognized = ['connected','connecting','disconnected','logged_out','banned'].includes(status);
    console.info('zappy_inbound_ignored_event', {
      webhook_origin, event_type: event.event, connection_status: recognized ? status : 'unknown'
    });
    return res.status(204).end();
  }
  // Outros eventos autenticados são ignorados; não há resposta automática nem download de mídia.
  if (!['message.received','message.sent'].includes(event.event)) {
    console.info('zappy_inbound_ignored_event', { webhook_origin, event_type: typeof event.event === 'string' && /^[a-z.]{1,40}$/.test(event.event) ? event.event : 'other', is_from_me: event.payload?.message?.is_from_me === true });
    return res.status(204).end();
  }
  const logContext = { webhook_origin, event_type: event.event };
  if (event.event === 'message.sent') {
    // Classify only the source reported by Zappy in the authenticated message.sent event.
    const source = event.payload.source;
    logContext.send_source = source === 'api' || source === 'device' ? source : 'unknown';
  }
  const message = normalizeEvent(event, config.instance);
  if (!message) {
    const group = isGroupMessage(event.payload);
    const rawMessage = event.payload.message;
    console[group ? 'info' : 'warn']('zappy_inbound_ignored_message', {
      ...logContext, group,
      outbound: rawMessage?.is_from_me === true || event.event === 'message.sent',
      has_sender_pn: Boolean(rawMessage?.sender_pn),
      has_recipient_pn: Boolean(rawMessage?.recipient_pn),
      from_format: phoneFormat(rawMessage?.from),
      to_format: phoneFormat(rawMessage?.to),
      chat_format: phoneFormat(rawMessage?.chat)
    });
    return res.status(204).end();
  }
  try {
    const { leadId, status } = await persist(message, config);
    await persistMediaMetadata(message, config, leadId);
    const kindDiagnostic = message.kind === 'unknown' ? { unknown_type: describeUnknownType(event.payload) } : {};
    console.info('zappy_inbound_persisted', { ...logContext, ...kindDiagnostic, status, direction: message.direction, kind: message.kind });
    return res.status(200).json({ received: true, status });
  } catch (error) {
    // Sem log de mensagens, telefones ou credenciais. 503 permite retry pelo provedor.
    console.error('zappy_inbound_storage_failed', error.message);
    return res.status(503).json({ error: 'storage_unavailable' });
  }
};
module.exports.verifySignature = verifySignature;
module.exports.normalizeEvent = normalizeEvent;

