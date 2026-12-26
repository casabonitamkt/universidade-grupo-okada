'use strict';
// Áudio bidirecional da ponte (aprovado pelo Bruno, 23/12/2026):
//
// PARTE 1 — ENTENDER O ÁUDIO DO CLIENTE (transcrição): o adaptador baixa
// a mídia de voz (WhatsApp Cloud ou Direct) e transcreve (STT pt-BR); a
// transcrição entra na conversa como a mensagem do cliente, com o turno
// marcado no histórico ("[áudio do cliente] <transcrição>"). Fallback:
// transcrição vazia/falhou → o evento segue SEM texto, exatamente como
// hoje (marcador de áudio + regra 11 pedindo a mensagem por escrito).
//
// PARTE 2 — RESPONDER EM ÁUDIO (nota de voz): quando o cliente conversa
// por áudio (collected.prefers_audio, marcado pelo sistema a partir de
// uma transcrição bem-sucedida), a reply sai como NOTA DE VOZ — nunca
// quando a reply tem link/URL nem quando um bloco do sistema foi anexado
// (tour/consentimento) ou a reply foi substituída por um fechamento
// determinístico: nesses turnos, texto (decisão em muse-bridge.cjs).
//
// FLAGS (default DESLIGADAS — sem a env, comportamento idêntico ao atual):
// - BRIDGE_AUDIO_IN=true: liga a transcrição para conversas de TESTE;
//   BRIDGE_AUDIO_IN_LIVE=true (junto) libera para clientes reais.
// - BRIDGE_AUDIO_OUT=true: idem para a resposta em áudio;
//   BRIDGE_AUDIO_OUT_LIVE=true libera para clientes reais.
// - Sem chave de provedor configurada, NADA liga (nem em teste): a flag
//   sozinha não muda comportamento nenhum.
//
// PROVEDORES (a stack NÃO tinha nenhum provedor de fala — verificado em
// 23/12/2026 nas envs de produção da Vercel e no repo):
// - STT: OpenAI (OPENAI_API_KEY — whisper/gpt-4o transcribe) OU
//   ElevenLabs Scribe (ELEVENLABS_API_KEY). BRIDGE_AUDIO_STT_PROVIDER
//   força a escolha ('openai'|'elevenlabs'); sem a env, vale a primeira
//   chave presente, nesta ordem.
// - TTS: seletor BRIDGE_AUDIO_TTS_PROVIDER ('openai-realtime' |
//   'elevenlabs'), espelhando o seletor do STT. Sem a env, vale o
//   primeiro provedor configurado, nesta ordem: ElevenLabs (caminho
//   original), depois OpenAI Realtime.
//   - ElevenLabs: ELEVENLABS_API_KEY + BRIDGE_AUDIO_TTS_VOICE_ID
//     (modelo eleven_multilingual_v2), REST — devolve OGG/Opus ou MP3
//     prontos, nos formatos que o envio já consome.
//   - OpenAI Realtime (caminho 2 da proposta aprovada em 24/12/2026):
//     os modelos REST de TTS da OpenAI (tts-1, tts-1-hd,
//     gpt-4o-mini-tts) têm shutdown em 06/01/2027; o substituto oficial
//     é o gpt-realtime-2.1-mini via WebSocket (wss://api.openai.com/v1/
//     realtime). FORMATO REAL da Realtime API (documentação oficial,
//     conferido em 24/12/2026): a saída é PCM16 mono 24 kHz (audio/pcm)
//     ou G.711 — NÃO existe OGG/Opus nem MP3 na Realtime. Por isso a
//     síntese Realtime devolve PCM e uma etapa de CODIFICAÇÃO converte
//     para o formato que o envio espera (OGG/Opus no WhatsApp, MP3 no
//     Direct), via ffmpeg (env BRIDGE_AUDIO_FFMPEG_PATH ou 'ffmpeg' no
//     PATH). Sem codificador disponível, a síntese devolve null e a
//     resposta sai em TEXTO (fallback) — nunca sobe PCM/WAV fingindo
//     ser nota de voz. ATENÇÃO: a fala do modelo Realtime é generativa
//     e pode divergir do texto pedido; a verificação de fidelidade
//     (lib/bridge-audio-fidelity.cjs) existe para medir isso no teste.
//   A "Voz G" escolhida pelo Bruno (avocado_v2:vdc_11859_pt_br) é do
//   catálogo INTERNO da ferramenta de voz da Muse (agente), que as
//   funções da Vercel NÃO alcançam — não existe endpoint/chave dela na
//   stack da ponte.
//
// ETAPA PILOTO (Etapa 2 da proposta): BRIDGE_AUDIO_OUT_DAILY_CAP (nº
// máximo de áudios sintetizados por dia; ausente/0 = sem teto) e o
// relatório diário de áudios (sintetizados × falhados × enviados ×
// falhas de envio × barrados pelo teto) vivem neste módulo:
// contadores em memória por dia civil de America/Sao_Paulo + a linha
// estruturada 'bridge_audio_out_daily' que o despachante emite no log
// (a infraestrutura de relatório existente é log + tabelas da ponte;
// nenhuma tabela nova foi criada — os envios enfileirados já ficam
// registrados em crm_bridge_pending_sends com send_as_audio/status).
//
// AJUSTES PÓS-TESTE AO VIVO (26/12/2026, com o Bruno ouvindo):
// - Datas e percentuais vão para a síntese POR EXTENSO
//   (lib/bridge-tts-normalize.cjs): "04/01" falado virou "dia 411" e
//   "04 a 31/01/2027" virou ruído de dígitos no teste. Só a fala muda;
//   a mensagem escrita é sempre o texto original.
// - Porta do nome: quando a reply contém o nome do cliente
//   (options.expectedName), a transcrição de conferência da sessão
//   precisa conter o nome exato — no teste, "Bruno" saiu "Brune".
//   Divergiu: uma nova tentativa; persistiu: texto (fail-closed).
//
// AJUSTE 2 PÓS-TESTE AO VIVO (26/12/2026, segundo teste com o Bruno):
// - Ritmo: a fala saiu "muito acelerada" para o padrão da loja. A API
//   Realtime NÃO tem parâmetro de velocidade (o session.update só
//   aceita voz, formato e instructions — não há campo de rate/speed),
//   então o ritmo é controlado PELAS INSTRUCTIONS: a constante de
//   leitura literal agora impõe ritmo calmo e pausado, com pausas
//   claras entre as frases, e o response.create reforça o mesmo pedido.
// - Diagnóstico do mesmo teste: o texto ESCRITO da resposta estava
//   certo ("aconchegante", provado no banco) e a síntese falou algo que
//   o Bruno ouviu como "atoxigante" — defeito de pronúncia do modelo,
//   que a conferência por WER (≤ 0,05) deixaria passar (1 palavra em
//   ~25 cabe na tolerância). O reforço da conferência com porta de
//   termos críticos entra no PR seguinte, sem atrasar este ajuste.
//
// Nenhuma função deste módulo lança exceção: falha vira null/false e o
// chamador cai para o comportamento de texto de sempre. Nenhum conteúdo
// de cliente é registrado em log.

const { spawn } = require('node:child_process');
const { normalizeTextForSpeech } = require('./bridge-tts-normalize.cjs');

const GRAPH_VERSION = 'v21.0';
const OPENAI_URL = 'https://api.openai.com/v1';
const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1';
const OPENAI_REALTIME_URL = 'wss://api.openai.com/v1/realtime';
const REALTIME_SAMPLE_RATE = 24000;

function sttProvider(env = process.env) {
  const forced = String(env.BRIDGE_AUDIO_STT_PROVIDER || '').trim().toLowerCase();
  if (forced === 'openai' && env.OPENAI_API_KEY) return 'openai';
  if (forced === 'elevenlabs' && env.ELEVENLABS_API_KEY) return 'elevenlabs';
  if (forced) return null;
  if (env.OPENAI_API_KEY) return 'openai';
  if (env.ELEVENLABS_API_KEY) return 'elevenlabs';
  return null;
}

// Provedor de TTS efetivo, espelhando sttProvider(): a env
// BRIDGE_AUDIO_TTS_PROVIDER força a escolha ('openai-realtime' |
// 'elevenlabs') e, forçada sem a chave correspondente, vale null (nada
// liga). Sem a env, vale o primeiro provedor configurado: ElevenLabs
// (comportamento original) e depois OpenAI Realtime (só a chave, que já
// existe na stack pela transcrição).
function ttsProvider(env = process.env) {
  const forced = String(env.BRIDGE_AUDIO_TTS_PROVIDER || '').trim().toLowerCase();
  if (forced === 'openai-realtime') return env.OPENAI_API_KEY ? 'openai-realtime' : null;
  if (forced === 'elevenlabs') {
    return env.ELEVENLABS_API_KEY && env.BRIDGE_AUDIO_TTS_VOICE_ID ? 'elevenlabs' : null;
  }
  if (forced) return null;
  if (env.ELEVENLABS_API_KEY && env.BRIDGE_AUDIO_TTS_VOICE_ID) return 'elevenlabs';
  if (env.OPENAI_API_KEY) return 'openai-realtime';
  return null;
}

function ttsConfigured(env = process.env) {
  return ttsProvider(env) !== null;
}

function audioInConfigured(env = process.env) {
  return sttProvider(env) !== null;
}

// Transcrição ativa para esta conversa? Exige: flag ligada + provedor
// configurado + (conversa de teste OU flag LIVE). Fora disso, o áudio do
// cliente segue o fluxo atual (marcador + pedir por escrito).
function audioInActive(env = process.env, isTest = false) {
  if (env.BRIDGE_AUDIO_IN !== 'true') return false;
  if (!audioInConfigured(env)) return false;
  return Boolean(isTest) || env.BRIDGE_AUDIO_IN_LIVE === 'true';
}

// Resposta em áudio ativa para esta conversa? Mesma disciplina da
// transcrição, com as flags próprias da Parte 2.
function audioOutActive(env = process.env, isTest = false) {
  if (env.BRIDGE_AUDIO_OUT !== 'true') return false;
  if (!ttsConfigured(env)) return false;
  return Boolean(isTest) || env.BRIDGE_AUDIO_OUT_LIVE === 'true';
}

// A reply pode sair como nota de voz? Só quando o cliente prefere áudio
// e a reply é texto puro, curto e SEM link (link não se clica em áudio).
function replyHasLink(text) {
  return typeof text === 'string' && /https?:\/\/|www\./i.test(text);
}

function decideAudioReply({ text, clientPrefersAudio } = {}) {
  if (!clientPrefersAudio) return false;
  if (typeof text !== 'string' || !text.trim()) return false;
  return !replyHasLink(text);
}

// ---------------------------------------------------------------------------
// Transcrição (STT)
// ---------------------------------------------------------------------------

function audioFilename(mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('ogg') || mime.includes('opus')) return 'audio.ogg';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'audio.mp3';
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'audio.m4a';
  if (mime.includes('wav')) return 'audio.wav';
  if (mime.includes('webm')) return 'audio.webm';
  return 'audio.ogg';
}

async function transcribeOpenAI(env, buffer, mimeType, fetchImpl) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType || 'audio/ogg' }), audioFilename(mimeType));
  form.append('model', env.BRIDGE_AUDIO_OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe');
  form.append('language', 'pt');
  form.append('response_format', 'json');
  const response = await fetchImpl(OPENAI_URL + '/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  const text = typeof data?.text === 'string' ? data.text.trim() : '';
  return text || null;
}

async function transcribeElevenLabs(env, buffer, mimeType, fetchImpl) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeType || 'audio/ogg' }), audioFilename(mimeType));
  form.append('model_id', env.BRIDGE_AUDIO_ELEVENLABS_STT_MODEL || 'scribe_v2');
  form.append('language_code', 'por');
  const response = await fetchImpl(ELEVENLABS_URL + '/speech-to-text', {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVENLABS_API_KEY },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  const text = typeof data?.text === 'string' ? data.text.trim() : '';
  return text || null;
}

// Transcreve o áudio do cliente (Buffer) para texto pt-BR. Devolve a
// transcrição (string não vazia) ou null — null cobre provedor ausente,
// erro de rede/API e transcrição vazia: o chamador usa o fallback atual.
async function transcribeAudio(env, buffer, { mimeType } = {}, fetchImpl = fetch) {
  try {
    if (!buffer || !buffer.length) return null;
    const provider = sttProvider(env);
    if (!provider) return null;
    if (provider === 'openai') return await transcribeOpenAI(env, buffer, mimeType, fetchImpl);
    return await transcribeElevenLabs(env, buffer, mimeType, fetchImpl);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Etapa piloto: teto diário + relatório diário de áudios (Etapa 2)
// ---------------------------------------------------------------------------
// Contadores em memória, por dia civil de America/Sao_Paulo (o dia da
// operação). Em serverless eles vivem por instância/processo: são a
// base do TETO (proteção de volume/custo do piloto) e do relatório que
// o despachante emite em log ('bridge_audio_out_daily'). O registro
// durável dos envios enfileirados continua sendo a própria fila
// (crm_bridge_pending_sends: send_as_audio + status + sent_at).

const audioOutStats = {
  date: null, synthesized: 0, synthesisFailed: 0, sent: 0, sendFailed: 0, capped: 0,
};

function audioOutDayKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function rollAudioOutDay(now = new Date()) {
  const day = audioOutDayKey(now);
  if (audioOutStats.date !== day) {
    audioOutStats.date = day;
    audioOutStats.synthesized = 0;
    audioOutStats.synthesisFailed = 0;
    audioOutStats.sent = 0;
    audioOutStats.sendFailed = 0;
    audioOutStats.capped = 0;
  }
  return audioOutStats;
}

// Teto diário da etapa piloto: BRIDGE_AUDIO_OUT_DAILY_CAP ausente, 0 ou
// inválida = SEM teto (Etapa 3). Vale para qualquer provedor de TTS.
function audioOutDailyCap(env = process.env) {
  const n = Number(env.BRIDGE_AUDIO_OUT_DAILY_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function audioOutDailyReport(env = process.env, now = new Date()) {
  const s = rollAudioOutDay(now);
  return {
    date: s.date,
    cap: audioOutDailyCap(env),
    synthesized: s.synthesized,
    synthesis_failed: s.synthesisFailed,
    sent: s.sent,
    send_failed: s.sendFailed,
    capped: s.capped,
  };
}

// Resultado de um ENVIO de nota de voz (sucesso/falha), chamado pelos
// adaptadores (sendCloudVoiceNote / sendInstagramAudio) — é o ponto em
// que "sintetizado" vira (ou não) "enviado".
function noteAudioOutSend(ok, now = new Date()) {
  const s = rollAudioOutDay(now);
  if (ok) s.sent += 1; else s.sendFailed += 1;
}

// Só para os testes: zera os contadores do dia corrente.
function resetAudioOutStats(now = new Date()) {
  audioOutStats.date = null;
  rollAudioOutDay(now);
}

// ---------------------------------------------------------------------------
// Síntese de voz (TTS) — Parte 2, atrás de flag e de chave aprovada
// ---------------------------------------------------------------------------

async function synthesizeElevenLabs(env, text, format, fetchImpl) {
  const outputFormat = format === 'mp3' ? 'mp3_44100_128' : 'opus_48000_64';
  const response = await fetchImpl(
    ELEVENLABS_URL + '/text-to-speech/' + encodeURIComponent(env.BRIDGE_AUDIO_TTS_VOICE_ID)
      + '?output_format=' + outputFormat,
    {
      method: 'POST',
      headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        model_id: env.BRIDGE_AUDIO_TTS_MODEL || 'eleven_multilingual_v2',
      }),
      signal: AbortSignal.timeout(30000),
    }
  );
  if (!response.ok) return null;
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) return null;
  return { buffer, mimeType: format === 'mp3' ? 'audio/mpeg' : 'audio/ogg' };
}

// ---------------------------------------------------------------------------
// Síntese OpenAI Realtime (caminho 2) — WebSocket, uma sessão por reply
// ---------------------------------------------------------------------------
// Fluxo (guia oficial de conversação Realtime + padrão de TTS dos SDKs):
// conecta em wss://api.openai.com/v1/realtime?model=<modelo>, espera
// 'session.created', manda 'session.update' (voz, formato PCM 24 kHz,
// modalidades só de áudio, instrução de leitura literal), pede a
// resposta com 'response.create' SEM contexto (input: []) e a instrução
// "diga exatamente o seguinte: <texto>", coleta os eventos
// 'response.output_audio.delta' (PCM base64) até 'response.done'.
// A transcrição que a própria API devolve do que foi falado
// ('response.output_audio_transcript.done') é capturada e devolvida
// junto — é a matéria-prima da verificação de fidelidade em teste.
// Autenticação: o WebSocket padrão (WHATWG, global no Node 24) não
// aceita header Authorization — usa-se o padrão documentado pela OpenAI
// para clientes sem header, via subprotocolos ('realtime' +
// 'openai-insecure-api-key.<chave>'), sempre sobre wss (TLS). Um
// wsImpl injetado (testes, ou um cliente com headers) recebe a mesma
// URL e os mesmos subprotocolos.
// Timeout total da sessão: BRIDGE_AUDIO_TTS_TIMEOUT_MS (default
// 20000 ms). Erro de conexão, evento 'error', resposta sem áudio ou
// timeout → null (o chamador cai para o texto, sem travar a fila).

function realtimeModel(env) {
  return env.BRIDGE_AUDIO_TTS_REALTIME_MODEL || 'gpt-realtime-2.1-mini';
}

function realtimeVoice(env) {
  return env.BRIDGE_AUDIO_TTS_REALTIME_VOICE || 'coral';
}

function realtimeTimeoutMs(env) {
  const n = Number(env.BRIDGE_AUDIO_TTS_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 20000;
}

const REALTIME_READ_EXACTLY_INSTRUCTIONS = 'Você é uma atendente brasileira de verdade, simpática e acolhedora, '
  + 'conversando com uma cliente. Leia o texto fornecido exatamente como está escrito, '
  + 'palavra por palavra, sem acrescentar, omitir, substituir ou comentar nenhuma palavra. '
  + 'Ao falar, soe como uma pessoa real conversando, mas DEVAGAR: ritmo calmo e '
  + 'pausado, de atendimento de alto padrão, sem pressa nenhuma. Articule bem cada '
  + 'palavra, faça pausas claras e naturais entre uma frase e outra e deixe cada '
  + 'frase respirar antes de começar a próxima. Mantenha a entonação variada que '
  + 'sobe e desce como numa conversa, com calor e leveza de quem atende bem. Nada '
  + 'de tom de locução, narração, propaganda ou leitura de texto: é uma conversa, '
  + 'não uma gravação de estúdio.';

function synthesizeOpenAIRealtime(env, text, options = {}) {
  const WsImpl = options.wsImpl || globalThis.WebSocket;
  if (typeof WsImpl !== 'function' || !env.OPENAI_API_KEY) return Promise.resolve(null);
  const timeoutMs = realtimeTimeoutMs(env);
  const url = OPENAI_REALTIME_URL + '?model=' + encodeURIComponent(realtimeModel(env));
  return new Promise(resolve => {
    let settled = false;
    let finished = false;
    const chunks = [];
    let spokenTranscript = null;
    let ws = null;
    const done = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* já fechado */ }
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    try {
      ws = new WsImpl(url, ['realtime', 'openai-insecure-api-key.' + env.OPENAI_API_KEY]);
    } catch {
      clearTimeout(timer);
      resolve(null);
      return;
    }
    const send = payload => {
      try { ws.send(JSON.stringify(payload)); } catch { done(null); }
    };
    ws.addEventListener('error', () => done(null));
    ws.addEventListener('close', () => { if (!finished) done(null); });
    ws.addEventListener('message', event => {
      let msg = null;
      try { msg = JSON.parse(typeof event.data === 'string' ? event.data : ''); } catch { msg = null; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'session.created') {
        send({
          type: 'session.update',
          session: {
            type: 'realtime',
            model: realtimeModel(env),
            instructions: REALTIME_READ_EXACTLY_INSTRUCTIONS,
            output_modalities: ['audio'],
            audio: {
              output: {
                voice: realtimeVoice(env),
                format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
              },
            },
          },
        });
      } else if (msg.type === 'session.updated') {
        send({
          type: 'response.create',
          response: {
            input: [],
            output_modalities: ['audio'],
            instructions: 'Diga exatamente o seguinte, palavra por palavra, falando de forma natural e humana, como numa conversa real, sem tom de locução — e com calma: devagar, pausado, com pausas naturais entre as frases:\n\n' + text,
          },
        });
      } else if (msg.type === 'response.output_audio.delta') {
        if (typeof msg.delta === 'string' && msg.delta) {
          chunks.push(Buffer.from(msg.delta, 'base64'));
        }
      } else if (msg.type === 'response.output_audio_transcript.done') {
        if (typeof msg.transcript === 'string' && msg.transcript) spokenTranscript = msg.transcript;
      } else if (msg.type === 'response.done') {
        finished = true;
        const status = msg.response?.status;
        const pcm = Buffer.concat(chunks);
        if (status === 'completed' && pcm.length) {
          done({ pcm, transcript: spokenTranscript });
        } else {
          done(null);
        }
      } else if (msg.type === 'error') {
        done(null);
      }
    });
  });
}

// PCM16 mono 24 kHz → WAV (44 bytes de cabeçalho RIFF). Usado pela
// verificação de fidelidade (a stack de transcrição aceita WAV) e como
// representação inspecionável do que a Realtime devolveu — NÃO é o
// formato de envio ao cliente.
function pcmToWavBuffer(pcm, sampleRate = REALTIME_SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Codifica o PCM da Realtime no formato que o envio espera ('opus' →
// OGG/Opus; 'mp3' → MP3), via ffmpeg. Resolução do binário:
// BRIDGE_AUDIO_FFMPEG_PATH ou o ffmpeg-static empacotado (dependência
// do projeto — é o caminho que existe na Vercel, onde não há ffmpeg no
// PATH) ou 'ffmpeg' no PATH.
// options.encodeImpl (testes/utilitários) substitui o spawn. Sem
// codificador funcional → null (fallback para texto, nunca WAV disfarçado).
function resolveFfmpegPath(env) {
  if (env.BRIDGE_AUDIO_FFMPEG_PATH) return env.BRIDGE_AUDIO_FFMPEG_PATH;
  try {
    const bundled = require('ffmpeg-static');
    if (typeof bundled === 'string' && bundled) return bundled;
  } catch { /* pacote ausente: cai para o PATH */ }
  return 'ffmpeg';
}
async function encodeRealtimePcm(env, pcm, format, options = {}) {
  if (typeof options.encodeImpl === 'function') {
    try {
      const out = await options.encodeImpl(pcm, format);
      if (out && out.buffer && out.buffer.length) return out;
      return null;
    } catch {
      return null;
    }
  }
  const ffmpegPath = resolveFfmpegPath(env);
  const args = format === 'mp3'
    ? ['-v', 'error', '-f', 's16le', '-ar', String(REALTIME_SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', 'pipe:1']
    : ['-v', 'error', '-f', 's16le', '-ar', String(REALTIME_SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', 'pipe:1'];
  const buffer = await new Promise(resolve => {
    let child = null;
    const out = [];
    let settled = false;
    const finish = value => { if (!settled) { settled = true; resolve(value); } };
    try {
      child = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* morto */ } finish(null); }, 15000);
    child.on('error', () => { clearTimeout(timer); finish(null); });
    child.stdout.on('data', chunk => out.push(chunk));
    child.on('close', code => {
      clearTimeout(timer);
      finish(code === 0 ? Buffer.concat(out) : null);
    });
    child.stdin.on('error', () => { /* EPIPE tratado no close/error */ });
    try {
      child.stdin.end(pcm);
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
  if (!buffer || !buffer.length) return null;
  return { buffer, mimeType: format === 'mp3' ? 'audio/mpeg' : 'audio/ogg' };
}

async function synthesizeOpenAIRealtimeSpeech(env, text, format, options = {}) {
  const session = await synthesizeOpenAIRealtime(env, text, options);
  if (!session) return null;
  const encoded = await encodeRealtimePcm(env, session.pcm, format, options);
  if (!encoded) return null;
  // A transcrição do que a sessão REALMENTE falou volta junto: é a
  // matéria-prima da porta do nome (item 3 do ajuste pós-teste).
  return { ...encoded, transcript: session.transcript || null };
}

// ---------------------------------------------------------------------------
// Porta do nome do cliente (ajuste pós-teste ao vivo, 26/12/2026)
// ---------------------------------------------------------------------------
// No teste ao vivo, a ponte chamou o Bruno de "Brune": a fala do modelo
// Realtime é generativa e trocou o nome. Quando a reply CONTÉM o nome do
// cliente, a transcrição de conferência da própria sessão precisa conter
// o nome EXATO; não contendo, UMA nova tentativa de síntese; persistindo,
// a síntese é descartada e a resposta sai em TEXTO (fail-closed, a regra
// de sempre deste módulo). A comparação é por palavra inteira, sem
// caixa/acentos (a transcrição de volta é imperfeita nesses pontos —
// "Bruno" × "Brune" continuam palavras diferentes e a troca é pega).
// Vale para o caminho Realtime (o provedor de produção): o ElevenLabs
// não devolve transcrição de conferência e segue sem a porta.

function normalizeSpeechWords(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A forma do nome que a reply usa: o nome completo, se ele aparece na
// reply; senão o primeiro nome, se aparece. Fora da reply, null (a porta
// não se aplica a este turno).
function requiredNameInText(text, expectedName) {
  if (typeof expectedName !== 'string' || !expectedName.trim()) return null;
  if (typeof text !== 'string' || !text) return null;
  const paddedText = ' ' + normalizeSpeechWords(text) + ' ';
  const full = normalizeSpeechWords(expectedName);
  if (full && paddedText.includes(' ' + full + ' ')) return full;
  const first = full.split(' ')[0];
  if (first && first.length >= 2 && paddedText.includes(' ' + first + ' ')) return first;
  return null;
}

function transcriptHasName(transcript, requiredName) {
  if (!requiredName) return true;
  if (typeof transcript !== 'string' || !transcript.trim()) return false;
  const padded = ' ' + normalizeSpeechWords(transcript) + ' ';
  return padded.includes(' ' + requiredName + ' ');
}

// Sintetiza a reply como áudio. format 'opus' (WhatsApp: OGG/Opus mono,
// nota de voz de verdade) ou 'mp3' (Direct: formato aceito pela Send API
// de anexos). Devolve { buffer, mimeType } ou null (sem provedor, sem
// voz configurada, teto diário atingido ou erro) — o chamador cai para
// o texto. options (testes/utilitários): { wsImpl, encodeImpl } e
// { expectedName } — o nome do cliente (porta do nome, item 3 do ajuste
// pós-teste de 26/12/2026).
//
// O texto que vai para o provedor passa ANTES pela normalização de fala
// (lib/bridge-tts-normalize.cjs: datas e percentuais por extenso) — só a
// FALA muda; o texto escrito da reply nunca é tocado aqui.
async function synthesizeSpeech(env, text, format = 'opus', fetchImpl = fetch, options = {}) {
  try {
    const provider = ttsProvider(env);
    if (!provider) return null;
    if (typeof text !== 'string' || !text.trim()) return null;
    const stats = rollAudioOutDay();
    const cap = audioOutDailyCap(env);
    if (cap > 0 && stats.synthesized >= cap) {
      stats.capped += 1;
      console.error('bridge_audio_out_capped', 'date=' + stats.date, 'cap=' + cap);
      return null;
    }
    const speechText = normalizeTextForSpeech(text);
    if (provider === 'elevenlabs') {
      const result = await synthesizeElevenLabs(env, speechText, format, fetchImpl);
      if (result) stats.synthesized += 1;
      else stats.synthesisFailed += 1;
      return result;
    }
    // OpenAI Realtime: com a porta do nome aplicável, até 2 tentativas —
    // a segunda só acontece se a transcrição de conferência da primeira
    // não trouxer o nome exato do cliente.
    const requiredName = requiredNameInText(text, options.expectedName);
    const maxAttempts = requiredName ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const result = await synthesizeOpenAIRealtimeSpeech(env, speechText, format, options);
      if (!result) {
        stats.synthesisFailed += 1;
        return null;
      }
      stats.synthesized += 1;
      if (!requiredName || transcriptHasName(result.transcript, requiredName)) return result;
      console.error('bridge_audio_name_gate_mismatch', 'attempt=' + attempt);
    }
    // Nome não conferido nem na nova tentativa: fail-closed — descarta
    // o áudio e o chamador entrega a reply em texto, como sempre.
    console.error('bridge_audio_name_gate_rejected');
    return null;
  } catch {
    try { rollAudioOutDay().synthesisFailed += 1; } catch { /* contador nunca quebra a síntese */ }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Download da mídia de voz recebida
// ---------------------------------------------------------------------------

// WhatsApp Cloud: a mensagem traz só o media id — a URL temporária vem
// de GET /{media_id} e o binário, de um segundo GET na URL, ambos com o
// token da WABA. Devolve { buffer, mimeType } ou null.
async function downloadWhatsAppMedia(env, mediaId, fetchImpl = fetch) {
  try {
    if (!env.WHATSAPP_ACCESS_TOKEN || !mediaId) return null;
    const metaResponse = await fetchImpl(
      'https://graph.facebook.com/' + GRAPH_VERSION + '/' + encodeURIComponent(mediaId),
      { headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN }, signal: AbortSignal.timeout(10000) }
    );
    if (!metaResponse.ok) return null;
    const meta = await metaResponse.json().catch(() => null);
    if (!meta || typeof meta.url !== 'string' || !meta.url) return null;
    const fileResponse = await fetchImpl(meta.url, {
      headers: { Authorization: 'Bearer ' + env.WHATSAPP_ACCESS_TOKEN },
      signal: AbortSignal.timeout(15000),
    });
    if (!fileResponse.ok) return null;
    const buffer = Buffer.from(await fileResponse.arrayBuffer());
    if (!buffer.length) return null;
    return { buffer, mimeType: typeof meta.mime_type === 'string' ? meta.mime_type : 'audio/ogg' };
  } catch {
    return null;
  }
}

// Direct: o anexo de áudio já traz a URL pública (CDN da Meta) no
// payload — o download é direto, sem token. Devolve { buffer, mimeType }
// ou null.
async function downloadMediaUrl(url, fetchImpl = fetch) {
  try {
    if (typeof url !== 'string' || !url) return null;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) return null;
    const mimeType = response.headers?.get?.('content-type') || 'audio/mp4';
    return { buffer, mimeType };
  } catch {
    return null;
  }
}

module.exports = {
  sttProvider,
  ttsProvider,
  ttsConfigured,
  audioInConfigured,
  audioInActive,
  audioOutActive,
  replyHasLink,
  decideAudioReply,
  transcribeAudio,
  synthesizeSpeech,
  synthesizeOpenAIRealtime,
  normalizeTextForSpeech,
  requiredNameInText,
  transcriptHasName,
  pcmToWavBuffer,
  encodeRealtimePcm,
  audioOutDailyCap,
  audioOutDailyReport,
  noteAudioOutSend,
  resetAudioOutStats,
  downloadWhatsAppMedia,
  downloadMediaUrl,
};
