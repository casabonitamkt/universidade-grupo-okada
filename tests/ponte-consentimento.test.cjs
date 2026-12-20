'use strict';
// Consentimento de marketing (opt-in) da ponte — desenho aprovado pelo
// Bruno em 18/12/2026: pergunta determinística de texto fixo como ÚLTIMA
// linha do atendimento, no turno do encaminhamento normal (nunca na
// válvula de escape, nunca no meio da coleta, nunca repetida); o SIM
// pode chegar depois do handoff e vira a flag consent_granted_at no
// collected da conversa, com a origem em consent_channel/consent_store.
//
// Harness 100% simulado, no mesmo espírito de tests/ponte-fase1.test.cjs:
// fetch global substituído por um roteador Anthropic (script) + PostgREST
// em memória. NENHUM cliente real, nenhuma rede — eventos is_test=true
// dirigidos ao processEvent de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
// Par piloto da Sierra para o cenário do Direct (storeIdentityFor lê o
// env a cada chamada, via configuredPilotPairs).
process.env.INSTAGRAM_PILOT_SIERRA_ACCOUNT_ID = 'acc-sierra-teste';

const bridge = require('../lib/muse-bridge.cjs');

// ---------------------------------------------------------------------------
// PostgREST em memória (mesmo recorte do harness da Fase 1)
// ---------------------------------------------------------------------------
function createFakeDb() {
  const tables = {
    crm_bridge_conversations: [],
    crm_bridge_messages: [],
    crm_bridge_pending_sends: [],
  };
  const ingestCalls = [];
  let seq = 0;
  const nextId = prefix => `${prefix}-${++seq}`;

  function matches(row, params) {
    for (const [key, raw] of params.entries()) {
      if (['select', 'order', 'limit', 'offset'].includes(key)) continue;
      const value = String(raw);
      if (value.startsWith('eq.')) { if (String(row[key] ?? '') !== value.slice(3)) return false; }
      else if (value.startsWith('lte.')) { if (!(String(row[key] ?? '') <= value.slice(4))) return false; }
      else if (value.startsWith('gte.')) { if (!(String(row[key] ?? '') >= value.slice(4))) return false; }
      else if (value === 'is.null') { if (row[key] !== null && row[key] !== undefined) return false; }
      else throw new Error('fake_db_unsupported_filter_' + key + '=' + value);
    }
    return true;
  }

  function applyOrder(rows, order) {
    if (!order) return rows;
    const [col, dir] = String(order).split('.');
    const sorted = [...rows].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')));
    return dir === 'desc' ? sorted.reverse() : sorted;
  }

  async function handle(path, options = {}) {
    const [tablePart, queryPart] = path.split('?');
    const params = new URLSearchParams(queryPart || '');
    const method = (options.method || 'GET').toUpperCase();
    if (tablePart === 'rpc/crm_muse_ingest') {
      const body = JSON.parse(options.body || '{}');
      ingestCalls.push(body);
      return { lead_id: 'lead-' + body.p_event_id, consultant: 'aline', duplicate: false };
    }
    const table = tables[tablePart];
    if (!table) throw new Error('fake_db_unknown_table_' + tablePart);
    if (method === 'GET') {
      let rows = table.filter(row => matches(row, params));
      rows = applyOrder(rows, params.get('order'));
      const limit = Number(params.get('limit'));
      if (Number.isFinite(limit) && limit > 0) rows = rows.slice(0, limit);
      return rows.map(row => ({ ...row }));
    }
    if (method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      const row = { id: nextId('row'), created_at: new Date().toISOString(), ...body };
      table.push(row);
      return [row];
    }
    if (method === 'PATCH') {
      const body = JSON.parse(options.body || '{}');
      let count = 0;
      for (const row of table) {
        if (matches(row, params)) { Object.assign(row, body); count += 1; }
      }
      return count ? [] : null;
    }
    throw new Error('fake_db_unsupported_method_' + method);
  }

  return { tables, ingestCalls, handle };
}

function installFetch({ db, anthropic }) {
  const anthropicCalls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith('https://api.anthropic.com/')) {
      const body = JSON.parse(options.body || '{}');
      anthropicCalls.push(body);
      const out = await anthropic(body, anthropicCalls.length);
      const payload = {
        content: [{ type: 'text', text: out.text }],
        stop_reason: out.stop_reason || 'end_turn',
      };
      return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
    }
    if (href.includes('/rest/v1/')) {
      const path = href.split('/rest/v1/')[1];
      try {
        const data = await db.handle(path, options);
        const text = data === null || data === undefined ? '' : JSON.stringify(data);
        return { ok: true, status: options.method === 'POST' ? 201 : 200, json: async () => JSON.parse(text || 'null'), text: async () => text };
      } catch (error) {
        return { ok: false, status: 400, json: async () => ({ message: error.message }), text: async () => JSON.stringify({ message: error.message }) };
      }
    }
    throw new Error('fake_fetch_unexpected_url_' + href);
  };
  return { anthropicCalls, restore: () => { globalThis.fetch = original; } };
}

const CFG = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
const waEvent = (over = {}) => ({
  channel: 'whatsapp',
  channel_account_id: '962779933595006',
  external_contact_id: '5544999990000',
  external_conversation_id: '5544999990000',
  text: '',
  profile_name: 'Persona Sim',
  has_media: false,
  has_audio: false,
  project_described: false,
  phone: '5544999990000',
  is_test: true,
  ...over,
});
const igEvent = (over = {}) => ({
  channel: 'instagram',
  channel_account_id: 'acc-sierra-teste',
  external_contact_id: 'sender-1',
  external_conversation_id: 'acc-sierra-teste:sender-1',
  text: '',
  profile_name: 'Persona Sim',
  has_media: false,
  has_audio: false,
  project_described: false,
  phone: null,
  is_test: true,
  ...over,
});
const replyJson = (reply, collected = {}, ready = false) => JSON.stringify({ reply, collected, ready });
const QUESTION_CB = 'Antes de te passar pra consultora: posso te mandar por aqui, de vez em quando, as novidades e ofertas da Casa Bonita? Se sim, responde SIM — e quando quiser sair, é só pedir.';

// ---------------------------------------------------------------------------
// Unidades — texto exato da pergunta e leitura do SIM
// ---------------------------------------------------------------------------
test('consentimento: texto exato aprovado, só com o nome da loja trocado', () => {
  assert.equal(bridge.consentQuestionFor({ label: 'casa_bonita', name: 'Casa Bonita' }), QUESTION_CB);
  assert.equal(
    bridge.consentQuestionFor({ label: 'sierra', name: 'Sierra' }),
    'Antes de te passar pra consultora: posso te mandar por aqui, de vez em quando, as novidades e ofertas da Sierra? Se sim, responde SIM — e quando quiser sair, é só pedir.',
  );
  assert.equal(
    bridge.consentQuestionFor({ label: 'outlet', name: 'Outlet Casa Bonita' }),
    'Antes de te passar pra consultora: posso te mandar por aqui, de vez em quando, as novidades e ofertas da Outlet Casa Bonita? Se sim, responde SIM — e quando quiser sair, é só pedir.',
  );
  // Sem loja resolvida, NÃO há pergunta (nunca nomear a loja errada).
  assert.equal(bridge.consentQuestionFor(null), null);
  assert.equal(bridge.consentQuestionFor(undefined), null);
});

test('consentimento: isConsentAffirmative é curto, inequívoco e conservador', () => {
  for (const yes of ['SIM', 'sim', 'Sim!', 'sim 👍', 'pode', 'Pode sim', 'quero', 'sim, pode mandar', 'com certeza', 'claro']) {
    assert.equal(bridge.isConsentAffirmative(yes), true, 'deveria aceitar: ' + yes);
  }
  for (const no of ['não', 'Nao quero', 'não, obrigada', '', 'obrigada!', 'quero um sofá', 'sim, e quanto custa o sofá?', 'talvez', null, undefined]) {
    assert.equal(bridge.isConsentAffirmative(no), false, 'deveria recusar: ' + String(no));
  }
});

// ---------------------------------------------------------------------------
// Cenário: WhatsApp, encaminhamento normal — a pergunta sai UMA vez, como
// última linha do turno do handoff; no meio da coleta, nada de pergunta.
// ---------------------------------------------------------------------------
test('consentimento: pergunta uma única vez, no fim, no handoff normal (WhatsApp)', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Que bom! De qual cidade você é?', { product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Oi, quero um sofá' }));
    assert.equal(r1.ready, false);
    assert.ok(!r1.reply.includes('responde SIM'), 'no meio da coleta NÃO há pergunta de consentimento');

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Umuarama', project_described: true }));
    assert.equal(r2.ready, true);
    assert.ok(r2.reply.endsWith(QUESTION_CB), 'a pergunta é a ÚLTIMA linha do atendimento');
    assert.equal(db.ingestCalls.length, 1, 'o card nasce no mesmo turno — a pergunta não atrasa nada');

    const assistantTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    const asks = assistantTexts.filter(t => t.includes('responde SIM'));
    assert.equal(asks.length, 1, 'a pergunta aparece exatamente uma vez na conversa inteira');

    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'handed_off');
    assert.equal(typeof conv.collected.consent_asked_at, 'string');
    assert.ok(Number.isFinite(Date.parse(conv.collected.consent_asked_at)));
    assert.equal(conv.collected.consent_channel, 'whatsapp');
    assert.equal(conv.collected.consent_store, 'casa_bonita');
    assert.equal(conv.collected.consent_granted_at, undefined);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: o SIM chega DEPOIS do encaminhamento — registra a flag com
// data/origem, sem enviar nada ao cliente; um segundo SIM não muda nada.
// ---------------------------------------------------------------------------
test('consentimento: SIM depois do handoff registra a flag, sem resposta ao cliente', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({
      text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }),
    }),
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Quero um sofá, sou de Umuarama', project_described: true }));
    assert.equal(r1.ready, true);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.ok(conv.collected.consent_asked_at);

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'SIM' }));
    assert.equal(r2.reply, null, 'a ponte não volta a falar depois do handoff');
    assert.equal(r2.consent_recorded, true);
    assert.equal(typeof conv.collected.consent_granted_at, 'string');
    assert.ok(Date.parse(conv.collected.consent_granted_at) >= Date.parse(conv.collected.consent_asked_at));
    assert.equal(conv.collected.consent_channel, 'whatsapp');
    assert.equal(conv.collected.consent_store, 'casa_bonita');
    // A resposta do cliente fica no histórico (a consultora a vê no contexto).
    const userTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'user').map(m => m.text);
    assert.ok(userTexts.includes('SIM'));

    const grantedAt = conv.collected.consent_granted_at;
    const r3 = await bridge.processEvent(CFG, waEvent({ text: 'sim' }));
    assert.equal(r3.consent_recorded, undefined, 'consentimento já registrado não é regravado');
    assert.equal(conv.collected.consent_granted_at, grantedAt);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: NÃO (e conversa comum depois do handoff) não registra nada.
// ---------------------------------------------------------------------------
test('consentimento: NÃO e mensagens comuns pós-handoff não registram a flag', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({
      text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }),
    }),
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Quero um sofá, sou de Umuarama', project_described: true }));
    assert.equal(r1.ready, true);
    const conv = db.tables.crm_bridge_conversations[0];

    for (const text of ['Não quero', 'obrigada!', 'sim, e quanto custa o sofá?']) {
      const r = await bridge.processEvent(CFG, waEvent({ text }));
      assert.equal(r.consent_recorded, undefined, 'não pode registrar: ' + text);
      assert.equal(conv.collected.consent_granted_at, undefined, 'a flag segue ausente após: ' + text);
    }
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: válvula de escape — encaminha SEM perguntar (quem pediu a
// consultora não é segurado por um opt-in).
// ---------------------------------------------------------------------------
test('consentimento: válvula de escape encaminha sem a pergunta', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({
      text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim' }),
    }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ text: 'Quero falar com a consultora agora' }));
    assert.equal(r.ready, true, 'a válvula encaminha com o que tem');
    assert.ok(!r.reply.includes('responde SIM'), 'na válvula NÃO há pergunta de consentimento');
    assert.equal(db.ingestCalls.length, 1);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'handed_off');
    assert.equal(conv.collected.consent_asked_at, undefined);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: Direct da Sierra — a pergunta sai com a identidade da loja da
// conversa e a origem registrada (canal instagram, loja sierra).
// ---------------------------------------------------------------------------
test('consentimento: Direct da Sierra pergunta como Sierra e registra a origem', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Oi! Me conta, o que você procura?', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora da Sierra agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, igEvent({ text: 'Oi, quero um sofá' }));
    assert.equal(r1.ready, false);
    assert.ok(!r1.reply.includes('responde SIM'));

    const r2 = await bridge.processEvent(CFG, igEvent({ text: 'meu whats é 44 99999-0000', has_media: true }));
    assert.equal(r2.ready, true);
    assert.ok(r2.reply.includes('novidades e ofertas da Sierra?'), 'a pergunta usa a loja DESTA conversa');
    assert.ok(!r2.reply.includes('ofertas da Casa Bonita?'), 'e nunca a loja errada');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.consent_channel, 'instagram');
    assert.equal(conv.collected.consent_store, 'sierra');

    const r3 = await bridge.processEvent(CFG, igEvent({ text: 'pode' }));
    assert.equal(r3.consent_recorded, true, 'o SIM do Direct também registra');
    assert.ok(conv.collected.consent_granted_at);
  } finally {
    restore();
  }
});
