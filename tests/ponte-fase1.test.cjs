'use strict';
// Fase 1 da ponte (18/12/2026): anti-repetição v2, frase cortada,
// despachante com juízo e varredor de conversas paradas.
//
// Harness 100% simulado: o fetch global é substituído por um roteador que
// responde como a Anthropic (script por teste) e como o PostgREST do
// Supabase (tabelas em memória). NENHUM cliente real, nenhuma rede: as
// "personas" são eventos is_test=true dirigidos ao processEvent de verdade,
// no mesmo espírito das personas sim-* do endpoint /api/muse-bridge.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridge = require('../lib/muse-bridge.cjs');

// ---------------------------------------------------------------------------
// PostgREST em memória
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

// ---------------------------------------------------------------------------
// Roteador de fetch: Anthropic (script) + Supabase (fake)
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Item 1 — anti-repetição v2 (unidades)
// ---------------------------------------------------------------------------
test('v2: countAskedQuestions e lastAskedField leem o histórico da agente', () => {
  const history = [
    { role: 'user', text: 'Oi, quero um sofá' },
    { role: 'assistant', text: 'Que ótimo! De qual cidade você é?' },
    { role: 'user', text: 'Vocês têm loja física?' },
    { role: 'assistant', text: 'Temos sim! E pra quando você está precisando da peça?' },
    { role: 'user', text: 'Entendi' },
  ];
  assert.deepEqual(bridge.countAskedQuestions(history), { city: 1, purchase_timing: 1 });
  assert.equal(bridge.lastAskedField(history), 'purchase_timing');
  assert.deepEqual(bridge.countAskedQuestions([]), {});
  assert.equal(bridge.lastAskedField([]), null);
});

test('v2: repetitionViolation barra repetir a última pergunta de campo vazio', () => {
  const collected = { name: 'Persona Sim', product_interest: 'sofá' };
  const ctx = { lastAskedField: 'city', askedQuestions: { city: 1 } };
  assert.equal(
    bridge.repetitionViolation('Entendi! E de qual cidade você é?', collected, ctx),
    'pergunta_repetida_city',
  );
  // Perguntar OUTRA coisa (campo diferente) não é violação.
  assert.equal(
    bridge.repetitionViolation('Entendi! Seria um projeto novo ou a troca de uma peça?', collected, ctx),
    null,
  );
  // Sem contexto v2 (chamadas antigas), o comportamento v1 se mantém.
  assert.equal(bridge.repetitionViolation('De qual cidade você é?', collected, {}), null);
  // Campo já coletado continua violação v1, com prioridade.
  assert.equal(
    bridge.repetitionViolation('De qual cidade você é?', { ...collected, city: 'Umuarama' }, ctx),
    'cidade_ja_coletada',
  );
});

test('v2: buildContextNote expõe perguntas_feitas só de campos sem resposta', () => {
  const history = [
    { role: 'assistant', text: 'De qual cidade você é?' },
    { role: 'assistant', text: 'De qual cidade você é?' },
  ];
  const note = bridge.buildContextNote({ collected: { name: 'Persona' } }, waEvent(), history);
  assert.match(note, /perguntas_feitas=city:2/);
  const answered = bridge.buildContextNote({ collected: { name: 'Persona', city: 'Umuarama' } }, waEvent(), history);
  assert.match(answered, /perguntas_feitas=nenhuma/);
});

// ---------------------------------------------------------------------------
// Item 1 — cenário (ii): persona muda de assunto 3x sem responder a cidade;
// a cidade é perguntada NO MÁXIMO 1 vez (a regeneração corrige a repetição).
// ---------------------------------------------------------------------------
test('v2 cenário (ii): cidade perguntada uma única vez em 3 turnos de desvio', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async body => {
      const system = JSON.stringify(body.system || '');
      const lastUser = [...body.messages].reverse().find(m => m.role === 'user')?.content || '';
      // Regeneração com o lembrete v2: reconhece e avança sem repetir.
      if (system.includes('NÃO repita a última pergunta')) {
        return { text: replyJson('Sem problema! Quando quiser me contar a cidade, a gente continua daí. Você já tem algum estilo em mente?', { product_interest: 'sofá' }) };
      }
      if (lastUser.includes('quero um sofá')) {
        return { text: replyJson('Que bom! Você procura um sofá — de qual cidade você é?', { product_interest: 'sofá' }) };
      }
      // Modelo "teimoso": tenta perguntar a cidade de novo a cada desvio.
      return { text: replyJson('Entendi! E de qual cidade você é?', { product_interest: 'sofá' }) };
    },
  });
  try {
    const cfg = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
    const r1 = await bridge.processEvent(cfg, waEvent({ text: 'Oi, quero um sofá' }));
    assert.match(r1.reply, /qual cidade/i);
    const r2 = await bridge.processEvent(cfg, waEvent({ text: 'Vocês entregam para todo o Brasil?' }));
    assert.doesNotMatch(r2.reply, /qual cidade|de onde você é/i);
    const r3 = await bridge.processEvent(cfg, waEvent({ text: 'E parcela em quantas vezes?' }));
    assert.doesNotMatch(r3.reply, /qual cidade|de onde você é/i);
    const assistantTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    const cityAsks = assistantTexts.filter(t => bridge.askedFieldsInText(t).includes('city'));
    assert.equal(cityAsks.length, 1, 'a cidade só pode ter sido perguntada uma vez');
    assert.ok(anthropicCalls.length >= 4, 'a guarda deve ter forçado regenerações');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Item 2 — nunca enviar frase cortada (unidades)
// ---------------------------------------------------------------------------
test('frase cortada: endsComplete só aceita pontuação final ou emoji', () => {
  assert.equal(bridge.endsComplete('Perfeito!'), true);
  assert.equal(bridge.endsComplete('De qual cidade você é?'), true);
  assert.equal(bridge.endsComplete('Combinado.'), true);
  assert.equal(bridge.endsComplete('Só um momento 😊'), true);
  assert.equal(bridge.endsComplete('Perfeito, só falta u'), false);
  assert.equal(bridge.endsComplete('a consultora precisa'), false);
  assert.equal(bridge.endsComplete(''), false);
  assert.equal(bridge.endsComplete(null), false);
});

test('frase cortada: salvage descarta reply extraída sem terminação completa', () => {
  const broken = '{"reply": "Perfeito, só falta u", "collected": {"name": "Carlos"';
  assert.equal(bridge.salvageClaudeOutput(broken), null);
  const complete = '{"reply": "Perfeito, já anotei tudo aqui!", "collected": {"name": "Carlos"';
  const salvaged = bridge.salvageClaudeOutput(complete);
  assert.ok(salvaged && salvaged.reply.endsWith('!'));
  assert.equal(bridge.salvageClaudeOutput('a consultora precisa'), null);
});

// ---------------------------------------------------------------------------
// Item 2 — cenário (iii): saída truncada do modelo (stop_reason=max_tokens,
// JSON quebrado no meio da reply) NUNCA entra na fila como frase cortada:
// o cliente recebe o fechamento determinístico completo.
// ---------------------------------------------------------------------------
test('frase cortada cenário (iii): truncamento persistente cai no fechamento determinístico', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async () => ({
      text: '{"reply": "Que ótimo, já anotei o seu nome e o produto, só falta u',
      stop_reason: 'max_tokens',
    }),
  });
  try {
    const cfg = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
    const r = await bridge.processEvent(cfg, waEvent({ text: 'Oi, quero um sofá' }));
    assert.equal(r.reply, bridge.TRUNCATION_FALLBACK_REPLY);
    assert.equal(bridge.endsComplete(r.reply), true);
    const queued = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.ok(queued.length >= 1);
    for (const text of queued) assert.equal(bridge.endsComplete(text), true, 'nada cortado pode ser gravado: ' + text);
    // O retry do truncamento roda com orçamento maior (1000 tokens).
    assert.ok(anthropicCalls.some(c => c.max_tokens === 1000), 'retry deve usar max_tokens=1000');
  } finally {
    restore();
  }
});

test('frase cortada: truncada na 1ª, válida e curta na 2ª (1000 tokens) é usada', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: '{"reply": "Oi, só falta u', stop_reason: 'max_tokens' };
      assert.equal(body.max_tokens, 1000);
      return { text: replyJson('Oi! De qual cidade você é?', { product_interest: 'sofá' }) };
    },
  });
  try {
    const cfg = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
    const r = await bridge.processEvent(cfg, waEvent({ text: 'Oi, quero um sofá' }));
    assert.match(r.reply, /qual cidade/i);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Item 3 — despachante com juízo
// ---------------------------------------------------------------------------
const dispatch = require('../api/bridge-dispatch.js');
const replyDelay = require('../lib/reply-delay.cjs');

const restFromDb = db => async (config, path, options = {}) => db.handle(path, options);
const queryOf = (table, filters) => table + '?' + new URLSearchParams(filters);

test('despachante: textsNearDuplicate reconhece variações da mesma frase', () => {
  assert.equal(replyDelay.textsNearDuplicate('De qual cidade você é?', 'de qual cidade voce e'), true);
  assert.equal(replyDelay.textsNearDuplicate('Perfeito! Já anotei tudo por aqui.', 'Perfeito, já anotei tudo por aqui!'), true);
  assert.equal(replyDelay.textsNearDuplicate('De qual cidade você é?', 'Você já tem um estilo em mente?'), false);
  assert.equal(replyDelay.textsNearDuplicate('', 'qualquer'), false);
});

test('despachante cenário (iv): handoff na fila — só o encerramento sai, o resto cancela', async () => {
  const db = createFakeDb();
  const now = new Date();
  const past = new Date(now.getTime() - 60 * 1000).toISOString();
  db.tables.crm_bridge_conversations.push({
    id: 'conv-iv', channel: 'whatsapp', channel_account_id: 'acc',
    external_contact_id: '5544999990000', external_conversation_id: '5544999990000',
    collected: {}, status: 'handed_off', lead_id: 'lead-1', is_test: true,
    created_at: past, updated_at: past,
  });
  db.tables.crm_bridge_messages.push(
    { id: 'm1', conversation_id: 'conv-iv', role: 'user', text: 'Quero falar com a consultora', created_at: past },
    { id: 'm2', conversation_id: 'conv-iv', role: 'assistant', text: 'Perfeito! Vou te passar para a consultora agora 😊', created_at: past },
  );
  db.tables.crm_bridge_pending_sends.push(
    { id: 'p-stale', channel: 'whatsapp_cloud', recipient: '5544999990000', text: 'E de qual cidade você é?', send_after: past, status: 'pending', attempts: 0, created_at: past },
    { id: 'p-closing', channel: 'whatsapp_cloud', recipient: '5544999990000', text: 'Perfeito! Vou te passar para a consultora agora 😊', send_after: past, status: 'pending', attempts: 0, created_at: past },
  );
  const sentTexts = [];
  const summary = await dispatch.dispatchDue(process.env, {
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db),
    query: queryOf,
    send: async row => { sentTexts.push(row.text); },
    now,
  });
  assert.deepEqual(sentTexts, ['Perfeito! Vou te passar para a consultora agora 😊']);
  assert.equal(summary.sent, 1);
  assert.equal(summary.cancelled, 1);
  const stale = db.tables.crm_bridge_pending_sends.find(r => r.id === 'p-stale');
  assert.equal(stale.status, 'cancelled');
  assert.equal(stale.last_error, 'conversation_handed_off');
});

test('despachante: quase-duplicata enviada há <5 min é suprimida', async () => {
  const db = createFakeDb();
  const now = new Date();
  const past = new Date(now.getTime() - 2 * 60 * 1000).toISOString();
  db.tables.crm_bridge_conversations.push({
    id: 'conv-dup', channel: 'whatsapp', channel_account_id: 'acc',
    external_contact_id: '5544999990001', external_conversation_id: '5544999990001',
    collected: {}, status: 'collecting', lead_id: null, is_test: true,
    created_at: past, updated_at: past,
  });
  db.tables.crm_bridge_pending_sends.push(
    { id: 'p-sent', channel: 'whatsapp_cloud', recipient: '5544999990001', text: 'De qual cidade você é?', send_after: past, status: 'sent', attempts: 0, sent_at: past, created_at: past },
    { id: 'p-dup', channel: 'whatsapp_cloud', recipient: '5544999990001', text: 'de qual cidade voce e', send_after: past, status: 'pending', attempts: 0, created_at: past },
  );
  const sentTexts = [];
  const summary = await dispatch.dispatchDue(process.env, {
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db),
    query: queryOf,
    send: async row => { sentTexts.push(row.text); },
    now,
  });
  assert.deepEqual(sentTexts, []);
  assert.equal(summary.suppressed, 1);
  assert.equal(db.tables.crm_bridge_pending_sends.find(r => r.id === 'p-dup').status, 'cancelled');
});

test('despachante cenário (iv-b): o handoff do processEvent cancela a fila da conversa', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async (body, n) => {
      if (n === 1) return { text: replyJson('Que bom! De qual cidade você é?', { name: 'Persona Sim', product_interest: 'sofá' }) };
      return { text: replyJson('Perfeito! Vou te passar para a consultora agora 😊', { name: 'Persona Sim', city: 'Umuarama', product_interest: 'sofá' }) };
    },
  });
  try {
    const cfg = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
    await bridge.processEvent(cfg, waEvent({ text: 'Oi, sou a Persona, quero um sofá' }));
    // Uma resposta atrasada ficou na fila (ex.: gerada em turno paralelo).
    db.tables.crm_bridge_pending_sends.push({
      id: 'p-late', channel: 'whatsapp_cloud', recipient: '5544999990000',
      text: 'E qual estilo você prefere?', send_after: new Date().toISOString(),
      status: 'pending', attempts: 0, created_at: new Date().toISOString(),
    });
    const r2 = await bridge.processEvent(cfg, waEvent({ text: 'Sou de Umuarama', project_described: true }));
    assert.equal(r2.ready, true);
    const late = db.tables.crm_bridge_pending_sends.find(r => r.id === 'p-late');
    assert.equal(late.status, 'cancelled');
    assert.equal(late.last_error, 'conversation_handed_off');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Item 4 — varredor de conversas paradas
// ---------------------------------------------------------------------------
const sweep = require('../lib/bridge-sweep.cjs');

function seedSweepConversation(db, over = {}) {
  const now = new Date('2026-12-18T22:00:00.000Z');
  const old = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString();
  const conv = {
    id: 'conv-sweep', channel: 'whatsapp', channel_account_id: 'acc',
    external_contact_id: '5544999990002', external_conversation_id: '5544999990002',
    collected: { name: 'Persona Sim', product_interest: 'sofá' },
    status: 'collecting', lead_id: null, is_test: true,
    created_at: old, updated_at: old, ...over,
  };
  db.tables.crm_bridge_conversations.push(conv);
  db.tables.crm_bridge_messages.push(
    { id: 'sm1', conversation_id: conv.id, role: 'user', text: 'Oi, quero um sofá', created_at: old },
    { id: 'sm2', conversation_id: conv.id, role: 'assistant', text: 'De qual cidade você é?', created_at: old },
    { id: 'sm3', conversation_id: conv.id, role: 'user', text: 'Sou a Persona, quero o sofá retrátil', created_at: old },
  );
  return { conv, now };
}

test('varredor cenário (i): silêncio >2h com básico coletado gera card com a nota e chama o re-notify 1x', async () => {
  const db = createFakeDb();
  const { conv, now } = seedSweepConversation(db);
  const renotifyCalls = [];
  const summary = await sweep.runSweep({
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db),
    query: queryOf,
    now,
    renotify: async (config, leadId) => { renotifyCalls.push(leadId); return { outcome: 'sent', message_id: 'wamid.test' }; },
  });
  assert.equal(summary.cards, 1);
  assert.equal(db.ingestCalls.length, 1);
  const payload = db.ingestCalls[0].p_payload;
  assert.match(payload.qualification.summary, /recuperação automática da varredura/);
  assert.equal(payload.external_event_id, 'test-bridge-whatsapp-5544999990002');
  assert.equal(conv.status, 'handed_off');
  assert.ok(conv.lead_id);
  assert.deepEqual(renotifyCalls, [conv.lead_id]);
  const result = summary.results.find(r => r.conversation_id === conv.id);
  assert.equal(result.notify, 'sent');
  // Idempotência: segunda passagem não vê mais a conversa (handed_off).
  const again = await sweep.runSweep({
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db), query: queryOf, now,
    renotify: async () => { throw new Error('nao_deveria_chamar'); },
  });
  assert.equal(again.cards, 0);
  assert.equal(db.ingestCalls.length, 1);
});

test('varredor: sem nome ou sem produto/prova vira ALERTA interno, nunca card vazio', async () => {
  const db = createFakeDb();
  const { conv, now } = seedSweepConversation(db, { collected: { city: 'Umuarama' } });
  const deps = {
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db), query: queryOf, now,
    renotify: async () => { throw new Error('nao_deveria_chamar'); },
  };
  const summary = await sweep.runSweep(deps);
  assert.equal(summary.cards, 0);
  assert.equal(summary.alerts, 1);
  assert.equal(db.ingestCalls.length, 0);
  assert.deepEqual(conv.collected.sweep_alert.missing, ['name', 'product_or_proof']);
  // Re-alerta só depois de 24h: nova passagem na mesma hora não repete.
  const again = await sweep.runSweep(deps);
  assert.equal(again.alerts, 0);
});

test('varredor: última mensagem do cliente recente (<2h) não é tocada', async () => {
  const db = createFakeDb();
  const { conv, now } = seedSweepConversation(db);
  const recent = new Date(now.getTime() - 30 * 60 * 1000).toISOString();
  db.tables.crm_bridge_messages.push({ id: 'sm4', conversation_id: conv.id, role: 'user', text: 'ainda estou aqui', created_at: recent });
  const summary = await sweep.runSweep({
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db), query: queryOf, now,
    renotify: async () => ({ outcome: 'sent' }),
  });
  assert.equal(summary.cards, 0);
  assert.equal(db.ingestCalls.length, 0);
  assert.equal(conv.status, 'collecting');
});

test('varredor: falha do re-notify não derruba o card nem a varredura', async () => {
  const db = createFakeDb();
  const { conv, now } = seedSweepConversation(db);
  const summary = await sweep.runSweep({
    config: { url: process.env.SUPABASE_URL, service: 'test-service-key' },
    rest: restFromDb(db), query: queryOf, now,
    renotify: async () => { throw Object.assign(new Error('test_lead_refused'), { code: 'test_lead_refused' }); },
  });
  assert.equal(summary.cards, 1);
  assert.equal(conv.status, 'handed_off');
  const result = summary.results.find(r => r.conversation_id === conv.id);
  assert.equal(result.notify_error, 'test_lead_refused');
});
