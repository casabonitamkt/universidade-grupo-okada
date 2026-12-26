'use strict';
// Utilitário de TESTE da resposta em áudio (caminho 2 — OpenAI
// Realtime). NÃO roda em produção: é a ferramenta do roteiro de teste
// da proposta (seção 6) e da geração das amostras de voz.
//
// Pré-condição: OPENAI_API_KEY injetada como variável de ambiente numa
// sessão autorizada (a chave vive nas envs da Vercel; NUNCA extraí-la
// de Vercel/Supabase nem imprimi-la). Para gerar arquivo MP3/OGG a
// partir do PCM da Realtime é preciso ffmpeg (PATH ou
// BRIDGE_AUDIO_FFMPEG_PATH).
//
// Usos:
// 1) Amostra de voz (uma por voz finalista: marin, shimmer, coral):
//    OPENAI_API_KEY=... node scripts/ponte-audio-fidelity-check.cjs \
//      --sample marin --out ~/workspace/goals/ai-pre-attendance-and-sierra-lead-pilot/files/amostra-openai-marin.mp3
//    Sintetiza o TEXTO-AMOSTRA oficial da proposta com a voz pedida e
//    grava o arquivo. A voz final deve ser revalidada ouvindo.
//
// 2) Checagem de fidelidade de um texto qualquer:
//    OPENAI_API_KEY=... node scripts/ponte-audio-fidelity-check.cjs \
//      --text "Boa tarde! ..." [--voice marin]
//    Sintetiza, transcreve o áudio de volta com a stack da ponte e
//    imprime o veredito (critério em lib/bridge-audio-fidelity.cjs:
//    WER ≤ 0,05 após normalização). Também compara com a transcrição
//    que a própria Realtime devolve do que foi falado.
//
// 3) Checagem de um arquivo de áudio já existente:
//    OPENAI_API_KEY=... node scripts/ponte-audio-fidelity-check.cjs \
//      --text "texto pretendido" --audio caminho/do/audio.ogg
//
// Saída: JSON no stdout com o veredito; exit 0 = aprovado, 1 = reprovado
// ou pré-condição ausente.

const fs = require('node:fs');
const path = require('node:path');
const bridgeAudio = require('../lib/bridge-audio.cjs');
const fidelity = require('../lib/bridge-audio-fidelity.cjs');

const SAMPLE_TEXT = 'Boa tarde! Obrigada pelo contato. Conte-me, por favor: a senhora procura uma peça para qual ambiente da casa?';

function arg(name) {
  const idx = process.argv.indexOf('--' + name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

async function main() {
  const env = process.env;
  if (!env.OPENAI_API_KEY) {
    console.log(JSON.stringify({ ok: false, reason: 'OPENAI_API_KEY ausente — injetar a chave numa sessão autorizada (ver cabeçalho)' }));
    process.exit(1);
  }
  const voice = arg('sample') || arg('voice') || 'marin';
  const text = arg('text') || SAMPLE_TEXT;
  const audioFile = arg('audio');

  if (audioFile) {
    const buffer = fs.readFileSync(audioFile);
    const mimeType = audioFile.endsWith('.mp3') ? 'audio/mpeg' : 'audio/ogg';
    const verdict = await fidelity.verifyAudioFidelity(env, text, buffer, { mimeType });
    console.log(JSON.stringify({ mode: 'audio-file', ...verdict }, null, 2));
    process.exit(verdict.ok ? 0 : 1);
  }

  const sessionEnv = { ...env, BRIDGE_AUDIO_TTS_REALTIME_VOICE: voice };
  const session = await bridgeAudio.synthesizeOpenAIRealtime(sessionEnv, text);
  if (!session) {
    console.log(JSON.stringify({ ok: false, reason: 'realtime_synthesis_failed', voice }));
    process.exit(1);
  }

  const out = arg('out');
  if (out) {
    const format = out.endsWith('.mp3') ? 'mp3' : 'opus';
    const encoded = await bridgeAudio.encodeRealtimePcm(sessionEnv, session.pcm, format);
    if (!encoded) {
      console.log(JSON.stringify({ ok: false, reason: 'encoder_unavailable (ffmpeg ausente?)', voice }));
      process.exit(1);
    }
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, encoded.buffer);
    console.log(JSON.stringify({ ok: true, mode: 'sample', voice, out, bytes: encoded.buffer.length }));
    process.exit(0);
  }

  // Fidelidade: (a) transcrição que a Realtime devolve do que falou;
  // (b) transcrição de volta do WAV com a stack STT da ponte.
  const byRealtimeTranscript = fidelity.compareFidelity(text, session.transcript);
  const wav = bridgeAudio.pcmToWavBuffer(session.pcm);
  const byRoundTrip = await fidelity.verifyAudioFidelity(env, text, wav, { mimeType: 'audio/wav' });
  const result = {
    ok: byRealtimeTranscript.ok && byRoundTrip.ok,
    voice,
    realtime_transcript: byRealtimeTranscript,
    stt_round_trip: byRoundTrip,
  };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main().catch(error => {
  console.log(JSON.stringify({ ok: false, reason: String(error?.code || error?.message || 'failed').slice(0, 120) }));
  process.exit(1);
});
