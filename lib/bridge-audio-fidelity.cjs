'use strict';
// Verificação de fidelidade texto×fala da resposta em áudio (caminho 2,
// OpenAI Realtime) — UTILITÁRIO DE TESTE, fora do caminho quente de
// produção: a latência de produção NÃO paga uma transcrição de volta a
// cada resposta. Uso previsto: roteiro de teste no número do Bruno e
// amostragem de qualidade (scripts/ponte-audio-fidelity-check.cjs).
//
// Por que existe: o modelo Realtime é generativo — a própria OpenAI
// ressalva que a fala "pode não corresponder ao texto palavra por
// palavra", e as respostas da ponte são roteirizadas (registro culto,
// sem "pra", sem "a gente", sem pronome no início da frase). Esta
// verificação transcreve o áudio gerado de volta com a MESMA stack de
// transcrição da ponte (lib/bridge-audio.cjs → transcribeAudio) e
// compara com o texto pretendido.
//
// CRITÉRIO DE DIVERGÊNCIA (explícito, registrado aqui):
// - Normalização antes de comparar: minúsculas, sem diacríticos (NFD),
//   pontuação removida, espaços colapsados. Diferenças só de caixa,
//   pontuação ou acento NÃO reprovam (a transcrição de volta é
//   imperfeita nesses pontos e a fala não carrega pontuação).
// - Métrica: WER (word error rate) = distância de edição (Levenshtein)
//   sobre as palavras normalizadas ÷ nº de palavras do texto pretendido.
// - APROVA com WER ≤ FIDELITY_MAX_WER (0,05 — até 1 palavra divergente
//   a cada 20, margem para ruído da transcrição de volta).
// - REPROVA com WER > 0,05, transcrição indisponível/vazia, ou texto
//   pretendido vazio.
// O veredito é { ok, wer, reason, spoken } — 'reason' curto, sem o
// conteúdo do cliente em log (o chamador decide o que registrar).

const bridgeAudio = require('./bridge-audio.cjs');

const FIDELITY_MAX_WER = 0.05;

function normalizeForFidelity(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordEditDistance(a, b) {
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function wordErrorRate(referenceText, hypothesisText) {
  const ref = normalizeForFidelity(referenceText).split(' ').filter(Boolean);
  const hyp = normalizeForFidelity(hypothesisText).split(' ').filter(Boolean);
  if (!ref.length) return hyp.length ? 1 : 0;
  return wordEditDistance(ref, hyp) / ref.length;
}

// Compara um texto FALADO (já transcrito — pela stack da ponte ou pela
// transcrição que a própria Realtime devolve em
// response.output_audio_transcript.done) com o texto pretendido.
function compareFidelity(intendedText, spokenText) {
  if (typeof intendedText !== 'string' || !intendedText.trim()) {
    return { ok: false, wer: null, reason: 'intended_empty' };
  }
  if (typeof spokenText !== 'string' || !spokenText.trim()) {
    return { ok: false, wer: null, reason: 'transcription_unavailable' };
  }
  const wer = wordErrorRate(intendedText, spokenText);
  const ok = wer <= FIDELITY_MAX_WER;
  return { ok, wer, reason: ok ? 'match' : 'divergent' };
}

// Caminho completo: transcreve o áudio gerado de volta com a stack
// existente e compara. transcribeImpl é injetável (testes); por padrão é
// o transcribeAudio da ponte (STT já configurado nas envs).
async function verifyAudioFidelity(env, intendedText, audioBuffer, { mimeType } = {}, transcribeImpl) {
  const transcribe = typeof transcribeImpl === 'function'
    ? transcribeImpl
    : (e, buf, opts) => bridgeAudio.transcribeAudio(e, buf, opts);
  let spoken = null;
  try {
    spoken = await transcribe(env, audioBuffer, { mimeType });
  } catch {
    spoken = null;
  }
  const verdict = compareFidelity(intendedText, spoken);
  return { ...verdict, spoken: spoken || null };
}

module.exports = {
  FIDELITY_MAX_WER,
  normalizeForFidelity,
  wordErrorRate,
  compareFidelity,
  verifyAudioFidelity,
};
