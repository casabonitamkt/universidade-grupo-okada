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
// GET  ?action=sends&campaign=<key>      → registros de envio da campanha
// POST {action:'create', waba_id?, template:{name, category, language,
//        body_text, body_example?}}      → submete template à Meta
// POST {action:'send', campaign, to, template_name, language?,
//        body_params?, waba_id?}         → envia template APROVADO a um
//        destinatário (reparo de 22/12/2026: lib/whatsapp-template-send
//        .cjs — confere APPROVED na fonte, opt-out e idempotência por
//        campanha na tabela crm_template_sends, registra message id)
// POST {action:'opt_out', campaign, to, template_name}
//                                        → registra opt-out (resposta SAIR)
const m = require('../lib/muse-integration.cjs');
const templates = require('../lib/whatsapp-templates.cjs');
const sender = require('../lib/whatsapp-template-send.cjs');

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
      if (action === 'sends') {
        const campaign = typeof req.query?.campaign === 'string' ? req.query.campaign : null;
        const result = await sender.listSends(process.env, campaign);
        if (!result.ok) {
          if (result.error === 'campaign_invalid') throw new m.ApiError(400, 'campaign_invalid');
          if (result.error === 'not_configured') throw new m.ApiError(503, 'integration_not_configured');
          throw new m.ApiError(503, result.error);
        }
        return m.reply(res, 200, { campaign, sends: result.sends });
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
      if (input?.action === 'send' || input?.action === 'opt_out') {
        const result = input.action === 'send'
          ? await sender.sendTemplate(process.env, input)
          : await sender.registerOptOut(process.env, input);
        if (!result.ok) {
          if (result.error === 'not_configured') throw new m.ApiError(503, 'integration_not_configured');
          if (result.error === 'waba_id_missing') throw new m.ApiError(422, 'waba_id_missing');
          if (result.error === 'recipient_opted_out') throw new m.ApiError(422, 'recipient_opted_out');
          if (result.error === 'template_not_approved') throw new m.ApiError(422, 'template_not_approved');
          if (result.error === 'template_not_found') throw new m.ApiError(404, 'template_not_found');
          if (result.error === 'send_in_progress') throw new m.ApiError(409, 'send_in_progress');
          if (result.error === 'graph_send_failed') {
            return m.reply(res, 502, { error: 'graph_send_failed', detail: result.detail || null });
          }
          if (String(result.error).startsWith('graph_')) return graphFailure(res, result);
          if (String(result.error).endsWith('_invalid')) throw new m.ApiError(422, result.error);
          throw new m.ApiError(503, result.error);
        }
        if (input.action === 'send') {
          return m.reply(res, 200, { send: result.send, already_sent: result.already_sent === true });
        }
        return m.reply(res, 201, { opt_out: result.opt_out });
      }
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
