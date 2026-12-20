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
// conversa da Vanda (mesmo dia, sem repetição) é o controle: o
// comportamento dela NÃO pode mudar em nada.
// Harness 100% simulado, mesmo recorte de tests/ponte-tour-recesso.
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
// Fixture REAL — a conversa do Luiz, turno a turno: o aviso sai 1×, o
// "novo ou troca" não passa de 2× (na prática, a regeneração o corta já
// na repetição) e o card nasce para a consultora no fim, como no real.
// ---------------------------------------------------------------------------
test('fixture Luiz (19/12 real): aviso de recesso 1×, "novo ou troca" sem repetição, card no fim', async () => {
  const turns = [
    {
      first: replyJson("Hi, Luiz! Welcome to Casa Bonita 😊 I'd love to help you with that. What piece or space are you looking for? (Se preferir, podemos conversar em português também!)", {}),
    },
    {
      first: replyJson('Oi, Luiz, boa tarde! 😊 Somos sim, a Casa Bonita fica em Umuarama-PR. Você é de Umuarama mesmo ou de outra cidade?', {}),
    },
    {
      first: replyJson('Que delícia, Luiz! A poltrona do papai é aquela peça pensada pro descanso, de ficar horas lendo ou vendo TV 😊 Ela vai ser para um ambiente novo ou você quer trocar alguma poltrona que já tem?', { product_interest: 'poltrona do papai' }),
    },
    {
      first: replyJson('Curitiba, que legal, Luiz! 😊 E que estilo você curte pra essa poltrona: algo mais clássico, moderno, aconchegante? Se tiver uma foto de referência, pode me mandar também.', { city: 'Curitiba', product_interest: 'poltrona do papai' }),
    },
    {
      // Turno real das 14:39: aviso de recesso (1ª vez, legítimo) +
      // repetição do "ambiente novo ou troca" — a guarda regenera e a
      // versão limpa mantém o aviso e corta a pergunta repetida.
      first: replyJson(LUIZ_A5, { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
      cleaned: replyJson('Luiz, só um aviso: semana que vem a loja está em recesso (21/12 a 03/01) e volta dia 04/01 com a Troca de Mostruário, a pronta entrega e envio para todo o Brasil 😊 Deixo seu atendimento organizado para a consultora te chamar na volta.', { city: 'Curitiba', product_interest: 'poltrona do papai', purchase_timing: 'semana que vem' }),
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
    const r4 = await bridge.processEvent(CFG, waEvent({ text: 'Sou de Curitiba' }), at('14:34'));
    assert.equal(r4.ready, false);
    const r5 = await bridge.processEvent(CFG, waEvent({ text: 'Semana que vem vou estar aí' }), at('14:39'));
    assert.equal(r5.ready, false);
    assert.equal(bridge.recessNoticeInText(r5.reply), true, 'o PRIMEIRO aviso de recesso sai normalmente');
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
// cada resposta final é EXATAMENTE a que o modelo deu, sem card, sem
// trava de recesso, coleta intacta. O que não pode quebrar, não quebra.
// ---------------------------------------------------------------------------
test('controle Vanda (19/12 real): comportamento idêntico ao de antes da correção', async () => {
  const vandaEvent = (over = {}) => waEvent({
    external_contact_id: '5541900000002',
    external_conversation_id: '5541900000002',
    phone: '5541900000002',
    profile_name: 'Vanda',
    ...over,
  });
  const A1 = 'Oi, Vanda, boa tarde! 😊 Que bom ter você aqui na Casa Bonita. Vou te ajudar com prazer! Me conta, qual peça ou ambiente você está pensando em renovar?';
  const A2 = 'Cômoda é uma peça ótima, Vanda, ela ajuda na organização e ainda deixa o ambiente muito mais charmoso 😊 Ela vai para qual ambiente: quarto, sala, entrada?';
  const A3 = 'Cômoda no quarto é perfeita, Vanda! Dá pra deixar tudo organizado e ainda valorizar a decoração 😊 Me conta, de qual cidade você fala?';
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
