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
// - TTS: ElevenLabs (ELEVENLABS_API_KEY + BRIDGE_AUDIO_TTS_VOICE_ID).
//   A "Voz G" escolhida pelo Bruno (avocado_v2:vdc_11859_pt_br) é do
//   catálogo INTERNO da ferramenta de voz da Muse (agente), que as
//   funções da Vercel NÃO alcançam — não existe endpoint/chave dela na
//   stack da ponte. Reproduzi-la no servidor exige um provedor de TTS
//   com chave própria; por decisão do Bruno (23/12/2026 00:57), havendo
//   custo novo a Parte 2 fica DESLIGADA até ele decidir com a spec do
//   provedor premium na mão. Este módulo deixa o caminho pronto: basta
//   a chave + o voice_id aprovados para a flag ligar.
//
// Nenhuma função deste módulo lança exceção: falha vira null/false e o
// chamador cai para o comportamento de texto de sempre. Nenhum conteúdo
// de cliente é registrado em log.

const GRAPH_VERSION = 'v21.0';
const OPENAI_URL = 'https://api.openai.com/v1';
const ELEVENLABS_URL = 'https://api.elevenlabs.io/v1';

function sttProvider(env = process.env) {
  const forced = String(env.BRIDGE_AUDIO_STT_PROVIDER || '').trim().toLowerCase();
  if (forced === 'openai' && env.OPENAI_API_KEY) return 'openai';
  if (forced === 'elevenlabs' && env.ELEVENLABS_API_KEY) return 'elevenlabs';
  if (forced) return null;
  if (env.OPENAI_API_KEY) return 'openai';
  if (env.ELEVENLABS_API_KEY) return 'elevenlabs';
  return null;
}

function ttsConfigured(env = process.env) {
  return Boolean(env.ELEVENLABS_API_KEY && env.BRIDGE_AUDIO_TTS_VOICE_ID);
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
// Síntese de voz (TTS) — Parte 2, atrás de flag e de chave aprovada
// ---------------------------------------------------------------------------

// Sintetiza a reply como áudio. format 'opus' (WhatsApp: OGG/Opus mono,
// nota de voz de verdade) ou 'mp3' (Direct: formato aceito pela Send API
// de anexos). Devolve { buffer, mimeType } ou null (sem provedor, sem
// voz configurada ou erro) — o chamador cai para o texto.
async function synthesizeSpeech(env, text, format = 'opus', fetchImpl = fetch) {
  try {
    if (!ttsConfigured(env)) return null;
    if (typeof text !== 'string' || !text.trim()) return null;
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
  } catch {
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
  ttsConfigured,
  audioInConfigured,
  audioInActive,
  audioOutActive,
  replyHasLink,
  decideAudioReply,
  transcribeAudio,
  synthesizeSpeech,
  downloadWhatsAppMedia,
  downloadMediaUrl,
};
