'use strict';

// Console de MODERAÇÃO de comentários do Instagram da ponte — executa, com o
// token do próprio app (usuário do sistema "Ponte Muse"), as ações de
// moderação que a API suporta: ocultar, desocultar e excluir um comentário.
//
// POR QUE EXISTE (01/01/2027): o App Review da Meta rejeitou a submissão
// 3558929960980783 porque o screencast não mostrava o ciclo completo de
// moderação de comentários. Este endpoint é a superfície pela qual a equipe
// executa e demonstra esse ciclo (responder já é automático pelo webhook;
// ocultar/excluir são ações deliberadas da equipe). A API do Instagram não
// oferece edição de comentários — o ciclo completo suportado é responder,
// ocultar e excluir.
//
// ATIVACAO: env BRIDGE_COMMENTS_MODERATION_TEST=true criada em 01/01/2027
// (este commit existe para o redeploy de producao enxergar a env nova).
//
// TRAVAS (todas obrigatórias):
// - Só POST, com o MESMO segredo do despachante (header
//   x-bridge-dispatch-secret = BRIDGE_DISPATCH_SECRET, ou Authorization:
//   Bearer <CRON_SECRET>), comparação timing-safe. Sem segredo válido: 403.
// - Só roda com BRIDGE_COMMENTS_MODERATION_TEST=true explícito na env.
//   Sem a flag, responde 404 como se não existisse.
// - Corpo: { action: 'hide' | 'unhide' | 'delete', comment_id: '<id>' }.
// - Nunca registra o texto do comentário nem o token; logs só com códigos.

const { createHash, timingSafeEqual } = require('node:crypto');
const { graphCommentHide, graphCommentDelete } = require('../lib/instagram-comments.cjs');

const COMMENT_ID = /^\d{1,30}$/;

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
  const headerSecret = req.headers['x-bridge-dispatch-secret'];
  if (sameSecret(headerSecret, env.BRIDGE_DISPATCH_SECRET)) return true;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ') && sameSecret(auth.slice(7), env.CRON_SECRET)) return true;
  return false;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

module.exports = async function handler(req, res) {
  const env = process.env;
  if (env.BRIDGE_COMMENTS_MODERATION_TEST !== 'true') return json(res, 404, { error: 'not_found' });
  if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
  if (!authorized(req, env)) return json(res, 403, { error: 'forbidden' });

  const body = await readBody(req);
  const action = body && body.action;
  const commentId = body && typeof body.comment_id === 'string' ? body.comment_id : '';
  if (!COMMENT_ID.test(commentId)) return json(res, 400, { error: 'invalid_comment_id' });

  try {
    let result;
    if (action === 'hide') result = await graphCommentHide(env, commentId, true);
    else if (action === 'unhide') result = await graphCommentHide(env, commentId, false);
    else if (action === 'delete') result = await graphCommentDelete(env, commentId);
    else return json(res, 400, { error: 'invalid_action' });
    console.info('instagram_comment_moderation_ok', action);
    return json(res, 200, { ok: true, action, result });
  } catch (error) {
    console.error('instagram_comment_moderation_failed', action, error.code || 'unknown');
    return json(res, 502, { ok: false, action, error: error.code || 'graph_error' });
  }
};
