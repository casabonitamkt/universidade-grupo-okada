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
const replyDelay = require('./reply-delay.cjs');

const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';
const IDLE_MS = 2 * 60 * 60 * 1000;
const ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;
const BATCH_LIMIT = 20;
const SWEEP_HANDOFF_NOTE = 'cliente não respondeu — recuperação automática da varredura';

// ---------------------------------------------------------------------------
// Chamada de retomada da coleta (decisão do Bruno, 25/12/2026; desenho em
// ~/workspace/ponte-retomada/arquitetura.md + Adendo do coordenador;
// PARÂMETROS SUBSTITUÍDOS por decisão do Bruno de 26/12/2026):
// conversa SEM o mínimo do varredor (ramo que hoje só gera o alerta
// interno) recebe UMA única mensagem escrita pedindo só o item que falta,
// quando `missing` inclui 'product_or_proof' — na prática, sem produto e
// sem prova (Caso B). Conversa com nome + produto (sem foto/projeto) NÃO
// recebe retomada: produto sozinho já satisfaz o mínimo acima e ela vira
// card em +2h pelo fluxo de sempre (guarda negativa nos testes).
//
// Regras (26/12/2026): gatilho = 12h após a última mensagem DA PONTE
// (role 'assistant') para aquela pessoa — sem mensagem da ponte, não há
// gatilho e a conversa segue só com o alerta; janela 08h–19h
// America/Sao_Paulo (vencida fora dela, ADIA — não envia nem grava a
// trava; sai na primeira passagem dentro da janela seguinte, nunca de
// madrugada); teto de 24h contado da última mensagem DO CLIENTE (janela
// de texto livre da Meta — passou disso, não sai); trava persistida
// collected.resume_sent_at (+ resume_missing) gravada ANTES do envio
// (falha depois da trava perde a retomada, nunca duplica); envio pela
// fila existente (replyDelay.enqueuePendingSend, send_after = agora).
// Flag BRIDGE_COLLECTION_RESUME_ENABLED === 'true'; desligada, o
// comportamento é exatamente o de hoje. Sem recesso, sem tour, sem
// consentimento no texto. Áudio: a retomada é mensagem de sistema e
// segue em escrita — resumeTextFor/sendCollectionResume é a costura
// única onde um futuro espelho de canal entraria (não na v1).
// ---------------------------------------------------------------------------
const RESUME_IDLE_MS = 12 * 60 * 60 * 1000; // desde a última mensagem DA PONTE (gatilho)
const RESUME_MAX_IDLE_MS = 24 * 60 * 60 * 1000; // desde a última mensagem DO CLIENTE (teto da Meta)
const RESUME_WINDOW_START_HOUR = 8;
const RESUME_WINDOW_END_HOUR = 19;
const RESUME_TIME_ZONE = 'America/Sao_Paulo';

function resumeEnabled(env) {
  return Boolean(env) && env.BRIDGE_COLLECTION_RESUME_ENABLED === 'true';
}

function resumeWindowOpen(now) {
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(t)) return false;
  const hourText = new Intl.DateTimeFormat('pt-BR', {
    timeZone: RESUME_TIME_ZONE, hour: 'numeric', hour12: false, hourCycle: 'h23',
  }).format(new Date(t));
  const hour = Number.parseInt(hourText, 10);
  if (!Number.isFinite(hour)) return false;
  return hour >= RESUME_WINDOW_START_HOUR && hour < RESUME_WINDOW_END_HOUR;
}

// Texto determinístico (constante, sem modelo), registro culto: sem
// "pra", sem "a gente", sem pronome oblíquo no início de frase, um único
// pedido — só o item que falta. Com produto e sem prova pede a
// foto/projeto (Caso A do desenho; inalcançável pelo varredor hoje,
// porque produto sozinho já satisfaz o mínimo — ver o cabeçalho); sem
// produto e sem prova pede o produto (Caso B, a classe real do problema).
function resumeTextFor(collected) {
  const firstName = collected?.name ? String(collected.name).trim().split(/\s+/)[0] : '';
  const greeting = firstName ? `Olá, ${firstName}. ` : '';
  const hasProduct = Boolean(collected?.product_interest);
  const hasProof = Boolean(collected?.media_received || collected?.project_described);
  if (hasProduct && !hasProof) {
    if (collected?.project_type === 'novo') {
      return greeting + 'A conversa ficou pausada por aqui, e o seu atendimento segue reservado. Para a consultora avançar com o seu projeto, falta apenas o envio do projeto — ou uma foto do ambiente, caso prefira. Assim que o material chegar, o atendimento é encaminhado de imediato, com tudo o que já foi conversado.';
    }
    return greeting + 'A conversa ficou pausada por aqui, e o seu atendimento segue reservado. Para a consultora indicar a peça certa para o seu espaço, falta apenas a foto do ambiente — ou o projeto, caso já o tenha em mãos. Assim que o material chegar, o atendimento é encaminhado de imediato, com tudo o que já foi conversado.';
  }
  return greeting + 'A conversa ficou pausada por aqui, e o seu atendimento segue reservado. Para a consultora preparar o seu atendimento, falta apenas saber qual peça você procura. Basta responder com o nome da peça — sofá, mesa de jantar, poltrona ou outra — e o atendimento continua a partir daí.';
}

// Mapeamento conversa → linha da fila (convenção de lib/reply-delay.cjs).
// Canal desconhecido devolve null: a retomada não sai.
function resumeRowFor(conv, text, now) {
  if (conv.channel === 'whatsapp') {
    return { channel: 'whatsapp_cloud', recipient: conv.external_contact_id, text, send_after: now };
  }
  if (conv.channel === 'instagram') {
    return { channel: 'instagram', recipient: conv.channel_account_id + ':' + conv.external_contact_id, text, send_after: now };
  }
  return null;
}

async function defaultEnqueue(row) {
  return replyDelay.enqueuePendingSend(integration, row);
}

async function defaultRenotify(config, leadId) {
  return renotify.renotifyConsultant({ config }, { lead_id: leadId });
}

async function runSweep(deps = {}) {
  const rest = deps.rest || integration.rest;
  const query = deps.query || integration.query;
  const config = deps.config || integration.cfg();
  const now = deps.now || new Date();
  const renotifyFn = deps.renotify || defaultRenotify;
  const env = deps.env || process.env;
  const enqueueFn = deps.enqueue || defaultEnqueue;
  const cutoffIso = new Date(now.getTime() - IDLE_MS).toISOString();

  const summary = { checked: 0, cards: 0, alerts: 0, resumes: 0, skipped: 0, results: [] };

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
      // A última mensagem DA PONTE é o relógio da retomada (ver o bloco
      // RESUME no cabeçalho): pode não existir (conversa sem resposta da
      // ponte) — nesse caso a retomada não tem gatilho.
      const lastBridge = (Array.isArray(msgs) ? msgs : []).find(m => m.role === 'assistant');

      const hasProof = Boolean(collected.product_interest || collected.media_received || collected.project_described);
      const missing = [];
      if (!collected.name) missing.push('name');
      if (!hasProof) missing.push('product_or_proof');

      if (missing.length) {
        // Retomada da coleta (ver o bloco RESUME no cabeçalho): avaliada
        // ANTES do alerta, só com a flag ligada, só sem a trava, e só
        // quando falta produto/prova. Falta só de nome = alerta-only.
        // Fora da janela, acima do teto ou em canal desconhecido, nada é
        // gravado em nome da retomada e o alerta segue o fluxo normal —
        // o desfecho fica registrado no resultado como resume_action.
        let resumeAction = null;
        if (resumeEnabled(env) && !collected.resume_sent_at && missing.includes('product_or_proof')) {
          // Gatilho (26/12/2026): 12h após a última mensagem DA PONTE.
          // O teto de 24h conta da última mensagem DO CLIENTE. Sem
          // mensagem da ponte, bridgeIdleMs é NaN e não há gatilho.
          const bridgeIdleMs = lastBridge ? now.getTime() - Date.parse(lastBridge.created_at) : NaN;
          const clientIdleMs = now.getTime() - Date.parse(lastClient.created_at);
          if (Number.isFinite(bridgeIdleMs) && bridgeIdleMs >= RESUME_IDLE_MS) {
            if (!Number.isFinite(clientIdleMs) || clientIdleMs > RESUME_MAX_IDLE_MS) {
              resumeAction = 'resume_expired';
            } else if (!resumeWindowOpen(now)) {
              resumeAction = 'resume_deferred';
            } else {
              const text = resumeTextFor(collected);
              const row = resumeRowFor(conv, text, now);
              if (!row) {
                resumeAction = 'resume_skipped_channel';
              } else {
                // Ordem anti-duplicata: trava → fila → histórico. Se a
                // fila ou o histórico falharem depois da trava, a
                // retomada se perde (alerta segue existindo), nunca duplica.
                const resumed = { ...collected, resume_sent_at: now.toISOString(), resume_missing: [...missing] };
                await rest(config, CONV_TABLE + '?id=eq.' + conv.id, {
                  method: 'PATCH',
                  headers: { Prefer: 'return=minimal' },
                  body: JSON.stringify({ collected: resumed, updated_at: now.toISOString() }),
                });
                try {
                  await enqueueFn(row);
                  await rest(config, MSG_TABLE, {
                    method: 'POST',
                    headers: { Prefer: 'return=minimal' },
                    body: JSON.stringify({ conversation_id: conv.id, role: 'assistant', text }),
                  });
                  summary.resumes += 1;
                  summary.results.push({ conversation_id: conv.id, action: 'resume', missing });
                } catch (error) {
                  const code = String(error?.code || error?.message || 'resume_failed').slice(0, 120);
                  console.error('bridge_sweep_resume_failed', 'conversation=' + conv.id, code);
                  summary.results.push({ conversation_id: conv.id, action: 'resume_error', missing, error: code });
                }
                continue;
              }
            }
          }
        }
        // Alerta interno em vez de card vazio (no máximo 1 a cada 24h).
        const lastAlertAt = collected.sweep_alert?.at ? Date.parse(collected.sweep_alert.at) : NaN;
        if (Number.isFinite(lastAlertAt) && now.getTime() - lastAlertAt < ALERT_REPEAT_MS) {
          summary.skipped += 1;
          const skippedResult = { conversation_id: conv.id, action: 'skipped_alert_recent', missing };
          if (resumeAction) skippedResult.resume_action = resumeAction;
          summary.results.push(skippedResult);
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
        const alertResult = { conversation_id: conv.id, action: 'alert', missing };
        if (resumeAction) alertResult.resume_action = resumeAction;
        summary.results.push(alertResult);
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

module.exports = {
  runSweep, SWEEP_HANDOFF_NOTE, IDLE_MS, ALERT_REPEAT_MS,
  RESUME_IDLE_MS, RESUME_MAX_IDLE_MS, RESUME_WINDOW_START_HOUR, RESUME_WINDOW_END_HOUR,
  resumeEnabled, resumeWindowOpen, resumeTextFor, resumeRowFor,
};
