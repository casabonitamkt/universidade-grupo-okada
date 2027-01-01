'use strict';
// Recepção unilateral Zappy -> CRM piloto. Nunca envia WhatsApp nem altera esquema/RLS.
// ATIVAÇÃO: somente Vercel, flag explícita e segredos reais configurados no servidor.
//
// MULTI-INSTÂNCIA (18/12/2026): além da instância legada do piloto (Thiago,
// envs ZAPPY_INSTANCE_ID/CRM_THIAGO_USER_ID/ZAPPY_WEBHOOK_SECRET, store
// 'Casa Bonita - piloto'), o receptor aceita rotas de consultoras via env
// ZAPPY_INSTANCE_ROUTES (JSON: instance_id -> { owner, store, secret? }).
// Rotas adicionais podem vir de ZAPPY_INSTANCE_ROUTES_EXTRA (mesmo formato);
// em conflito, a principal prevalece.
// Rota de consultora é INGESTÃO PURA: grava lead/mensagens com o owner e a
// store da rota e NUNCA chama a ponte (maybeBridgeReply) — quem responde a
// cliente é a própria consultora, no app dela. A rota legada mantém o
// comportamento histórico, inclusive a ponte no modo teste.
const { createHmac, timingSafeEqual } = require('node:crypto');
const { maybeBridgeReply } = require('../lib/zappy-bridge.cjs');

const MAX_BODY = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEGACY_STORE = 'Casa Bonita - piloto';
const DEFAULT_CONSULTANT_STORE = 'Casa Bonita';
const MEDIA_KINDS = new Set(['image', 'audio', 'video', 'document', 'sticker']);

// Monta o mapa instance_id -> rota a partir das envs. Entradas inválidas
// são ignoradas (com aviso sem dados sensíveis) sem derrubar as demais.
// A rota legada é registrada por último: se um instance_id aparecer nas
// duas configurações, vale o comportamento legado (piloto intacto).
function parseInstanceRoutes(env = process.env) {
  const routes = new Map();
  // EXTRA entra primeiro: em conflito de instance_id, vale a rota principal
  // (ZAPPY_INSTANCE_ROUTES). O EXTRA permite adicionar rotas novas sem
  // reler/reescrever o valor sensivel da env principal (21/12/2026).
  for (const rawRoutes of [env.ZAPPY_INSTANCE_ROUTES_EXTRA, env.ZAPPY_INSTANCE_ROUTES]) {
  if (typeof rawRoutes === 'string' && rawRoutes.trim()) {
    let parsed = null;
    try { parsed = JSON.parse(rawRoutes); } catch { console.warn('zappy_routes_invalid_json'); }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [instanceId, entry] of Object.entries(parsed)) {
        if (!instanceId || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
          console.warn('zappy_route_invalid_entry');
          continue;
        }
        if (!UUID.test(entry.owner || '')) {
          console.warn('zappy_route_invalid_owner');
          continue;
        }
        const secret = typeof entry.secret === 'string' && entry.secret
          ? entry.secret
          : (typeof env.ZAPPY_WEBHOOK_SECRET === 'string' ? env.ZAPPY_WEBHOOK_SECRET : '');
        if (!secret) {
          console.warn('zappy_route_missing_secret');
          continue;
        }
        const store = typeof entry.store === 'string' && entry.store.trim()
          ? entry.store.trim().slice(0, 80)
          : DEFAULT_CONSULTANT_STORE;
        routes.set(instanceId, {
          instance: instanceId, owner: entry.owner, store, secret,
          kind: 'consultant', bridgeReply: false
        });
      }
    }
  }
  }
  if (env.ZAPPY_INSTANCE_ID && UUID.test(env.CRM_THIAGO_USER_ID || '') && env.ZAPPY_WEBHOOK_SECRET) {
    routes.set(env.ZAPPY_INSTANCE_ID, {
      instance: env.ZAPPY_INSTANCE_ID, owner: env.CRM_THIAGO_USER_ID,
      store: LEGACY_STORE, secret: env.ZAPPY_WEBHOOK_SECRET,
      kind: 'legacy', bridgeReply: true
    });
  }
  return routes;
}
function resolveInstanceRoute(env, instanceId) {
  if (typeof instanceId !== 'string' || !instanceId) return null;
  return parseInstanceRoutes(env).get(instanceId) || null;
}

function verifySignature(raw, signature, secret) {
  if (!secret || typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const provided = Buffer.from(signature.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(raw).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
function normalizeEvent(event, expectedInstance) {
  if (!event || !['message.received','message.sent'].includes(event.event)) return null;
  const p = event.payload || {}, m = p.message || {};
  if (p.instance_id !== expectedInstance || m.is_group) return null;
  const sent = event.event === 'message.sent';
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
  if (!contact || [m.from,m.to,p.to].some(x => typeof x === 'string' && x.endsWith('@g.us'))) return null;
  const nestedText = typeof m.text === 'string' ? m.text : null;
  // A confirmação pode vir em message.sent ou no eco do próprio aplicativo.
  const confirmedText = typeof p.content === 'string' && p.content.trim() ? p.content : nestedText;
  const useConfirmedText = outbound && p.type === 'text' && confirmedText?.trim() &&
    (!m.type || m.type === 'unknown' || (m.type === 'text' && !nestedText?.trim()));
  const hasMediaDownload = typeof m.direct_path === 'string' && m.direct_path.startsWith('/') && m.direct_path.length <= 4096 &&
    typeof m.media_key === 'string' && m.media_key.trim() && m.media_key.length <= 1024;
  const useConfirmedMedia = outbound && m.type === 'unknown' && MEDIA_KINDS.has(p.type) && hasMediaDownload;
  const rawKind = useConfirmedText || useConfirmedMedia ? p.type : m.type || p.type;
  const kind = typeof rawKind === 'string' ? rawKind.slice(0, 32) : 'unknown';
  // A confirmação pode trazer a legenda no evento mesmo com a mensagem interna vazia.
  const nestedCaption = typeof m.caption === 'string' ? m.caption : null;
  const caption = outbound && !nestedCaption?.trim() ? p.caption : nestedCaption ?? p.caption;
  const rawBody = kind === 'text'
    ? (useConfirmedText ? confirmedText : nestedText ?? p.content)
    : caption;
  const body = typeof rawBody === 'string' ? rawBody.slice(0, kind === 'text' ? 10000 : 2000) : '';
  const rawName = m.filename || p.filename;
  const mediaName = typeof rawName === 'string' ? rawName.slice(0, 180) : null;
  let mediaDownload = null;
  if (MEDIA_KINDS.has(kind) && hasMediaDownload) {
    mediaDownload = {
      direct_path:m.direct_path,media_key:m.media_key,
      file_sha256:typeof m.file_sha256 === 'string' ? m.file_sha256.slice(0,512) : null,
      file_enc_sha256:typeof m.file_enc_sha256 === 'string' ? m.file_enc_sha256.slice(0,512) : null,
      url:typeof m.url === 'string' ? m.url.slice(0,4096) : null
    };
  }
  // O eco parcial pode trazer um campo inválido junto de um horário válido em outro nível.
  const timestamp = [m.timestamp, p.timestamp, event.timestamp].map(value => {
    if (typeof value !== 'number' && typeof value !== 'string') return NaN;
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return Date.parse(value);
    if (numeric <= 1000000000) return NaN;
    return new Date(numeric < 100000000000 ? numeric * 1000 : numeric).getTime();
  }).find(Number.isFinite);
  // Um eco parcial pode trazer zero no lugar do tamanho. Só grave um tamanho confirmado.
  const mediaLength = [m.file_length, p.file_length]
    .filter(value => typeof value === 'number' || typeof value === 'string')
    .map(Number)
    .find(length => Number.isSafeInteger(length) && length > 0 && length <= 52428800) ?? null;
  // Campos vazios de um eco parcial não substituem o formato confirmado.
  const mimeType = [m.mimetype, p.mime_type].find(value => typeof value === 'string' && value.trim());
  // For outbound events the push name belongs to the sender, not the lead.
  const customerName = !outbound && typeof m.push_name === 'string' ? m.push_name.trim().slice(0, 100) : '';
  return {
    phone: contact, direction: outbound ? 'saida' : 'entrada',
    name: customerName || 'Cliente',
    messageId: rawMessageId, instanceId: p.instance_id, kind, body, mediaName, mediaDownload,
    mimeType: mimeType?.trim().slice(0, 128) ?? null,
    mediaLength,
    eventAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString()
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
    select: 'id,lead_id,direction,kind,body', source: 'eq.zapi', instance_id: 'eq.' + message.instanceId,
    external_message_id: 'eq.' + message.messageId, limit: '1'
  }), { method: 'GET' }, config);
}
async function completeOutboundMessage(record, message, leadId, config) {
  if (message.direction !== 'saida' || record.lead_id !== leadId || record.direction !== 'saida') return 'duplicate';
  const hasBody = Boolean(message.body.trim());
  const confirmedText = message.kind === 'text' && hasBody;
  const completesUnknown = record.kind === 'unknown' && (confirmedText || message.mediaDownload);
  const fillsBody = record.kind === message.kind && hasBody &&
    (confirmedText || MEDIA_KINDS.has(record.kind)) &&
    (record.body === null || (typeof record.body === 'string' && !record.body.trim()));
  if (!completesUnknown && !fillsBody) return 'duplicate';

  // O primeiro evento confirmado completa o registro sem alterar seu horário.
  const filters = new URLSearchParams({
    id: 'eq.' + record.id, lead_id: 'eq.' + leadId, direction: 'eq.saida', kind: 'eq.' + record.kind, select: 'id'
  });
  if (fillsBody) filters.set('body', record.body === null ? 'is.null' : 'eq.' + record.body);
  const fields = completesUnknown ? {
    kind: message.kind,
    ...(message.body ? { body: message.body } : {}),
    ...(message.mediaName ? { media_name: message.mediaName } : {})
  } : { body: message.body };
  const updated = await supabase('crm_pilot_messages?' + filters, {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify(fields)
  }, config);
  return updated.length ? 'enriched' : 'duplicate';
}
async function fillMissingMediaLength(record, message, config) {
  if (message.mediaLength === null) return;
  const filters = new URLSearchParams({
    message_id: 'eq.' + record.id, media_type: 'eq.' + message.kind,
    or: '(file_length.is.null,file_length.eq.0)'
  });
  await supabase('crm_pilot_media?' + filters, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ file_length: message.mediaLength })
  }, config);
}
async function persistMediaMetadata(message, config, leadId) {
  if (!message.mediaDownload && (message.mediaLength === null || !MEDIA_KINDS.has(message.kind))) return;
  const [record] = await findMessage(message, config);
  if (!record?.id) throw new Error('crm_media_message_missing');
  if (record.lead_id !== leadId || record.direction !== message.direction || record.kind !== message.kind) return;
  if (!message.mediaDownload) return fillMissingMediaLength(record, message, config);
  const fields = {
    ...(message.mimeType ? { mime_type: message.mimeType } : {}),
    ...(message.mediaName ? { filename: message.mediaName } : {})
  };
  const download = { ...message.mediaDownload };
  const missing = ['file_sha256', 'file_enc_sha256', 'url'].filter(field => !download[field]?.trim());
  for (const field of missing) download[field] = null;

  // Um evento completo pode atualizar o anexo. Um eco parcial só ocupa
  // a vaga inicial ou atualiza um registro que não tenha os campos ausentes.
  const inserted = await supabase('crm_pilot_media?on_conflict=message_id&select=message_id', {
    method: 'POST',
    headers: { Prefer: missing.length
      ? 'resolution=ignore-duplicates,return=representation'
      : 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      message_id: record.id, media_type: message.kind, ...fields,
      ...(message.mediaLength !== null ? { file_length: message.mediaLength } : {}),
      download_metadata: download
    })
  }, config);
  if (!missing.length || inserted.length) return;

  // Um eco parcial pode completar um tamanho ausente, mesmo repetindo o
  // caminho e a chave de mídia. O filtro protege o tamanho já gravado.
  await fillMissingMediaLength(record, message, config);
  const messageFilter = new URLSearchParams({ message_id: 'eq.' + record.id });
  const guardedFilter = new URLSearchParams(messageFilter);
  for (const field of missing) guardedFilter.set('download_metadata->>' + field, 'is.null');
  // O filtro é aplicado junto da gravação, inclusive quando eventos chegam em paralelo.
  const updated = await supabase('crm_pilot_media?' + guardedFilter + '&select=message_id', {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ ...fields, download_metadata: download })
  }, config);
  if (!updated.length && Object.keys(fields).length) {
    await supabase('crm_pilot_media?' + messageFilter, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(fields)
    }, config);
  }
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
          store: config.store || LEGACY_STORE, owner_consultant_id: config.owner, stage: 'novo'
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
  if (existing) return { leadId, status: await completeOutboundMessage(existing, message, leadId, config) };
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
    return { leadId, status: await completeOutboundMessage(concurrent, message, leadId, config) };
  }
  return { leadId, status: 'stored' };
}
function webhookOrigin(requestUrl = '') {
  const query = requestUrl.split('?')[1] || '';
  return /(?:^|&)origem=(cima|baixo|juliana|aline|grasiele)(?:&|$)/.exec(query)?.[1] || 'sem_identificador';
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
  const base = {
    url: env.SUPABASE_URL?.replace(/\/$/, ''), key: env.SUPABASE_SERVICE_ROLE_KEY
  };
  const routes = parseInstanceRoutes(env);
  const legacyRoute = [...routes.values()].find(r => r.kind === 'legacy') || null;
  if (!base.url?.startsWith('https://') || !base.key || routes.size === 0) {
    console.error('zappy_inbound_not_configured');
    return res.status(503).json({ error: 'inbound_not_configured' });
  }
  let raw;
  try { raw = await readRaw(req); } catch { console.warn('zappy_inbound_body_read_failed'); return res.status(413).json({ error: 'body_too_large' }); }
  if (!raw.length) console.warn('zappy_inbound_empty_body');
  // A rota é resolvida pelo instance_id do payload para escolher o segredo
  // da assinatura. Sem rota conhecida (instância ausente/desconhecida ou
  // JSON inválido), a verificação cai para o segredo legado — preservando
  // o comportamento histórico: assinatura inválida -> 401 (com o
  // diagnóstico abaixo) antes de qualquer 403/400.
  let event = null;
  try { event = JSON.parse(raw.toString('utf8')); } catch { event = null; }
  const payloadInstance = typeof event?.payload?.instance_id === 'string' ? event.payload.instance_id : null;
  const route = payloadInstance ? routes.get(payloadInstance) || null : null;
  const authRoute = route || legacyRoute;
  if (!authRoute || !verifySignature(raw, req.headers['x-webhook-signature'], authRoute.secret)) {
    // Diagnóstico sem revelar segredo, assinatura, corpo, número ou mensagem.
    const signature = req.headers['x-webhook-signature'];
    const signatureFormatOk = typeof signature === 'string' && /^sha256=[0-9a-f]{64}$/i.test(signature);
    const diagSecret = authRoute?.secret || '';
    let signatureMatchesReserializedJson = false;
    try {
      if (signatureFormatOk) {
        const normalized = Buffer.from(JSON.stringify(JSON.parse(raw.toString('utf8'))), 'utf8');
        signatureMatchesReserializedJson = verifySignature(normalized, signature, diagSecret);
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
      secret_outer_whitespace: diagSecret !== diagSecret.trim(),
      secret_wrapping_quotes: /^(?:"[\s\S]*"|'[\s\S]*')$/.test(diagSecret),
      secret_is_variable_name: diagSecret === 'ZAPPY_WEBHOOK_SECRET',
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
  if (!event) {
    console.warn('zappy_inbound_invalid_json');
    return res.status(400).json({ error: 'invalid_json' });
  }
  if (!route) {
    console.warn('zappy_inbound_wrong_instance');
    return res.status(403).json({ error: 'wrong_instance' });
  }
  const config = { ...base, owner: route.owner, store: route.store, instance: route.instance };
  // Outros eventos autenticados são ignorados; não há resposta automática nem download de mídia.
  if (!['message.received','message.sent'].includes(event.event)) {
    console.info('zappy_inbound_ignored_event', { webhook_origin, event_type: typeof event.event === 'string' && /^[a-z.]{1,40}$/.test(event.event) ? event.event : 'other', is_from_me: event.payload?.message?.is_from_me === true });
    return res.status(204).end();
  }
  const logContext = { webhook_origin, event_type: event.event, instance_route: route.kind };
  if (event.event === 'message.sent') {
    // Classify only the source reported by Zappy in the authenticated message.sent event.
    const source = event.payload.source;
    logContext.send_source = source === 'api' || source === 'device' ? source : 'unknown';
  }
  const message = normalizeEvent(event, route.instance);
  if (!message) {
    console.warn('zappy_inbound_ignored_message', { ...logContext, group: Boolean(event.payload?.message?.is_group), outbound: event.payload?.message?.is_from_me === true || event.event === 'message.sent', has_sender_pn: Boolean(event.payload?.message?.sender_pn), has_recipient_pn: Boolean(event.payload?.message?.recipient_pn), from_format: phoneFormat(event.payload?.message?.from), to_format: phoneFormat(event.payload?.message?.to), chat_format: phoneFormat(event.payload?.message?.chat) });
    return res.status(204).end();
  }
  try {
    const { leadId, status } = await persist(message, config);
    await persistMediaMetadata(message, config, leadId);
    console.info('zappy_inbound_persisted', { ...logContext, status, direction: message.direction, kind: message.kind });
    // Ponte do pré-atendimento: só age em mensagem nova gravada, com a flag
    // ligada e o número na lista de teste (ver lib/zappy-bridge.cjs).
    // Nunca derruba a resposta do webhook.
    // ROTAS DE CONSULTORA SÃO INGESTÃO PURA: bridgeReply=false e a ponte
    // nunca é chamada — o maybeBridgeReply envia sempre pela instância de
    // env (a do piloto) e não tem roteamento por instância; deixar um
    // evento de consultora chegar até ele poderia responder a cliente real
    // a partir do número errado. O gate é estrutural, não por allowlist.
    if (status === 'stored' && route.bridgeReply) {
      const bridgeStatus = await maybeBridgeReply(message);
      if (bridgeStatus !== 'disabled') console.info('zappy_bridge_result', { status: bridgeStatus });
    }
    return res.status(200).json({ received: true, status });
  } catch (error) {
    // Colisão conhecida de dono (Opção C, aprovada pelo Bruno em 23/12/2026):
    // o contato já é lead de outra consultora e a proteção do assertOwner é
    // intencional — nunca reassociar em silêncio. Não é falha de
    // armazenamento: nada é gravado, registra-se só o sinal estruturado da
    // colisão (sem telefone nem dados pessoais) e responde-se 200 para a
    // Zappy encerrar as retentativas do mesmo evento.
    if (error && error.message === 'crm_owner_mismatch') {
      console.warn('zappy_inbound_owner_collision', { ...logContext, direction: message.direction, kind: message.kind });
      return res.status(200).json({ received: true, status: 'owner_collision' });
    }
    // Sem log de mensagens, telefones ou credenciais. 503 permite retry pelo provedor.
    console.error('zappy_inbound_storage_failed', error.message);
    return res.status(503).json({ error: 'storage_unavailable' });
  }
};
module.exports.verifySignature = verifySignature;
module.exports.normalizeEvent = normalizeEvent;
module.exports.parseInstanceRoutes = parseInstanceRoutes;
module.exports.resolveInstanceRoute = resolveInstanceRoute;

