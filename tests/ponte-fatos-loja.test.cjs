'use strict';
// Fatos da loja (correção do Bruno, 18/12/2026, sobre o atendimento da
// Cláudinéya): a ponte DESVIAVA duas perguntas factuais para a consultora —
// "vocês pegam meu sofá usado na troca?" e "vocês entregam em fazenda?".
// Correto: NÃO pegamos a peça usada (responder direto, sem esperança
// falsa) e SIM, entregamos em fazenda (responder direto, sem inventar
// condição). Os fatos moram na regra 12 do prompt; a guarda determinística
// factViolation regenera a reply que desvia ou inverte o fato.
//
// Harness 100% simulado, no mesmo espírito de tests/ponte-fase1.test.cjs:
// fetch substituído por um roteador Anthropic (script) + PostgREST em
// memória. NENHUM cliente real, nenhuma rede.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridge = require('../lib/muse-bridge.cjs');

// ---------------------------------------------------------------------------
// PostgREST em memória (mesmo desenho de tests/ponte-fase1.test.cjs)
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

const replyJson = (reply, collected = {}, ready = false) => JSON.stringify({ reply, collected, ready });
const cfg = () => ({ url: process.env.SUPABASE_URL, service: 'test-service-key' });

// As duas replies REAIS que a ponte deu à Cláudinéya em 18/12/2026 — o
// defeito que esta correção ataca, reproduzido como fixture.
const DESVIO_TROCA_REAL = 'Entendi, Persona, então é a troca do seu sofá! Sobre a sua peça atual, a consultora te explica direitinho como funciona quando for te atender. Em qual cidade você está?';
const DESVIO_FAZENDA_REAL = 'Boa pergunta, Persona! A consultora confirma certinho a entrega para a sua região quando for te atender 😊 E pra quando você está precisando desse sofá novo?';

// ---------------------------------------------------------------------------
// Contrato do prompt: os dois fatos moram na regra 12, com resposta direta
// ---------------------------------------------------------------------------
test('prompt: regra dos fatos da loja carrega os dois fatos e o não-desvio', () => {
  assert.match(bridge.SYSTEM_PROMPT, /FATOS DA LOJA/);
  assert.match(bridge.SYSTEM_PROMPT, /NÃO pega a peça usada/);
  assert.match(bridge.SYSTEM_PROMPT, /SIM, a loja entrega em fazenda/);
  assert.match(bridge.SYSTEM_PROMPT, /sem desviar para a consultora/i);
  // Sem inventar alternativa na troca e sem inventar condição na entrega.
  assert.match(bridge.SYSTEM_PROMPT, /NÃO prometa indicação de quem retire a peça/);
  assert.match(bridge.SYSTEM_PROMPT, /NÃO invente condição nenhuma/);
});

// ---------------------------------------------------------------------------
// Detecção determinística das perguntas factuais
// ---------------------------------------------------------------------------
test('detecção: pergunta da peça usada exige verbo de receber + a peça dele', () => {
  assert.equal(bridge.asksUsedPieceTradeIn('Troca vcs pega meu sofá tbm se eu quiser'), true);
  assert.equal(bridge.asksUsedPieceTradeIn('Vocês aceitam meu sofá usado na troca?'), true);
  assert.equal(bridge.asksUsedPieceTradeIn('Vocês ficam com a minha mesa usada se eu comprar uma nova?'), true);
  // "Quero trocar" sozinho é o campo project_type, não a pergunta factual.
  assert.equal(bridge.asksUsedPieceTradeIn('Quero trocar meu sofá por um novo'), false);
  assert.equal(bridge.asksUsedPieceTradeIn('Vocês têm sofá retrátil?'), false);
  assert.equal(bridge.asksUsedPieceTradeIn(''), false);
});

test('detecção: pergunta da fazenda exige o lugar + entrega', () => {
  assert.equal(bridge.asksFarmDelivery('Vcs entregam em fazenda ou não'), true);
  assert.equal(bridge.asksFarmDelivery('Vocês fazem entrega em sítio?'), true);
  assert.equal(bridge.asksFarmDelivery('Eu moro em fazenda em Alto Paraíso'), false);
  assert.equal(bridge.asksFarmDelivery('Vocês entregam em outra cidade?'), false);
  assert.equal(bridge.asksFarmDelivery(''), false);
});

// ---------------------------------------------------------------------------
// Guarda factViolation: desvio ou fato invertido disparam; resposta direta
// e conversa comum passam livres
// ---------------------------------------------------------------------------
test('guarda: os dois desvios REAIS de 18/12 viram violação', () => {
  assert.equal(
    bridge.factViolation(DESVIO_TROCA_REAL, 'Troca vcs pega meu sofá tbm se eu quiser'),
    'fato_troca_peca_usada',
  );
  assert.equal(
    bridge.factViolation(DESVIO_FAZENDA_REAL, 'Vcs entregam em fazenda ou não'),
    'fato_entrega_fazenda',
  );
});

test('guarda: resposta direta nova passa livre (com ou sem consultora no passo seguinte)', () => {
  assert.equal(
    bridge.factViolation('A gente não pega a peça usada na troca 😊 Aqui, trocar é sair de sofá novo — a peça antiga não entra na negociação, tá bom?', 'Vocês pegam meu sofá usado na troca?'),
    null,
  );
  assert.equal(
    bridge.factViolation('Entregamos em fazenda, sim 😊 A consultora combina com você a rota e o agendamento depois, sem problema.', 'Vcs entregam em fazenda ou não'),
    null,
  );
});

test('guarda: fato invertido com todas as letras também é violação', () => {
  assert.equal(
    bridge.factViolation('Pegamos seu sofá usado, sim! A gente avalia ele na hora da troca.', 'Vocês pegam meu sofá usado na troca?'),
    'fato_troca_peca_usada',
  );
  assert.equal(
    bridge.factViolation('Não entregamos em fazenda, infelizmente — só dentro da cidade.', 'Vcs entregam em fazenda ou não'),
    'fato_entrega_fazenda',
  );
});

test('guarda: sem a pergunta factual nesta mensagem, a guarda não opina', () => {
  assert.equal(bridge.factViolation(DESVIO_TROCA_REAL, 'Quanto custa o sofá retrátil de canto?'), null);
  assert.equal(bridge.factViolation('Entregamos, sim! Me conta o que você procura?', 'Vocês entregam em outra cidade?'), null);
  assert.equal(bridge.factViolation('', 'Vcs entregam em fazenda ou não'), null);
  assert.equal(bridge.factViolation(null, 'Vcs entregam em fazenda ou não'), null);
});

test('lembrete: FACT_REMINDER nomeia o fato certo de cada violação', () => {
  assert.match(bridge.FACT_REMINDER('fato_troca_peca_usada'), /NÃO pega a peça usada/);
  assert.match(bridge.FACT_REMINDER('fato_entrega_fazenda'), /SIM, a loja entrega em fazenda/);
});

// ---------------------------------------------------------------------------
// Simulação 1 — TROCA: o modelo primeiro devolve o desvio real de 18/12; a
// guarda força a regeneração com o lembrete do fato e o cliente recebe a
// resposta direta nova.
// ---------------------------------------------------------------------------
test('simulação troca: desvio é regenerado e o cliente recebe o NÃO direto', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async body => {
      const system = JSON.stringify(body.system || '');
      if (system.includes('FATO DA LOJA')) {
        return { text: replyJson('Nós não pegamos a peça usada na troca 😊 Aqui, trocar é sair de sofá novo — a peça antiga não entra na negociação, está bem?', { product_interest: 'sofá', project_type: 'troca' }) };
      }
      return { text: replyJson(DESVIO_TROCA_REAL, { product_interest: 'sofá', project_type: 'troca' }) };
    },
  });
  try {
    const r = await bridge.processEvent(cfg(), waEvent({
      text: 'Troca, vocês pegam meu sofá usado? Quero trocar por um novo',
      profile_name: 'Persona Troca',
    }));
    assert.ok(anthropicCalls.length >= 2, 'a guarda deve ter forçado a regeneração');
    assert.match(bridge.foldText(r.reply), /nao pega/);
    assert.doesNotMatch(r.reply, /consultora te explica/i);
    assert.doesNotMatch(r.reply, /como funciona/i);
    const stored = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.deepEqual(stored, [r.reply], 'o que foi gravado é a resposta direta, não o desvio');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Simulação 2 — FAZENDA: mesmo desenho; o cliente recebe o SIM direto.
// ---------------------------------------------------------------------------
test('simulação fazenda: desvio é regenerado e o cliente recebe o SIM direto', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async body => {
      const system = JSON.stringify(body.system || '');
      if (system.includes('FATO DA LOJA')) {
        return { text: replyJson('Entregamos em fazenda, sim 😊 Atendemos a zona rural aqui da região sem problema. Obrigada por perguntar!', { product_interest: 'sofá' }) };
      }
      return { text: replyJson(DESVIO_FAZENDA_REAL, { product_interest: 'sofá' }) };
    },
  });
  try {
    const r = await bridge.processEvent(cfg(), waEvent({
      text: 'Vocês entregam em fazenda ou não? Moro numa fazenda aqui na região',
      profile_name: 'Persona Fazenda',
    }));
    assert.ok(anthropicCalls.length >= 2, 'a guarda deve ter forçado a regeneração');
    assert.match(r.reply, /entregamos/i);
    assert.match(r.reply, /fazenda/i);
    assert.doesNotMatch(r.reply, /consultora confirma/i);
    const stored = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.deepEqual(stored, [r.reply]);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Simulação 3 — resposta direta de primeira NÃO gasta regeneração: a
// guarda é rede de segurança, não pedágio.
// ---------------------------------------------------------------------------
test('simulação: resposta direta de primeira sai sem regeneração', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson('Entregamos em fazenda, sim 😊 Conte-me, por favor: o que você está procurando para a sua casa?', {}) }),
  });
  try {
    const r = await bridge.processEvent(cfg(), waEvent({
      text: 'Vocês entregam em fazenda?',
      profile_name: 'Persona Direta',
    }));
    assert.equal(anthropicCalls.length, 1);
    assert.match(r.reply, /entregamos em fazenda, sim/i);
  } finally {
    restore();
  }
});
