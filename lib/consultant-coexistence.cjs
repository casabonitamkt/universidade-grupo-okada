'use strict';
// Coexistência WhatsApp das consultoras -> CRM (Fase 0, decisão do Bruno
// de 17/12/2026; plano em files/conexao-coexistencia-consultoras).
//
// Os números de WhatsApp Business da Aline, da Juliana e da Grasiele
// entram na Cloud API em modo coexistência: elas continuam atendendo pelo
// app do celular e este módulo apenas REGISTRA as conversas no CRM
// (crm_consultant_conversations / crm_consultant_messages) para o
// Copiloto acompanhar e dar nota depois.
//
// TRAVA CENTRAL (inegociável): este módulo é SÓ-INGESTÃO. Ele não importa
// nenhum adaptador de envio, não chama a Graph API de mensagens e não tem
// nenhum caminho de resposta — a ponte NUNCA atende cliente nos números
// das consultoras. Quem atende é a consultora, no app dela.
//
// SEGURANÇA:
// - Só roda com BRIDGE_CONSULTANT_COEX_ENABLED=true (default false). Sem a
//   flag, maybeIngestConsultantEvent devolve 'disabled' sem tocar em rede
//   nem em banco.
// - Só processa phone_number_ids cadastrados em crm_consultant_channels
//   (migration 20261217_consultant_coexistence.sql). O número oficial
//   (WHATSAPP_PHONE_NUMBER_ID) é ignorado aqui — ele segue no fluxo atual.
// - Deduplicação por wamid (único em crm_consultant_messages): a mesma
//   mensagem pode chegar por messages, smb_message_echoes e history.
// - Vínculo com o card: telefone do cliente + consultora dona do número.
//   Sem casamento, a conversa nasce 'unlinked' (vínculo apenas sugerido
//   quando há lead de OUTRA consultora — nunca se vincula à errada e
//   nunca se cria card duplicado).
// - Nunca lança exceção para o webhook: falha vira código curto de log,
//   sem conteúdo de mensagem, número de cliente ou credencial.

const integration = require('./muse-integration.cjs');

const CHANNELS_TABLE = 'crm_consultant_channels';
const CONV_TABLE = 'crm_consultant_conversations';
const MSG_TABLE = 'crm_consultant_messages';
const HISTORY_JOBS_TABLE = 'crm_consultant_history_jobs';
const ALERTS_TABLE = 'crm_consultant_alerts';
const CHANNEL_CACHE_TTL_MS = 60 * 1000;
const SILENCE_THRESHOLD_MS = 48 * 60 * 60 * 1000;

const COEX_FIELDS = new Set([
  'messages',
  'smb_message_echoes',
  'smb_app_state_sync',
  'history',
  'account_update',
]);

let channelCache = { at: 0, rows: [] };

function coexEnabled(env = process.env) {
  return env.BRIDGE_CONSULTANT_COEX_ENABLED === 'true';
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function tsToIso(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

// ---------------------------------------------------------------------------
// Canais (número -> consultora)
// ---------------------------------------------------------------------------

async function loadChannels(deps = {}) {
  if (Date.now() - channelCache.at < CHANNEL_CACHE_TTL_MS && channelCache.rows.length) {
    return channelCache.rows;
  }
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, query(CHANNELS_TABLE, {
    select: 'id,consultant_slug,consultant_id,phone_number_id,display_phone_number,waba_id,status,history_shared,connected_at,last_echo_at,last_message_at',
    limit: '50',
  }));
  const list = Array.isArray(rows) ? rows : [];
  channelCache = { at: Date.now(), rows: list };
  return list;
}

async function resolveChannel(deps, phoneNumberId) {
  if (!/^\d{5,30}$/.test(String(phoneNumberId || ''))) return null;
  const channels = await loadChannels(deps);
  return channels.find(c => c.phone_number_id === String(phoneNumberId)) || null;
}

function clearChannelCache() {
  channelCache = { at: 0, rows: [] };
}

async function patchChannel(deps, channel, patch) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const filters = { id: 'eq.' + channel.id };
  if (patch.last_echo_at) {
    // O banco compara o horário para que webhooks fora de ordem não façam o indicador retroceder.
    filters.or = '(last_echo_at.is.null,last_echo_at.lt.' + patch.last_echo_at + ')';
  }
  await rest(config, query(CHANNELS_TABLE, filters), {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  if (patch.last_echo_at) {
    // Outra execução pode ter gravado um echo mais recente que o deste webhook.
    clearChannelCache();
    return;
  }
  // Mantém o cache coerente sem nova consulta.
  const row = channelCache.rows.find(c => c.id === channel.id);
  if (row) Object.assign(row, patch);
}

// ---------------------------------------------------------------------------
// Extração/normalização dos payloads
// ---------------------------------------------------------------------------

// Achata o webhook em mudanças roteáveis: { field, wabaId, phoneNumberId,
// value }. Só campos de coexistência + messages; qualquer outro campo é
// ignorado aqui (o fluxo do número oficial cuida dos dele).
function extractChanges(event) {
  const entries = event && event.object === 'whatsapp_business_account' && Array.isArray(event.entry) ? event.entry : [];
  const changes = [];
  for (const entry of entries) {
    const list = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of list) {
      if (!change || !COEX_FIELDS.has(change.field)) continue;
      const value = change.value || {};
      const phoneNumberId = value.metadata?.phone_number_id
        || value.phone_number_id
        || null;
      changes.push({ field: change.field, wabaId: entry?.id || null, phoneNumberId, value });
    }
  }
  return changes;
}

function messageBody(message) {
  if (!message || typeof message !== 'object') return null;
  // text.body vale para a mensagem em si e para o objeto aninhado dos
  // echoes de edição (que nem sempre trazem `type`).
  if (typeof message.text?.body === 'string') return message.text.body.slice(0, 8000);
  if (message.type === 'text') return null;
  if (typeof message.caption === 'string') return message.caption.slice(0, 8000);
  if (typeof message.image?.caption === 'string') return message.image.caption.slice(0, 8000);
  return null;
}

function mediaOf(message) {
  const media = message && typeof message === 'object'
    ? (message.image || message.audio || message.video || message.document || message.sticker || null)
    : null;
  if (!media || typeof media !== 'object') return { mediaId: null, mediaMime: null };
  return {
    mediaId: typeof media.id === 'string' ? media.id.slice(0, 200) : null,
    mediaMime: typeof media.mime_type === 'string' ? media.mime_type.slice(0, 120) : null,
  };
}

// Normaliza uma mensagem crua (de messages, echoes ou history) para a
// linha de crm_consultant_messages, sem a conversa resolvida.
function normalizeMessage(raw, origin) {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const { mediaId, mediaMime } = mediaOf(raw);
  return {
    wamid: raw.id.slice(0, 200),
    type: typeof raw.type === 'string' ? raw.type.slice(0, 40) : 'text',
    body: messageBody(raw),
    mediaId,
    mediaMime,
    sentAt: tsToIso(raw.timestamp),
    origin,
  };
}

// ---------------------------------------------------------------------------
// Conversas e mensagens (Supabase via deps injetáveis para teste)
// ---------------------------------------------------------------------------

async function findConversation(deps, channel, customerPhone) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, query(CONV_TABLE, {
    select: 'id,lead_id,link_status,customer_name',
    phone_number_id: 'eq.' + channel.phone_number_id,
    customer_phone: 'eq.' + customerPhone,
    limit: '1',
  }));
  return rows?.[0] || null;
}

// Vínculo com o card: procura uma conversa da ponte (WhatsApp oficial ou
// Direct) já entregue (lead_id preenchido) com este telefone — pelo
// external_contact_id (WhatsApp) ou pelo collected.phone (Direct) — e
// confirma que o dono do lead é a consultora deste número. Devolve
// { leadId, linkStatus } — 'suggested' quando o lead existe mas é de
// outra consultora (não vincula; só sugere), 'unlinked' quando não há.
async function findLeadLink(deps, channel, customerPhone) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const selects = 'lead_id';
  const candidates = [];
  const byContact = await rest(config, query('crm_bridge_conversations', {
    select: selects,
    external_contact_id: 'eq.' + customerPhone,
    lead_id: 'not.is.null',
    limit: '5',
  }));
  for (const row of byContact || []) if (row.lead_id) candidates.push(row.lead_id);
  if (!candidates.length) {
    const byCollected = await rest(config, query('crm_bridge_conversations', {
      select: selects,
      'collected->>phone': 'eq.' + customerPhone,
      lead_id: 'not.is.null',
      limit: '5',
    }));
    for (const row of byCollected || []) if (row.lead_id) candidates.push(row.lead_id);
  }
  if (!candidates.length) return { leadId: null, linkStatus: 'unlinked' };
  for (const leadId of candidates) {
    const leads = await rest(config, query('crm_pilot_leads', {
      select: 'id,owner_consultant_id',
      id: 'eq.' + leadId,
      limit: '1',
    }));
    const lead = leads?.[0];
    if (lead && channel.consultant_id && lead.owner_consultant_id === channel.consultant_id) {
      return { leadId, linkStatus: 'linked' };
    }
  }
  return { leadId: null, linkStatus: 'suggested' };
}

async function upsertConversation(deps, channel, customerPhone, customerName, origin) {
  const existing = await findConversation(deps, channel, customerPhone);
  if (existing) {
    if (customerName && !existing.customer_name) {
      const rest = deps.rest || integration.rest;
      const config = deps.config || integration.cfg();
      await rest(config, CONV_TABLE + '?id=eq.' + existing.id, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ customer_name: customerName, updated_at: new Date().toISOString() }),
      });
    }
    return existing;
  }
  let link = { leadId: null, linkStatus: 'unlinked' };
  try {
    link = await findLeadLink(deps, channel, customerPhone);
  } catch { /* sem vínculo: a conversa nasce unlinked e o vínculo é refeito depois */ }
  const rest = deps.rest || integration.rest;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, CONV_TABLE + '?on_conflict=phone_number_id,customer_phone', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify({
      consultant_slug: channel.consultant_slug,
      phone_number_id: channel.phone_number_id,
      customer_phone: customerPhone,
      customer_name: customerName || null,
      lead_id: link.leadId,
      link_status: link.linkStatus,
      origin: origin === 'history' ? 'history_sync' : 'live',
    }),
  });
  if (rows?.[0]) return rows[0];
  // Corrida rara: outra entrega criou a conversa entre a busca e o insert.
  return findConversation(deps, channel, customerPhone);
}

// Insere a mensagem com deduplicação por wamid. Devolve true se gravou,
// false se já existia (duplicada entre campos do webhook).
async function insertMessage(deps, conversationId, normalized, direction) {
  const rest = deps.rest || integration.rest;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, MSG_TABLE + '?on_conflict=wamid', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify({
      conversation_id: conversationId,
      wamid: normalized.wamid,
      direction,
      origin: normalized.origin,
      type: normalized.type,
      body: normalized.body,
      media_id: normalized.mediaId,
      media_mime: normalized.mediaMime,
      sent_at: normalized.sentAt,
      edited_from_wamid: normalized.editedFromWamid || null,
      revoked: Boolean(normalized.revoked),
      raw_summary: normalized.rawSummary || {},
    }),
  });
  return Boolean(rows?.[0]);
}

async function touchConversation(deps, conversationId, sentAtIso) {
  const rest = deps.rest || integration.rest;
  const config = deps.config || integration.cfg();
  await rest(config, CONV_TABLE + '?id=eq.' + conversationId, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ last_message_at: sentAtIso || new Date().toISOString(), updated_at: new Date().toISOString() }),
  });
}

// ---------------------------------------------------------------------------
// Processadores por campo
// ---------------------------------------------------------------------------

async function processInboundMessages(deps, channel, value) {
  const contacts = Array.isArray(value.contacts) ? value.contacts : [];
  const messages = Array.isArray(value.messages) ? value.messages : [];
  let recorded = 0;
  for (const message of messages) {
    if (typeof message?.from !== 'string' || typeof message?.id !== 'string') continue;
    const customerPhone = digits(message.from);
    if (!customerPhone) continue;
    const contact = contacts.find(c => c?.wa_id === message.from);
    const name = typeof contact?.profile?.name === 'string' && contact.profile.name.trim()
      ? contact.profile.name.trim().slice(0, 120)
      : null;
    const conversation = await upsertConversation(deps, channel, customerPhone, name, 'live');
    if (!conversation?.id) continue;
    const normalized = normalizeMessage(message, 'inbound');
    if (normalized && await insertMessage(deps, conversation.id, normalized, 'in')) {
      recorded += 1;
      await touchConversation(deps, conversation.id, normalized.sentAt);
    }
  }
  if (recorded) {
    await patchChannel(deps, channel, { last_message_at: new Date().toISOString() });
  }
  return recorded;
}

// Extrai o id da mensagem original de um echo de edit/revoke, nos formatos
// que a Meta usa (o id pode vir no próprio item, em metadata ou aninhado).
function originalIdOf(echo) {
  const candidates = [
    echo?.original_message_id,
    echo?.metadata?.original_message_id,
    echo?.message?.id,
    echo?.edited_message_id,
    echo?.context?.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate && candidate !== echo?.id) return candidate;
  }
  return null;
}

async function applyEditOrRevoke(deps, channel, echo, kind) {
  const originalId = originalIdOf(echo);
  if (!originalId) return 'skipped_no_original';
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, query(MSG_TABLE, {
    select: 'id,conversation_id,raw_summary',
    wamid: 'eq.' + originalId,
    limit: '1',
  }));
  const original = rows?.[0];
  if (!original) {
    // Original ainda não chegou (ordem dos webhooks): registra um marcador
    // mínimo para não perder o evento; quando o original chegar por outro
    // campo, a deduplicação por wamid o substitui na prática (mesma chave).
    const customerPhone = digits(echo.to || echo.from || '');
    if (!customerPhone) return 'skipped_no_original';
    const conversation = await upsertConversation(deps, channel, customerPhone, null, 'live');
    if (!conversation?.id) return 'skipped_no_original';
    await insertMessage(deps, conversation.id, {
      wamid: originalId,
      type: 'text',
      body: kind === 'revoke' ? null : messageBody(echo.message || echo),
      mediaId: null,
      mediaMime: null,
      sentAt: tsToIso(echo.timestamp),
      origin: 'app_echo',
      editedFromWamid: originalId,
      revoked: kind === 'revoke',
      rawSummary: { placeholder_for: kind },
    }, 'out');
    return kind === 'revoke' ? 'revoke_placeholder' : 'edit_placeholder';
  }
  const patch = kind === 'revoke'
    ? { revoked: true, body: null, raw_summary: { ...(original.raw_summary || {}), revoked: true } }
    : {
        body: messageBody(echo.message || echo),
        raw_summary: { ...(original.raw_summary || {}), edited: true },
      };
  await rest(config, MSG_TABLE + '?id=eq.' + original.id, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });
  return kind === 'revoke' ? 'revoked' : 'edited';
}

async function processEchoes(deps, channel, value) {
  const echoes = Array.isArray(value.message_echoes) ? value.message_echoes : [];
  let recorded = 0;
  let lastEchoAt = null;
  for (const echo of echoes) {
    if (!echo || typeof echo !== 'object') continue;
    const kind = typeof echo.type === 'string' ? echo.type : '';
    if (kind === 'edit' || kind === 'revoke') {
      await applyEditOrRevoke(deps, channel, echo, kind);
      continue;
    }
    if (typeof echo.id !== 'string' || typeof echo.to !== 'string') continue;
    const customerPhone = digits(echo.to);
    if (!customerPhone) continue;
    const conversation = await upsertConversation(deps, channel, customerPhone, null, 'live');
    if (!conversation?.id) continue;
    const normalized = normalizeMessage(echo, 'app_echo');
    if (normalized && await insertMessage(deps, conversation.id, normalized, 'out')) {
      recorded += 1;
      await touchConversation(deps, conversation.id, normalized.sentAt);
    }
    const at = tsToIso(echo.timestamp) || new Date().toISOString();
    if (!lastEchoAt || at > lastEchoAt) lastEchoAt = at;
  }
  // Termômetro de conexão viva: qualquer echo (novo ou duplicado) prova
  // que o app da consultora segue conectado à API.
  if (echoes.length) {
    await patchChannel(deps, channel, {
      last_echo_at: lastEchoAt || new Date().toISOString(),
      last_message_at: new Date().toISOString(),
    });
  }
  return recorded;
}

async function processStateSync(deps, channel, value) {
  const contacts = Array.isArray(value.contacts) ? value.contacts : [];
  let updated = 0;
  for (const item of contacts) {
    const contact = item?.contact || item || {};
    const waId = digits(contact.wa_id || contact.phone_number || contact.id || '');
    const name = [contact.first_name, contact.last_name, contact.profile_name, contact.name]
      .filter(v => typeof v === 'string' && v.trim())
      .join(' ')
      .trim()
      .slice(0, 120);
    if (!waId || !name) continue;
    const conversation = await findConversation(deps, channel, waId);
    if (conversation?.id && !conversation.customer_name) {
      const rest = deps.rest || integration.rest;
      const config = deps.config || integration.cfg();
      await rest(config, CONV_TABLE + '?id=eq.' + conversation.id, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ customer_name: name, updated_at: new Date().toISOString() }),
      });
      updated += 1;
    }
  }
  return updated;
}

// O payload de history pode trazer milhares de mensagens: o receptor NÃO
// processa inline — grava o payload na fila e devolve rápido; quem drena
// é processHistoryJob (api/consultant-history-dispatch.js).
async function enqueueHistory(deps, channel, value) {
  const rest = deps.rest || integration.rest;
  const config = deps.config || integration.cfg();
  await rest(config, HISTORY_JOBS_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      phone_number_id: channel.phone_number_id,
      consultant_slug: channel.consultant_slug,
      payload: value,
    }),
  });
  return 'queued';
}

async function processHistoryPayload(deps, channel, payload) {
  const threads = Array.isArray(payload?.threads) ? payload.threads : [];
  const consultantPhone = digits(channel.display_phone_number);
  let recorded = 0;
  for (const thread of threads) {
    const messages = Array.isArray(thread?.messages) ? thread.messages : [];
    // O cliente do fio: thread.id quando é o wa_id dele; senão, o lado
    // que não é o número da consultora na primeira mensagem.
    let customerPhone = digits(thread?.id || '');
    if (!customerPhone || customerPhone === consultantPhone) {
      for (const m of messages) {
        const from = digits(m?.from || '');
        const to = digits(m?.to || '');
        customerPhone = from && from !== consultantPhone ? from : (to && to !== consultantPhone ? to : '');
        if (customerPhone) break;
      }
    }
    if (!customerPhone) continue;
    const conversation = await upsertConversation(deps, channel, customerPhone, null, 'history');
    if (!conversation?.id) continue;
    for (const message of messages) {
      const normalized = normalizeMessage(message, 'history');
      if (!normalized) continue;
      const direction = digits(message.from || '') === consultantPhone ? 'out' : 'in';
      if (await insertMessage(deps, conversation.id, normalized, direction)) recorded += 1;
    }
    if (messages.length) {
      const last = messages[messages.length - 1];
      await touchConversation(deps, conversation.id, tsToIso(last?.timestamp));
    }
  }
  return recorded;
}

// Drena até `limit` jobs pendentes da fila de history. Usado pelo endpoint
// despachante; devolve o resumo { checked, done, failed }.
async function processHistoryJobs(deps = {}, limit = 3) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, query(HISTORY_JOBS_TABLE, {
    select: 'id,phone_number_id,consultant_slug,payload,attempts',
    status: 'eq.pending',
    order: 'created_at.asc',
    limit: String(Math.max(1, Math.min(limit, 10))),
  }));
  const jobs = Array.isArray(rows) ? rows : [];
  let done = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      const channel = await resolveChannel(deps, job.phone_number_id);
      if (!channel) throw Object.assign(new Error('channel_not_found'), { code: 'channel_not_found' });
      await processHistoryPayload(deps, channel, job.payload || {});
      await rest(config, HISTORY_JOBS_TABLE + '?id=eq.' + job.id, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'done', processed_at: new Date().toISOString() }),
      });
      done += 1;
    } catch (error) {
      failed += 1;
      const attempts = (Number.isInteger(job.attempts) ? job.attempts : 0) + 1;
      const patch = { attempts, last_error: String(error?.code || error?.message || 'history_failed').slice(0, 120) };
      if (attempts >= 5) patch.status = 'failed';
      try {
        await rest(config, HISTORY_JOBS_TABLE + '?id=eq.' + job.id, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(patch),
        });
      } catch { /* a próxima rodada tenta de novo */ }
    }
  }
  return { checked: jobs.length, done, failed };
}

async function processAccountUpdate(deps, channel, value) {
  const eventName = String(value?.event || value?.type || '');
  if (/disconnect|removed|deleted/i.test(eventName)) {
    await patchChannel(deps, channel, { status: 'disconnected' });
    console.info('consultant_coex_account_update', channel.consultant_slug, 'disconnected');
    return 'disconnected';
  }
  if (/connect|partner|added|verified/i.test(eventName)) {
    await patchChannel(deps, channel, { status: 'active', connected_at: new Date().toISOString() });
    console.info('consultant_coex_account_update', channel.consultant_slug, 'active');
    return 'active';
  }
  return 'ignored';
}

// ---------------------------------------------------------------------------
// Entrada principal (chamada pelo receptor do webhook)
// ---------------------------------------------------------------------------

// Retorna um código curto; nunca lança. Com a flag desligada, devolve
// 'disabled' antes de qualquer leitura de banco ou rede.
async function maybeIngestConsultantEvent(event, env = process.env, deps = {}) {
  try {
    if (!coexEnabled(env)) return 'disabled';
    const changes = extractChanges(event);
    if (!changes.length) return 'no_consultant_items';
    const officialId = String(env.WHATSAPP_PHONE_NUMBER_ID || '');
    let acted = 0;
    let last = 'no_consultant_items';
    for (const change of changes) {
      if (!change.phoneNumberId || change.phoneNumberId === officialId) continue;
      const channel = await resolveChannel(deps, change.phoneNumberId);
      if (!channel) { last = 'unknown_number'; continue; }
      if (change.field === 'messages') {
        await processInboundMessages(deps, channel, change.value);
        last = 'ingested_messages';
      } else if (change.field === 'smb_message_echoes') {
        await processEchoes(deps, channel, change.value);
        last = 'ingested_echoes';
      } else if (change.field === 'smb_app_state_sync') {
        await processStateSync(deps, channel, change.value);
        last = 'ingested_state_sync';
      } else if (change.field === 'history') {
        await enqueueHistory(deps, channel, change.value);
        last = 'history_queued';
      } else if (change.field === 'account_update') {
        last = await processAccountUpdate(deps, channel, change.value);
      }
      acted += 1;
    }
    return acted ? last : 'no_consultant_items';
  } catch (error) {
    console.error('consultant_coex_failed', error?.code || error?.message || 'unknown');
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// Monitoramento de silêncio (termômetro last_echo_at)
// ---------------------------------------------------------------------------

function isBusinessDaySaoPaulo(date) {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' }).format(date);
  return !['Sat', 'Sun'].includes(weekday);
}

// Canais ativos cujo último echo passou do limiar (48h) em dia útil entram
// como stale. Um alerta por número é gravado no máximo 1x a cada 24h
// (deduplicação pela tabela crm_consultant_alerts).
async function checkSilence(deps = {}, now = new Date()) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const channels = await loadChannels(deps);
  const stale = [];
  const businessDay = isBusinessDaySaoPaulo(now);
  let alerts = 0;
  let unverified = 0;
  for (const channel of channels) {
    if (channel.status !== 'active') continue;
    const reference = Date.parse(channel.last_echo_at || channel.connected_at);
    if (!channel.phone_number_id || !Number.isFinite(reference)) {
      unverified += 1;
      continue;
    }
    if (!businessDay || now.getTime() - reference <= SILENCE_THRESHOLD_MS) continue;
    stale.push(channel.consultant_slug);
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const recent = await rest(config, query(ALERTS_TABLE, {
      select: 'id',
      phone_number_id: 'eq.' + channel.phone_number_id,
      kind: 'eq.silence_48h',
      created_at: 'gte.' + since,
      limit: '1',
    }));
    if (recent?.length) continue;
    await rest(config, ALERTS_TABLE, {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        phone_number_id: channel.phone_number_id,
        consultant_slug: channel.consultant_slug,
        kind: 'silence_48h',
        detail: { last_echo_at: channel.last_echo_at || null },
      }),
    });
    alerts += 1;
    console.info('consultant_coex_silence_alert', channel.consultant_slug);
  }
  return { checked: channels.length, stale, alerts, unverified };
}

module.exports = {
  coexEnabled,
  extractChanges,
  normalizeMessage,
  maybeIngestConsultantEvent,
  processHistoryPayload,
  processHistoryJobs,
  checkSilence,
  isBusinessDaySaoPaulo,
  resolveChannel,
  clearChannelCache,
  SILENCE_THRESHOLD_MS,
};
