'use strict';
// Link do tour virtual no recesso — ordem do Bruno em 19/12/2026:
// durante o recesso (21/12/2026 18:00 → 04/01/2027 00:00, America/
// Sao_Paulo), TODA conversa recebe o link do tour UMA única vez, anexado
// pelo SISTEMA (texto fixo TOUR_BLOCK), no turno do encaminhamento ou no
// turno do interesse em ver a loja/produtos — o que vier primeiro. Fora
// da janela, nada muda; a válvula de escape segue intacta; a pergunta de
// consentimento continua sendo a última linha.
//
// Harness 100% simulado, no mesmo espírito de tests/ponte-consentimento
// .test.cjs: fetch global substituído por um roteador Anthropic (script)
// + PostgREST em memória. O relógio é injetado via options.now do
// processEvent — nenhum teste depende da data real. NENHUM cliente real.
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
// PostgREST em memória (mesmo recorte do harness do consentimento)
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
// Dentro do recesso: 22/12/2026 à tarde. Fora: 19/12/2026 (antes de fechar).
const NO_RECESSO = { now: '2026-12-22T15:00:00-03:00' };
const FORA_DO_RECESSO = { now: '2026-12-19T15:00:00-03:00' };
const tourCount = text => (String(text).match(/lojacasabonitamoveis\.com\.br\/tour-loja/g) || []).length;

// ---------------------------------------------------------------------------
// Unidades — janela do recesso, texto do bloco e gatilho de interesse
// ---------------------------------------------------------------------------
test('tour: janela do recesso abre 21/12 às 18:00 e fecha 04/01 às 00:00 (SP)', () => {
  assert.equal(bridge.recessTourActive(new Date('2026-12-19T12:00:00-03:00')), false, 'antes do recesso');
  assert.equal(bridge.recessTourActive(new Date('2026-12-21T17:59:59-03:00')), false, 'loja ainda aberta');
  assert.equal(bridge.recessTourActive(new Date('2026-12-21T18:00:00-03:00')), true, 'abre no fechamento da loja');
  assert.equal(bridge.recessTourActive(new Date('2026-12-25T10:00:00-03:00')), true, 'meio do recesso');
  assert.equal(bridge.recessTourActive(new Date('2027-01-03T23:59:59-03:00')), true, 'último dia do recesso');
  assert.equal(bridge.recessTourActive(new Date('2027-01-04T00:00:00-03:00')), false, 'loja retorna no dia 04');
  assert.equal(bridge.recessTourActive(new Date('2027-01-04T09:00:00-03:00')), false, 'depois da volta');
  assert.equal(bridge.recessTourActive('2026-12-22T15:00:00-03:00'), true, 'aceita string ISO');
  assert.equal(bridge.recessTourActive('não é data'), false, 'entrada inválida não ativa');
});

test('tour: bloco fixo tem o link e a observação do código de primeiro acesso', () => {
  assert.ok(bridge.TOUR_BLOCK.includes('https://lojacasabonitamoveis.com.br/tour-loja'));
  assert.equal(bridge.TOUR_URL, 'https://lojacasabonitamoveis.com.br/tour-loja');
  assert.ok(bridge.TOUR_BLOCK.includes('No primeiro acesso ele pede um código e eu te encaminho aqui — expira em 24h'));
});

test('tour: showsTourInterest é determinístico e conservador', () => {
  for (const yes of [
    'Vocês têm showroom?',
    'Quero conhecer a loja',
    'Posso visitar vocês amanhã?',
    'Queria fazer uma visita ao showroom',
    'Onde fica a loja?',
    'Qual o endereço da loja?',
    'Vou passar aí no sábado',
    'Tem como ver pessoalmente?',
    'Vi o mostruário de vocês no Instagram',
    'Vocês fazem tour virtual?',
  ]) {
    assert.equal(bridge.showsTourInterest(yes), true, 'deveria disparar: ' + yes);
  }
  for (const no of [
    'Quero um sofá de três lugares',
    'Me manda fotos do sofá',
    'Quero ver fotos do ambiente',
    'Sou de Umuarama',
    'É um projeto novo',
    'Quanto custa?',
    '',
    null,
    undefined,
  ]) {
    assert.equal(bridge.showsTourInterest(no), false, 'não deveria disparar: ' + String(no));
  }
});

// ---------------------------------------------------------------------------
// Cenário: dentro do recesso, o interesse dispara no meio da coleta —
// uma única vez; nem o turno seguinte nem o handoff repetem o link, e a
// pergunta de consentimento continua sendo a última linha.
// ---------------------------------------------------------------------------
test('tour: interesse no recesso envia uma vez e nunca repete (WhatsApp)', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Que bom! De qual cidade você é?', { product_interest: 'sofá' }) };
      if (n === 2) return { text: replyJson('Temos sim! Me conta o que você procura pra sua sala?', { product_interest: 'sofá' }) };
      if (n === 3) return { text: replyJson('Perfeito, anotei aqui 😊', { product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Oi, quero um sofá' }), NO_RECESSO);
    assert.equal(r1.ready, false);
    assert.equal(tourCount(r1.reply), 0, 'coleta comum, sem interesse: nada de tour');

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Vocês têm showroom? Quero conhecer a loja' }), NO_RECESSO);
    assert.equal(r2.ready, false);
    assert.equal(tourCount(r2.reply), 1, 'o interesse dispara o link neste turno');
    assert.ok(r2.reply.includes('No primeiro acesso ele pede um código e eu te encaminho aqui — expira em 24h'));

    const r3 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Umuarama' }), NO_RECESSO);
    assert.equal(tourCount(r3.reply), 0, 'turno seguinte: o link NÃO repete');

    const r4 = await bridge.processEvent(CFG, waEvent({ text: 'Te mandei o projeto', project_described: true }), NO_RECESSO);
    assert.equal(r4.ready, true);
    assert.equal(tourCount(r4.reply), 0, 'no handoff o link NÃO sai de novo — já foi nesta conversa');
    assert.ok(r4.reply.endsWith(QUESTION_CB), 'a pergunta de consentimento continua a última linha');

    const assistantTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.equal(assistantTexts.reduce((acc, t) => acc + tourCount(t), 0), 1, 'o link aparece exatamente uma vez na conversa inteira');

    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'handed_off');
    assert.equal(conv.collected.tour_sent_at, '2026-12-22T18:00:00.000Z');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: dentro do recesso, sem interesse — o link sai no turno do
// encaminhamento, ANTES da pergunta de consentimento, e o card nasce no
// mesmo turno (o tour não atrasa nada).
// ---------------------------------------------------------------------------
test('tour: sem interesse, o link sai no handoff, antes do consentimento (WhatsApp)', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Que bom! De qual cidade você é?', { product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Oi, quero um sofá' }), NO_RECESSO);
    assert.equal(tourCount(r1.reply), 0);

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Umuarama', project_described: true }), NO_RECESSO);
    assert.equal(r2.ready, true);
    assert.equal(tourCount(r2.reply), 1, 'o link sai no turno do encaminhamento');
    assert.ok(r2.reply.indexOf(bridge.TOUR_URL) < r2.reply.indexOf('responde SIM'), 'o tour entra ANTES da pergunta de consentimento');
    assert.ok(r2.reply.endsWith(QUESTION_CB), 'o consentimento continua sendo a última linha');
    assert.equal(db.ingestCalls.length, 1, 'o card nasce no mesmo turno — o tour não atrasa nada');

    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(typeof conv.collected.tour_sent_at, 'string');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: FORA do recesso — nem o interesse nem o handoff disparam o
// link; o atendimento segue exatamente como antes.
// ---------------------------------------------------------------------------
test('tour: fora do recesso não envia nem no interesse nem no handoff', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Temos sim! De qual cidade você é?', { product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Quero conhecer a loja de vocês' }), FORA_DO_RECESSO);
    assert.equal(tourCount(r1.reply), 0, 'interesse fora do recesso: sem link');

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Umuarama', project_described: true }), FORA_DO_RECESSO);
    assert.equal(r2.ready, true);
    assert.equal(tourCount(r2.reply), 0, 'handoff fora do recesso: sem link');
    assert.ok(r2.reply.endsWith(QUESTION_CB), 'o consentimento segue normal fora do recesso');

    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.tour_sent_at, undefined);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: válvula de escape DENTRO do recesso — encaminha na hora, com
// o que tem, sem pergunta de consentimento; o link do tour acompanha o
// encerramento sem quebrar a válvula.
// ---------------------------------------------------------------------------
test('tour: válvula de escape no recesso encaminha com o link, sem quebrar', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({
      text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim' }),
    }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ text: 'Quero falar com a consultora agora' }), NO_RECESSO);
    assert.equal(r.ready, true, 'a válvula encaminha com o que tem');
    assert.equal(tourCount(r.reply), 1, 'o link acompanha o encerramento da válvula');
    assert.ok(!r.reply.includes('responde SIM'), 'na válvula segue sem pergunta de consentimento');
    assert.equal(db.ingestCalls.length, 1, 'o card nasce no mesmo turno');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'handed_off');
    assert.equal(typeof conv.collected.tour_sent_at, 'string');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Cenário: Direct da Sierra dentro do recesso — o link sai no handoff e
// a origem do consentimento segue a loja da conversa.
// ---------------------------------------------------------------------------
test('tour: Direct da Sierra no recesso recebe o link no handoff', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Oi! Me conta, o que você procura?', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora da Sierra agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, igEvent({ text: 'Oi, quero um sofá' }), NO_RECESSO);
    assert.equal(r1.ready, false);
    assert.equal(tourCount(r1.reply), 0);

    const r2 = await bridge.processEvent(CFG, igEvent({ text: 'meu whats é 44 99999-0000', has_media: true }), NO_RECESSO);
    assert.equal(r2.ready, true);
    assert.equal(tourCount(r2.reply), 1, 'o link sai também no Direct');
    assert.ok(r2.reply.includes('novidades e ofertas da Sierra?'), 'o consentimento usa a loja DESTA conversa');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.consent_store, 'sierra');
    assert.equal(typeof conv.collected.tour_sent_at, 'string');
  } finally {
    restore();
  }
});
