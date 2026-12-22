'use strict';

// Monitor de silêncio da coexistência (Fase 0): confere o termômetro
// last_echo_at de cada número de consultora conectado. Número ativo com
// mais de 48h sem nenhum echo em dia útil (America/Sao_Paulo) é sinal de
// desconexão silenciosa se aproximando (a Meta desconecta após ~14 dias
// sem abrir o app) — o monitor grava o alerta em crm_consultant_alerts
// (no máximo 1 por número a cada 24h) para a rotina diária/Master agir.
//
// PROTEÇÃO: header x-bridge-dispatch-secret = BRIDGE_DISPATCH_SECRET ou
// Authorization: Bearer <CRON_SECRET>. Sem credencial, 403. Com a flag
// BRIDGE_CONSULTANT_COEX_ENABLED desligada, responde 200 sem checar nada.

const { createHash, timingSafeEqual } = require('node:crypto');
const coex = require('../lib/consultant-coexistence.cjs');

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

module.exports = async function handler(req, res) {
  const env = process.env;
  if (!authorized(req, env)) return json(res, 403, { error: 'forbidden' });
  if (!coex.coexEnabled(env)) return json(res, 200, { checked: 0, stale: [], alerts: 0, disabled: true });
  try {
    const result = await coex.checkSilence({});
    console.info('consultant_coex_monitor_result', 'stale=' + result.stale.length, 'alerts=' + result.alerts,
      'unverified=' + result.unverified);
    return json(res, 200, result);
  } catch (error) {
    console.error('consultant_coex_monitor_failed', error?.code || 'unknown');
    return json(res, 500, { checked: 0, stale: [], alerts: 0, error: 'monitor_failed' });
  }
};
