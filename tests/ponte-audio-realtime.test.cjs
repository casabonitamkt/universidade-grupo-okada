'use strict';
// Resposta em áudio — caminho 2 (OpenAI Realtime), espelho do seletor
// de provedor, teto diário da etapa piloto e verificação de fidelidade
// (construção de 24/12/2026, proposta-audio-saida-ponte.md).
//
// Tudo simulado: WebSocket falso (nenhuma conexão real), codificador
// injetado (nenhum ffmpeg real), transcrição de volta com mock. NENHUMA
// chamada à API real da OpenAI.
const test = require('node:test');
const assert = require('node:assert/strict');

const bridgeAudio = require('../lib/bridge-audio.cjs');
const fidelity = require('../lib/bridge-audio-fidelity.cjs');

// ---------------------------------------------------------------------------
// WebSocket falso da Realtime API
// ---------------------------------------------------------------------------
// behavior: 'ok' | 'error' | 'empty' | 'failed-status' | 'silent' | 'close-early'
class FakeWs {
  static behavior = 'ok';
  static instances = [];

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
      queueMicrotask(() => {
        const b = FakeWs.behavior;
        if (b === 'silent') return;
        if (b === 'error') { this.emitMessage({ type: 'error', error: { code: 'fake_error' } }); return; }
        if (b === 'close-early') { this.emit('close', {}); return; }
        if (b === 'failed-status') {
          this.emitMessage({ type: 'response.done', response: { status: 'failed' } });
          return;
        }
        if (b === 'ok') {
          // PCM falso: dois deltas base64 ('ABCD' + 'EF').
          this.emitMessage({ type: 'response.output_audio.delta', delta: Buffer.from('ABCD').toString('base64') });
          this.emitMessage({ type: 'response.output_audio.delta', delta: Buffer.from('EF').toString('base64') });
          this.emitMessage({ type: 'response.output_audio_transcript.done', transcript: 'texto falado fake' });
        }
        // 'empty': response.done completed sem nenhum delta de áudio.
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

const realtimeEnv = (over = {}) => ({ OPENAI_API_KEY: 'test-openai-key', ...over });
const noFetch = async () => { throw new Error('fetch nao deveria ser chamado'); };

// ---------------------------------------------------------------------------
// Seletor de provedor de TTS (espelho do seletor do STT)
// ---------------------------------------------------------------------------
test('seletor TTS: forçado, ordem padrão e desencontro de chave', () => {
  assert.equal(bridgeAudio.ttsProvider({ BRIDGE_AUDIO_TTS_PROVIDER: 'openai-realtime', OPENAI_API_KEY: 'k' }), 'openai-realtime');
  assert.equal(bridgeAudio.ttsProvider({ BRIDGE_AUDIO_TTS_PROVIDER: 'openai-realtime', ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v' }), null);
  assert.equal(bridgeAudio.ttsProvider({ BRIDGE_AUDIO_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v' }), 'elevenlabs');
  assert.equal(bridgeAudio.ttsProvider({ BRIDGE_AUDIO_TTS_PROVIDER: 'elevenlabs', OPENAI_API_KEY: 'k' }), null);
  assert.equal(bridgeAudio.ttsProvider({ BRIDGE_AUDIO_TTS_PROVIDER: 'desconhecido', OPENAI_API_KEY: 'k' }), null);
  // Sem forçar: ElevenLabs configurada vence (comportamento original);
  // só a chave da OpenAI → Realtime; nada → null.
  assert.equal(bridgeAudio.ttsProvider({ ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v', OPENAI_API_KEY: 'k' }), 'elevenlabs');
  assert.equal(bridgeAudio.ttsProvider({ OPENAI_API_KEY: 'k' }), 'openai-realtime');
  assert.equal(bridgeAudio.ttsProvider({}), null);
  assert.equal(bridgeAudio.ttsConfigured({ OPENAI_API_KEY: 'k' }), true);
  // audioOutActive passa a aceitar o caminho Realtime (flag + chave).
  assert.equal(bridgeAudio.audioOutActive({ BRIDGE_AUDIO_OUT: 'true', OPENAI_API_KEY: 'k' }, true), true);
  assert.equal(bridgeAudio.audioOutActive({ BRIDGE_AUDIO_OUT: 'true', OPENAI_API_KEY: 'k' }, false), false);
  assert.equal(bridgeAudio.audioOutActive({ OPENAI_API_KEY: 'k' }, true), false);
});

// ---------------------------------------------------------------------------
// Síntese Realtime: fluxo feliz
// ---------------------------------------------------------------------------
test('realtime: sessão completa devolve o PCM concatenado e a transcrição falada', async () => {
  FakeWs.behavior = 'ok';
  FakeWs.instances = [];
  const out = await bridgeAudio.synthesizeOpenAIRealtime(realtimeEnv(), 'Boa tarde!', { wsImpl: FakeWs });
  assert.ok(out);
  assert.equal(out.pcm.toString(), 'ABCDEF');
  assert.equal(out.transcript, 'texto falado fake');
  const ws = FakeWs.instances[0];
  assert.ok(ws.url.startsWith('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini'));
  assert.equal(ws.protocols[0], 'realtime');
  const update = ws.sent.find(m => m.type === 'session.update');
  assert.equal(update.session.audio.output.voice, 'coral'); // default aprovado pelo Bruno (26/12/2026)
  assert.deepEqual(update.session.audio.output.format, { type: 'audio/pcm', rate: 24000 });
  const create = ws.sent.find(m => m.type === 'response.create');
  assert.deepEqual(create.response.input, []);
  assert.ok(create.response.instructions.includes('Boa tarde!'));
});

test('realtime: voz e modelo configuráveis por env', async () => {
  FakeWs.behavior = 'ok';
  FakeWs.instances = [];
  const env = realtimeEnv({ BRIDGE_AUDIO_TTS_REALTIME_VOICE: 'shimmer', BRIDGE_AUDIO_TTS_REALTIME_MODEL: 'modelo-x' });
  await bridgeAudio.synthesizeOpenAIRealtime(env, 'Olá!', { wsImpl: FakeWs });
  const ws = FakeWs.instances[0];
  assert.ok(ws.url.includes('model=modelo-x'));
  assert.equal(ws.sent.find(m => m.type === 'session.update').session.audio.output.voice, 'shimmer');
});

test('synthesizeSpeech (realtime): PCM é codificado no formato do canal', async () => {
  FakeWs.behavior = 'ok';
  bridgeAudio.resetAudioOutStats();
  const opus = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(opus.mimeType, 'audio/ogg');
  assert.equal(opus.buffer.toString(), 'ENC:ABCDEF');
  const mp3 = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'mp3', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(mp3.mimeType, 'audio/mpeg');
  const report = bridgeAudio.audioOutDailyReport(realtimeEnv());
  assert.equal(report.synthesized, 2);
  assert.equal(report.synthesis_failed, 0);
});

// ---------------------------------------------------------------------------
// Fallback forçado: cada modo de falha vira null (→ texto), sem travar
// ---------------------------------------------------------------------------
test('fallback: evento error da Realtime → null', async () => {
  FakeWs.behavior = 'error';
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(out, null);
});

test('fallback: timeout da sessão → null', async () => {
  FakeWs.behavior = 'silent';
  const env = realtimeEnv({ BRIDGE_AUDIO_TTS_TIMEOUT_MS: '60' });
  const started = Date.now();
  const out = await bridgeAudio.synthesizeSpeech(env, 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(out, null);
  assert.ok(Date.now() - started < 5000, 'timeout não pode travar a fila');
});

test('fallback: response.done sem nenhum áudio (vazio) → null', async () => {
  FakeWs.behavior = 'empty';
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(out, null);
});

test('fallback: response.done com status failed → null', async () => {
  FakeWs.behavior = 'failed-status';
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(out, null);
});

test('fallback: conexão fecha antes da resposta → null', async () => {
  FakeWs.behavior = 'close-early';
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs, encodeImpl: encodeOk });
  assert.equal(out, null);
});

test('fallback: erro de conexão (construtor do WebSocket lança) → null', async () => {
  class BrokenWs { constructor() { throw new Error('connect_failed'); } }
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, { wsImpl: BrokenWs, encodeImpl: encodeOk });
  assert.equal(out, null);
});

test('fallback: sem codificador funcional (ffmpeg inexistente) → null, nunca WAV disfarçado', async () => {
  FakeWs.behavior = 'ok';
  const env = realtimeEnv({ BRIDGE_AUDIO_FFMPEG_PATH: '/nonexistent/ffmpeg-ponte-teste' });
  const out = await bridgeAudio.synthesizeSpeech(env, 'Boa tarde!', 'opus', noFetch, { wsImpl: FakeWs });
  assert.equal(out, null);
});

test('fallback: codificador que lança → null', async () => {
  FakeWs.behavior = 'ok';
  const out = await bridgeAudio.synthesizeSpeech(realtimeEnv(), 'Boa tarde!', 'opus', noFetch, {
    wsImpl: FakeWs,
    encodeImpl: async () => { throw new Error('encoder_down'); },
  });
  assert.equal(out, null);
});

// ---------------------------------------------------------------------------
// PCM → WAV (insumo da verificação de fidelidade)
// ---------------------------------------------------------------------------
test('pcmToWavBuffer: cabeçalho RIFF coerente com o PCM 24 kHz mono', () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);
  const wav = bridgeAudio.pcmToWavBuffer(pcm);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.ok(wav.subarray(44).equals(pcm));
});

// ---------------------------------------------------------------------------
// Teto diário + relatório (Etapa 2 do piloto)
// ---------------------------------------------------------------------------
const elevenFetchOk = async () => ({
  ok: true,
  status: 200,
  arrayBuffer: async () => Buffer.from([9, 9, 9]).buffer.slice(0, 3),
});

test('teto diário: ao atingir o teto, a síntese cai para texto e o relatório conta', async () => {
  bridgeAudio.resetAudioOutStats();
  const env = {
    ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v',
    BRIDGE_AUDIO_OUT_DAILY_CAP: '2',
  };
  assert.ok(await bridgeAudio.synthesizeSpeech(env, 'Um.', 'opus', elevenFetchOk));
  assert.ok(await bridgeAudio.synthesizeSpeech(env, 'Dois.', 'opus', elevenFetchOk));
  assert.equal(await bridgeAudio.synthesizeSpeech(env, 'Três.', 'opus', elevenFetchOk), null);
  const report = bridgeAudio.audioOutDailyReport(env);
  assert.equal(report.cap, 2);
  assert.equal(report.synthesized, 2);
  assert.equal(report.capped, 1);
});

test('teto diário: sem a env (ou 0), não há teto', async () => {
  bridgeAudio.resetAudioOutStats();
  const env = { ELEVENLABS_API_KEY: 'k', BRIDGE_AUDIO_TTS_VOICE_ID: 'v' };
  for (let i = 0; i < 4; i += 1) {
    assert.ok(await bridgeAudio.synthesizeSpeech(env, 'Texto ' + i, 'opus', elevenFetchOk));
  }
  const report = bridgeAudio.audioOutDailyReport({ ...env, BRIDGE_AUDIO_OUT_DAILY_CAP: '0' });
  assert.equal(report.cap, 0);
  assert.equal(report.synthesized, 4);
  assert.equal(report.capped, 0);
});

test('relatório diário: envios e falhas de envio são contados à parte da síntese', () => {
  bridgeAudio.resetAudioOutStats();
  bridgeAudio.noteAudioOutSend(true);
  bridgeAudio.noteAudioOutSend(true);
  bridgeAudio.noteAudioOutSend(false);
  const report = bridgeAudio.audioOutDailyReport({});
  assert.equal(report.sent, 2);
  assert.equal(report.send_failed, 1);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(report.date));
});

// ---------------------------------------------------------------------------
// Verificação de fidelidade (critério: WER ≤ 0,05 após normalização)
// ---------------------------------------------------------------------------
test('fidelidade: normalização ignora caixa, pontuação e acento', () => {
  assert.equal(fidelity.normalizeForFidelity('Boa tarde! Conte-me, por favor: a senhora procura uma peça?'),
    'boa tarde conte me por favor a senhora procura uma peca');
  assert.deepEqual(
    fidelity.compareFidelity(
      'Boa tarde! Obrigada pelo contato. Conte-me, por favor: a senhora procura uma peça para qual ambiente da casa?',
      'boa tarde obrigada pelo contato conte me por favor a senhora procura uma peca para qual ambiente da casa',
    ),
    { ok: true, wer: 0, reason: 'match' },
  );
});

test('fidelidade: WER mede a divergência em palavras', () => {
  assert.equal(fidelity.wordErrorRate('um dois tres quatro', 'um dois tres quatro'), 0);
  assert.equal(fidelity.wordErrorRate('um dois tres quatro', 'um dois tres cinco'), 0.25);
  assert.equal(fidelity.wordErrorRate('um dois tres quatro', ''), 1);
  assert.equal(fidelity.wordErrorRate('', ''), 0);
});

test('fidelidade: divergência acima do limiar reprova; transcrição ausente reprova', () => {
  const intended = 'Conte-me, por favor: a senhora procura uma peça para qual ambiente da casa?';
  const divergent = fidelity.compareFidelity(intended, 'Quero saber se voce quer comprar um sofa barato agora mesmo');
  assert.equal(divergent.ok, false);
  assert.equal(divergent.reason, 'divergent');
  assert.ok(divergent.wer > fidelity.FIDELITY_MAX_WER);
  assert.deepEqual(fidelity.compareFidelity(intended, ''), { ok: false, wer: null, reason: 'transcription_unavailable' });
  assert.deepEqual(fidelity.compareFidelity('', 'qualquer'), { ok: false, wer: null, reason: 'intended_empty' });
});

test('fidelidade: verifyAudioFidelity usa a transcrição injetada (mock, sem API real)', async () => {
  const intended = 'Boa tarde! Obrigada pelo contato. Conte-me, por favor: a senhora procura uma peça para qual ambiente da casa?';
  const okVerdict = await fidelity.verifyAudioFidelity({}, intended, Buffer.from([1, 2]), { mimeType: 'audio/ogg' },
    async () => 'Boa tarde, obrigada pelo contato. Conte-me por favor, a senhora procura uma peça para qual ambiente da casa?');
  assert.equal(okVerdict.ok, true);
  assert.equal(okVerdict.wer, 0);
  const failVerdict = await fidelity.verifyAudioFidelity({}, intended, Buffer.from([1, 2]), { mimeType: 'audio/ogg' },
    async () => null);
  assert.equal(failVerdict.ok, false);
  assert.equal(failVerdict.reason, 'transcription_unavailable');
  const divergentVerdict = await fidelity.verifyAudioFidelity({}, intended, Buffer.from([1, 2]), { mimeType: 'audio/ogg' },
    async () => 'O cliente quer desconto e prazo para amanha sem falta');
  assert.equal(divergentVerdict.ok, false);
  assert.equal(divergentVerdict.reason, 'divergent');
});
