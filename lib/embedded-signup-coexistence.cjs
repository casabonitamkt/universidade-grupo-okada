'use strict';
// Embedded Signup de coexistência (Fase 0) — o lado de código/config que
// é nosso. O cadastro de cada número de consultora é aberto pelo fluxo de
// Embedded Signup do app Casa Bonita CRM (Tech Provider), escolhendo
// "conectar a conta existente do WhatsApp Business app" — é assim que o
// número entra na Cloud API SEM sair do app do celular dela.
//
// O que este módulo faz:
// - buildLaunchConfig(env): monta os `extras` do FB.login para o fluxo de
//   onboarding de Business app users, com sessionInfoVersion 3 (a Meta
//   exige session logging do provedor) e o featureType de coexistência.
// - parseSessionInfo(payload): valida e resume a resposta de session
//   info que o front recebe da Meta (eventos FINISH / FINISH_ONLY_WABA /
//   CANCEL etc.), extraindo só phone_number_id e waba_id.
// - sanitizeSessionEvent(body): monta a linha segura para
//   crm_consultant_signup_events — NUNCA inclui `code`, token ou qualquer
//   credencial que o front possa mandar por engano.
//
// O que NÃO é código (pendência de painel/sessão conjunta, ver README):
// - criar a configuração de Embedded Signup no painel do app Casa Bonita
//   CRM e obter o config_id (env WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID);
// - a página de lançamento do fluxo (botão no painel do CRM) — o front
//   chama buildLaunchConfig por uma rota nossa e devolve a session info
//   para api/embedded-signup-session.js registrar;
// - a troca do `code` por token de negócio, se um dia necessária, é passo
//   de painel/servidor separado — NÃO passa por este módulo.

const FEATURE_TYPE_COEXISTENCE = 'whatsapp_business_app_onboarding';
// Conferido no configurador da Meta em 18/12/2026, na criação da
// configuração "ES Config" (config_id 1684575269837406): o exemplo de
// launch config do fluxo atual usa sessionInfoVersion '3' (string) e
// version 'v4'.
const SESSION_INFO_VERSION = '3';
const FLOW_VERSION = 'v4';
const SLUGS = new Set(['aline', 'juliana', 'grasiele']);

// Extras do FB.login para coexistência. configId vem da configuração de
// Embedded Signup criada no painel do app (pendência de sessão conjunta);
// sem ele, o lançamento não deve nem ser tentado — devolvemos null e o
// front mostra "cadastro ainda não liberado".
function buildLaunchConfig(env = process.env) {
  const configId = String(env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID || '').trim();
  if (!configId) return null;
  const appId = String(env.META_APP_ID || '').trim() || null;
  return {
    appId,
    configId,
    responseType: 'code',
    overrideDefaultResponseType: true,
    extras: {
      featureType: FEATURE_TYPE_COEXISTENCE,
      sessionInfoVersion: SESSION_INFO_VERSION,
      version: FLOW_VERSION,
    },
  };
}

// A resposta de session info da Meta (postMessage do iframe do signup)
// traz, nos eventos de conclusão, os ids do número e da WABA conectados.
// Qualquer outro campo é descartado aqui.
function parseSessionInfo(payload) {
  if (!payload || typeof payload !== 'object') return null;
  // Formato da Meta: { type, event, data: { phone_number_id, waba_id } }
  // — o evento vem no nível superior e os ids dentro de `data`. Aceitamos
  // também o formato achatado (ids no nível superior), por robustez.
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const eventRaw = typeof payload.event === 'string' ? payload.event : data.event;
  const event = typeof eventRaw === 'string' ? eventRaw.slice(0, 60) : null;
  if (!event) return null;
  const phoneNumberId = typeof data.phone_number_id === 'string' && /^\d{5,30}$/.test(data.phone_number_id)
    ? data.phone_number_id
    : null;
  const wabaId = typeof data.waba_id === 'string' && /^\d{5,30}$/.test(data.waba_id)
    ? data.waba_id
    : null;
  const finished = event === 'FINISH' || event === 'FINISH_ONLY_WABA' || event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
  return { event, phoneNumberId, wabaId, finished };
}

const FORBIDDEN_KEYS = new Set(['code', 'token', 'access_token', 'auth_code', 'authorization_code', 'secret', 'password']);

// Monta a linha de crm_consultant_signup_events a partir do corpo que o
// front envia ao endpoint de session logging. Remove qualquer chave de
// credencial, limita tamanhos e só aceita slug de consultora conhecido.
function sanitizeSessionEvent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const session = parseSessionInfo(body.session_info || body);
  const event = session?.event
    || (typeof body.event === 'string' ? body.event.slice(0, 60) : null);
  if (!event) return null;
  const slug = typeof body.consultant_slug === 'string' && SLUGS.has(body.consultant_slug)
    ? body.consultant_slug
    : null;
  const detail = {};
  const rawDetail = body.detail && typeof body.detail === 'object' && !Array.isArray(body.detail) ? body.detail : {};
  for (const [key, value] of Object.entries(rawDetail)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) continue;
    if (typeof value === 'string') detail[key.slice(0, 60)] = value.slice(0, 200);
    else if (typeof value === 'number' || typeof value === 'boolean') detail[key.slice(0, 60)] = value;
  }
  return {
    session_id: typeof body.session_id === 'string' ? body.session_id.slice(0, 120) : null,
    event,
    consultant_slug: slug,
    phone_number_id: session?.phoneNumberId || null,
    waba_id: session?.wabaId || null,
    detail,
    finished: Boolean(session?.finished),
  };
}

module.exports = {
  buildLaunchConfig,
  parseSessionInfo,
  sanitizeSessionEvent,
  FEATURE_TYPE_COEXISTENCE,
  SESSION_INFO_VERSION,
  FLOW_VERSION,
};
