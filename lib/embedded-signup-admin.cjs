'use strict';
// Autorização das rotas de LANÇAMENTO do Embedded Signup de coexistência
// (api/embedded-signup-config.js e o caminho humano de
// api/embedded-signup-session.js).
//
// Quem pode lançar o cadastro de um número de consultora:
// 1. o Master: usuário logado no CRM (Supabase Auth) com profile
//    role='admin' — o mesmo critério que api/muse-leads usa para o Master
//    em authorizeLead (authenticateHuman valida o JWT no Supabase Auth; o
//    papel vem de `profiles` via service role); OU
// 2. a conta NOMEADA do Kauã (Marketing), casabonitamoveis.mkt@gmail.com —
//    allowlist de UM e-mail específico, liberada em 18/12/2026 para as
//    sessões de conexão conduzidas por ele (a conta dele não é Master).
//    NÃO é o cargo Marketing: qualquer outro e-mail continua barrado.
//    O e-mail vem do Supabase Auth (admin API com a service role), nunca
//    de header ou do corpo da requisição.
// NENHUM segredo de servidor (BRIDGE_DISPATCH_SECRET/CRON_SECRET) vai
// para o navegador: o front manda o JWT da sessão do CRM e a conferência
// é toda no servidor.
//
// A fábrica aceita a integração (e um buscador de e-mail) por injeção
// para os testes rodarem com um Supabase falso; em produção usa
// lib/muse-integration.cjs e a admin API do Supabase Auth.

const defaultIntegration = require('./muse-integration.cjs');

const LAUNCH_ALLOWED_EMAILS = new Set(['casabonitamoveis.mkt@gmail.com']);

async function defaultFetchUserEmail(config, userId) {
  const response = await fetch(config.url + '/auth/v1/admin/users/' + userId, {
    headers: { apikey: config.service, Authorization: 'Bearer ' + config.service },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;
  const user = await response.json();
  return typeof user?.email === 'string' ? user.email : null;
}

function createSignupAdmin(integration = defaultIntegration, deps = {}) {
  const fetchUserEmail = deps.fetchUserEmail
    || integration.fetchUserEmail
    || (integration === defaultIntegration ? defaultFetchUserEmail : null);
  async function requireMasterAdmin(req) {
    const config = integration.cfg();
    const userId = await integration.authenticateHuman(req, config);
    const profiles = await integration.rest(
      config,
      integration.query('profiles', { select: 'id,role', id: 'eq.' + userId, limit: '1' }),
    );
    const profile = profiles?.[0];
    if (profile && profile.id === userId && profile.role === 'admin') {
      return userId;
    }
    // Conta nomeada (allowlist de um e-mail): confere o e-mail REAL da
    // conta autenticada no Supabase Auth — não basta o cargo.
    if (fetchUserEmail) {
      let email = null;
      try { email = await fetchUserEmail(config, userId); } catch { email = null; }
      if (email && LAUNCH_ALLOWED_EMAILS.has(String(email).trim().toLowerCase())) {
        return userId;
      }
    }
    throw new integration.ApiError(403, 'forbidden');
  }
  return { requireMasterAdmin };
}

module.exports = { createSignupAdmin, LAUNCH_ALLOWED_EMAILS, ...createSignupAdmin() };
