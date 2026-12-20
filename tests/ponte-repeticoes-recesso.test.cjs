'use strict';
// Correção das repetições (ordem do Bruno, 19/12/2026 — atendimentos
// REAIS do dia): no atendimento do Luiz (WhatsApp/Casa Bonita, 14:32–
// 14:40, card → Juliana), o aviso de recesso saiu 3× na mesma conversa,
// em três paráfrases, e a pergunta "ambiente novo ou troca" se repetiu.
// Causas-raiz provadas na transcrição real:
//  1. O aviso de recesso era texto LIVRE do modelo a cada turno —
//     nenhuma guarda o enxergava (não é pergunta de campo, não é pedido
//     de mídia, não é fato da loja). Agora é fato do SISTEMA:
//     recessNoticeInText + trava recess_notice_sent_at + guarda
//     recessViolation (regenera) + stripRecessNotice (corta no final).
//  2. O padrão de project_type só reconhecia a formulação "projeto
//     novo ou..." — o modelo perguntou com "ambiente novo ou trocar",
//     que a guarda NÃO via: a pergunta nem entrava no contador. Padrão
//     ampliado + TETO GLOBAL (campo nenhum é perguntado pela 3ª vez).
// A fixture é a transcrição REAL do Luiz (só telefone/IDs trocados por
// valores de teste), com o roteador simulando o modelo cooperativo: na
// regeneração (chamada com lembrete), ele devolve a versão limpa. A
// conversa da Vanda (mesmo dia, sem repetição) é o controle da coleta:
// perguntas e desfecho NÃO podem mudar.
// Harness 100% simulado, mesmo recorte de tests/ponte-tour-recesso.
//
// SEGUNDA RODADA (Bruno, 19/12/2026, 22:04–22:05, sobre a mesma
// transcrição): três correções de tom/precisão/tamanho —
//  1. "CURTE" VETADO ("que estilo você curte?" é gíria demais): o
//     prompt manda "prefere" e a guarda slangViolation regenera;
//     persistindo, o fixSlang troca a palavra na reply final.
//  2. RECESSO PRECISO: a ponte disse "recesso (21/12 a 03/01)", mas
//     na SEGUNDA 21/12 a loja abre até as 18h — o recesso é de TERÇA
//     22/12 a 03/01. A formulação antiga é aviso IMPRECISO:
//     recessPrecisionViolation regenera MESMO na primeira vez e o
//     fixRecessPrecision corrige o intervalo se o modelo insistir.
//  3. RESPOSTAS CURTAS: fora o enfeite sobre o produto antes da
//     pergunta ("Que delícia, Luiz! A poltrona do papai é aquela
//     peça pensada pro descanso, de ficar horas lendo ou vendo TV").
//     Regra 13 do prompt (uma frase breve + a pergunta; máx. ~2
//     frases) + guarda SUAVE lengthViolation (só turno escandaloso:
//     > 340 caracteres ou > 3 frases — sem corte determinístico).
//     As fixtures abaixo já nascem no estilo curto novo.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridge = require('../lib/muse-bridge.cjs');

// ---------------------------------------------------------------------------
// PostgREST em memória (mesmo recorte do harness do tour/consentimento)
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
      return { lead_id: 'lead-' + body.p_event_id, consultant: 'juliana', duplicate: false };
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

// Roteador por turnos: cada turno tem a resposta "original" (a que o
// modelo deu de verdade no atendimento real) e a "limpa" (a que ele
// devolve quando a guarda regenera com o lembrete — chamada de reparo =
// system em array). O turno avança a cada chamada SEM reparo.
function scriptedAnthropic(turns) {
  let turnIdx = -1;
  return async body => {
    const isRepair = Array.isArray(body.system);
    if (!isRepair) turnIdx += 1;
    const turn = turns[Math.min(turnIdx, turns.length - 1)];
    return { text: isRepair && turn.cleaned ? turn.cleaned : turn.first };
  };
}

const CFG = { url: process.env.SUPABASE_URL, service: 'test-service-key' };
const waEvent = (over = {}) => ({
  channel: 'whatsapp',
  channel_account_id: '962779933595006',
  external_contact_id: '5541900000001',
  external_conversation_id: '5541900000001',
  text: '',
  profile_name: 'Luiz',
  has_media: false,
  has_audio: false,
  project_described: false,
  phone: '5541900000001',
  is_test: true,
  ...over,
});
const replyJson = (reply, collected = {}, ready = false) => JSON.stringify({ reply, collected, ready });

// ---------------------------------------------------------------------------
// Unidades — o detector do aviso de recesso contra as frases REAIS
// ---------------------------------------------------------------------------
const LUIZ_A5 = 'Luiz, só um aviso: semana que vem a loja está em recesso (21/12 a 03/01) e volta dia 04/01 com a Troca de Mostruário, a pronta entrega e envio para todo o Brasil 😊 Deixo seu atendimento organizado para a consultora te chamar na volta. A poltrona é para um ambiente novo ou para trocar uma que você já tem?';
const LUIZ_A6 = 'Luiz, dia 24 a loja ainda estará em recesso, a gente volta só no dia 04/01 😊 Me manda uma foto do ambiente ou o projeto, que a consultora já te atende com tudo na mão assim que voltarmos.';
const LUIZ_A7 = 'Luiz, desculpa a confusão: dia 24 a Casa Bonita ainda estará em recesso, e voltamos só no dia 04/01 😊 Já estou passando seu atendimento para a consultora, com tudo o que conversamos, e ela te chama na volta!';

test('recesso: recessNoticeInText reconhece as 3 paráfrases reais do Luiz', () => {
  assert.equal(bridge.recessNoticeInText(LUIZ_A5), true);
  assert.equal(bridge.recessNoticeInText(LUIZ_A6), true);
  assert.equal(bridge.recessNoticeInText(LUIZ_A7), true);
  assert.equal(bridge.recessNoticeInText('A gente volta só no dia 04/01'), true, 'volta + data, sem a palavra recesso');
  assert.equal(bridge.recessNoticeInText('A loja retorna no dia 04/01 já com a Troca de Mostruário'), true);
  assert.equal(bridge.recessNoticeInText('Estamos em férias coletivas e retornamos em janeiro'), true, 'férias + retorno');
});

test('recesso: recessNoticeInText NÃO confunde tour, consentimento, campanha e conversa comum', () => {
  assert.equal(bridge.recessNoticeInText(bridge.TOUR_BLOCK), false, 'o bloco do tour não é o aviso');
  assert.equal(bridge.recessNoticeInText('Antes de te passar pra consultora: posso te mandar por aqui, de vez em quando, as novidades e ofertas da Casa Bonita? Se sim, responde SIM — e quando quiser sair, é só pedir.'), false, 'a pergunta de consentimento não é o aviso');
  assert.equal(bridge.recessNoticeInText('A Troca de Mostruário vai de 04 a 31/01 com produtos com até 50% de desconto'), false, 'a campanha sozinha não é o aviso');
  assert.equal(bridge.recessNoticeInText('Cômoda no quarto é perfeita, Vanda! Me conta, de qual cidade você fala?'), false);
  assert.equal(bridge.recessNoticeInText('Já estou passando seu atendimento para a consultora, e ela te chama na volta!'), false, '"na volta" da consultora não é a volta da loja');
  assert.equal(bridge.recessNoticeInText(''), false);
  assert.equal(bridge.recessNoticeInText(null), false);
});

test('recesso: stripRecessNotice corta o aviso e preserva o resto da mensagem', () => {
  assert.equal(
    bridge.stripRecessNotice(LUIZ_A7),
    'Já estou passando seu atendimento para a consultora, com tudo o que conversamos, e ela te chama na volta!',
  );
  assert.equal(
    bridge.stripRecessNotice(LUIZ_A6),
    'Me manda uma foto do ambiente ou o projeto, que a consultora já te atende com tudo na mão assim que voltarmos.',
  );
  assert.equal(bridge.stripRecessNotice('A loja está em recesso e volta dia 04/01.'), null, 'reply que é SÓ o aviso vira null');
  assert.equal(bridge.stripRecessNotice('Perfeito, anotei aqui 😊'), 'Perfeito, anotei aqui 😊', 'sem aviso, devolve igual');
});

test('recesso: recessViolation só dispara com a trava ligada e o aviso na reply', () => {
  assert.equal(bridge.recessViolation(LUIZ_A6, { recessNoticeSent: false }), null, 'primeiro aviso é livre');
  assert.equal(bridge.recessViolation(LUIZ_A6, { recessNoticeSent: true }), 'aviso_recesso_repetido');
  assert.equal(bridge.recessViolation('Perfeito, anotei aqui 😊', { recessNoticeSent: true }), null);
});

// ---------------------------------------------------------------------------
// Unidades — PRECISÃO do recesso (Bruno, 19/12/2026, 22:04): a segunda
// 21/12 é dia ABERTO até as 18h; o recesso é de TERÇA 22/12 a 03/01.
// A formulação antiga "(21/12 a 03/01)" é aviso impreciso — não passa
// como válido nem na primeira vez.
// ---------------------------------------------------------------------------
const AVISO_PRECISO = 'Luiz, só um aviso: na segunda (21/12) a gente abre até as 18h; o recesso é de terça (22/12) a 03/01 e voltamos dia 04/01 com a Troca de Mostruário 😊 Deixo seu atendimento organizado para a consultora te chamar na volta.';

test('precisão: recessNoticeInText reconhece a formulação NOVA (segunda aberta + recesso de terça)', () => {
  assert.equal(bridge.recessNoticeInText(AVISO_PRECISO), true, 'a formulação precisa É o aviso (conta para a trava de 1×)');
  assert.equal(bridge.recessNoticeInText('O recesso é de terça, dia 22/12, a 03/01 — voltamos dia 04/01'), true);
});

test('precisão: a formulação antiga "(21/12 a 03/01)" é imprecisa e NÃO passa como aviso válido', () => {
  assert.equal(bridge.recessImpreciseInText(LUIZ_A5), true, 'a frase real do Luiz (14:39) é a formulação errada');
  assert.equal(bridge.recessImpreciseInText('A loja está em recesso (21/12 a 03/01) e volta dia 04/01'), true);
  assert.equal(bridge.recessImpreciseInText('Estamos em recesso de 21/12/2026 a 03/01/2027'), true);
  assert.equal(bridge.recessImpreciseInText('O recesso começa na segunda e vai até 03/01'), true);
  assert.equal(bridge.recessImpreciseInText('Na segunda a loja não abre, só voltamos dia 04/01'), true);
  assert.equal(bridge.recessPrecisionViolation(LUIZ_A5), 'aviso_recesso_impreciso', 'a guarda dispara sem trava e sem histórico — é erro de fato, não repetição');
});

test('precisão: a formulação CERTA não dispara a guarda de imprecisão', () => {
  assert.equal(bridge.recessImpreciseInText(AVISO_PRECISO), false, 'segunda 21/12 aberta até 18h + recesso de terça 22/12 é o fato certo');
  assert.equal(bridge.recessImpreciseInText('Segunda (21/12) a gente abre até as 18h, pode vir de manhã 😊'), false, 'situar a segunda aberta não é aviso impreciso');
  assert.equal(bridge.recessImpreciseInText('O recesso é de terça (22/12) a 03/01, com volta dia 04/01'), false);
  assert.equal(bridge.recessImpreciseInText('Perfeito, anotei aqui 😊'), false);
  assert.equal(bridge.recessPrecisionViolation(AVISO_PRECISO), null);
});

test('precisão: fixRecessPrecision troca SÓ o intervalo errado pelo certo', () => {
  assert.equal(
    bridge.fixRecessPrecision('A loja está em recesso (21/12 a 03/01) e volta dia 04/01'),
    'A loja está em recesso (22/12 a 03/01) e volta dia 04/01',
  );
  assert.equal(
    bridge.fixRecessPrecision('Recesso de 21/12/2026 a 03/01/2027, retorno dia 04/01'),
    'Recesso de 22/12/2026 a 03/01/2027, retorno dia 04/01',
  );
  assert.equal(bridge.fixRecessPrecision(AVISO_PRECISO), AVISO_PRECISO, 'a formulação certa passa intacta');
});

test('precisão: o prompt traz a formulação canônica e não define mais o recesso a partir de 21/12', () => {
  assert.ok(bridge.SYSTEM_PROMPT.includes('TERÇA-FEIRA 22/12'), 'o prompt fixa o início do recesso na terça 22/12');
  assert.ok(bridge.SYSTEM_PROMPT.includes('ABERTA até as 18h'), 'o prompt fixa a segunda 21/12 aberta até as 18h');
  assert.ok(!bridge.SYSTEM_PROMPT.includes('Durante o recesso (21/12/2026 a 03/01/2027)'), 'a definição antiga do período sumiu do prompt');
});

// ---------------------------------------------------------------------------
// Unidades — TOM (Bruno, 19/12/2026, 22:04): "curte" vetado, usar
// "prefere". E TAMANHO (22:05): respostas curtas, sem enfeite.
// ---------------------------------------------------------------------------
test('tom: slangViolation pega curte/curtir e NÃO confunde com o adjetivo curta/curto', () => {
  assert.equal(bridge.slangViolation('E que estilo você curte pra essa poltrona: clássico, moderno, aconchegante?'), 'tom_giria_curte', 'a frase real do Luiz (14:34)');
  assert.equal(bridge.slangViolation('Se você curtir esse modelo, te mostro outro parecido'), 'tom_giria_curte');
  assert.equal(bridge.slangViolation('Que estilo você prefere pra essa poltrona?'), null, '"prefere" é a forma certa');
  assert.equal(bridge.slangViolation('Temos esse modelo de manga curta e também o de manga longa'), null, '"curta" adjetivo não é o verbo curtir');
  assert.equal(bridge.slangViolation('Resposta curta e direta, como você pediu'), null);
  assert.equal(bridge.slangViolation(''), null);
  assert.equal(bridge.slangViolation(null), null);
});

test('tom: fixSlang troca o verbo curtir por preferir e preserva o resto', () => {
  assert.equal(
    bridge.fixSlang('E que estilo você curte pra essa poltrona?'),
    'E que estilo você prefere pra essa poltrona?',
  );
  assert.equal(bridge.fixSlang('Se curtir o modelo, me fala'), 'Se preferir o modelo, me fala');
  assert.equal(bridge.fixSlang('Temos de manga curta também'), 'Temos de manga curta também', 'o adjetivo fica intacto');
});

test('tom: o prompt manda "prefere" e a regra 13 veta a gíria', () => {
  assert.ok(bridge.SYSTEM_PROMPT.includes('que estilo você prefere'), 'a pergunta de estilo do prompt usa "prefere"');
  assert.ok(bridge.SYSTEM_PROMPT.includes('SEM gírias'), 'a regra 13 veta gíria expressamente');
});

test('tamanho: lengthViolation só pega turno escandaloso (>340 caracteres ou >3 frases)', () => {
  assert.equal(bridge.lengthViolation('Perfeito, Luiz! 😊 Ela é para um ambiente novo ou você quer trocar uma poltrona que já tem aí?'), null, 'o turno curto novo passa');
  assert.equal(bridge.lengthViolation('Oi! Tudo bem? Posso ajudar. Me conta mais.'), 'resposta_longa', '4 frases curtas já é conversa longa demais');
  assert.equal(bridge.lengthViolation('A ' + 'peça linda demais, '.repeat(30)), 'resposta_longa', 'mais de 340 caracteres');
  assert.equal(bridge.countReplySentences('Oi, Vanda, boa tarde! 😊 Qual peça ou ambiente você está pensando em renovar?'), 2);
  assert.equal(bridge.lengthViolation(''), null);
  assert.equal(bridge.lengthViolation(null), null);
});

// ---------------------------------------------------------------------------
// Unidades — a pergunta "ambiente novo ou trocar" agora é VISÍVEL para a
// guarda, e o teto global barra a 3ª pergunta de qualquer campo
// ---------------------------------------------------------------------------
test('repetição: o padrão de project_type enxerga a paráfrase "ambiente novo ou trocar"', () => {
  const a3 = 'Ela vai ser para um ambiente novo ou você quer trocar alguma poltrona que já tem?';
  assert.ok(bridge.askedFieldsInText(a3).includes('project_type'), 'a pergunta real do Luiz (14:34) entra no contador');
  assert.ok(bridge.askedFieldsInText(LUIZ_A5).includes('project_type'), 'a repetição real (14:39) também');
});

test('repetição: teto global — a 3ª pergunta do mesmo campo é violação, a 2ª não', () => {
  const perguntaCidade = 'Perfeito! E de qual cidade você é?';
  assert.equal(
    bridge.repetitionViolation(perguntaCidade, {}, { askedQuestions: { city: 2 }, lastAskedField: 'product_interest' }),
    'pergunta_repetida_city',
    '2 já feitas + esta = 3ª: bloqueia, mesmo não sendo a última pergunta',
  );
  assert.equal(
    bridge.repetitionViolation(perguntaCidade, {}, { askedQuestions: { city: 1 }, lastAskedField: 'product_interest' }),
    null,
    'a 2ª pergunta de um campo (com outra no meio) segue permitida',
  );
  assert.equal(
    bridge.repetitionViolation('A poltrona é para um ambiente novo ou para trocar uma que você já tem?', {}, { askedQuestions: { project_type: 2 }, lastAskedField: null }),
    'pergunta_repetida_project_type',
    'o teto vale também para o project_type na paráfrase nova',
  );
});

// ---------------------------------------------------------------------------
// Fixture REAL — a conversa do Luiz, turno a turno, já no comportamento
// NOVO (correções de 19/12 21:15 + 22:04–22:05): turnos CURTOS (sem o
// enfeite sobre o produto), a pergunta de estilo sem a gíria (o turno
// real com "curte" é regenerado para "prefere"), o aviso de recesso
// PRECISO (segunda 21/12 aberta até 18h; recesso de terça 22/12) e
// 1× só, o "novo ou troca" sem repetição e o card no fim, como no real.
// ---------------------------------------------------------------------------
test('fixture Luiz (19/12 real, comportamento novo): aviso preciso 1×, sem "curte", turnos curtos, card no fim', async () => {
  const turns = [
    {
      first: replyJson("Hi, Luiz! Welcome to Casa Bonita 😊 What piece are you looking for? (Se preferir, podemos conversar em português também!)", {}),
    },
    {
      first: replyJson('Oi, Luiz, boa tarde! 😊 Somos sim, a Casa Bonita fica em Umuarama-PR. Você é de Umuarama mesmo ou de outra cidade?', {}),
    },
    {
      // Turno real das 14:34 SEM o enfeite: o real dizia "Que delícia,
      // Luiz! A poltrona do papai é aquela peça pensada pro descanso,
      // de ficar horas lendo ou vendo TV 😊 ..." — agora é uma frase
      // breve + a pergunta (regra 13).
      first: replyJson('Perfeito, Luiz! 😊 Ela é para um ambiente novo ou você quer trocar uma poltrona que já tem aí?', { product_interest: 'poltrona do papai' }),
    },
    {
      // Turno real das 14:34 com a GÍRIA: "que estilo você curte...?"
      // — a guarda de tom regenera e a versão limpa usa "prefere".
      first: replyJson('Curitiba, que legal, Luiz! 😊 E que estilo você curte pra essa poltrona: algo mais clássico, moderno, aconchegante? Se tiver uma foto de referência, pode me mandar também.', { city: 'Curitiba', product_interest: 'poltrona do papai' }),
      cleaned: replyJson('Curitiba, que legal! 😊 Que estilo você prefere pra essa poltrona: mais clássico, moderno ou aconchegante? Se tiver uma foto de referência, pode me mandar também.', { city: 'Curitiba', product_interest: 'poltrona do papai' }),
    },
    {
      // Turno real das 14:39 ("Semana que vem vou estar aí"): o first
      // é a formulação ANTIGA do aviso + a repetição do "ambiente novo
      // ou troca" — as guardas regeneram e a versão limpa é o aviso
      // PRECISO (segunda aberta até 18h, recesso de terça 22/12), sem
      // a pergunta repetida.
      first: replyJson(LUIZ_A5, { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
      cleaned: replyJson(AVISO_PRECISO, { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
    },
    {
      // Turno real das 14:40: aviso de recesso (2ª vez) + pedido de foto
      // — a guarda regenera e a versão limpa corta o aviso, mantém o
      // pedido (que era legítimo: 2º pedido de mídia).
      first: replyJson(LUIZ_A6, { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
      cleaned: replyJson('Me manda uma foto do ambiente ou o projeto, que a consultora já te atende com tudo na mão assim que voltarmos.', { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
    },
    {
      // Turno real das 14:40: aviso de recesso (3ª vez) + fechamento —
      // a guarda regenera e a versão limpa é o fechamento sem o aviso.
      // Neste turno a válvula abre pelo limite de insistência (2 pedidos
      // de foto/projeto), como no atendimento real.
      first: replyJson(LUIZ_A7, { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
      cleaned: replyJson('Luiz, desculpa a confusão! Já estou passando seu atendimento para a consultora, com tudo o que conversamos, e ela te chama na volta!', { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
    },
  ];
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: scriptedAnthropic(turns) });
  const at = hhmm => ({ now: `2026-12-19T${hhmm}:00-03:00` });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: "I'm interested. Can I learn more?" }), at('14:32'));
    assert.equal(r1.ready, false);
    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Oi boa tarde gostaria de saber se essa loja é em Umuarama' }), at('14:32'));
    assert.equal(r2.ready, false);
    const r3 = await bridge.processEvent(CFG, waEvent({ text: 'Estou a procura de poltrona do papai' }), at('14:34'));
    assert.equal(r3.ready, false);
    assert.ok(!r3.reply.includes('pensada pro descanso'), 'o enfeite sobre o produto saiu do turno');
    const r4 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Curitiba' }), at('14:34'));
    assert.equal(r4.ready, false);
    assert.equal(bridge.slangViolation(r4.reply), null, 'a gíria do turno real foi regenerada para fora');
    assert.ok(r4.reply.includes('prefere'), 'a pergunta de estilo saiu com "prefere"');
    const r5 = await bridge.processEvent(CFG, waEvent({ text: 'Semana que vem vou estar aí' }), at('14:39'));
    assert.equal(r5.ready, false);
    assert.equal(bridge.recessNoticeInText(r5.reply), true, 'o PRIMEIRO aviso de recesso sai normalmente');
    assert.ok(r5.reply.includes('21/12') && r5.reply.includes('18h'), 'o aviso situa a segunda 21/12 ABERTA até as 18h');
    assert.ok(r5.reply.includes('22/12'), 'o aviso situa o recesso a partir de terça 22/12');
    assert.equal(bridge.recessImpreciseInText(r5.reply), false, 'nada da formulação antiga no aviso que sai');
    assert.ok(!bridge.askedFieldsInText(r5.reply).includes('project_type'), 'a pergunta repetida foi cortada na regeneração');
    const r6 = await bridge.processEvent(CFG, waEvent({ text: 'Dia 24' }), at('14:40'));
    assert.equal(r6.ready, false);
    assert.equal(bridge.recessNoticeInText(r6.reply), false, 'o aviso NÃO sai pela 2ª vez');
    assert.ok(r6.reply.includes('foto do ambiente'), 'o pedido de foto legítimo sobrevive ao corte do aviso');
    const r7 = await bridge.processEvent(CFG, waEvent({ text: 'Vai estar aberto a loja' }), at('14:40'));
    assert.equal(r7.ready, true, 'a válvula encaminha pelo limite de insistência, como no real');
    assert.equal(bridge.recessNoticeInText(r7.reply), false, 'o aviso NÃO sai pela 3ª vez');

    const assistantTexts = db.tables.crm_bridge_messages.filter(m => m.role === 'assistant').map(m => m.text);
    assert.equal(
      assistantTexts.filter(t => bridge.recessNoticeInText(t)).length,
      1,
      'na conversa inteira, o aviso de recesso sai exatamente 1 vez',
    );
    assert.ok(
      assistantTexts.every(t => bridge.slangViolation(t) === null),
      'nenhum turno da conversa sai com a gíria vetada',
    );
    assert.ok(
      assistantTexts.every(t => t.length <= 300),
      'todos os turnos no estilo curto novo (máx. 300 caracteres)',
    );
    assert.ok(
      assistantTexts.slice(1).every(t => bridge.countReplySentences(t) <= 3),
      'os turnos de coleta têm no máximo 3 frases (a saudação bilíngue de abertura é o único turno com a oferta de idioma entre parênteses)',
    );
    const projectTypeAsks = assistantTexts.reduce(
      (acc, t) => acc + (bridge.askedFieldsInText(t).includes('project_type') ? 1 : 0),
      0,
    );
    assert.ok(projectTypeAsks <= 2, '"novo ou troca" nunca passa de 2× (ficou em ' + projectTypeAsks + '×)');

    assert.equal(db.ingestCalls.length, 1, 'o card nasce uma única vez, no fim');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'handed_off');
    assert.equal(typeof conv.collected.recess_notice_sent_at, 'string', 'a trava do aviso ficou gravada');
    assert.equal(conv.collected.media_asks, 2, 'os 2 pedidos de mídia do real foram preservados');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Modelo teimoso na PRECISÃO: devolve a formulação antiga nas 3
// tentativas — a guarda regenera e, persistindo, o fixRecessPrecision
// corrige o intervalo na reply final. O aviso sai (1×), mas CERTO.
// ---------------------------------------------------------------------------
test('precisão: modelo que insiste na formulação antiga tem o intervalo corrigido pelo sistema', async () => {
  const antiga = 'Oi! Só um aviso: a loja está em recesso de 21/12 a 03/01 e volta dia 04/01 😊 De qual cidade você é?';
  const turns = [
    { first: replyJson(antiga, { product_interest: 'sofá' }), cleaned: replyJson(antiga, { product_interest: 'sofá' }) },
  ];
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: scriptedAnthropic(turns) });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Oi, quero um sofá', profile_name: 'Persona Sim' }), { now: '2026-12-19T15:00:00-03:00' });
    assert.ok(r1.reply.includes('22/12 a 03/01'), 'o intervalo saiu corrigido para terça 22/12');
    assert.ok(!r1.reply.includes('21/12 a 03/01'), 'a formulação antiga não chega ao cliente');
    assert.equal(bridge.recessImpreciseInText(r1.reply), false);
    assert.equal(bridge.recessNoticeInText(r1.reply), true, 'o aviso (corrigido) conta para a trava de 1×');
    assert.equal(r1.ready, false, 'a conversa segue em coleta');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Modelo teimoso no TOM: devolve a gíria nas 3 tentativas — o fixSlang
// troca a palavra na reply final. A pergunta sai, sem a gíria.
// ---------------------------------------------------------------------------
test('tom: modelo que insiste no "curte" tem a palavra trocada pelo sistema', async () => {
  const comGiria = 'Que estilo você curte pra poltrona: mais clássico ou moderno?';
  const turns = [
    { first: replyJson(comGiria, { product_interest: 'poltrona' }), cleaned: replyJson(comGiria, { product_interest: 'poltrona' }) },
  ];
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: scriptedAnthropic(turns) });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Quero uma poltrona', profile_name: 'Persona Sim' }), { now: '2026-12-19T15:00:00-03:00' });
    assert.equal(bridge.slangViolation(r1.reply), null, 'a gíria não chega ao cliente');
    assert.ok(r1.reply.includes('prefere'), 'a pergunta saiu com "prefere" no lugar');
    assert.equal(r1.ready, false);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Modelo teimoso: ignora o lembrete e repete o aviso nas 3 tentativas —
// o corte determinístico do processEvent é a última linha de defesa.
// ---------------------------------------------------------------------------
test('recesso: modelo que insiste no aviso tem o aviso cortado pelo sistema', async () => {
  const avisoSo = 'A loja está em recesso e volta dia 04/01.';
  const turns = [
    { first: replyJson('Oi! Só um aviso: a loja está em recesso de 21/12 a 03/01 e volta dia 04/01 😊 De qual cidade você é?', { product_interest: 'sofá' }) },
    { first: replyJson(avisoSo, { city: 'Umuarama', product_interest: 'sofá' }), cleaned: replyJson(avisoSo, { city: 'Umuarama', product_interest: 'sofá' }) },
  ];
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: scriptedAnthropic(turns) });
  try {
    const r1 = await bridge.processEvent(CFG, waEvent({ text: 'Oi, quero um sofá', profile_name: 'Persona Sim' }), { now: '2026-12-19T15:00:00-03:00' });
    assert.equal(bridge.recessNoticeInText(r1.reply), true, 'o primeiro aviso sai');
    assert.ok(r1.reply.includes('22/12 a 03/01') && !r1.reply.includes('21/12 a 03/01'), 'o primeiro aviso já sai na formulação precisa (a antiga é corrigida pelo sistema)');
    const r2 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Umuarama', profile_name: 'Persona Sim' }), { now: '2026-12-19T15:01:00-03:00' });
    assert.equal(bridge.recessNoticeInText(r2.reply), false, 'o aviso repetido foi cortado');
    assert.equal(r2.reply, bridge.TRUNCATION_FALLBACK_REPLY, 'reply que era SÓ o aviso vira o aceno neutro determinístico');
    assert.equal(r2.ready, false, 'a conversa segue em coleta, sem card indevido');
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------------------
// Controle — a conversa REAL da Vanda (19/12, sem repetição nenhuma):
// as PERGUNTAS e o DESFECHO são os mesmos do real (peça → ambiente →
// cidade; sem card; coleta intacta; sem trava de recesso), mas os
// turnos saem no ESTILO CURTO NOVO (correção 3, 19/12 22:05): o real
// trazia o enfeite que o Bruno mandou podar — "Cômoda é uma peça
// ótima, Vanda, ela ajuda na organização e ainda deixa o ambiente
// muito mais charmoso 😊" antes da pergunta. Aqui, frase breve +
// pergunta, visivelmente mais curto que o real.
// ---------------------------------------------------------------------------
test('controle Vanda (19/12 real): coleta e desfecho idênticos, turnos no estilo curto novo', async () => {
  const vandaEvent = (over = {}) => waEvent({
    external_contact_id: '5541900000002',
    external_conversation_id: '5541900000002',
    phone: '5541900000002',
    profile_name: 'Vanda',
    ...over,
  });
  const A2_REAL = 'Cômoda é uma peça ótima, Vanda, ela ajuda na organização e ainda deixa o ambiente muito mais charmoso 😊 Ela vai para qual ambiente: quarto, sala, entrada?';
  const A3_REAL = 'Cômoda no quarto é perfeita, Vanda! Dá pra deixar tudo organizado e ainda valorizar a decoração 😊 Me conta, de qual cidade você fala?';
  const A1 = 'Oi, Vanda, boa tarde! 😊 Que bom ter você aqui na Casa Bonita. Qual peça ou ambiente você está pensando em renovar?';
  const A2 = 'Ótimo, Vanda! 😊 Ela vai para qual ambiente: quarto, sala, entrada?';
  const A3 = 'Perfeito, Vanda! 😊 Me conta, de qual cidade você fala?';
  assert.ok(A2.length < A2_REAL.length && A3.length < A3_REAL.length, 'os turnos novos são visivelmente mais curtos que os reais');
  assert.ok(!A2.includes('ajuda na organização') && !A3.includes('valorizar a decoração'), 'o enfeite sobre o produto saiu');
  const turns = [
    { first: replyJson(A1, { name: 'Vanda' }) },
    { first: replyJson(A2, { name: 'Vanda', product_interest: 'cômoda' }) },
    { first: replyJson(A3, { name: 'Vanda', product_interest: 'cômoda', room: 'quarto' }) },
  ];
  const db = createFakeDb();
  const { restore } = installFetch({ db, anthropic: scriptedAnthropic(turns) });
  try {
    const r1 = await bridge.processEvent(CFG, vandaEvent({ text: "I'm interested. Can I learn more?oi. Boa.  Tarde" }), { now: '2026-12-19T15:20:00-03:00' });
    assert.equal(r1.reply, A1);
    assert.equal(r1.ready, false);
    const r2 = await bridge.processEvent(CFG, vandaEvent({ text: 'Que4o. Ver. Se. Tem. Uma. Comoda' }), { now: '2026-12-19T15:32:00-03:00' });
    assert.equal(r2.reply, A2);
    assert.equal(r2.ready, false);
    const r3 = await bridge.processEvent(CFG, vandaEvent({ text: 'Quarto' }), { now: '2026-12-19T16:11:00-03:00' });
    assert.equal(r3.reply, A3);
    assert.equal(r3.ready, false);
    assert.equal(db.ingestCalls.length, 0, 'nenhum card — como no real, quem recupera é o varredor');
    const conv = db.tables.crm_bridge_conversations[0];
    assert.equal(conv.status, 'collecting');
    assert.equal(conv.collected.recess_notice_sent_at, undefined, 'sem aviso de recesso, sem trava');
    assert.equal(conv.collected.product_interest, 'cômoda');
    assert.equal(conv.collected.room, 'quarto');
  } finally {
    restore();
  }
});
