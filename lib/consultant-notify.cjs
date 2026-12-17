'use strict';
// Aviso à consultora no WhatsApp quando um card cai para ela (decisão do
// Bruno, 17/12/2026): as consultoras trabalham pelo WhatsApp do celular,
// não com o CRM aberto o tempo todo — então, a cada handoff concluído, o
// número oficial da loja (44 9133-1133, Cloud API) envia o template
// novo_lead_consultora para o WhatsApp pessoal da consultora, com o resumo
// do cliente e o telefone dele (o corpo do template monta o link wa.me
// para ela chamar o cliente com um toque).
//
// SEGURANÇA (nasce desligado, proposital):
// - Só roda com BRIDGE_CONSULTANT_NOTIFY_ENABLED=true. Sem a flag, retorna
//   'disabled' sem tocar em rede nem em banco.
// - O número de aviso de cada consultora fica em
//   crm_muse_consultants.notify_phone (migration
//   20261217_consultant_notify_phone.sql), cadastrado manualmente pela
//   equipe. Sem número, registra consultant_notify_skipped no_phone e
//   segue — este módulo nunca inventa número.
// - NUNCA lança exceção para o fluxo principal: qualquer falha vira log
//   consultant_notify_failed <motivo> e a conversa segue handed_off.
// - Logs nunca trazem número de telefone nem conteúdo de mensagem.

const integration = require('./muse-integration.cjs');

const TEMPLATE_NAME = 'novo_lead_consultora';
const TEMPLATE_LANGUAGE = 'pt_BR';
const CACHE_TTL_MS = 5 * 60 * 1000;

// Cache simples em memória (slug -> dados de aviso), para não consultar o
// banco a cada handoff. TTL curto: se a equipe cadastrar ou corrigir um
// número, ele passa a valer em poucos minutos, sem reiniciar nada.
const consultantCache = new Map();

function notifyEnabled(env = process.env) {
  return env.BRIDGE_CONSULTANT_NOTIFY_ENABLED === 'true';
}

// "+55 44 99988-7766" a partir dos dígitos com código do país. Se o formato
// fugir do esperado, devolve os dígitos puros (o template recebe texto).
function formatPhoneBR(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    const ddd = digits.slice(2, 4);
    const number = digits.slice(4);
    const split = number.length === 9 ? 5 : 4;
    return `+55 ${ddd} ${number.slice(0, split)}-${number.slice(split)}`;
  }
  return digits;
}

function firstName(fullName) {
  const name = String(fullName || '').trim();
  return name ? name.split(/\s+/)[0] : null;
}

// Busca (com cache) o número de aviso e o primeiro nome da consultora pelo
// slug, via REST do Supabase (mesmo cfg/rest/query do restante do sistema).
// Devolve null quando o slug não existe em crm_muse_consultants.
async function lookupConsultant(deps, slug) {
  const cached = consultantCache.get(slug);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const rows = await rest(config, query('crm_muse_consultants', {
    select: 'slug,consultant_id,notify_phone',
    slug: 'eq.' + slug,
    limit: '1',
  }));
  const row = rows?.[0];
  if (!row) return null;
  let name = null;
  if (row.consultant_id) {
    const profiles = await rest(config, query('profiles', {
      select: 'full_name',
      id: 'eq.' + row.consultant_id,
      limit: '1',
    }));
    name = firstName(profiles?.[0]?.full_name);
  }
  const data = {
    notifyPhone: String(row.notify_phone || '').replace(/\D/g, '') || null,
    firstName: name,
  };
  consultantCache.set(slug, { at: Date.now(), data });
  return data;
}

// Envio padrão: o POST de template mora no adaptador Cloud
// (sendCloudTemplate), que concentra a chamada Graph do WhatsApp oficial e
// o tratamento de erro dela — aqui não se duplica essa lógica. Require
// preguiçoso para não criar ciclo de módulos (o adaptador Cloud importa
// este módulo no topo do arquivo).
async function defaultSendTemplate(env, to, params) {
  const cloud = require('./whatsapp-cloud-bridge.cjs');
  return cloud.sendCloudTemplate(env, to, TEMPLATE_NAME, TEMPLATE_LANGUAGE, params);
}

// deps: { env?, config?, rest?, query?, sendTemplate? } — os testes injetam
// rest/sendTemplate stubados; em produção, os adaptadores passam só { env }.
// handoff: { consultant, is_test, client_name, city, product_interest,
// client_phone } (montado pelo processEvent a partir do collected +
// retorno do ingest; is_test marca handoff de teste do piloto).
// Retorna um código curto de resultado; nunca lança.
async function maybeNotifyConsultant(deps = {}, handoff = {}) {
  const env = deps.env || process.env;
  if (!notifyEnabled(env)) return 'disabled';
  try {
    const slug = typeof handoff.consultant === 'string' && handoff.consultant.trim()
      ? handoff.consultant.trim()
      : null;
    if (!slug) {
      console.error('consultant_notify_skipped', 'no_consultant');
      return 'skipped_no_consultant';
    }
    const clientPhone = String(handoff.client_phone || '').replace(/\D/g, '');
    if (!clientPhone) {
      console.error('consultant_notify_failed', 'missing_client_phone');
      return 'failed';
    }
    const consultant = await lookupConsultant(deps, slug);
    if (!consultant) {
      console.error('consultant_notify_failed', 'consultant_not_found');
      return 'failed';
    }
    if (!consultant.notifyPhone) {
      console.error('consultant_notify_skipped', 'no_phone');
      return 'skipped_no_phone';
    }
    // Lead de teste (piloto): o nome do cliente vai sinalizado com
    // "[TESTE] " no aviso, para a consultora não abordar um "cliente" que
    // é teste interno — muda só o VALOR do parâmetro; o template
    // aprovado na Meta é o mesmo. Lead real segue sem prefixo.
    const clientName = String(handoff.client_name || 'Cliente');
    // Ordem dos parâmetros do corpo do template novo_lead_consultora:
    // 1) primeiro nome da consultora, 2) nome do cliente, 3) cidade,
    // 4) produto de interesse, 5) telefone do cliente formatado,
    // 6) telefone do cliente só dígitos (o corpo monta o link wa.me).
    const params = [
      consultant.firstName || slug,
      (handoff.is_test ? `[TESTE] ${clientName}` : clientName).slice(0, 120),
      String(handoff.city || 'não informada').slice(0, 120),
      String(handoff.product_interest || 'não informado').slice(0, 200),
      formatPhoneBR(clientPhone),
      clientPhone,
    ];
    const send = deps.sendTemplate || defaultSendTemplate;
    await send(env, consultant.notifyPhone, params);
    console.info('consultant_notify_sent', slug);
    return 'sent';
  } catch (error) {
    console.error('consultant_notify_failed', (error && (error.message || error.code)) || 'unknown');
    return 'failed';
  }
}

function clearConsultantCache() {
  consultantCache.clear();
}

module.exports = {
  maybeNotifyConsultant,
  notifyEnabled,
  formatPhoneBR,
  firstName,
  lookupConsultant,
  clearConsultantCache,
  TEMPLATE_NAME,
  TEMPLATE_LANGUAGE,
};
