'use strict';
// POST /api/muse-renotify — re-dispara o aviso novo_lead_consultora de
// um lead REAL que já existe no CRM (lib/consultant-renotify.cjs).
// Nasceu em 18/12/2026 para os cards criados fora do fluxo ao vivo dos
// adaptadores (recuperações manuais e o futuro varredor da ponte), que
// nasciam sem o aviso no WhatsApp da consultora. Um envio por chamada;
// a idempotência é do chamador (não há registro em banco dos avisos).
// Autenticação: a mesma credencial Bearer dos demais /api/muse-*.
const m = require('../lib/muse-integration.cjs');
const renotify = require('../lib/consultant-renotify.cjs');

const OUTCOME_RESPONSES = {
  disabled: [503, 'consultant_notify_disabled'],
  skipped_no_consultant: [422, 'lead_without_consultant'],
  skipped_no_phone: [422, 'consultant_no_notify_phone'],
  failed: [502, 'consultant_notify_failed'],
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return m.reply(res, 405, { error: 'method_not_allowed' });
  try {
    m.authenticateMuse(req);
    const config = m.cfg();
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      throw new m.ApiError(415, 'json_required');
    }
    const raw = await m.readRaw(req, m.MAX_JSON_BYTES);
    let input;
    try { input = JSON.parse(raw.toString('utf8')); } catch { throw new m.ApiError(400, 'invalid_json'); }
    const leadId = typeof input?.lead_id === 'string' && input.lead_id ? input.lead_id : null;
    const eventId = typeof input?.external_event_id === 'string' && input.external_event_id
      ? input.external_event_id
      : null;
    if (leadId && eventId) throw new m.ApiError(400, 'ambiguous_selector');
    if (!leadId && !eventId) throw new m.ApiError(400, 'selector_required');
    const result = await renotify.renotifyConsultant(
      { config },
      { lead_id: leadId, external_event_id: eventId },
    );
    if (result.outcome === 'sent') {
      return m.reply(res, 200, {
        notified: true,
        lead_id: result.lead_id,
        consultant: result.consultant,
        message_id: result.message_id,
        params: result.params,
      });
    }
    const [status, code] = OUTCOME_RESPONSES[result.outcome] || [502, 'consultant_notify_failed'];
    return m.reply(res, status, {
      error: code,
      lead_id: result.lead_id,
      consultant: result.consultant,
      ...(result.detail ? { detail: result.detail } : {}),
    });
  } catch (error) { return m.fail(res, error); }
};
module.exports.config = { api: { bodyParser: false } };
