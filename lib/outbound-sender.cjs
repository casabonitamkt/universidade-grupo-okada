'use strict';
// Disparador de REATIVAÇÃO (outbound) — WhatsApp Cloud API.
//
// Uso: reativar, em lotes pequenos, clientes que JÁ procuraram a Casa
// Bonita/Sierra antes (WhatsApp/Direct) e não se sabe se compraram —
// cronograma aprovado pelo Bruno: lotes diários a partir de 26/12/2026,
// com a lista final aprovada por ele antes de qualquer disparo.
//
// ESTADO (16/12/2026): NASCE DESLIGADO e em DRY-RUN.
// - Só roda com BRIDGE_OUTBOUND_ENABLED=true.
// - Dry-run é o padrão (BRIDGE_OUTBOUND_DRY_RUN diferente de 'false'):
//   apenas registra 'outbound_dry_run' com destino e prévia do texto —
//   NENHUMA chamada de rede é feita.
// - O envio real reutiliza o padrão de lib/whatsapp-cloud-bridge.cjs
//   (POST /{WHATSAPP_PHONE_NUMBER_ID}/messages com WHATSAPP_ACCESS_TOKEN).
//
// REGRAS:
// - Opt-out é absoluto: telefone que pediu para não receber é filtrado da
//   fila sempre (registerOptOut + lista extra por chamada).
// - Lotes pequenos com espaçamento entre mensagens (anti-bloqueio).
// - Nunca lança: cada contato vira um resultado; falhas são códigos, sem
//   conteúdo de credencial nos logs.
//
// ATENÇÃO (política da Meta): fora da janela de 24h, o WhatsApp oficial só
// aceita mensagem de TEMPLATE aprovado — texto livre só dentro da janela.
// O disparo real de reativação deve usar o template aprovado da WABA; o
// parâmetro `template` abaixo é o texto parametrizável desta fase de teste.

const GRAPH_VERSION = 'v21.0';

// TEXTO PADRÃO — RASCUNHO genérico de teste. A mensagem oficial de
// reativação aprovada pelo Bruno vive fora deste módulo e deve ser passada
// em options.template pela rotina que disparar os lotes.
const DEFAULT_TEMPLATE = 'Oi, {{nome}}! Aqui é da Casa Bonita 😊 Você já conversou com a gente sobre {{interesse}} — posso te ajudar a retomar de onde paramos?';

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

// --- Opt-out ---------------------------------------------------------------
const optOutSet = new Set();

function registerOptOut(phone) {
  const normalized = normalizePhone(phone);
  if (normalized) optOutSet.add(normalized);
  return normalized;
}

function clearOptOut(phone) {
  return optOutSet.delete(normalizePhone(phone));
}

function isOptedOut(phone) {
  return optOutSet.has(normalizePhone(phone));
}

// --- Flags -------------------------------------------------------------------
function outboundEnabled(env = process.env) {
  return env.BRIDGE_OUTBOUND_ENABLED === 'true';
}

function dryRun(env = process.env) {
  return env.BRIDGE_OUTBOUND_DRY_RUN !== 'false';
}

// --- Texto parametrizável ------------------------------------------------------
// Substitui {{chave}} pelos campos do contato: {{nome}} -> contact.name,
// {{interesse}} -> contact.interest; qualquer outra chave usa o campo de
// mesmo nome do contato. Chave sem valor vira texto vazio.
function renderTemplate(template, contact) {
  const values = {
    nome: contact?.name || '',
    interesse: contact?.interest || '',
    ...(contact || {}),
  };
  return String(template || '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (match, key) => {
    const value = values[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

// --- Envio real (mesmo padrão de lib/whatsapp-cloud-bridge.cjs) ---------------
async function sendCloudText(env, to, text, fetchImpl = fetch) {
  const response = await fetchImpl(
    'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) {
    let detail = '';
    try {
      const data = await response.json();
      const graphError = (data && data.error) || {};
      detail = 'graph_' + response.status
        + (graphError.code ? '_' + graphError.code : '')
        + (graphError.error_subcode ? '_' + graphError.error_subcode : '')
        + (graphError.type ? '_' + graphError.type : '');
    } catch { detail = 'graph_' + response.status; }
    throw Object.assign(new Error(detail), { code: 'graph_send_failed' });
  }
  return response.json().catch(() => ({}));
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Processa UM lote da fila de reativação.
// contacts: [{ phone, name, interest }] (lista já limpa e aprovada).
// options: {
//   template,          // texto parametrizável (padrão: DEFAULT_TEMPLATE)
//   batchSize = 20,    // tamanho máximo do lote por chamada
//   intervalMs = 3000, // espaçamento entre mensagens
//   optOut = [],       // telefones extras em opt-out nesta chamada
//   sleep,             // injetável (testes)
//   fetchImpl,         // injetável (testes) — em dry-run NUNCA é chamado
// }
// Retorna { status, total, processed, remaining, sent, dryRun, skippedOptOut,
//           failed, results: [{ phone, status }] }. Nunca lança.
async function processOutboundBatch(contacts, env = process.env, options = {}) {
  const summary = {
    status: 'disabled',
    total: Array.isArray(contacts) ? contacts.length : 0,
    processed: 0,
    remaining: 0,
    sent: 0,
    dryRun: 0,
    skippedOptOut: 0,
    failed: 0,
    results: [],
  };
  if (!outboundEnabled(env)) return summary;
  if (!Array.isArray(contacts) || !contacts.length) { summary.status = 'empty'; return summary; }

  const isDryRun = dryRun(env);
  if (!isDryRun && (!env.WHATSAPP_ACCESS_TOKEN || !/^\d{5,30}$/.test(env.WHATSAPP_PHONE_NUMBER_ID || ''))) {
    summary.status = 'not_configured';
    return summary;
  }

  const template = options.template || DEFAULT_TEMPLATE;
  const batchSize = Number.isInteger(options.batchSize) && options.batchSize > 0 ? options.batchSize : 20;
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 0 ? options.intervalMs : 3000;
  const sleep = typeof options.sleep === 'function' ? options.sleep : defaultSleep;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const extraOptOut = new Set((options.optOut || []).map(normalizePhone).filter(Boolean));

  const batch = contacts.slice(0, batchSize);
  summary.remaining = contacts.length - batch.length;
  summary.status = 'ok';

  let firstSend = true;
  for (const contact of batch) {
    const phone = normalizePhone(contact?.phone);
    summary.processed += 1;
    if (!phone) {
      summary.failed += 1;
      summary.results.push({ phone: null, status: 'invalid_phone' });
      continue;
    }
    if (optOutSet.has(phone) || extraOptOut.has(phone)) {
      summary.skippedOptOut += 1;
      summary.results.push({ phone, status: 'opt_out' });
      continue;
    }

    const text = renderTemplate(template, contact);

    if (isDryRun) {
      // Dry-run: só registra destino e prévia do texto. Nenhuma rede.
      console.info('outbound_dry_run', phone, text);
      summary.dryRun += 1;
      summary.results.push({ phone, status: 'dry_run' });
      continue;
    }

    try {
      if (!firstSend && intervalMs > 0) await sleep(intervalMs);
      firstSend = false;
      await sendCloudText(env, phone, text, fetchImpl);
      summary.sent += 1;
      summary.results.push({ phone, status: 'sent' });
    } catch (error) {
      summary.failed += 1;
      summary.results.push({ phone, status: 'failed', error: error.code || error.message || 'unknown' });
    }
  }
  return summary;
}

module.exports = {
  DEFAULT_TEMPLATE,
  normalizePhone,
  registerOptOut,
  clearOptOut,
  isOptedOut,
  outboundEnabled,
  dryRun,
  renderTemplate,
  sendCloudText,
  processOutboundBatch,
};
