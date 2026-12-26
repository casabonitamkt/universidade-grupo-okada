'use strict';
// Áudio bidirecional da ponte (aprovado pelo Bruno, 23/12/2026):
// Parte 1 — o áudio do cliente é TRANSCRITO (flag BRIDGE_AUDIO_IN) e a
// transcrição alimenta a coleta como mensagem escrita; sem transcrição
// (flag desligada, STT vazio ou falha), o comportamento é EXATAMENTE o
// atual (marcador "[áudio do cliente]" + pedir por escrito).
// Parte 2 — a reply sai como NOTA DE VOZ (flag BRIDGE_AUDIO_OUT) só
// quando o cliente conversa por áudio e a reply é texto puro do modelo:
// com link, bloco do sistema (tour/consentimento) ou fechamento
// determinístico, sai texto. Falha na voz = texto, sempre.
// Guarda de vocabulário elegante (regra 14 do prompt): os ofensores
// objetivos (" pra ", "a gente", "tá", "cê", frase começando com
// pronome oblíquo) regeneram com o FORMAL_REMINDER e os mecânicos são
// corrigidos pelo fixFormal.
//
// Harness 100% simulado, no espírito das demais suítes da ponte: fetch
// global substituído por um roteador (Anthropic + PostgREST em memória
// + Graph da Meta + provedores de fala). NENHUM cliente real, NENHUMA
// chamada de rede de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridge = require('../lib/muse-bridge.cjs');
const bridgeAudio = require('../lib/bridge-audio.cjs');
const waCloud = require('../lib/whatsapp-cloud-bridge.cjs');
const igBridge = require('../lib/instagram-bridge.cjs');
const dispatch = require('../api/bridge-dispatch.js');

// ---------------------------------------------------------------------------
// PostgREST em memória (mesmo recorte das suítes irmãs)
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
      // Defaults reais do schema (a fila nasce 'pending' com 0 tentativas
      // e send_as_audio=false — o adaptador só grava a marca quando true).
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
    throw new Error('fake_db_unsupported_method_' + method);
  }

  return { tables, ingestCalls, handle };
}

// ---------------------------------------------------------------------------
// Roteador de fetch: Anthropic + PostgREST + Graph + provedores de fala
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

function installFetch({ db, anthropic, sttText = '', sttFail = false, ttsFail = false, igUploadFail = false }) {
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
    // Provedores de fala
    if (href === 'https://api.openai.com/v1/audio/transcriptions'
      || href === 'https://api.elevenlabs.io/v1/speech-to-text') {
      calls.push({ kind: 'stt', href });
      if (sttFail) return jsonResponse({ error: 'stt_down' }, 500);
      return jsonResponse({ text: sttText });
    }
    if (href.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
      calls.push({ kind: 'tts', href });
      if (ttsFail) return jsonResponse({ error: 'tts_down' }, 500);
      return binaryResponse([0x4f, 0x67, 0x67, 0x53, 1, 2, 3], 'audio/ogg');
    }
    // WhatsApp Cloud: metadados da mídia, binário, upload e envio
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
    // Instagram: perfil, anexo de áudio e envio
    if (href.startsWith('https://graph.facebook.com/v21.0/9988776655')) {
      return jsonResponse({ name: 'Maria Teste' });
    }
    if (href === 'https://cdn-ig.example/voice.m4a') {
      calls.push({ kind: 'ig_media_bin' });
      return binaryResponse([0, 0, 0, 24, 7, 7], 'audio/mp4');
    }
    if (href === 'https://graph.instagram.com/v21.0/17841400008460056/message_attachments' && method === 'POST') {
      calls.push({ kind: 'ig_upload' });
      if (igUploadFail) return jsonResponse({ error: { code: 100, message: 'bad attachment' } }, 400);
      return jsonResponse({ attachment_id: 'att-1' });
    }
    if ((href === 'https://graph.instagram.com/v21.0/17841400008460056/messages'
      || href === 'https://graph.facebook.com/v21.0/17841400008460056/messages') && method === 'POST') {
      calls.push({ kind: 'ig_send', payload: JSON.parse(options.body || '{}') });
      return jsonResponse({ message_id: 'mid.out' });
    }
    throw new Error('fake_fetch_unexpected_url_' + href);
  };
  return { calls, anthropicCalls, restore: () => { globalThis.fetch = original; } };
}

const replyJson = (reply, collected = {}) => JSON.stringify({ reply, collected, ready: false });
const CFG = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
const restFromDb = db => async (config, path, options = {}) => db.handle(path, options);
const queryOf = (table, filters) => table + '?' + new URLSearchParams(filters);

const waEvent = (over = {}) => ({
  channel: 'whatsapp',
  channel_account_id: '962779933595006',
  external_contact_id: '5544999990000',
  external_conversation_id: '5544999990000',
  text: '',
  profile_name: 'Maria Teste',
  has_media: false,
  has_audio: false,
  project_described: false,
  phone: '5544999990000',
  is_test: true,
  ...over,
});

const waEnv = (over = {}) => ({
  BRIDGE_WHATSAPP_CLOUD_ENABLED: 'true',
  WHATSAPP_ACCESS_TOKEN: 'test-wa-token',
  WHATSAPP_PHONE_NUMBER_ID: '962779933595006',
  BRIDGE_WHATSAPP_CLOUD_TEST_PHONES: '5544999990000',
  BRIDGE_REPLY_DELAY_MS: '0',
  ...over,
});

const waAudioWebhook = () => ({
  object: 'whatsapp_business_account',
  entry: [{
    changes: [{
      field: 'messages',
      value: {
        metadata: { phone_number_id: '962779933595006' },
        contacts: [{ wa_id: '5544999990000', profile: { name: 'Maria Teste' } }],
        messages: [{
          from: '5544999990000', id: 'wamid.1', type: 'audio',
          audio: { id: 'media-1', mime_type: 'audio/ogg; codecs=opus' },
        }],
      },
    }],
  }],
});

const igEnv = (over = {}) => ({
  BRIDGE_INSTAGRAM_ENABLED: 'true',
  INSTAGRAM_ACCESS_TOKEN: 'test-ig-token',
  INSTAGRAM_PILOT_ACCOUNT_ID: '17841400008460056',
  INSTAGRAM_PILOT_TEST_SENDER_ID: '9988776655',
  BRIDGE_REPLY_DELAY_MS: '0',
  ...over,
});

const igAudioWebhook = () => ({
  object: 'instagram',
  entry: [{
    id: '17841400008460056',
    messaging: [{
      sender: { id: '9988776655' },
      recipient: { id: '17841400008460056' },
      message: {
        mid: 'mid-1',
        attachments: [{ type: 'audio', payload: { url: 'https://cdn-ig.example/voice.m4a' } }],
      },
    }],
  }],
});

const TRANSCRIPT = 'Oi, sou a Maria, moro em Maringá e quero um sofá de três lugares';
const MARIA_REPLY = 'Que bom, Maria! Conte-me, por favor: é um projeto novo ou a troca de uma peça?';

// ---------------------------------------------------------------------------
// Unidades: flags, decisão áudio×texto e guarda de vocabulário
// ---------------------------------------------------------------------------
test('flags: sem chave de provedor, nada liga — nem em teste', () => {
  assert.equal(bridgeAudio.audioInActive({}, true), false);
  assert.equal(bridgeAudio.audioInActive({ BRIDGE_AUDIO_IN: 'true' }, true), false);
  assert.equal(bridgeAudio.audioInActive({ BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'k' }, true), true);
  assert.equal(bridgeAudio.audioInActive({ BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'k' }, false), false);
  assert.equal(bridgeAudio.audioInActive({ BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'k', BRIDGE_AUDIO_IN_LIVE: 'true' }, false), true);
  assert.equal(bridgeAudio.audioInActive({ BRIDGE_AUDIO_IN: 'true', ELEVENLABS_API_KEY: 'k' }, true), true);
  assert.equal(bridgeAudio.sttProvider({ BRIDGE_AUDIO_STT_PROVIDER: 'elevenlabs', OPENAI_API_KEY: 'k' }), null);
  assert.equal(bridgeAudio.audioOutActive({ BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'k' }, true), false);
  assert.equal(bridgeAudio.audioOutActive({ BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v' }, true), true);
  assert.equal(bridgeAudio.audioOutActive({ BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v' }, false), false);
});

test('decisão áudio×texto: link nunca sai em áudio', () => {
  assert.equal(bridgeAudio.decideAudioReply({ text: 'Olá! Tudo bem?', clientPrefersAudio: true }), true);
  assert.equal(bridgeAudio.decideAudioReply({ text: 'Veja: https://lojacasabonitamoveis.com.br/tour-loja', clientPrefersAudio: true }), false);
  assert.equal(bridgeAudio.decideAudioReply({ text: 'Olá! Tudo bem?', clientPrefersAudio: false }), false);
  assert.equal(bridgeAudio.decideAudioReply({ text: '   ', clientPrefersAudio: true }), false);
  assert.equal(bridgeAudio.replyHasLink('acesse www.exemplo.com'), true);
  assert.equal(bridgeAudio.replyHasLink('sem link nenhum'), false);
});

test('vocabulário elegante: ofensores objetivos disparam, formas corretas não', () => {
  assert.equal(bridge.formalViolation('Me conta o que você procura'), 'vocab_pronome_inicio');
  assert.equal(bridge.formalViolation('Perfeito! Me manda a foto, por favor?'), 'vocab_pronome_inicio');
  assert.equal(bridge.formalViolation('E pra quando você precisa da peça?'), 'vocab_pra');
  assert.equal(bridge.formalViolation('A gente continua daqui'), 'vocab_a_gente');
  assert.equal(bridge.formalViolation('Isso tá ótimo'), 'vocab_ta');
  assert.equal(bridge.formalViolation('Conte-me, por favor: o que você procura para a sua casa?'), null);
  assert.equal(bridge.formalViolation('Ele está ótimo, e o prazo segue como combinamos'), null);
  assert.equal(bridge.formalViolation('Nós continuamos daqui. Envie-me a foto, por favor'), null);
  assert.equal(bridge.formalViolation('Você prefere um estilo mais clássico?'), null);
  assert.equal(bridge.fixFormal('Vou te passar pra consultora'), 'Vou te passar para consultora');
  assert.equal(bridge.fixFormal('Isso tá ótimo'), 'Isso está ótimo');
  assert.equal(bridge.fixFormal('Levo pro salão e pras visitas'), 'Levo para o salão e para as visitas');
});

// ---------------------------------------------------------------------------
// processEvent: guarda formal regenera; fixFormal é a última rede
// ---------------------------------------------------------------------------
test('guarda formal: reply coloquial regenera com o lembrete e a elegante sai', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async (body, n) => (n === 1
      ? { text: replyJson('Me conta o que você procura pra sua casa') }
      : { text: replyJson('Conte-me, por favor: o que você procura para a sua casa?') }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ text: 'Oi, boa tarde' }));
    assert.equal(r.reply, 'Conte-me, por favor: o que você procura para a sua casa?');
    assert.equal(anthropicCalls.length, 2);
    assert.ok(JSON.stringify(anthropicCalls[1].system).includes('vocabulário coloquial')
      || JSON.stringify(anthropicCalls[1]).includes('LEMBRETE DO SISTEMA'));
  } finally { restore(); }
});

test('guarda formal: ofensor mecânico persistente é corrigido pelo fixFormal', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson('Vou te passar pra consultora agora mesmo.') }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ text: 'Oi' }));
    assert.equal(r.reply, 'Vou te passar para consultora agora mesmo.');
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// processEvent: decisão reply_audio
// ---------------------------------------------------------------------------
test('processEvent: turno de áudio transcrito marca prefers_audio e libera reply_audio', async () => {
  const db = createFakeDb();
  const { anthropicCalls, restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ has_audio: true, audio_transcribed: true, text: TRANSCRIPT }));
    assert.equal(r.reply_audio, true);
    assert.equal(r.reply, MARIA_REPLY);
    const userMsg = db.tables.crm_bridge_messages.find(m => m.role === 'user');
    assert.equal(userMsg.text, '[áudio do cliente] ' + TRANSCRIPT);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.prefers_audio, true);
    assert.equal(conv.collected.city, 'Maringá');
    assert.ok(JSON.stringify(anthropicCalls[0]).includes('audio_transcrito=sim'));
  } finally { restore(); }
});

test('processEvent: ESPELHO ESTRITO — áudio→escrita→áudio→escrita na mesma conversa', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    // Turno 1: áudio → reply_audio true, marca true.
    let r = await bridge.processEvent(CFG, waEvent({ has_audio: true, audio_transcribed: true, text: TRANSCRIPT }));
    assert.equal(r.reply_audio, true);
    assert.equal(db.tables.crm_bridge_conversations[0].collected.prefers_audio, true);
    // Turno 2: escrita → o espelho vira na hora: reply_audio false, marca false.
    r = await bridge.processEvent(CFG, waEvent({ text: 'Prefiro um sofá de canto, por favor' }));
    assert.equal(r.reply_audio, false);
    assert.equal(db.tables.crm_bridge_conversations[0].collected.prefers_audio, false);
    // Turno 3: áudio de novo → volta a áudio.
    r = await bridge.processEvent(CFG, waEvent({ has_audio: true, audio_transcribed: true, text: TRANSCRIPT }));
    assert.equal(r.reply_audio, true);
    assert.equal(db.tables.crm_bridge_conversations[0].collected.prefers_audio, true);
    // Turno 4: escrita de novo → volta a escrita (a marca nunca gruda).
    r = await bridge.processEvent(CFG, waEvent({ text: 'Obrigada pelas informações' }));
    assert.equal(r.reply_audio, false);
    assert.equal(db.tables.crm_bridge_conversations[0].collected.prefers_audio, false);
  } finally { restore(); }
});

test('processEvent: turno de texto comum nunca libera reply_audio', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ text: TRANSCRIPT }));
    assert.equal(r.reply_audio, false);
  } finally { restore(); }
});

test('processEvent: turno do tour (bloco com link) sai em texto mesmo com áudio', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson('Será um prazer recebê-la por aqui!') }),
  });
  try {
    const r = await bridge.processEvent(CFG,
      waEvent({ has_audio: true, audio_transcribed: true, text: 'Quero conhecer a loja de vocês' }),
      { now: new Date('2026-12-23T15:00:00-03:00') });
    assert.ok(r.reply.includes(bridge.TOUR_URL));
    assert.equal(r.reply_audio, false);
  } finally { restore(); }
});

test('processEvent: turno do consentimento (bloco do sistema) sai em texto mesmo com áudio', async () => {
  const db = createFakeDb();
  db.tables.crm_bridge_conversations.push({
    id: 'conv-consent', channel: 'whatsapp', channel_account_id: '962779933595006',
    external_contact_id: '5544999990000', external_conversation_id: '5544999990000',
    collected: { name: 'Maria', city: 'Maringá', product_interest: 'sofá', media_received: true },
    status: 'collecting', lead_id: null, is_test: true,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  const { restore } = installFetch({
    db,
    anthropic: async () => ({ text: replyJson('Perfeito, Maria! Vou passar o seu atendimento para a consultora agora.') }),
  });
  try {
    const r = await bridge.processEvent(CFG, waEvent({ has_audio: true, audio_transcribed: true, text: 'Perfeito!' }));
    assert.equal(r.ready, true);
    assert.ok(r.reply.includes('posso te mandar por aqui'));
    assert.equal(r.reply_audio, false);
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// WhatsApp (adaptador): Parte 1 — transcrição alimentando a coleta
// ---------------------------------------------------------------------------
test('WhatsApp: áudio transcrito alimenta a coleta e a resposta sai em texto (Parte 2 desligada)', async () => {
  const db = createFakeDb();
  const { calls, anthropicCalls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), waEnv({
      BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'test-openai-key',
    }));
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'stt').length, 1);
    const userMsg = db.tables.crm_bridge_messages.find(m => m.role === 'user');
    assert.equal(userMsg.text, '[áudio do cliente] ' + TRANSCRIPT);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.city, 'Maringá');
    assert.equal(conv.collected.product_interest, 'sofá');
    assert.equal(conv.collected.prefers_audio, true);
    assert.ok(JSON.stringify(anthropicCalls[0]).includes('audio_transcrito=sim'));
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'text');
    assert.equal(sends[0].payload.text.body, MARIA_REPLY);
  } finally { restore(); }
});

test('WhatsApp: transcrição vazia cai no comportamento atual (marcador + pedir por escrito)', async () => {
  const db = createFakeDb();
  const { calls, anthropicCalls, restore } = installFetch({
    db,
    sttText: '   ',
    anthropic: async () => ({ text: replyJson('Por aqui eu não consigo ouvir áudios 🙈 Você pode me escrever o que ia falar, por favor?') }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), waEnv({
      BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'test-openai-key',
    }));
    assert.equal(code, 'replied');
    const userMsg = db.tables.crm_bridge_messages.find(m => m.role === 'user');
    assert.equal(userMsg.text, '[áudio do cliente]');
    assert.ok(JSON.stringify(anthropicCalls[0]).includes('audio_transcrito=nao'));
    const conv = db.tables.crm_bridge_conversations[0];
    // Espelho estrito (24/12/2026): o turno FOI de áudio, então a marca
    // reflete o canal do turno mesmo sem transcrição — antes do espelho
    // estrito, a marca só nascia com a transcrição e aqui era undefined.
    assert.equal(conv.collected.prefers_audio, true);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'text');
  } finally { restore(); }
});

test('WhatsApp: com a flag desligada, nenhuma chamada de transcrição acontece', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson('Por aqui eu não consigo ouvir áudios 🙈 Você pode me escrever o que ia falar, por favor?') }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), waEnv({
      OPENAI_API_KEY: 'test-openai-key',
    }));
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'stt').length, 0);
    assert.equal(calls.filter(c => c.kind === 'wa_media_meta').length, 0);
    const userMsg = db.tables.crm_bridge_messages.find(m => m.role === 'user');
    assert.equal(userMsg.text, '[áudio do cliente]');
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// WhatsApp (adaptador): Parte 2 — nota de voz, fallback e fila
// ---------------------------------------------------------------------------
const audioOutEnv = (over = {}) => waEnv({
  BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'test-openai-key',
  BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'test-eleven-key',
  BRIDGE_AUDIO_TTS_VOICE_ID: 'voice-teste',
  ...over,
});

test('WhatsApp: resposta sai como NOTA DE VOZ (upload + audio voice=true), sem texto', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), audioOutEnv());
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'tts').length, 1);
    assert.equal(calls.filter(c => c.kind === 'wa_upload').length, 1);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'audio');
    assert.deepEqual(sends[0].payload.audio, { id: 'uploaded-1', voice: true });
  } finally { restore(); }
});

test('WhatsApp: falha na síntese de voz cai para o texto, sem perder a resposta', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    ttsFail: true,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), audioOutEnv());
    assert.equal(code, 'replied');
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'text');
    assert.equal(sends[0].payload.text.body, MARIA_REPLY);
  } finally { restore(); }
});

test('WhatsApp: reply enfileirada carrega send_as_audio e o despachante entrega a voz', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const env = audioOutEnv({ BRIDGE_REPLY_DELAY_MS: '60000' });
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhook(), env);
    assert.equal(code, 'queued');
    const row = db.tables.crm_bridge_pending_sends[0];
    assert.equal(row.send_as_audio, true);
    assert.equal(row.text, MARIA_REPLY);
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
    assert.equal(db.tables.crm_bridge_pending_sends[0].status, 'sent');
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// Instagram (adaptador): transcrição, WhatsApp falado e áudio no Direct
// ---------------------------------------------------------------------------
const IG_TRANSCRIPT = 'Oi, sou a Maria, moro em Umuarama e quero um sofá. Meu whats é 44 99977-6655';
const IG_REPLY = 'Obrigado, Maria! Envie-me uma foto do ambiente, por favor: com ela, a consultora já indica a peça certa para o seu espaço.';

test('Direct: áudio transcrito alimenta a coleta e ancora o WhatsApp falado', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: IG_TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(IG_REPLY, { name: 'Maria', city: 'Umuarama', product_interest: 'sofá' }) }),
  });
  try {
    const code = await igBridge.maybeInstagramBridgeReply(igAudioWebhook(), igEnv({
      BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'test-openai-key',
    }));
    assert.equal(code, 'replied');
    const userMsg = db.tables.crm_bridge_messages.find(m => m.role === 'user');
    assert.equal(userMsg.text, '[áudio do cliente] ' + IG_TRANSCRIPT);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.collected.phone, '5544999776655');
    assert.equal(conv.collected.prefers_audio, true);
    const sends = calls.filter(c => c.kind === 'ig_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.message.text, IG_REPLY);
  } finally { restore(); }
});

test('Direct: resposta sai como ÁUDIO (Attachment Upload + attachment_id), sem texto', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: IG_TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(IG_REPLY, { name: 'Maria', city: 'Umuarama', product_interest: 'sofá' }) }),
  });
  try {
    const code = await igBridge.maybeInstagramBridgeReply(igAudioWebhook(), igEnv({
      BRIDGE_AUDIO_IN: 'true', OPENAI_API_KEY: 'test-openai-key',
      BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'test-eleven-key',
      BRIDGE_AUDIO_TTS_VOICE_ID: 'voice-teste',
    }));
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'ig_upload').length, 1);
    const sends = calls.filter(c => c.kind === 'ig_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.message.attachment.type, 'audio');
    assert.equal(sends[0].payload.message.attachment.payload.attachment_id, 'att-1');
    assert.equal(sends[0].payload.message.text, undefined);
  } finally { restore(); }
});

test('Direct: sendInstagramAudio devolve false quando o upload falha (fallback é texto)', async () => {
  const db = createFakeDb();
  const { restore } = installFetch({ db, igUploadFail: true, anthropic: async () => ({ text: '{}' }) });
  try {
    const ok = await igBridge.sendInstagramAudio(igEnv({
      ELEVENLABS_API_KEY: 'test-eleven-key', BRIDGE_AUDIO_TTS_VOICE_ID: 'voice-teste',
    }), '17841400008460056', '9988776655', 'Olá, tudo bem?');
    assert.equal(ok, false);
  } finally { restore(); }
});

// ---------------------------------------------------------------------------
// WhatsApp (adaptador): portão do áudio de saída em PRODUÇÃO (26/12/2026)
// ---------------------------------------------------------------------------
// Diagnóstico que motivou o conserto: com BRIDGE_WHATSAPP_CLOUD_LIVE=true,
// TODA conversa entra is_test=false — o portão audioOutActive(env, is_test)
// nunca abria para o teste do Bruno (nem com BRIDGE_AUDIO_OUT=true) e a
// única alternativa seria BRIDGE_AUDIO_OUT_LIVE=true, que abriria a voz
// para todos os clientes (proibido). O conserto: os números de
// BRIDGE_WHATSAPP_CLOUD_TEST_PHONES contam como "teste" SOMENTE para o
// portão do áudio de saída; a semântica de is_test da coleta/ingestão
// (a conversa continua nascendo is_test=false em LIVE) NÃO muda.
const waAudioWebhookFrom = phone => ({
  object: 'whatsapp_business_account',
  entry: [{
    changes: [{
      field: 'messages',
      value: {
        metadata: { phone_number_id: '962779933595006' },
        contacts: [{ wa_id: phone, profile: { name: 'Maria Teste' } }],
        messages: [{
          from: phone, id: 'wamid.1', type: 'audio',
          audio: { id: 'media-1', mime_type: 'audio/ogg; codecs=opus' },
        }],
      },
    }],
  }],
});

// Envs idênticas às de produção na ativação do teste: LIVE ligado,
// transcrição LIVE ligada, áudio de saída ligado SEM o LIVE dele.
const liveAudioEnv = (over = {}) => waEnv({
  BRIDGE_WHATSAPP_CLOUD_LIVE: 'true',
  BRIDGE_AUDIO_IN: 'true', BRIDGE_AUDIO_IN_LIVE: 'true',
  OPENAI_API_KEY: 'test-openai-key',
  BRIDGE_AUDIO_OUT: 'true', ELEVENLABS_API_KEY: 'test-eleven-key',
  BRIDGE_AUDIO_TTS_VOICE_ID: 'voice-teste',
  ...over,
});

test('LIVE + número de teste: portão do áudio ABRE — resposta sai como nota de voz', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhookFrom('5544999990000'), liveAudioEnv());
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'tts').length, 1);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'audio');
    assert.deepEqual(sends[0].payload.audio, { id: 'uploaded-1', voice: true });
    // Coleta/ingestão inalteradas: em LIVE a conversa continua nascendo
    // is_test=false — o "teste" valeu SÓ para o portão do áudio de saída.
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.is_test, false);
    assert.equal(conv.collected.city, 'Maringá');
    assert.equal(conv.collected.product_interest, 'sofá');
    assert.equal(conv.collected.prefers_audio, true);
  } finally { restore(); }
});

test('LIVE + cliente real (fora da lista de teste): portão FECHADO — resposta sai em texto, sem TTS', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhookFrom('5544988776655'), liveAudioEnv());
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'tts').length, 0);
    assert.equal(calls.filter(c => c.kind === 'wa_upload').length, 0);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'text');
    assert.equal(sends[0].payload.text.body, MARIA_REPLY);
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.is_test, false);
    assert.equal(conv.collected.city, 'Maringá');
  } finally { restore(); }
});

test('LIVE + número de teste SEM BRIDGE_AUDIO_OUT: portão segue fechado — a flag continua mandando', async () => {
  const db = createFakeDb();
  const { calls, restore } = installFetch({
    db,
    sttText: TRANSCRIPT,
    anthropic: async () => ({ text: replyJson(MARIA_REPLY, { name: 'Maria', city: 'Maringá', product_interest: 'sofá' }) }),
  });
  try {
    const env = liveAudioEnv();
    delete env.BRIDGE_AUDIO_OUT;
    const code = await waCloud.maybeWhatsAppCloudReply(waAudioWebhookFrom('5544999990000'), env);
    assert.equal(code, 'replied');
    assert.equal(calls.filter(c => c.kind === 'tts').length, 0);
    const sends = calls.filter(c => c.kind === 'wa_send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].payload.type, 'text');
  } finally { restore(); }
});
