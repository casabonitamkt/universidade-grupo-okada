'use strict';

// Config de lançamento do Embedded Signup de coexistência (Fase 0 →
// ativação). O front (página conectar-whatsapp-consultora.html, restrita
// ao Master) chama esta rota com o JWT da sessão do CRM para receber os
// parâmetros do FB.login — appId e config_id NÃO ficam escritos no HTML
// público; só recebe quem passa em requireMasterAdmin (Master admin ou a
// conta nomeada do Kauã, allowlist de um e-mail em
// lib/embedded-signup-admin.cjs).
//
// Sem WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID na Vercel (a configuração é
// criada no painel do app Casa Bonita CRM, em sessão conjunta), responde
// 422 signup_not_configured e a página mostra "cadastro ainda não
// liberado" — nenhum fluxo é tentado.

const integration = require('../lib/muse-integration.cjs');
const signup = require('../lib/embedded-signup-coexistence.cjs');
const { requireMasterAdmin } = require('../lib/embedded-signup-admin.cjs');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return integration.reply(res, 405, { error: 'method_not_allowed' });
  }
  try {
    await requireMasterAdmin(req);
    const config = signup.buildLaunchConfig(process.env);
    if (!config) return integration.reply(res, 422, { error: 'signup_not_configured', configured: false });
    return integration.reply(res, 200, { configured: true, ...config });
  } catch (error) {
    return integration.fail(res, error);
  }
};
