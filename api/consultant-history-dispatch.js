'use strict';

// Despachante da fila de histórico da coexistência (Fase 0): o webhook de
// history grava o payload bruto em crm_consultant_history_jobs (resposta
// 200 rápida para a Meta) e este endpoint drena a fila, gravando as
// mensagens de 180 dias em crm_consultant_messages com deduplicação por
// wamid. Roda por cron (ver vercel.json) ou chamada manual.
//
// PROTEÇÃO: mesma credencial dos demais despachantes — header
// x-bridge-dispatch-secret = BRIDGE_DISPATCH_SECRET ou Authorization:
// Bearer <CRON_SECRET> (cron nativo da Vercel). Sem credencial, 403.
// Com BRIDGE_CONSULTANT_COEX_ENABLED desligada, responde 200 sem tocar
// na fila (a coexistência inteira nasce desligada).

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
  if (!coex.coexEnabled(env)) return json(res, 200, { checked: 0, done: 0, failed: 0, disabled: true });
  try {
    const result = await coex.processHistoryJobs({}, 3);
    console.info('consultant_history_dispatch_result', 'done=' + result.done, 'failed=' + result.failed);
    return json(res, 200, result);
  } catch (error) {
    console.error('consultant_history_dispatch_failed', error?.code || 'unknown');
    return json(res, 500, { checked: 0, done: 0, failed: 0, error: 'dispatch_failed' });
  }
};
