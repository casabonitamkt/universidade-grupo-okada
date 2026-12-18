'use strict';
// Autorização das rotas de LANÇAMENTO do Embedded Signup de coexistência
// (api/embedded-signup-config.js e o caminho humano de
// api/embedded-signup-session.js).
//
// Quem pode lançar o cadastro de um número de consultora é só o Master:
// usuário logado no CRM (Supabase Auth) com profile role='admin' — o
// mesmo critério que api/muse-leads usa para o Master em authorizeLead
// (authenticateHuman valida o JWT no Supabase Auth; o papel vem de
// `profiles` via service role). NENHUM segredo de servidor
// (BRIDGE_DISPATCH_SECRET/CRON_SECRET) vai para o navegador: o front
// manda o JWT da sessão do CRM e a conferência é toda no servidor.
//
// A fábrica aceita a integração por injeção para os testes rodarem com
// um Supabase falso; em produção usa lib/muse-integration.cjs.

const defaultIntegration = require('./muse-integration.cjs');

function createSignupAdmin(integration = defaultIntegration) {
  async function requireMasterAdmin(req) {
    const config = integration.cfg();
    const userId = await integration.authenticateHuman(req, config);
    const profiles = await integration.rest(
      config,
      integration.query('profiles', { select: 'id,role', id: 'eq.' + userId, limit: '1' }),
    );
    const profile = profiles?.[0];
    if (!profile || profile.id !== userId || profile.role !== 'admin') {
      throw new integration.ApiError(403, 'forbidden');
    }
    return userId;
  }
  return { requireMasterAdmin };
}

module.exports = { createSignupAdmin, ...createSignupAdmin() };
