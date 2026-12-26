'use strict';
// Ajustes do áudio da ponte pós-teste ao vivo (26/12/2026):
// 1) Datas e percentuais vão para a síntese POR EXTENSO
//    (lib/bridge-tts-normalize.cjs) — no ao vivo, "04/01" saiu "dia 411"
//    e "04 a 31/01/2027" saiu como ruído de dígitos. A mensagem escrita
//    nunca muda; medidas ("3 a 3,30 m") seguem intactas.
// 2) Porta do nome (lib/bridge-audio.cjs): reply com o nome do cliente
//    exige o nome EXATO na transcrição de conferência da sessão
//    Realtime — divergiu ("Brune"), uma nova tentativa; persistiu,
//    texto (fail-closed).
// 3) Idempotência do webhook (lib/whatsapp-cloud-bridge.cjs): a Meta
//    entregou o mesmo webhook duas vezes no ao vivo e o único áudio do
//    cliente virou dois turnos e duas respostas. Reivindicação por ID
//    da mensagem (crm_bridge_inbound_messages) antes de processar.
//
// Harness 100% simulado, no espírito das suítes irmãs: fetch global
// substituído por um roteador (Anthropic + PostgREST em memória + Graph
// da Meta + STT) e WebSocket falso para a Realtime. NENHUMA rede real.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridgeAudio = require('../lib/bridge-audio.cjs');
const { normalizeTextForSpeech } = require('../lib/bridge-tts-normalize.cjs');
const waCloud = require('../lib/whatsapp-cloud-bridge.cjs');
const dispatch = require('../api/bridge-dispatch.js');

// ---------------------------------------------------------------------------
// PostgREST em memória (recorte das suítes irmãs + reivindicações)
// ---------------------------------------------------------------------------
function createFakeDb() {
  const tables = {
    crm_bridge_conversations: [],
    crm_bridge_messages: [],
    crm_bridge_pending_sends: [],
    crm_bridge_inbound_messages: [],
  };
  const state = { failClaims: false };
  let seq = 0;
  const nextId = prefix => `${prefix}-${++seq}`;

  function matches(row, params) {
    for (const [key, raw] of params.entries()) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;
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
      // Reivindicação de idempotência: INSERT ignore-duplicates sobre
      // (channel, external_message_id) — repetida devolve vazio.
      if (tablePart === 'crm_bridge_inbound_messages') {
        if (state.failClaims) throw new Error('claims_unavailable');
        const dupe = table.some(row => row.channel === body.channel
          && row.external_message_id === body.external_message_id);
        if (dupe) return [];
      }
      const row = { id: nextId('row'), created_at: new Date().toISOString(), ...body };
      if (tablePart === 'crm_bridge_pending_sends') {
        if (row.status === undefined) row.status = 'pending';
        if (row.attempts === undefined) row.attempts = 0;
        if (row.send_as_audio === undefined) row.send_as_audio = false;
      }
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
    if (method === 'DELETE') {
      const before = table.length;
      for (let i = table.length - 1; i >= 0; i -= 1) {
        if (matches(table[i], params)) table.splice(i, 1);
      }
      return before !== table.length ? [] : null;
    }
    throw new Error('fake_db_unsupported_method_' + method);
  }

  return { tables, state, handle };
}

// ---------------------------------------------------------------------------
// Roteador de fetch: Anthropic + PostgREST + STT + Graph (WhatsApp)
// ---------------------------------------------------------------------------
function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text),
    text: async () => text,
    headers: { get: () => null },
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}

function binaryResponse(bytes, contentType = 'audio/ogg') {
  const buf = Buffer.from(bytes);
  return {
    ok: true,
    status: 200,
    json: async () => { throw new Error('not_json'); },
    text: async () => '',
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

function installFetch({ db, anthropic, sttText = '' }) {
  const calls = [];
  const anthropicCalls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url);
    const method = (options.method || 'GET').toUpperCase();
    if (href.startsWith('https://api.anthropic.com/')) {
      const body = JSON.parse(options.body || '{}');
      anthropicCalls.push(body);
      const out = await anthropic(body, anthropicCalls.length);
      const payload = { content: [{ type: 'text', text: out.text }], stop_reason: out.stop_reason || 'end_turn' };
      return jsonResponse(payload);
    }
    if (href.includes('/rest/v1/')) {
      const path = href.split('/rest/v1/')[1];
      try {
        const data = await db.handle(path, options);
        const text = data === null || data === undefined ? '' : JSON.stringify(data);
        return {
          ok: true, status: options.method === 'POST' ? 201 : 200,
          json: async () => JSON.parse(text || 'null'), text: async () => text,
          headers: { get: () => null }, arrayBuffer: async () => new TextEncoder().encode(text).buffer,
        };
      } catch (error) {
        return jsonResponse({ message: error.message }, 400);
      }
    }
    if (href === 'https://api.openai.com/v1/audio/transcriptions') {
      calls.push({ kind: 'stt', href });
      return jsonResponse({ text: sttText });
    }
    if (href.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
      calls.push({ kind: 'tts', href });
      return binaryResponse([0x4f, 0x67, 0x67, 0x53, 1, 2, 3], 'audio/ogg');
    }
    if (href === 'https://graph.facebook.com/v21.0/media-1' && method === 'GET') {
      calls.push({ kind: 'wa_media_meta' });
      return jsonResponse({ url: 'https://cdn.example/audio-1.ogg', mime_type: 'audio/ogg; codecs=opus' });
    }
    if (href === 'https://cdn.example/audio-1.ogg') {
      calls.push({ kind: 'wa_media_bin' });
      return binaryResponse([0x4f, 0x67, 0x67, 0x53, 9, 9], 'audio/ogg');
    }
    if (href === 'https://graph.facebook.com/v21.0/962779933595006/media' && method === 'POST') {
      calls.push({ kind: 'wa_upload' });
      return jsonResponse({ id: 'uploaded-1' });
    }
    if (href === 'https://graph.facebook.com/v21.0/962779933595006/messages' && method === 'POST') {
      calls.push({ kind: 'wa_send', payload: JSON.parse(options.body || '{}') });
      return jsonResponse({ messages: [{ id: 'wamid.out' }] });
    }
    throw new Error('fake_fetch_unexpected_url_' + href);
  };
  return { calls, anthropicCalls, restore: () => { globalThis.fetch = original; } };
}

const replyJson = (reply, collected = {}) => JSON.stringify({ reply, collected, ready: false });
const CFG = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
const restFromDb = db => async (config, path, options = {}) => db.handle(path, options);
const queryOf = (table, filters) => table + '?' + new URLSearchParams(filters);

const waEnv = (over = {}) => ({
  BRIDGE_WHATSAPP_CLOUD_ENABLED: 'true',
  WHATSAPP_ACCESS_TOKEN: 'test-token',
  WHATSAPP_PHONE_NUMBER_ID: '962779933595006',
  BRIDGE_WHATSAPP_CLOUD_TEST_PHONES: '5544999990000',
  BRIDGE_AUDIO_IN: 'true',
  OPENAI_API_KEY: 'test-openai-key',
  BRIDGE_REPLY_DELAY_MS: '60000',
  ...over,
});

const waAudioWebhook = (messageId = 'wamid.T1') => ({
  object: 'whatsapp_business_account',
  entry: [{
    changes: [{
      field: 'messages',
      value: {
        metadata: { phone_number_id: '962779933595006' },
        contacts: [{ wa_id: '5544999990000', profile: { name: 'Maria Teste' } }],
        messages: [{
          from: '5544999990000', id: messageId, type: 'audio',
          audio: { id: 'media-1', mime_type: 'audio/ogg; codecs=opus' },
        }],
      },
    }],
  }],
});

const TRANSCRIPT = 'Oi, sou a Maria, moro em Maringá e quero um sofá de três lugares';
const MARIA_REPLY = 'Que bom, Maria! Conte-me, por favor: é um projeto novo ou a troca de uma peça?';
const mariaAnthropic = async () => ({ text: replyJson(MARIA_REPLY, {}) });

// ---------------------------------------------------------------------------
// 1) Normalização de fala: datas e percentuais por extenso
// ---------------------------------------------------------------------------
// Textos REAIS das duas respostas do teste ao vivo de 26/12/2026
// (transcritos do banco, crm_bridge_messages da conversa do Bruno).
const REAL_TEXT_1 = 'Boa tarde, Bruno! Estamos em recesso e voltamos no dia 04/01 com a Troca de Mostruário (04 a 31/01/2027, com produtos a pronta entrega, até 50% de desconto e entrega para todo o Brasil), e deixo seu atendimento organizado para a consultora chamá-lo na volta. Para começar, de qual cidade você fala?';
const REAL_TEXT_2 = 'Sim, Bruno, trabalhamos com estofados de couro, e a medida de 3 a 3,30 m a consultora confirma com você no atendimento. Para começar, de qual cidade você fala?';

test('normalização: texto real 1 — datas e percentual por extenso', () => {
  const out = normalizeTextForSpeech(REAL_TEXT_1);
  assert.ok(out.includes('voltamos no dia quatro de janeiro'));
  assert.ok(out.includes('(quatro a trinta e um de janeiro de dois mil e vinte e sete,'));
  assert.ok(out.includes('até cinquenta por cento de desconto'));
  assert.ok(!out.includes('04/01'));
  assert.ok(!out.includes('31/01/2027'));
  assert.ok(!out.includes('50%'));
});

test('normalização: texto real 2 — medida intacta, byte a byte', () => {
  assert.equal(normalizeTextForSpeech(REAL_TEXT_2), REAL_TEXT_2);
});

test('normalização: faixa curta do aviso de recesso e casos-limite', () => {
  assert.equal(
    normalizeTextForSpeech('Recesso de 22/12 a 03/01; voltamos em 04/01/2027.'),
    'Recesso de vinte e dois de dezembro a três de janeiro; voltamos em quatro de janeiro de dois mil e vinte e sete.'
  );
  // Data inválida não é data: fica intacta.
  assert.equal(normalizeTextForSpeech('código 45/13 e ref 10/25'), 'código 45/13 e ref 10/25');
  // Percentual decimal com vírgula.
  assert.equal(normalizeTextForSpeech('só 7,5% hoje'), 'só sete vírgula cinco por cento hoje');
  // Texto sem nada a normalizar não muda.
  assert.equal(normalizeTextForSpeech('Conte-me: procura uma peça para qual ambiente?'), 'Conte-me: procura uma peça para qual ambiente?');
});

// ---------------------------------------------------------------------------
// WebSocket falso da Realtime (transcrição configurável por tentativa)
// ---------------------------------------------------------------------------
class FakeWs {
  static instances = [];
  static transcripts = [];
  static createInstructions = [];

  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.listeners = {};
    this.sent = [];
    FakeWs.instances.push(this);
    queueMicrotask(() => {
      this.emit('open', {});
      this.emitMessage({ type: 'session.created', session: { id: 'sess_fake' } });
    });
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  emit(type, event) {
    for (const fn of this.listeners[type] || []) fn(event);
  }

  emitMessage(obj) {
    this.emit('message', { data: JSON.stringify(obj) });
  }

  send(data) {
    const msg = JSON.parse(data);
    this.sent.push(msg);
    if (msg.type === 'session.update') {
      queueMicrotask(() => this.emitMessage({ type: 'session.updated', session: {} }));
    }
    if (msg.type === 'response.create') {
      FakeWs.createInstructions.push(msg.response.instructions);
      queueMicrotask(() => {
        this.emitMessage({ type: 'response.output_audio.delta', delta: Buffer.from('ABCD').toString('base64') });
        const transcript = FakeWs.transcripts.length ? FakeWs.transcripts.shift() : 'texto falado fake';
        this.emitMessage({ type: 'response.output_audio_transcript.done', transcript });
        this.emitMessage({ type: 'response.done', response: { status: 'completed' } });
      });
    }
  }

  close() {
    this.emit('close', {});
  }
}

const encodeOk = async (pcm, format) => ({
  buffer: Buffer.concat([Buffer.from('ENC:'), pcm]),
  mimeType: format === 'mp3' ? 'audio/mpeg' : 'audio/ogg',
});
const noFetch = async () => { throw new Error('fetch nao deveria ser chamado'); };
const realtimeEnv = (over = {}) => ({ OPENAI_API_KEY: 'test-openai-key', ...over });

function resetFakeWs(transcripts) {
  FakeWs.instances = [];
  FakeWs.transcripts = [...transcripts];
  FakeWs.createInstructions = [];
  bridgeAudio.resetAudioOutStats();
}

// ---------------------------------------------------------------------------
// 1b) A síntese recebe o texto NORMALIZADO (a escrita não é tocada)
// ---------------------------------------------------------------------------
test('síntese: o provedor recebe a data por extenso, não os dígitos com barra', async () => {
  resetFakeWs(['Boa tarde! Voltamos no dia quatro de janeiro.']);
  const out = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), 'Boa tarde! Voltamos no dia 04/01.', 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk }
  );
  assert.ok(out);
  assert.equal(FakeWs.createInstructions.length, 1);
  assert.ok(FakeWs.createInstructions[0].includes('dia quatro de janeiro'));
  assert.ok(!FakeWs.createInstructions[0].includes('04/01'));
});

// ---------------------------------------------------------------------------
// 2) Porta do nome do cliente
// ---------------------------------------------------------------------------
const REPLY_BRUNO = 'Boa tarde, Bruno! Conte-me, por favor: procura uma peça para qual ambiente da casa?';
const SPOKEN_BRUNO = 'Boa tarde, Bruno! Conte-me, por favor: procura uma peça para qual ambiente da casa?';
const SPOKEN_BRUNE = 'Boa tarde, Brune! Conte-me, por favor: procura uma peça para qual ambiente da casa?';

test('porta do nome: divergiu na 1ª ("Brune"), conferiu na 2ª ("Bruno") → áudio sai, 2 sessões', async () => {
  resetFakeWs([SPOKEN_BRUNE, SPOKEN_BRUNO]);
  const out = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), REPLY_BRUNO, 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk, expectedName: 'Bruno' }
  );
  assert.ok(out);
  assert.equal(FakeWs.instances.length, 2);
});

test('porta do nome: divergiu nas duas tentativas → null (a resposta sai em texto)', async () => {
  resetFakeWs([SPOKEN_BRUNE, SPOKEN_BRUNE]);
  const out = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), REPLY_BRUNO, 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk, expectedName: 'Bruno' }
  );
  assert.equal(out, null);
  assert.equal(FakeWs.instances.length, 2);
});

test('porta do nome: conferiu de primeira → 1 sessão só', async () => {
  resetFakeWs([SPOKEN_BRUNO]);
  const out = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), REPLY_BRUNO, 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk, expectedName: 'Bruno' }
  );
  assert.ok(out);
  assert.equal(FakeWs.instances.length, 1);
});

test('porta do nome: sem nome esperado ou fora da reply, a porta não se aplica', async () => {
  // Sem expectedName: transcrição qualquer não bloqueia (comportamento atual).
  resetFakeWs([SPOKEN_BRUNE]);
  const out1 = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), REPLY_BRUNO, 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk }
  );
  assert.ok(out1);
  assert.equal(FakeWs.instances.length, 1);
  // Reply sem o nome do cliente: idem, mesmo com expectedName presente.
  resetFakeWs(['Conte-me, por favor: procura uma peça para qual ambiente?']);
  const out2 = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), 'Conte-me, por favor: procura uma peça para qual ambiente da casa?', 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk, expectedName: 'Bruno' }
  );
  assert.ok(out2);
  assert.equal(FakeWs.instances.length, 1);
});

test('porta do nome: nome completo na reply é exigido por inteiro', async () => {
  resetFakeWs(['Boa tarde, Maria! Tudo bem?', 'Boa tarde, Maria Teste! Tudo bem?']);
  const out = await bridgeAudio.synthesizeSpeech(
    realtimeEnv(), 'Boa tarde, Maria Teste! Tudo bem?', 'opus', noFetch,
    { wsImpl: FakeWs, encodeImpl: encodeOk, expectedName: 'Maria Teste' }
  );
  assert.ok(out);
  assert.equal(FakeWs.instances.length, 2);
});

// ---------------------------------------------------------------------------
// 3) Idempotência do webhook por ID da mensagem
// ---------------------------------------------------------------------------
test('idempotência: o MESMO webhook entregue 2× gera UM turno e UMA resposta', async () => {
  const db = createFakeDb();
  const { calls, anthropicCalls, restore } = installFetch({ db, anthropic: mariaAnthropic, sttText: TRANSCRIPT });
  try {
    const first = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.DUP'), waEnv());
    assert.equal(first, 'queued');
    const second = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.DUP'), waEnv());
    assert.equal(second, 'duplicate_message');
    const userTurns = db.tables.crm_bridge_messages.filter(m => m.role === 'user');
    const assistantTurns = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant');
    assert.equal(userTurns.length, 1);
    assert.equal(assistantTurns.length, 1);
    assert.equal(db.tables.crm_bridge_pending_sends.length, 1);
    assert.equal(db.tables.crm_bridge_inbound_messages.length, 1);
    // Nem a mídia foi baixada de novo, nem o modelo foi chamado de novo.
    assert.equal(calls.filter(c => c.kind === 'wa_media_meta').length, 1);
    assert.equal(calls.filter(c => c.kind === 'stt').length, 1);
    assert.equal(anthropicCalls.length, 1);
  } finally { restore(); }
});

test('idempotência: IDs diferentes processam normalmente (2 turnos)', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: mariaAnthropic, sttText: TRANSCRIPT });
  try {
    const first = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.A'), waEnv());
    assert.equal(first, 'queued');
    const second = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.B'), waEnv());
    assert.equal(second, 'queued');
    assert.equal(db.tables.crm_bridge_messages.filter(m => m.role === 'user').length, 2);
    assert.equal(db.tables.crm_bridge_inbound_messages.length, 2);
    assert.equal(db.tables.crm_bridge_pending_sends.length, 2);
  } finally { restore(); }
});

test('idempotência: reivindicação indisponível NÃO trava o atendimento (fail-open)', async () => {
  const db = createFakeDb();
  db.state.failClaims = true;
  const { restore } = installFetch({ db, anthropic: mariaAnthropic, sttText: TRANSCRIPT });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.SEMTABELA'), waEnv());
    assert.equal(code, 'queued');
    assert.equal(db.tables.crm_bridge_messages.filter(m => m.role === 'user').length, 1);
    assert.equal(db.tables.crm_bridge_inbound_messages.length, 0);
  } finally { restore(); }
});

test('idempotência: falha no processamento libera a reivindicação e a reentrega responde UMA vez', async () => {
  const db = createFakeDb();
  let anthropicAttempts = 0;
  const flakyAnthropic = async () => {
    anthropicAttempts += 1;
    if (anthropicAttempts === 1) throw new Error('anthropic_down');
    return { text: replyJson(MARIA_REPLY, {}) };
  };
  const { restore } = installFetch({ db, anthropic: flakyAnthropic, sttText: TRANSCRIPT });
  try {
    const first = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.RETRY'), waEnv());
    assert.equal(first, 'failed');
    // A reivindicação foi liberada: a reentrega pode processar.
    assert.equal(db.tables.crm_bridge_inbound_messages.length, 0);
    const second = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.RETRY'), waEnv());
    assert.equal(second, 'queued');
    // A garantia central: UMA resposta só (um envio enfileirado, um
    // turno de assistente). O turno do usuário aparece 2× no histórico
    // interno — custo conhecido do caminho de falha: a primeira
    // tentativa o gravou antes de quebrar, e perder a mensagem do
    // cliente seria pior do que o registro duplicado.
    assert.equal(db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').length, 1);
    assert.equal(db.tables.crm_bridge_pending_sends.length, 1);
    assert.equal(db.tables.crm_bridge_inbound_messages.length, 1);
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// 2b) O nome do cliente viaja na fila até o despachante
// ---------------------------------------------------------------------------
test('fila: a reply enfileirada carrega client_name e o despachante entrega a voz', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({ db, anthropic: mariaAnthropic, sttText: TRANSCRIPT });
  try {
    const env = waEnv({
      BRIDGE_AUDIO_OUT: 'true',
      ELEVENLABS_API_KEY: 'test-eleven-key',
      BRIDGE_AUDIO_TTS_VOICE_ID: 'voice-teste',
    });
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook('wamid.FILA'), env);
    assert.equal(code, 'queued');
    const row = db.tables.crm_bridge_pending_sends[0];
    assert.equal(row.send_as_audio, true);
    assert.equal(row.client_name, 'Maria Teste');
    const summary = await dispatch.dispatchDue(env, {
      config: CFG,
      rest: restFromDb(db),
      query: queryOf,
      now: new Date(Date.now() + 120000),
    });
    assert.equal(summary.sent, 1);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'audio');
  } finally { restore(); }
});
