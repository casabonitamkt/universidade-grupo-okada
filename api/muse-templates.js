'use strict';
// /api/muse-templates — gestão dos templates da WABA oficial (criar e
// consultar), lado servidor, para as frentes de primeiro contato da Muse
// (visitantes de Porto Rico no recesso de 2026 foi a primeira).
//
// Por que existe: as credenciais da Cloud API vivem só nas envs da Vercel
// (sensíveis, write-only) — nenhum script local as lê. É o mesmo desenho
// do /api/muse-renotify (PR #326): a operação roda dentro da aplicação,
// autenticada pela mesma credencial Bearer dos demais /api/muse-*.
//
// GET  ?action=env                       → presença das envs (só booleanos)
// GET  ?action=list[&waba_id=]           → templates da WABA (resumo)
// GET  ?action=status&id=<template_id>   → status de um template
// POST {action:'create', waba_id?, template:{name, category, language,
//        body_text, body_example?}}      → submete template à Meta
const m = require('../lib/muse-integration.cjs');
const templates = require('../lib/whatsapp-templates.cjs');

function graphFailure(res, result) {
  return m.reply(res, 502, { error: result.error || 'graph_failed' });
}

module.exports = async function handler(req, res) {
  try {
    m.authenticateMuse(req);
    if (req.method === 'GET') {
      const action = typeof req.query?.action === 'string' ? req.query.action : '';
      if (action === 'env') {
        return m.reply(res, 200, { env: templates.envStatus(process.env) });
      }
      if (action === 'list') {
        const waba = typeof req.query?.waba_id === 'string' ? req.query.waba_id : null;
        const result = await templates.listTemplates(process.env, waba);
        if (!result.ok) {
          if (result.error === 'waba_id_missing') throw new m.ApiError(422, 'waba_id_missing');
          if (result.error === 'not_configured') throw new m.ApiError(503, 'integration_not_configured');
          return graphFailure(res, result);
        }
        return m.reply(res, 200, { waba_id: result.waba_id, templates: result.templates });
      }
      if (action === 'status') {
        const id = typeof req.query?.id === 'string' ? req.query.id : null;
        const result = await templates.getTemplate(process.env, id);
        if (!result.ok) {
          if (result.error === 'template_id_invalid') throw new m.ApiError(400, 'template_id_invalid');
          if (result.error === 'not_configured') throw new m.ApiError(503, 'integration_not_configured');
          return graphFailure(res, result);
        }
        return m.reply(res, 200, { template: result.template });
      }
      throw new m.ApiError(400, 'action_invalid');
    }
    if (req.method === 'POST') {
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        throw new m.ApiError(415, 'json_required');
      }
      const raw = await m.readRaw(req, m.MAX_JSON_BYTES);
      let input;
      try { input = JSON.parse(raw.toString('utf8')); } catch { throw new m.ApiError(400, 'invalid_json'); }
      if (input?.action !== 'create') throw new m.ApiError(400, 'action_invalid');
      const waba = typeof input?.waba_id === 'string' ? input.waba_id : null;
      const result = await templates.createTemplate(process.env, waba, input?.template || {});
      if (!result.ok) {
        if (result.error === 'waba_id_missing') throw new m.ApiError(422, 'waba_id_missing');
        if (result.error === 'not_configured') throw new m.ApiError(503, 'integration_not_configured');
        if (String(result.error).startsWith('template_')) throw new m.ApiError(422, result.error);
        return graphFailure(res, result);
      }
      return m.reply(res, 201, { waba_id: result.waba_id, template: result.template });
    }
    return m.reply(res, 405, { error: 'method_not_allowed' });
  } catch (error) { return m.fail(res, error); }
};
module.exports.config = { api: { bodyParser: false } };
