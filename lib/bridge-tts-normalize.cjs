'use strict';
// Normalização do texto que vai para a SÍNTESE DE VOZ (TTS) — ajuste
// pós-teste ao vivo de 26/12/2026.
//
// O problema (provado no teste ao vivo com o Bruno, 26/12/2026): o
// modelo Realtime lê datas com barra como sequência de dígitos —
// "04/01" virou "quatrocentos e onze" ("dia 411") e "04 a 31/01/2027"
// virou "4 a 31 11 1, 2027" na transcrição do que foi falado. A fala é
// generativa e algarismos com barra são ambíguos para ela; por extenso,
// a leitura sai certa.
//
// A correção é SÓ da fala: esta normalização é aplicada ao texto no
// momento da síntese (lib/bridge-audio.cjs → synthesizeSpeech). A
// mensagem ESCRITA que o cliente recebe em texto, o histórico da
// conversa e a fila de envios guardam SEMPRE o texto original.
//
// Escopo (deliberado, para não quebrar o que já sai bem):
// - Datas com barra viram palavras: "04/01" → "quatro de janeiro";
//   "04/01/2027" → "quatro de janeiro de dois mil e vinte e sete";
//   faixas "04 a 31/01/2027" → "quatro a trinta e um de janeiro de dois
//   mil e vinte e sete" e "22/12 a 03/01" → "vinte e dois de dezembro a
//   três de janeiro".
// - Percentuais viram palavras: "50%" → "cinquenta por cento" (a fala
//   de desconto da Troca de Mostruário é o caso real da ponte).
// - Números SEM barra e SEM "%" NÃO são tocados: medidas como
//   "3 a 3,30 metros" já saíram certas no mesmo teste ao vivo e seguem
//   exatamente como estão. Valores em R$ idem — e, pela regra da casa,
//   a ponte nem passa valores na conversa.
// - Data inválida (dia fora de 1–31, mês fora de 1–12) não é data:
//   o trecho fica intacto.

const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

const UNITS = [
  'zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito',
  'nove', 'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze',
  'dezesseis', 'dezessete', 'dezoito', 'dezenove',
];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

function underHundred(n) {
  if (n < 20) return UNITS[n];
  const t = Math.floor(n / 10);
  const r = n % 10;
  return TENS[t] + (r ? ' e ' + UNITS[r] : '');
}

function underThousand(n) {
  if (n < 100) return underHundred(n);
  if (n === 100) return 'cem';
  const h = Math.floor(n / 100);
  const r = n % 100;
  return HUNDREDS[h] + (r ? ' e ' + underHundred(r) : '');
}

// Inteiro ≥ 0 por extenso em pt-BR (cobre dias, meses, percentuais e
// anos: 2027 → "dois mil e vinte e sete"). Fora da faixa, devolve os
// dígitos — a fala decide, e nada é inventado.
function numberToWordsPtBR(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n >= 1000000) return String(value);
  if (n < 1000) return underThousand(n);
  const th = Math.floor(n / 1000);
  const r = n % 1000;
  const thWords = th === 1 ? 'mil' : underThousand(th) + ' mil';
  if (!r) return thWords;
  return thWords + (r < 100 || r % 100 === 0 ? ' e ' : ' ') + underThousand(r);
}

function isValidDayMonth(day, month) {
  return day >= 1 && day <= 31 && month >= 1 && month <= 12;
}

function dateWords(day, month, year) {
  const base = numberToWordsPtBR(day) + ' de ' + MONTHS[month - 1];
  return year ? base + ' de ' + numberToWordsPtBR(year) : base;
}

// Aplica as substituições na ordem segura: primeiro as faixas (que
// contêm datas), depois a data completa, depois a curta, por fim os
// percentuais. Cada substituição valida dia/mês; inválido = intacto.
function normalizeTextForSpeech(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  // Faixa com as duas datas com barra: "22/12 a 03/01", "22/12 a 03/01/2027".
  out = out.replace(/\b(\d{1,2})\/(\d{1,2})\s+a\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g,
    (match, d1, m1, d2, m2, y) => {
      const day1 = Number(d1); const month1 = Number(m1);
      const day2 = Number(d2); const month2 = Number(m2);
      if (!isValidDayMonth(day1, month1) || !isValidDayMonth(day2, month2)) return match;
      return dateWords(day1, month1, null) + ' a ' + dateWords(day2, month2, y ? Number(y) : null);
    });
  // Faixa com a primeira data sem barra: "04 a 31/01/2027", "04 a 31/01".
  out = out.replace(/\b(\d{1,2})\s+a\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g,
    (match, d1, d2, m2, y) => {
      const day1 = Number(d1); const day2 = Number(d2); const month2 = Number(m2);
      if (day1 < 1 || day1 > 31 || !isValidDayMonth(day2, month2)) return match;
      return numberToWordsPtBR(day1) + ' a ' + dateWords(day2, month2, y ? Number(y) : null);
    });
  // Data completa: "04/01/2027".
  out = out.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    (match, d, m, y) => {
      const day = Number(d); const month = Number(m);
      if (!isValidDayMonth(day, month)) return match;
      return dateWords(day, month, Number(y));
    });
  // Data curta: "04/01".
  out = out.replace(/\b(\d{1,2})\/(\d{1,2})\b/g,
    (match, d, m) => {
      const day = Number(d); const month = Number(m);
      if (!isValidDayMonth(day, month)) return match;
      return dateWords(day, month, null);
    });
  // Percentual: "50%", "50 %", "7,5%".
  out = out.replace(/(\d+)(?:,(\d+))?\s*%/g,
    (match, intPart, fracPart) => {
      const words = numberToWordsPtBR(Number(intPart));
      const frac = fracPart ? ' vírgula ' + numberToWordsPtBR(Number(fracPart)) : '';
      return words + frac + ' por cento';
    });
  return out;
}

module.exports = { normalizeTextForSpeech, numberToWordsPtBR };
