'use strict';
// Gestão de TEMPLATES da WABA oficial (WhatsApp Cloud API) — lado servidor.
//
// Nasceu em 19/12/2026 para a frente dos visitantes de Porto Rico: o Bruno
// escolheu que a Muse envia no recesso pelo número oficial, e primeiro
// contato fora da janela de 24h exige template aprovado pela Meta. As
// credenciais (WHATSAPP_ACCESS_TOKEN) vivem só nas envs da Vercel — por
// isso a gestão roda aqui dentro, via /api/muse-templates, e nunca por
// script local (mesma parede que gerou o /api/muse-renotify, PR #326).
//
// REGRAS:
// - Categoria é declarada com honestidade (prospecção = MARKETING). A Meta
//   pode reclassificar por conta própria; este módulo nunca disfarça.
// - Logs e retornos nunca trazem token nem corpo de erro cru da Graph —
//   só códigos (status/código/subcódigo).
// - Nunca lança para o chamador: toda falha vira { ok:false, error }.

const GRAPH_VERSION = 'v21.0';
const WABA_ID_PATTERN = /^\d{5,30}$/;
const TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
const CATEGORIES = new Set(['MARKETING', 'UTILITY', 'AUTHENTICATION']);
const MAX_BODY_CHARS = 1024;

function envStatus(env = process.env) {
  return {
    has_access_token: Boolean(env.WHATSAPP_ACCESS_TOKEN),
    has_phone_number_id: WABA_ID_PATTERN.test(env.WHATSAPP_PHONE_NUMBER_ID || ''),
    has_waba_env: WABA_ID_PATTERN.test(env.WHATSAPP_WABA_ID || '')
      || WABA_ID_PATTERN.test(env.WHATSAPP_BUSINESS_ACCOUNT_ID || ''),
  };
}

// Ordem de resolução do WABA: pedido explícito (validado) → env dedicada.
function resolveWabaId(env = process.env, requested = null) {
  if (typeof requested === 'string' && WABA_ID_PATTERN.test(requested)) return requested;
  if (WABA_ID_PATTERN.test(env.WHATSAPP_WABA_ID || '')) return env.WHATSAPP_WABA_ID;
  if (WABA_ID_PATTERN.test(env.WHATSAPP_BUSINESS_ACCOUNT_ID || '')) return env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  return null;
}

async function graph(env, path, options = {}, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl('https://graph.facebook.com/' + GRAPH_VERSION + '/' + path, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, error: 'graph_unreachable' };
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const graphError = (data && data.error) || {};
    return {
      ok: false,
      error: 'graph_' + response.status
        + (graphError.code ? '_' + graphError.code : '')
        + (graphError.error_subcode ? '_' + graphError.error_subcode : ''),
    };
  }
  return { ok: true, data };
}

function summarizeTemplate(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: typeof row.id === 'string' ? row.id : null,
    name: typeof row.name === 'string' ? row.name : null,
    status: typeof row.status === 'string' ? row.status : null,
    category: typeof row.category === 'string' ? row.category : null,
    language: typeof row.language === 'string' ? row.language : null,
  };
}

// Lista os templates da WABA (id, nome, status, categoria, idioma).
async function listTemplates(env = process.env, requestedWaba = null, fetchImpl = fetch) {
  const wabaId = resolveWabaId(env, requestedWaba);
  if (!wabaId) return { ok: false, error: 'waba_id_missing' };
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, error: 'not_configured' };
  const result = await graph(
    env,
    encodeURIComponent(wabaId) + '/message_templates?fields=name,status,category,language&limit=200',
    { method: 'GET' },
    fetchImpl,
  );
  if (!result.ok) return result;
  const rows = Array.isArray(result.data?.data) ? result.data.data : [];
  return { ok: true, waba_id: wabaId, templates: rows.map(summarizeTemplate).filter(Boolean) };
}

// Status de UM template pelo id (ou null se o id for inválido).
async function getTemplate(env = process.env, templateId = null, fetchImpl = fetch) {
  if (typeof templateId !== 'string' || !WABA_ID_PATTERN.test(templateId)) {
    return { ok: false, error: 'template_id_invalid' };
  }
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, error: 'not_configured' };
  const result = await graph(
    env,
    encodeURIComponent(templateId) + '?fields=name,status,category,language',
    { method: 'GET' },
    fetchImpl,
  );
  if (!result.ok) return result;
  return { ok: true, template: summarizeTemplate(result.data) };
}

// Valida a especificação de um template novo. Devolve { ok, spec } ou
// { ok:false, error }. O corpo é texto puro com variáveis posicionais
// {{1}}, {{2}}... e exemplos obrigatórios quando há variável.
function validateSpec(input) {
  const name = typeof input?.name === 'string' ? input.name : '';
  if (!TEMPLATE_NAME_PATTERN.test(name)) return { ok: false, error: 'template_name_invalid' };
  const category = typeof input?.category === 'string' ? input.category.toUpperCase() : '';
  if (!CATEGORIES.has(category)) return { ok: false, error: 'template_category_invalid' };
  const language = typeof input?.language === 'string' && input.language ? input.language : 'pt_BR';
  const bodyText = typeof input?.body_text === 'string' ? input.body_text.trim() : '';
  if (!bodyText || bodyText.length > MAX_BODY_CHARS) return { ok: false, error: 'template_body_invalid' };
  const variables = [...bodyText.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
  const example = Array.isArray(input?.body_example)
    ? input.body_example.map(v => String(v ?? '').trim())
    : [];
  if (variables.length) {
    const expected = Math.max(...variables);
    if (example.length !== expected || example.some(v => !v)) {
      return { ok: false, error: 'template_example_required' };
    }
  }
  const body = { type: 'BODY', text: bodyText };
  if (variables.length) body.example = { body_text: [example] };
  return {
    ok: true,
    spec: { name, category, language, components: [body] },
  };
}

// Submete um template novo à aprovação da Meta. A resposta da Graph traz
// id e status inicial (em geral PENDING/in review).
async function createTemplate(env = process.env, requestedWaba = null, input = {}, fetchImpl = fetch) {
  const wabaId = resolveWabaId(env, requestedWaba);
  if (!wabaId) return { ok: false, error: 'waba_id_missing' };
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, error: 'not_configured' };
  const validated = validateSpec(input);
  if (!validated.ok) return validated;
  const result = await graph(
    env,
    encodeURIComponent(wabaId) + '/message_templates',
    { method: 'POST', body: JSON.stringify(validated.spec) },
    fetchImpl,
  );
  if (!result.ok) return result;
  return {
    ok: true,
    waba_id: wabaId,
    template: {
      id: typeof result.data?.id === 'string' ? result.data.id : null,
      name: validated.spec.name,
      status: typeof result.data?.status === 'string' ? result.data.status : null,
      category: typeof result.data?.category === 'string' ? result.data.category : validated.spec.category,
      language: validated.spec.language,
    },
  };
}

module.exports = {
  envStatus,
  resolveWabaId,
  listTemplates,
  getTemplate,
  validateSpec,
  createTemplate,
};
