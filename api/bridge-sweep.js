'use strict';

// Varredor de conversas paradas da ponte (item 4 da Fase 1, 18/12/2026):
// acorda a cada 30 minutos (cron da Vercel, ver vercel.json) e recupera
// as conversas em coleta abandonadas há mais de 2h — gera o card pela
// válvula de silêncio (com aviso à consultora via re-notify) ou registra
// alerta interno quando falta o mínimo. Lógica em lib/bridge-sweep.cjs.
//
// PROTEÇÃO: idêntica à do despachante (api/bridge-dispatch.js) — header
// x-bridge-dispatch-secret = BRIDGE_DISPATCH_SECRET ou Authorization:
// Bearer <CRON_SECRET> do cron nativo da Vercel. Sem credencial, 403.
// Nunca lança: responde JSON com o resumo da varredura.

const { createHash, timingSafeEqual } = require('node:crypto');
const sweep = require('../lib/bridge-sweep.cjs');

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) return false;
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(actual), hash(expected));
}

function json(res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).end(JSON.stringify(payload));
}

function authorized(req, env) {
  if (sameSecret(req.headers?.['x-bridge-dispatch-secret'], env.BRIDGE_DISPATCH_SECRET)) return true;
  const auth = req.headers?.authorization || req.headers?.Authorization || '';
  const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  return sameSecret(bearer, env.CRON_SECRET);
}

module.exports = async function handler(req, res) {
  const env = process.env;
  if (!authorized(req, env)) {
    return json(res, 403, { error: 'forbidden' });
  }
  try {
    const summary = await sweep.runSweep();
    console.info('bridge_sweep_result', 'checked=' + summary.checked, 'cards=' + summary.cards, 'alerts=' + summary.alerts, 'skipped=' + summary.skipped);
    return json(res, 200, summary);
  } catch (error) {
    console.error('bridge_sweep_failed', String(error?.code || error?.message || 'sweep_failed').slice(0, 120));
    return json(res, 500, { error: error?.code || 'sweep_failed' });
  }
};
