'use strict';

// Session logging do Embedded Signup de coexistência (Fase 0).
// A Meta exige que o Tech Provider registre os eventos da sessão de
// cadastro. O front (página de lançamento no painel do CRM) envia cada
// evento para cá; nós gravamos o RESUMO seguro em
// crm_consultant_signup_events e, quando o evento é de conclusão com
// phone_number_id, amarramos o número ao canal da consultora em
// crm_consultant_channels (status segue 'pending' até a assinatura dos
// campos do webhook ser confirmada na sessão conjunta — nada é ativado
// por este endpoint).
//
// PROTEÇÃO (um dos dois caminhos):
// 1. mesma credencial dos despachantes (header
//    x-bridge-dispatch-secret = BRIDGE_DISPATCH_SECRET ou Bearer
//    CRON_SECRET) — chamadas servidor-a-servidor;
// 2. JWT da sessão do CRM autorizado por lib/embedded-signup-admin.cjs
//    (Master com profile role='admin' OU a conta nomeada do Kauã,
//    allowlist de um e-mail) — é o caminho da página de lançamento, que
//    roda no navegador e NÃO conhece nenhum segredo de servidor.
// Sem um dos dois, 403.
// NUNCA grava `code`/token: sanitizeSessionEvent remove essas chaves.

const { createHash, timingSafeEqual } = require('node:crypto');
const integration = require('../lib/muse-integration.cjs');
const signup = require('../lib/embedded-signup-coexistence.cjs');
const { requireMasterAdmin } = require('../lib/embedded-signup-admin.cjs');

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}

function authorized(req, env) {
  if (sameSecret(req.headers?.['x-bridge-dispatch-secret'], env.BRIDGE_DISPATCH_SECRET)) return true;
  const auth = req.headers?.authorization || '';
  const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  return sameSecret(bearer, env.CRON_SECRET);
}

function json(res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).end(JSON.stringify(payload));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024) throw new RangeError('body_too_large');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

module.exports = async function handler(req, res) {
  const env = process.env;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'method_not_allowed' });
  }
  if (!authorized(req, env)) {
    try {
      await requireMasterAdmin(req);
    } catch {
      return json(res, 403, { error: 'forbidden' });
    }
  }

  let body;
  try {
    body = await readJson(req);
  } catch {
    return json(res, 400, { error: 'invalid_json' });
  }
  const row = signup.sanitizeSessionEvent(body);
  if (!row) return json(res, 422, { error: 'invalid_session_event' });

  try {
    const config = integration.cfg();
    await integration.rest(config, 'crm_consultant_signup_events', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        session_id: row.session_id,
        event: row.event,
        consultant_slug: row.consultant_slug,
        phone_number_id: row.phone_number_id,
        waba_id: row.waba_id,
        detail: row.detail,
      }),
    });
    // Conclusão do cadastro com número identificado + consultora
    // conhecida: amarra o phone_number_id ao canal dela. A flag de
    // ingestão continua desligada e o status só vira 'active' no
    // account_update/painel — aqui nada é ativado.
    if (row.finished && row.phone_number_id && row.consultant_slug) {
      await integration.rest(config, 'crm_consultant_channels?consultant_slug=eq.' + row.consultant_slug, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          phone_number_id: row.phone_number_id,
          waba_id: row.waba_id || undefined,
          connected_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });
      console.info('consultant_coex_signup_finished', row.consultant_slug);
    }
    return json(res, 200, { recorded: true, finished: row.finished });
  } catch (error) {
    console.error('embedded_signup_session_failed', error?.code || 'unknown');
    return json(res, 500, { recorded: false, error: 'record_failed' });
  }
};
