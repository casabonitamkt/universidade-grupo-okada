'use strict';
// Re-aviso à consultora de um lead que JÁ existe (correção estrutural,
// 18/12/2026): o aviso novo_lead_consultora só era disparado pelos
// adaptadores de canal no momento do handoff ao vivo
// (lib/whatsapp-cloud-bridge.cjs / lib/instagram-bridge.cjs →
// lib/consultant-notify.cjs). Cards criados pela ingestão fora desse
// fluxo — recuperações manuais via /api/muse-leads e, no futuro, o
// varredor da ponte — nasciam SEM aviso: a consultora só descobria o
// card abrindo o CRM, embora a regra do Bruno seja o aviso no WhatsApp
// pessoal dela a cada card novo.
//
// Este módulo monta, a partir do lead gravado, o MESMO handoff que o
// processEvent monta no fluxo ao vivo (lib/muse-bridge.cjs) e chama
// maybeNotifyConsultant. O envio em si — lookup do número de aviso,
// montagem dos parâmetros do template e a chamada Graph — continua
// sendo 100% do lib/consultant-notify.cjs; nada é duplicado aqui.
//
// IDEMPOTÊNCIA (limite conhecido, documentado de propósito): NÃO existe
// registro em banco dos avisos já enviados — o fluxo ao vivo só
// registra em log de console (consultant_notify_sent). Este caminho
// envia UMA vez por chamada e não tem como saber se o lead já foi
// avisado; a idempotência é responsabilidade do chamador. Se um dia
// houver rastro em banco dos avisos, a checagem entra aqui.
//
// PROTEÇÕES:
// - Só lead source='muse' (mesma postura do authorizeLead: lead de
//   outra origem é "não encontrado" para os endpoints /api/muse-*).
// - Lead de teste NUNCA é re-avisado por aqui (422 test_lead_refused) e
//   lead arquivado também não (422 lead_archived).
// - O envio segue atrás da flag BRIDGE_CONSULTANT_NOTIFY_ENABLED,
//   dentro do maybeNotifyConsultant — sem a flag, nada sai.
// - O número de aviso da consultora nunca aparece em log nem na
//   resposta; os parâmetros montados voltam só na resposta autenticada
//   do endpoint, para o chamador conferir o que foi enviado.

const integration = require('./muse-integration.cjs');
const notify = require('./consultant-notify.cjs');
const cloud = require('./whatsapp-cloud-bridge.cjs');

const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/;

// sendTemplate injetado no maybeNotifyConsultant: delega para o MESMO
// sendCloudTemplate que o default do módulo usa (nenhuma lógica de
// envio nova) e só captura a resposta/erro da Graph, para o endpoint
// devolver o message id — ou o erro exato da Meta — a quem chamou.
function capturingSendTemplate(capture) {
  return async (env, to, params) => {
    capture.params = params;
    try {
      const response = await cloud.sendCloudTemplate(
        env, to, notify.TEMPLATE_NAME, notify.TEMPLATE_LANGUAGE, params,
      );
      capture.response = response;
      return response;
    } catch (error) {
      capture.error = error;
      throw error;
    }
  };
}

async function loadLead(deps, selector) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  let leadId = null;
  if (selector.lead_id) {
    if (!integration.UUID.test(selector.lead_id)) {
      throw new integration.ApiError(400, 'invalid_lead_id');
    }
    leadId = selector.lead_id;
  } else if (selector.external_event_id) {
    if (!EVENT_ID.test(selector.external_event_id)) {
      throw new integration.ApiError(400, 'invalid_event_id');
    }
    const events = await rest(config, query('crm_muse_events', {
      select: 'event_id,lead_id',
      event_id: 'eq.' + selector.external_event_id,
      limit: '1',
    }));
    if (!events?.[0]?.lead_id) throw new integration.ApiError(404, 'lead_not_found');
    leadId = events[0].lead_id;
  } else {
    throw new integration.ApiError(400, 'selector_required');
  }
  const leads = await rest(config, query('crm_pilot_leads', {
    select: 'id,source,phone,display_name,owner_consultant_id,is_test,archived_at',
    id: 'eq.' + leadId,
    limit: '1',
  }));
  const lead = leads?.[0];
  if (!lead || lead.source !== 'muse') {
    throw new integration.ApiError(404, 'lead_not_found');
  }
  return { config, lead };
}

// deps: { env?, config?, rest?, query?, sendTemplate?, notify? } — os
// testes injetam rest/sendTemplate stubados; em produção o endpoint
// passa só { config } e o restante resolve pelos defaults.
// selector: { lead_id } OU { external_event_id } (o endpoint garante
// que só um vem; aqui lead_id tem precedência).
// Retorna { outcome, lead_id, consultant, message_id?, params?,
// detail? } com outcome = código do maybeNotifyConsultant ('sent',
// 'failed', 'disabled', 'skipped_no_consultant', 'skipped_no_phone').
// Erros de validação/existência sobem como ApiError.
async function renotifyConsultant(deps = {}, selector = {}) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const { config, lead } = await loadLead(deps, selector);
  if (lead.is_test) throw new integration.ApiError(422, 'test_lead_refused');
  if (lead.archived_at) throw new integration.ApiError(422, 'lead_archived');

  const detailRows = await rest(config, query('crm_muse_lead_details', {
    select: 'city,product_interest',
    lead_id: 'eq.' + lead.id,
    limit: '1',
  }));
  const details = detailRows?.[0] || null;

  let slug = null;
  if (lead.owner_consultant_id) {
    const consultants = await rest(config, query('crm_muse_consultants', {
      select: 'slug',
      consultant_id: 'eq.' + lead.owner_consultant_id,
      limit: '1',
    }));
    slug = consultants?.[0]?.slug || null;
  }

  // O MESMO formato de handoff que o processEvent monta no fluxo ao
  // vivo: consultora já definida no card pelo rodízio, nome/telefone do
  // cliente do lead, cidade/produto da qualificação gravada.
  const handoff = {
    consultant: slug,
    is_test: false,
    client_name: lead.display_name || null,
    city: details?.city || null,
    product_interest: details?.product_interest || null,
    client_phone: lead.phone || null,
  };

  const capture = {};
  const notifyFn = deps.notify || notify.maybeNotifyConsultant;
  const outcome = await notifyFn({
    env: deps.env || process.env,
    config,
    rest,
    query,
    sendTemplate: deps.sendTemplate || capturingSendTemplate(capture),
  }, handoff);

  const result = { outcome, lead_id: lead.id, consultant: slug };
  if (outcome === 'sent') {
    result.message_id = capture.response?.messages?.[0]?.id || null;
    result.params = capture.params || null;
  } else if (outcome === 'failed' && capture.error) {
    // A mensagem do erro do sendCloudTemplate já vem sanitizada pelo
    // adaptador (status/código/subcódigo da Graph, sem dados pessoais).
    result.detail = String(capture.error.message || capture.error.code || 'unknown');
  }
  return result;
}

module.exports = { renotifyConsultant, capturingSendTemplate };
