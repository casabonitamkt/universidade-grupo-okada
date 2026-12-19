'use strict';
// VARREDOR DE CONVERSAS PARADAS (item 4 da Fase 1, 18/12/2026) — a peça
// crítica do recesso (21/12–04/01, com a ponte como único atendimento):
// a ponte era 100% reativa — cliente que parava de responder no meio da
// coleta sumia para sempre (evidência: Janaina e Restaurante Saboreto 2,
// recuperados à mão em 18/12). A cada ~30 min (cron em vercel.json →
// api/bridge-sweep.js), este varredor procura conversas em 'collecting',
// sem lead, cuja última mensagem DO CLIENTE é de mais de 2h atrás:
//
// - Com nome + (produto OU foto/projeto): gera o card pela "válvula de
//   silêncio" — ingestão crm_muse_ingest com o MESMO external_event_id
//   do fluxo normal (idempotente: uma nova passagem não duplica o card),
//   direct_handoff + handoff_note transparente no resumo do card
//   ("cliente não respondeu — recuperação automática da varredura") — e
//   marca a conversa handed_off.
// - Sem nome ou sem produto/prova: NÃO cria card vazio. Registra um
//   ALERTA interno na própria conversa (collected.sweep_alert, com o que
//   falta e quando) + log estruturado bridge_sweep_alert — superfície
//   visível sem infraestrutura nova: a conversa segue na lista do CRM
//   com o alerta no estado, e o log aparece no resumo do endpoint. No
//   máximo 1 alerta por conversa a cada 24h.
//
// AVISO À CONSULTORA: o card gerado aqui nasce pela ingestão, fora do
// fluxo dos adaptadores — e a ingestão NÃO dispara o aviso
// novo_lead_consultora (só os adaptadores o chamam). Por isso, logo após
// gerar o card, o varredor chama o re-notify: a MESMA função
// renotifyConsultant que o endpoint POST /api/muse-renotify expõe
// (PR #326). A chamada é feita em processo (lib/consultant-renotify.cjs)
// porque o token bruto dos /api/muse-* não existe no servidor — só o
// hash SHA-256 dele (MUSE_API_TOKEN_SHA256) —, então uma autochamada
// HTTP autenticada é impossível sem criar credencial nova; o caminho de
// código executado é idêntico ao do endpoint. Se o re-notify falhar, o
// card PERMANECE válido: a falha fica registrada no resultado/log da
// varredura (notify_error), sem travar a passagem nem gerar duplicata
// (a guarda continua sendo a idempotência do ingest).

const integration = require('./muse-integration.cjs');
const bridge = require('./muse-bridge.cjs');
const renotify = require('./consultant-renotify.cjs');

const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';
const IDLE_MS = 2 * 60 * 60 * 1000;
const ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;
const BATCH_LIMIT = 20;
const SWEEP_HANDOFF_NOTE = 'cliente não respondeu — recuperação automática da varredura';

async function defaultRenotify(config, leadId) {
  return renotify.renotifyConsultant({ config }, { lead_id: leadId });
}

async function runSweep(deps = {}) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const now = deps.now || new Date();
  const renotifyFn = deps.renotify || defaultRenotify;
  const cutoffIso = new Date(now.getTime() - IDLE_MS).toISOString();

  const summary = { checked: 0, cards: 0, alerts: 0, skipped: 0, results: [] };

  const rows = await rest(config, query(CONV_TABLE, {
    select: 'id,channel,channel_account_id,external_contact_id,external_conversation_id,collected,is_test,updated_at',
    status: 'eq.collecting',
    lead_id: 'is.null',
    updated_at: 'lte.' + cutoffIso,
    order: 'updated_at.asc',
    limit: String(deps.batchLimit || BATCH_LIMIT),
  }));

  for (const conv of Array.isArray(rows) ? rows : []) {
    summary.checked += 1;
    const collected = conv.collected || {};
    try {
      // A última mensagem do CLIENTE manda (não a da assistente): é o
      // silêncio dele que conta.
      const msgs = await rest(config, query(MSG_TABLE, {
        select: 'role,created_at',
        conversation_id: 'eq.' + conv.id,
        order: 'created_at.desc',
        limit: '50',
      }));
      const lastClient = (Array.isArray(msgs) ? msgs : []).find(m => m.role === 'user');
      if (!lastClient || !(String(lastClient.created_at) <= cutoffIso)) {
        summary.skipped += 1;
        summary.results.push({ conversation_id: conv.id, action: 'skipped_recent' });
        continue;
      }

      const hasProof = Boolean(collected.product_interest || collected.media_received || collected.project_described);
      const missing = [];
      if (!collected.name) missing.push('name');
      if (!hasProof) missing.push('product_or_proof');

      if (missing.length) {
        // Alerta interno em vez de card vazio (no máximo 1 a cada 24h).
        const lastAlertAt = collected.sweep_alert?.at ? Date.parse(collected.sweep_alert.at) : NaN;
        if (Number.isFinite(lastAlertAt) && now.getTime() - lastAlertAt < ALERT_REPEAT_MS) {
          summary.skipped += 1;
          summary.results.push({ conversation_id: conv.id, action: 'skipped_alert_recent', missing });
          continue;
        }
        const alerted = { ...collected, sweep_alert: { at: now.toISOString(), missing } };
        await rest(config, CONV_TABLE + '?id=eq.' + conv.id, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ collected: alerted, updated_at: now.toISOString() }),
        });
        console.error('bridge_sweep_alert', 'conversation=' + conv.id, 'missing=' + missing.join(','));
        summary.alerts += 1;
        summary.results.push({ conversation_id: conv.id, action: 'alert', missing });
        continue;
      }

      // Válvula de silêncio: mesmo payload/ingest do fluxo normal.
      const event = {
        channel: conv.channel,
        channel_account_id: conv.channel_account_id,
        external_contact_id: conv.external_contact_id,
        external_conversation_id: conv.external_conversation_id,
        text: '',
        has_media: false,
        has_audio: false,
        project_described: false,
        phone: conv.channel === 'whatsapp'
          ? conv.external_contact_id
          : (integrationExportsPhone(collected) || null),
        is_test: Boolean(conv.is_test),
      };
      const sweptCollected = { ...collected, direct_handoff: true, handoff_note: SWEEP_HANDOFF_NOTE };
      const built = bridge.buildLeadPayload(event, sweptCollected);
      const payload = integration.normalizePayload(built, built.external_event_id);
      const ingest = await rest(config, 'rpc/crm_muse_ingest', {
        method: 'POST',
        body: JSON.stringify({ p_payload: payload, p_event_id: payload.external_event_id, p_request_hash: integration.payloadHash(payload) }),
      });
      const leadId = ingest?.lead_id || null;
      await rest(config, CONV_TABLE + '?id=eq.' + conv.id, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ collected: sweptCollected, status: 'handed_off', lead_id: leadId, updated_at: now.toISOString() }),
      });
      summary.cards += 1;

      // Aviso à consultora via re-notify (ver o cabeçalho): uma chamada
      // por card novo; falha não derruba o card nem a varredura.
      const result = { conversation_id: conv.id, action: 'card', lead_id: leadId };
      if (leadId && !ingest?.duplicate) {
        try {
          const notifyResult = await renotifyFn(config, leadId);
          result.notify = notifyResult?.outcome || 'sent';
          if (notifyResult?.message_id) result.notify_message_id = notifyResult.message_id;
        } catch (error) {
          result.notify_error = String(error?.code || error?.message || 'renotify_failed').slice(0, 120);
          console.error('bridge_sweep_renotify_failed', 'lead=' + leadId, result.notify_error);
        }
      } else if (ingest?.duplicate) {
        result.notify = 'skipped_duplicate';
      }
      summary.results.push(result);
    } catch (error) {
      // Uma conversa quebrada não trava a varredura das outras.
      console.error('bridge_sweep_conversation_failed', 'conversation=' + conv.id, String(error?.code || error?.message || 'sweep_failed').slice(0, 120));
      summary.results.push({ conversation_id: conv.id, action: 'error', error: String(error?.code || error?.message || 'sweep_failed').slice(0, 120) });
    }
  }

  return summary;
}

function integrationExportsPhone(collected) {
  return bridge.normalizePhoneBR(collected?.phone);
}

module.exports = { runSweep, SWEEP_HANDOFF_NOTE, IDLE_MS, ALERT_REPEAT_MS };
