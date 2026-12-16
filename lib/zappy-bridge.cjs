'use strict';
// Adaptador WhatsApp (Zappy) -> ponte do pré-atendimento.
//
// DOIS MODOS, com gates independentes:
//
// 1) MODO TESTE (o comportamento original, inalterado):
// - Só roda com BRIDGE_WHATSAPP_ENABLED=true.
// - Só responde para números listados em BRIDGE_TEST_PHONES (separados por
//   vírgula, só dígitos com DDI). Fora da lista, ignora em silêncio.
// - Toda conversa por este modo entra como is_test=true: o card nasce como
//   teste no CRM.
//
// 2) MODO AO VIVO (migração do número oficial 44 9133-1133):
// - A instância do número oficial é PRÓPRIA da ponte:
//   BRIDGE_ZAPPY_INSTANCE_ID, separada da ZAPPY_INSTANCE_ID — esta segue
//   sendo a instância do piloto do Thiago (crm-send-text e zappy-inbound
//   não mudam). Valor vazio ou 'PENDENTE' = instância ainda não criada:
//   nenhuma mensagem casa com a instância oficial.
// - Só liga com BRIDGE_WHATSAPP_LIVE=true, e a flag NASCE DESLIGADA.
// - Com a flag desligada, mensagem que chega pela instância oficial segue
//   as regras do MODO TESTE (allowlist + is_test=true): é assim que a
//   instância nova é validada na hora H sem atender cliente real.
// - Com a flag ligada, a ponte atende qualquer número que falar com a
//   instância oficial, com is_test=false: card real, sem prefixo de teste,
//   no rodízio de produção (Aline → Juliana → Grasiele).
//
// - Nunca lança exceção para o webhook: qualquer falha é só log de código,
//   sem conteúdo de mensagem, número ou credencial.

const bridge = require('./muse-bridge.cjs');
const integration = require('./muse-integration.cjs');

function testPhones(env = process.env) {
  return String(env.BRIDGE_TEST_PHONES || '')
    .split(',')
    .map(s => s.replace(/\D/g, ''))
    .filter(s => s.length >= 10);
}

function bridgeEnabled(env = process.env) {
  return env.BRIDGE_WHATSAPP_ENABLED === 'true' && testPhones(env).length > 0;
}

// ID da instância Zappy dedicada ao número oficial. '' quando ainda não
// foi criada/configurada (ausente ou placeholder 'PENDENTE').
function officialInstanceId(env = process.env) {
  const value = String(env.BRIDGE_ZAPPY_INSTANCE_ID || '').trim();
  return value && value !== 'PENDENTE' ? value : '';
}

function liveEnabled(env = process.env) {
  return env.BRIDGE_WHATSAPP_LIVE === 'true';
}

// Decide o destino de uma mensagem normalizada (saída do normalizeEvent do
// zappy-inbound, que traz instanceId). Função pura, sem rede:
// - { mode: 'live', isTest: false, instanceId, phone }
// - { mode: 'test', isTest: true, instanceId, phone }
// - { mode: null, reason: 'disabled' | 'not_allowlisted', phone }
function resolveRoute(message, env = process.env) {
  const phone = String(message?.phone || '').replace(/\D/g, '');
  const official = officialInstanceId(env);
  const fromOfficial = Boolean(official) && message?.instanceId === official;
  if (fromOfficial && liveEnabled(env)) {
    return { mode: 'live', isTest: false, instanceId: official, phone };
  }
  if (!bridgeEnabled(env)) return { mode: null, reason: 'disabled', phone };
  if (!testPhones(env).includes(phone)) return { mode: null, reason: 'not_allowlisted', phone };
  return {
    mode: 'test',
    isTest: true,
    // Na instância oficial (validação pré-virada), a resposta sai por ela;
    // em qualquer outra instância, segue a ZAPPY_INSTANCE_ID de sempre.
    instanceId: fromOfficial ? official : String(env.ZAPPY_INSTANCE_ID || ''),
    phone,
  };
}

async function sendZappyText(env, instanceId, to, content) {
  const response = await fetch(
    'https://zappy.api.br/v1/instances/' + encodeURIComponent(instanceId) + '/messages',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.ZAPPY_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, type: 'text', content }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) throw Object.assign(new Error('zappy_send_' + response.status), { code: 'zappy_send_failed' });
  return response.json().catch(() => ({}));
}

// message: saída de normalizeEvent do zappy-inbound (direction, phone, kind, body, instanceId...)
// Retorna um código curto de resultado; nunca lança.
async function maybeBridgeReply(message, env = process.env) {
  try {
    const route = resolveRoute(message, env);
    if (!route.mode && route.reason === 'disabled') return 'disabled';
    if (message.direction !== 'entrada') return 'not_inbound';
    if (!['text', 'image'].includes(message.kind)) return 'skipped_kind';
    if (!route.mode) return route.reason;
    if (!env.ZAPPY_API_KEY || !route.instanceId) return 'send_not_configured';

    const event = {
      channel: 'whatsapp',
      channel_account_id: route.instanceId,
      external_contact_id: route.phone,
      external_conversation_id: route.phone,
      text: typeof message.body === 'string' ? message.body.slice(0, 4000) : '',
      has_media: message.kind === 'image',
      project_described: false,
      phone: route.phone,
      is_test: route.isTest,
    };
    if (!event.text && !event.has_media) return 'empty_message';

    const result = await bridge.processEvent(integration.cfg(), event);
    if (!result.reply) return 'no_reply';
    await sendZappyText(env, route.instanceId, route.phone, result.reply);
    if (route.mode === 'live') return result.ready ? 'live_replied_ready' : 'live_replied';
    return result.ready ? 'replied_ready' : 'replied';
  } catch (error) {
    console.error('zappy_bridge_failed', error.code || error.message || 'unknown');
    return 'failed';
  }
}

module.exports = { maybeBridgeReply, bridgeEnabled, testPhones, liveEnabled, officialInstanceId, resolveRoute };
