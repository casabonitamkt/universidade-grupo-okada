'use strict';
// Envio de TEMPLATE da Cloud API para um destinatário qualquer — lado
// servidor, atrás do POST /api/muse-templates {action:'send'}.
//
// Nasceu em 22/12/2026 (reparo urgente da frente de Porto Rico): os
// templates estavam APROVADOS e a fila montada, mas NÃO existia endpoint
// de envio em produção — /api/muse-templates só fazia gestão e o
// sendCloudTemplate era biblioteca interna do aviso à consultora. Este
// módulo é a ação de envio que faltava, reusando 100% o sendCloudTemplate
// (nenhuma chamada Graph nova) e a gestão de templates existente.
//
// REGRAS:
// - Só envia template com status APPROVED na WABA (conferido na fonte,
//   via listTemplates, a cada envio — nunca por confiança do chamador).
// - Opt-out absoluto por campanha: qualquer linha 'opt_out' do
//   destinatário na campanha bloqueia o envio (tabela crm_template_sends,
//   migração 20261222103000). O opt-out também pode ser registrado por
//   aqui (action:'opt_out') quando o cliente responder SAIR.
// - Idempotência: linha 'sent' para (campaign, recipient, template_name)
//   nunca é reenviada — a ação devolve already_sent com o registro.
// - Cada tentativa fica registrada (quem, quando, message id da Meta ou
//   código sanitizado do erro). 'sending' recente trava concorrência;
//   'failed' pode ser tentado de novo.
// - Nunca lança para o chamador: toda falha vira { ok:false, error }.
//   Logs e retornos nunca trazem token; o número do destinatário só
//   volta na resposta autenticada do endpoint, para conferência.

const integration = require('./muse-integration.cjs');
const templates = require('./whatsapp-templates.cjs');
const cloud = require('./whatsapp-cloud-bridge.cjs');

const TABLE = 'crm_template_sends';
const CAMPAIGN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
const LANGUAGE_PATTERN = /^[a-z]{2,3}_[A-Z]{2}$/;
const RECIPIENT_PATTERN = /^\d{10,15}$/;
const MAX_BODY_PARAMS = 10;
const MAX_PARAM_CHARS = 1000;
const SENDING_LOCK_MS = 2 * 60 * 1000;

function normalizeRecipient(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const digits = String(value).replace(/\D/g, '');
  return RECIPIENT_PATTERN.test(digits) ? digits : null;
}

function validateSendInput(input) {
  const campaign = typeof input?.campaign === 'string' ? input.campaign.trim() : '';
  if (!CAMPAIGN_PATTERN.test(campaign)) return { ok: false, error: 'campaign_invalid' };
  const to = normalizeRecipient(input?.to);
  if (!to) return { ok: false, error: 'recipient_invalid' };
  const templateName = typeof input?.template_name === 'string' ? input.template_name : '';
  if (!TEMPLATE_NAME_PATTERN.test(templateName)) return { ok: false, error: 'template_name_invalid' };
  const language = typeof input?.language === 'string' && input.language ? input.language : 'pt_BR';
  if (!LANGUAGE_PATTERN.test(language)) return { ok: false, error: 'language_invalid' };
  const rawParams = input?.body_params === undefined ? [] : input.body_params;
  if (!Array.isArray(rawParams) || rawParams.length > MAX_BODY_PARAMS) {
    return { ok: false, error: 'body_params_invalid' };
  }
  const bodyParams = [];
  for (const value of rawParams) {
    if (typeof value !== 'string' && typeof value !== 'number') {
      return { ok: false, error: 'body_params_invalid' };
    }
    const text = String(value).trim();
    if (!text || text.length > MAX_PARAM_CHARS) return { ok: false, error: 'body_params_invalid' };
    bodyParams.push(text);
  }
  return { ok: true, value: { campaign, to, templateName, language, bodyParams } };
}

function summarizeSend(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: typeof row.id === 'string' ? row.id : null,
    campaign: row.campaign,
    recipient: row.recipient,
    template_name: row.template_name,
    language: row.language,
    body_params: Array.isArray(row.body_params) ? row.body_params : [],
    status: row.status,
    wa_message_id: typeof row.wa_message_id === 'string' ? row.wa_message_id : null,
    error: typeof row.error === 'string' ? row.error : null,
    sent_at: typeof row.sent_at === 'string' ? row.sent_at : null,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

function defaultDeps() {
  return {
    cfg: () => integration.cfg(),
    rest: (config, path, options) => integration.rest(config, path, options),
    listTemplates: (env, waba) => templates.listTemplates(env, waba),
    resolveWabaId: (env, requested) => templates.resolveWabaId(env, requested),
    sendImpl: (env, to, name, language, params) => cloud.sendCloudTemplate(env, to, name, language, params),
    now: () => new Date(),
  };
}

async function findRows(deps, config, campaign, recipient) {
  const path = integration.query(TABLE, {
    campaign: 'eq.' + campaign,
    recipient: 'eq.' + recipient,
    select: 'id,campaign,recipient,template_name,language,body_params,status,wa_message_id,error,sent_at,updated_at',
    order: 'created_at.asc',
  });
  const rows = await deps.rest(config, path);
  return Array.isArray(rows) ? rows : [];
}

async function upsertRow(deps, config, row) {
  const saved = await deps.rest(config, TABLE + '?on_conflict=campaign,recipient,template_name', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(row),
  });
  return Array.isArray(saved) ? saved[0] : saved;
}

async function patchRow(deps, config, id, fields) {
  const saved = await deps.rest(config, integration.query(TABLE, { id: 'eq.' + id }), {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(fields),
  });
  return Array.isArray(saved) ? saved[0] : saved;
}

// Envia (ou confirma o envio já feito) de um template aprovado.
// deps é injetável para os testes; em produção usa os módulos reais.
async function sendTemplate(env = process.env, input = {}, deps = defaultDeps()) {
  const validated = validateSendInput(input);
  if (!validated.ok) return validated;
  const { campaign, to, templateName, language, bodyParams } = validated.value;

  if (!env.WHATSAPP_ACCESS_TOKEN || !/^\d{5,30}$/.test(env.WHATSAPP_PHONE_NUMBER_ID || '')) {
    return { ok: false, error: 'not_configured' };
  }
  const wabaId = deps.resolveWabaId(env, typeof input?.waba_id === 'string' ? input.waba_id : null);
  if (!wabaId) return { ok: false, error: 'waba_id_missing' };

  let config;
  try { config = deps.cfg(); } catch { return { ok: false, error: 'not_configured' }; }

  let rows;
  try { rows = await findRows(deps, config, campaign, to); } catch { return { ok: false, error: 'database_unavailable' }; }

  if (rows.some(row => row.status === 'opt_out')) {
    return { ok: false, error: 'recipient_opted_out' };
  }
  const existing = rows.find(row => row.template_name === templateName) || null;
  if (existing && existing.status === 'sent') {
    return { ok: true, already_sent: true, send: summarizeSend(existing) };
  }
  if (existing && existing.status === 'sending') {
    const updatedAt = Date.parse(existing.updated_at || '');
    if (Number.isFinite(updatedAt) && deps.now().getTime() - updatedAt < SENDING_LOCK_MS) {
      return { ok: false, error: 'send_in_progress' };
    }
  }

  // Conferência na fonte: o template precisa existir e estar APPROVED.
  const listed = await deps.listTemplates(env, wabaId);
  if (!listed.ok) return { ok: false, error: listed.error || 'graph_failed' };
  const template = (listed.templates || []).find(
    row => row && row.name === templateName && (row.language === language),
  );
  if (!template) return { ok: false, error: 'template_not_found' };
  if (template.status !== 'APPROVED') return { ok: false, error: 'template_not_approved' };

  const nowIso = deps.now().toISOString();
  let record;
  try {
    record = await upsertRow(deps, config, {
      campaign,
      recipient: to,
      template_name: templateName,
      language,
      body_params: bodyParams,
      status: 'sending',
      error: null,
      updated_at: nowIso,
    });
  } catch { return { ok: false, error: 'database_unavailable' }; }
  if (!record || !record.id) return { ok: false, error: 'database_unavailable' };

  let response = null;
  let sendError = null;
  try {
    response = await deps.sendImpl(env, to, templateName, language, bodyParams);
  } catch (error) {
    sendError = error;
  }

  if (sendError) {
    // A mensagem do sendCloudTemplate já vem sanitizada (status/código/
    // subcódigo/tipo, sem credencial); guarda truncada no registro.
    const detail = String(sendError.message || 'graph_send_failed').slice(0, 300);
    try {
      await patchRow(deps, config, record.id, {
        status: 'failed', error: detail, updated_at: deps.now().toISOString(),
      });
    } catch { /* o erro da Meta é a resposta principal; o registro é best-effort aqui */ }
    return { ok: false, error: 'graph_send_failed', detail };
  }

  const waMessageId = typeof response?.messages?.[0]?.id === 'string' ? response.messages[0].id : null;
  const sentIso = deps.now().toISOString();
  let saved = null;
  try {
    saved = await patchRow(deps, config, record.id, {
      status: 'sent', wa_message_id: waMessageId, error: null, sent_at: sentIso, updated_at: sentIso,
    });
  } catch { saved = null; }
  const finalRow = saved || { ...record, status: 'sent', wa_message_id: waMessageId, sent_at: sentIso, updated_at: sentIso };
  return { ok: true, already_sent: false, send: summarizeSend(finalRow) };
}

// Registra o opt-out de um destinatário numa campanha (resposta SAIR):
// grava/atualiza a linha do template informado com status 'opt_out', o
// que bloqueia qualquer envio futuro da campanha para esse número.
async function registerOptOut(env = process.env, input = {}, deps = defaultDeps()) {
  const validated = validateSendInput({ ...input, body_params: [] });
  if (!validated.ok) return validated;
  const { campaign, to, templateName, language } = validated.value;
  let config;
  try { config = deps.cfg(); } catch { return { ok: false, error: 'not_configured' }; }
  const nowIso = deps.now().toISOString();
  let record;
  try {
    record = await upsertRow(deps, config, {
      campaign,
      recipient: to,
      template_name: templateName,
      language,
      status: 'opt_out',
      updated_at: nowIso,
    });
  } catch { return { ok: false, error: 'database_unavailable' }; }
  return { ok: true, opt_out: summarizeSend(record) };
}

// Lista os registros de uma campanha (conferência dos lotes pelos crons).
async function listSends(env = process.env, campaign = null, deps = defaultDeps()) {
  if (typeof campaign !== 'string' || !CAMPAIGN_PATTERN.test(campaign)) {
    return { ok: false, error: 'campaign_invalid' };
  }
  let config;
  try { config = deps.cfg(); } catch { return { ok: false, error: 'not_configured' }; }
  const path = integration.query(TABLE, {
    campaign: 'eq.' + campaign,
    select: 'id,campaign,recipient,template_name,language,body_params,status,wa_message_id,error,sent_at,updated_at',
    order: 'created_at.asc',
    limit: '500',
  });
  let rows;
  try { rows = await deps.rest(config, path); } catch { return { ok: false, error: 'database_unavailable' }; }
  return { ok: true, sends: (Array.isArray(rows) ? rows : []).map(summarizeSend).filter(Boolean) };
}

module.exports = {
  normalizeRecipient,
  validateSendInput,
  summarizeSend,
  sendTemplate,
  registerOptOut,
  listSends,
};
