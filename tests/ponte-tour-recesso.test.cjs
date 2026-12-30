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

test('tour: bloco fixo tem o link e a instrução REAL do primeiro acesso (correção 26/12/2026)', () => {
  assert.ok(bridge.TOUR_BLOCK.includes('https://lojacasabonitamoveis.com.br/tour-loja'));
  assert.equal(bridge.TOUR_URL, 'https://lojacasabonitamoveis.com.br/tour-loja');
  // A instrução real: a página pede a solicitação (nome, telefone,
  // e-mail e CPF) e, autorizada, a chave chega à pessoa por 24h.
  assert.ok(bridge.TOUR_BLOCK.includes('a página pede uma solicitação rápida com nome, telefone, e-mail e CPF'));
  assert.ok(bridge.TOUR_BLOCK.includes('a chave de acesso chega para você — válida por 24h'));
  // A promessa que a ponte não cumpre NUNCA mais aparece no bloco.
  assert.ok(!bridge.TOUR_BLOCK.includes('eu te encaminho aqui'), 'o bloco não promete encaminhar o código');
  assert.ok(!bridge.TOUR_BLOCK.includes('ele pede um código'), 'o bloco não usa a formulação antiga');
  assert.equal(bridge.promisesTourCode(bridge.TOUR_BLOCK), false, 'o próprio bloco não dispara a guarda de promessa');
});

test('troca: o prompt traz a frase oficial nova da Troca, byte a byte, e nada do texto antigo (lote 04/01)', () => {
  // Frase oficial aprovada pelo Bruno em 29/12/2026 — não admite edição.
  const FRASE_OFICIAL = 'No mês de janeiro acontece nossa troca de mostruário: produtos com até 50% de desconto a pronta entrega. São peças limitadas do nosso estoque, do showroom e do depósito, não sendo válidas para pedidos.';
  assert.ok(bridge.SYSTEM_PROMPT.includes(FRASE_OFICIAL), 'o prompt contém a frase oficial exata');
  assert.ok(!bridge.SYSTEM_PROMPT.includes('entrega para todo o Brasil'), 'o argumento antigo saiu do prompt');
  assert.ok(!bridge.SYSTEM_PROMPT.includes('com entrega para todo o Brasil'), 'sem resíduo da formulação antiga');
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
    assert.ok(r2.reply.includes('a página pede uma solicitação rápida com nome, telefone, e-mail e CPF'));
    assert.ok(!r2.reply.includes('eu te encaminho aqui'), 'a promessa antiga não aparece na conversa');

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

// ---------------------------------------------------------------------------
// Correção de 26/12/2026 (caso Beth) — unidades: o detector do pedido
// de acesso/link e a guarda que barra a negação, a confusão fingida e
// a promessa de código que a ponte não pode cumprir.
// ---------------------------------------------------------------------------
test('tour: asksTourAccess reconhece o pedido de acesso/link e é conservador', () => {
  for (const yes of [
    'Pode passar o acesso',
    'Pode me mandar o link para ver as promoções',
    'Pode me passar o acesso ao tour?',
    'Como faço para acessar o tour?',
    'Preciso do código de acesso',
    'Qual é o link para ver as promoções?',
    'Me manda o link do tour',
    'Quero acessar o site',
    'Vocês têm a chave de acesso?',
    // Formas curtas naturais (ajuste do QA independente, 26/12/2026).
    'Quero o link',
    'Tem link?',
    'Link por favor',
    'Libera meu acesso',
    'Preciso da chave',
    'Qual é o código?',
    'Manda o site de vocês',
    'Qual é o site?',
  ]) {
    assert.equal(bridge.asksTourAccess(yes), true, 'deveria disparar: ' + yes);
  }
  for (const no of [
    'Me manda fotos do sofá',
    'Pode me mandar a foto do ambiente?',
    'Pode passar o valor?',
    'Me passa o endereço de vocês',
    'Quero ver fotos do ambiente',
    'Vocês pegam meu sofá na troca?',
    'Quero ver as promoções da troca de mostruário',
    'Sou de Umuarama',
    // Falsos positivos do QA independente (lote de 04/01/2027): link
    // de outro assunto, código do produto e acesso de acessibilidade
    // NÃO são o acesso ao tour.
    'Tem link do catálogo?',
    'Me manda o link de pagamento',
    'Qual é o código do sofá?',
    'Preciso da chave do carro',
    'Tem acesso para cadeirante na loja?',
    'Qual o link do Instagram de vocês?',
    '',
    null,
    undefined,
  ]) {
    assert.equal(bridge.asksTourAccess(no), false, 'não deveria disparar: ' + String(no));
  }
});

test('tour: tourAccessViolation barra negação, confusão e promessa de código', () => {
  // As duas respostas REAIS dadas à Beth em 23/12/2026.
  assert.equal(
    bridge.tourAccessViolation('Desculpe, não entendi bem a que acesso você se refere', 'Pode passar o acesso'),
    'tour_acesso_negado');
  assert.equal(
    bridge.tourAccessViolation('Por aqui não tenho um link para enviar, Beth', 'Pode me mandar o link para ver as promoções'),
    'tour_acesso_negado');
  // A promessa é violação em QUALQUER turno, mesmo sem pedido na vez.
  assert.equal(
    bridge.tourAccessViolation('No primeiro acesso ele pede um código e eu te encaminho aqui — expira em 24h', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Vou te enviar o código de acesso agora', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Eu te encaminho o código aqui na conversa', 'Oi'),
    'tour_promessa_codigo');
  // Paráfrases de entrega/promessa (ajuste do QA independente).
  assert.equal(
    bridge.tourAccessViolation('Segue o código de acesso: 4f8a2c', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('O código vai por aqui mesmo', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Já te passo a chave', 'Oi'),
    'tour_promessa_codigo');
  // A RECUSA correta NÃO é promessa (defeito nº 1 do QA): a negação
  // que governa o verbo de envio tira a cláusula da análise.
  assert.equal(
    bridge.tourAccessViolation('Não vou enviar código nenhum por aqui; a chave chega após a autorização', 'Pode passar o acesso'),
    null);
  assert.equal(
    bridge.tourAccessViolation('Não vou mandar a chave por aqui, ela chega após a autorização', 'Oi'),
    null);
  assert.equal(
    bridge.tourAccessViolation('Não envio o código por aqui', 'Oi'),
    null);
  assert.equal(
    bridge.tourAccessViolation('Não te passo o código aqui', 'Oi'),
    null);
  // Mas a negação que NÃO governa a promessa não serve de escudo.
  assert.equal(
    bridge.tourAccessViolation('Não se preocupe, vou te enviar o código agora', 'Oi'),
    'tour_promessa_codigo');
  // A instrução CORRETA e as falas comuns do atendimento NÃO disparam.
  assert.equal(
    bridge.tourAccessViolation('A chave de acesso chega para você depois da autorização, válida por 24h 😊', 'Pode passar o acesso'),
    null);
  assert.equal(
    bridge.tourAccessViolation('O envio do código é feito após a autorização da solicitação no site', 'Oi'),
    null);
  assert.equal(
    bridge.tourAccessViolation('Vou te passar para a consultora agora, com tudo o que conversamos 😊', 'Quero falar com a consultora'),
    null);
  // Sem pedido de acesso na mensagem, uma negação solta não é desta guarda.
  assert.equal(
    bridge.tourAccessViolation('Por aqui não tenho um link para enviar', 'Quero um sofá de três lugares'),
    null);
});

test('tour: ajustes do QA independente do lote de 04/01 — mecanismo não é promessa, paráfrases novas disparam, guarda respeita a janela', () => {
  // FALSOS POSITIVOS corrigidos: descrever o MECANISMO (a chave sai
  // após a autorização) e negar o trânsito da chave são as falas
  // CORRETAS — não podem disparar a guarda de promessa.
  assert.equal(
    bridge.tourAccessViolation('O código é enviado após a autorização', 'Oi'),
    null);
  assert.equal(
    bridge.tourAccessViolation('A chave não chega por aqui', 'Oi'),
    null);
  assert.equal(
    bridge.tourAccessViolation('A chave é encaminhada após a autorização da sua solicitação', 'Oi'),
    null);
  // FALSOS NEGATIVOS corrigidos: a promessa disfarçada dispara.
  assert.equal(
    bridge.tourAccessViolation('Não demora que te mando o código', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('A consultora vai te enviar a chave', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Te passo a senha de acesso por aqui mesmo', 'Oi'),
    'tour_promessa_codigo');
  // Negações em outras formulações também são barradas no recesso.
  assert.equal(
    bridge.tourAccessViolation('Não temos link para isso', 'Me manda o link'),
    'tour_acesso_negado');
  assert.equal(
    bridge.tourAccessViolation('Não consigo enviar links por aqui', 'Me manda o link'),
    'tour_acesso_negado');
  // JANELA DO RECESSO (achado bloqueante do QA): fora da janela o
  // sistema não anexa convite — a negação deixa de ser violação, mas
  // a promessa de código segue barrada em qualquer data.
  assert.equal(
    bridge.tourAccessViolation('Por aqui não tenho um link para enviar', 'Me manda o link', false),
    null);
  assert.equal(
    bridge.tourAccessViolation('Por aqui não tenho um link para enviar', 'Me manda o link', true),
    'tour_acesso_negado');
  assert.equal(
    bridge.tourAccessViolation('Vou te enviar o código de acesso agora', 'Oi', false),
    'tour_promessa_codigo');
});

test('tour: re-revisão do QA (2ª rodada) — promessa ativa com "autorização" dispara, mecanismo passivo não, pedido explícito do tour vence exclusão', () => {
  // A exceção do mecanismo vale SÓ para o ramo passivo: promessa
  // ATIVA continua promessa mesmo citando a autorização.
  assert.equal(
    bridge.tourAccessViolation('Assim que for autorizado, o código chega por aqui', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Depois da autorização eu envio o código aqui', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Após autorizar, a consultora vai te enviar a chave', 'Oi'),
    'tour_promessa_codigo');
  // A exceção do mecanismo cobre só o particípio (o código É
  // enviado): a promessa ativa em ordem invertida (objeto antes do
  // verbo) dispara mesmo citando a autorização.
  assert.equal(
    bridge.tourAccessViolation('O código eu te envio após a autorização', 'Oi'),
    'tour_promessa_codigo');
  assert.equal(
    bridge.tourAccessViolation('Após a autorização, a chave eu te mando', 'Oi'),
    'tour_promessa_codigo');
  // Negação solta não protege o ramo "por aqui"…
  assert.equal(
    bridge.tourAccessViolation('Não se preocupe, o código vai por aqui', 'Oi'),
    'tour_promessa_codigo');
  // …mas a recusa colada ao verbo segue protegida mesmo com
  // "não demora" na mesma cláusula.
  assert.equal(
    bridge.tourAccessViolation('Não demora, mas não vou mandar o código por aqui', 'Oi'),
    null);
  // Instrução correta com "vai" + verbo distante não é promessa de
  // 3ª pessoa.
  assert.equal(
    bridge.tourAccessViolation('Você vai precisar enviar a solicitação para receber a chave', 'Oi'),
    null);
  // Pedido EXPLÍCITO do tour vence as exclusões do detector.
  assert.equal(bridge.asksTourAccess('Sou cadeirante, me manda o link do tour'), true);
  assert.equal(bridge.asksTourAccess('Me manda o link do tour e o endereço'), true);
  // Chave pix não é a chave do tour; código qualificado pelo acesso
  // ou pelo showroom é.
  assert.equal(bridge.asksTourAccess('Qual é a chave pix?'), false);
  assert.equal(bridge.asksTourAccess('Qual é o código do primeiro acesso?'), true);
  assert.equal(bridge.asksTourAccess('Quero o código do showroom'), true);
});

// ---------------------------------------------------------------------------
// Cenário Beth (replay de 23/12/2026): a cliente pede o acesso 2×; nas
// duas, o modelo primeiro repete a resposta errada REAL (confusão,
// depois negação) e a guarda regenera com o TOUR_REMINDER. O bloco do
// tour sai no primeiro pedido, com a instrução real, e NÃO repete no
// segundo; nenhuma das respostas erradas chega à cliente.
// ---------------------------------------------------------------------------
test('tour: replay da Beth — pedido de acesso regenera e o bloco sai com a instrução real', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      // Turno 1, tentativa 1: a confusão real de 23/12 às 17:48.
      if (n === 1) return { text: replyJson('Desculpe, não entendi bem a que acesso você se refere', {}) };
      // Turno 1, regeneração: resposta correta, sem link no texto do modelo.
      if (n === 2) return { text: replyJson('Com prazer! O convite do tour segue aqui na conversa 😊 Você procura alguma peça em específico?', {}) };
      // Turno 2, tentativa 1: a negação real de 23/12 às 21:59.
      if (n === 3) return { text: replyJson('Por aqui não tenho um link para enviar', {}) };
      // Turno 2, regeneração: instrução real, sem repetir o bloco.
      return { text: replyJson('O convite do tour é o daqui da conversa 😊 Na página, a solicitação pede nome, telefone, e-mail e CPF, e a chave chega para você após a autorização.', {}) };
    },
  });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Pode passar o acesso' }), NO_RECESSO);
    assert.equal(r1.ready, false);
    assert.equal(tourCount(r1.reply), 1, 'o pedido de acesso dispara o bloco neste turno');
    assert.ok(r1.reply.includes('a página pede uma solicitação rápida com nome, telefone, e-mail e CPF'), 'o bloco traz a instrução real');
    assert.ok(!r1.reply.includes('não entendi'), 'a confusão do modelo não chega à cliente');
    assert.ok(!r1.reply.includes('eu te encaminho aqui'), 'a promessa antiga não aparece');
    assert.ok(JSON.stringify(anthropicCalls[1]).includes('LEMBRETE DO SISTEMA'), 'a regeneração do turno 1 levou o lembrete do sistema');

    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Pode me mandar o link para ver as promoções' }), NO_RECESSO);
    assert.equal(r2.ready, false);
    assert.equal(tourCount(r2.reply), 0, 'o bloco NÃO repete — já saiu nesta conversa');
    assert.ok(!r2.reply.includes('não tenho um link'), 'a negação do modelo não chega à cliente');
    assert.ok(r2.reply.includes('a chave chega para você após a autorização'), 'a regeneração responde com a instrução real');
    assert.equal(anthropicCalls.length, 4, 'dois turnos × (tentativa + regeneração da guarda)');

    const assistantTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.equal(assistantTexts.reduce((acc, t) => acc + tourCount(t), 0), 1, 'o link aparece exatamente uma vez na conversa inteira');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(typeof conv.collected.tour_sent_at, 'string');
  } finally {
    restore();
  }
});
