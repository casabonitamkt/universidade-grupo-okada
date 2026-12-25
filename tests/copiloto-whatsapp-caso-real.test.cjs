const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

// =====================================================================
// Reprodução controlada do caso real de 21/12/2026 (homologação):
// - cenário 9A: conversa seguida pelo telefone cadastrado (número do
//   Bruno), histórico sincronizado no CRM com a fala do cliente;
// - cenário 9B: conversa vinculada manualmente (número particular do
//   Thiago), lead da contraparte SEM histórico no CRM (provado no banco:
//   0 mensagens) e as mensagens do cenário visíveis no WhatsApp;
// - cenário 10: rascunho pronto + mensagem nova do aparador na mesma
//   conversa → a cópia tem que ser recusada;
// - a geração das 16:33: sem contexto de nenhuma fonte, saiu genérica e
//   foi registrada como historico_crm — o vazio agora bloqueia.
// =====================================================================

const scenarioText = 'Olá, boa tarde, sou de Umuarama PR, preciso de uma mesa de 3 metros com tampo de vidro e pintura em laca bege, com 8 cadeiras em madeira com couro sintético marrom, e decorações tipo vaso, esculturas, centros de mesa';
const aparadorText = 'Ah, esqueci de falar: também quero um aparador para a entrada';
const counterpartLead = { id: 'lead-contraparte', phone: '5544999936434', display_name: '[TESTE MUSE] Contraparte Homologação', stage: 'novo' };

// ---------- active-chat.js com o DOM real: envelope dentro de envelope ----------
// No WhatsApp Web de verdade, o elemento com o data-id da mensagem fica
// dentro de uma casca que repete o mesmo data-id (e de contêineres com
// data-id próprios). A fixture antiga modelava os nós sem nenhum
// ancestral com data-id — estrutura que a página real não tem, e contra a
// qual o filtro antigo retornava a lista vazia.

function domNode(id, { text = null, media = null, thumbnail = false, parent = null } = {}) {
  return {
    getAttribute: name => (name === 'data-id' ? id : null),
    parentElement: parent,
    querySelectorAll: selector => {
      if (selector === 'span.selectable-text' && text !== null) return [{ textContent: text }];
      if ((media === 'image' || thumbnail) && selector === 'img') return [{}];
      if (media === 'video' && selector === 'video') return [{}];
      if (media === 'audio' && selector === 'audio, [data-testid="audio-play"]') return [{}];
      if (media === 'document' && selector === '[data-testid="document-thumb"], [data-testid="doc-thumb"]') return [{}];
      return [];
    },
  };
}

function buildRealConversation() {
  const container = domNode('painel-da-conversa');
  const all = [container];
  const addMessage = (id, options) => {
    const wrapper = domNode(id, { ...options, parent: container });
    const inner = domNode(id, { parent: wrapper });
    all.push(wrapper, inner);
    return wrapper;
  };
  addMessage('false_5544987654321@c.us_M1', { text: scenarioText });
  const imageWrapper = addMessage('false_5544987654321@c.us_M2', { media: 'image' });
  // Mensagem citada dentro da bolha da imagem: envelope próprio, aninhado.
  all.push(domNode('false_5544987654321@c.us_M0', { text: 'citado', parent: imageWrapper }));
  addMessage('true_5544987654321@c.us_M3', { text: 'Boa tarde! Só um instante.' });
  return all;
}

function loadActiveChat(nodes) {
  const main = {
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-id]' ? nodes : []),
  };
  const context = vm.createContext({
    crypto: { randomUUID: () => 'fixture-key' },
    setTimeout,
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        id: 'fixture-extension',
        onMessage: { addListener() {} },
        sendMessage: async () => {},
      },
    },
    document: {
      documentElement: {},
      querySelector: selector => (selector === '#main' ? main : null),
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  const source = read('active-chat.js').replace(/\}\)\(\);\s*$/,
    'globalThis.__t={readConversationActivity,readConversationMessages};})();');
  vm.runInContext(source, context);
  return context.__t;
}

test('DOM real aninhado: as mensagens visíveis são lidas, com direção e tipo', () => {
  const api = loadActiveChat(buildRealConversation());
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: 'false_5544987654321@c.us_M1', direction: 'entrada', kind: 'text', body: scenarioText },
    { id: 'false_5544987654321@c.us_M2', direction: 'entrada', kind: 'image', body: '' },
    { id: 'true_5544987654321@c.us_M3', direction: 'saida', kind: 'text', body: 'Boa tarde! Só um instante.' },
  ]);
});

test('DOM real aninhado: a impressão digital da conversa enxerga a cauda de entrada', () => {
  const api = loadActiveChat(buildRealConversation());
  assert.deepEqual(plain(api.readConversationActivity()), {
    incoming: 2, lastIncomingId: 'false_5544987654321@c.us_M2', total: 3,
    lastId: 'true_5544987654321@c.us_M3', previousIncomingIds: ['false_5544987654321@c.us_M1'],
  });
});

// ---------- panel.js: decisão de fonte, briefing e auditoria ----------

function loadPanelHelpers() {
  const source = read('panel.js');
  const start = source.indexOf('const instruction=');
  const end = source.indexOf('async function loadContacts');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    chrome: { storage: { session: {}, local: {} } }, navigator: { locks: {} },
  });
  vm.runInContext(source.slice(start, end)
    + '\nglobalThis.__t={decideGenerationContext,buildBriefing,buildGenerationRecord,assessGenerationContext,activityHasNewIncoming};', context);
  return context.__t;
}

test('o contexto visível distingue a resposta atual do texto e da foto citados', () => {
  const id = 'false_5544987654321@c.us_RESPOSTA';
  const reply = domNode(id);
  const currentContent = domNode(id, { parent: reply });
  const quote = domNode('true_5544987654321@c.us_CITADA', { parent: currentContent });
  const citedText = { textContent: 'A opção anterior é azul.', parentElement: quote };
  const citedImage = { parentElement: quote };
  const currentText = { textContent: 'Pode mandar em bege?', parentElement: currentContent };
  reply.querySelectorAll = selector => {
    if (selector === 'span.selectable-text') return [citedText, currentText];
    if (selector === 'img') return [citedImage];
    return [];
  };
  reply.querySelector = selector => reply.querySelectorAll(selector)[0] || null;
  const messages = plain(loadActiveChat([reply, currentContent, quote]).readConversationMessages());
  assert.deepEqual(messages, [{ id, direction: 'entrada', kind: 'text', body: 'Pode mandar em bege?' }]);
  const { buildBriefing } = loadPanelHelpers();
  const briefing = buildBriefing(counterpartLead, messages);
  assert.match(briefing, /Cliente: Pode mandar em bege/);
  assert.doesNotMatch(briefing, /A opção anterior é azul|O cliente já enviou uma imagem/);
});

test('o documento com miniatura continua como documento no contexto visível do WhatsApp', () => {
  const id = 'false_5544987654321@c.us_M4';
  const document = domNode(id, { media: 'document', thumbnail: true, text: 'Segue o projeto do ambiente' });
  const received = plain(loadActiveChat([document]).readConversationMessages());
  assert.deepEqual(received, [{ id, direction: 'entrada', kind: 'document', body: 'Segue o projeto do ambiente' }]);
  const { decideGenerationContext, buildBriefing } = loadPanelHelpers();
  const decision = decideGenerationContext([], received);
  assert.equal(decision.source, 'mensagens_visiveis');
  const briefing = buildBriefing(counterpartLead, decision.messages);
  assert.match(briefing, /\[Mídia: document\] Segue o projeto do ambiente/);
  assert.doesNotMatch(briefing, /O cliente já enviou uma imagem/);
});

// Mensagens no formato do painel (mais novas primeiro), como vêm do
// histórico sincronizado e das mensagens visíveis já invertidas.
const visibleNewestFirst = [
  { id: 'false_5544987654321@c.us_M2', direction: 'entrada', kind: 'image', body: '' },
  { id: 'false_5544987654321@c.us_M1', direction: 'entrada', kind: 'text', body: scenarioText },
];
const crmHistoryNewestFirst = [
  { id: 'crm-2', direction: 'entrada', kind: 'image', body: '' },
  { id: 'crm-1', direction: 'entrada', kind: 'text', body: scenarioText },
];

test('cenário 9A (conversa seguida, histórico no CRM): fonte historico_crm e briefing ancorado', () => {
  const { decideGenerationContext, buildBriefing, buildGenerationRecord } = loadPanelHelpers();
  const decision = decideGenerationContext(crmHistoryNewestFirst, null);
  assert.equal(decision.blocked, false);
  assert.equal(decision.source, 'historico_crm');
  const briefing = buildBriefing(counterpartLead, decision.messages,
    { purpose: 'resposta', question: '', attendantName: 'Thiago Gomes' });
  assert.match(briefing, /mesa de 3 metros/);
  assert.match(briefing, /O cliente já escreveu nesta conversa/);
  assert.doesNotMatch(briefing, /Histórico indisponível/);
  const record = buildGenerationRecord({
    consultantId: 'user-1', contact: counterpartLead, purpose: 'resposta',
    kind: 'orientacao_manual', suggestion: 'Mensagem para WhatsApp: ...',
    contextSource: decision.source, conversationKey: 'ctx-9a',
  });
  assert.equal(record.action_payload.context_source, 'historico_crm');
  assert.equal(record.outcome, 'gerada');
});

test('cenário 9B (vínculo manual, histórico vazio): fonte mensagens_visiveis e briefing ancorado', () => {
  const { decideGenerationContext, buildBriefing, buildGenerationRecord } = loadPanelHelpers();
  // O lead da contraparte tinha 0 mensagens no CRM — provado no banco.
  const decision = decideGenerationContext([], visibleNewestFirst);
  assert.equal(decision.blocked, false);
  assert.equal(decision.source, 'mensagens_visiveis');
  const briefing = buildBriefing(counterpartLead, decision.messages,
    { purpose: 'resposta', question: '', attendantName: 'Thiago Gomes' });
  assert.match(briefing, /mesa de 3 metros/);
  assert.match(briefing, /O cliente já escreveu nesta conversa/);
  assert.doesNotMatch(briefing, /Histórico indisponível/);
  const record = buildGenerationRecord({
    consultantId: 'user-1', contact: counterpartLead, purpose: 'resposta',
    kind: 'orientacao_manual', suggestion: 'Mensagem para WhatsApp: ...',
    contextSource: decision.source, conversationKey: 'manual:5544987654321',
  });
  assert.equal(record.action_payload.context_source, 'mensagens_visiveis');
  assert.equal(record.action_payload.conversation_key, 'manual:5544987654321');
});

test('o vazio das 16:33 agora bloqueia e o registro diz indisponivel, nunca historico_crm', () => {
  const { decideGenerationContext, buildGenerationRecord } = loadPanelHelpers();
  for (const visible of [null, undefined, []]) {
    const decision = decideGenerationContext([], visible);
    assert.equal(decision.blocked, true);
    assert.equal(decision.source, 'indisponivel');
  }
  const record = buildGenerationRecord({
    consultantId: 'user-1', contact: counterpartLead, purpose: 'resposta',
    kind: 'orientacao_manual', suggestion: '', contextSource: 'indisponivel',
    conversationKey: null, outcome: 'bloqueada_sem_contexto',
  });
  assert.equal(record.outcome, 'bloqueada_sem_contexto');
  assert.equal(record.action_payload.context_source, 'indisponivel');
});

test('seleção manual sem vínculo e sem conversa lida cai no mesmo bloqueio, não na saudação', () => {
  const { decideGenerationContext } = loadPanelHelpers();
  // Sem vínculo, readWhatsAppMessages devolve null: é o ramo bloqueado.
  assert.equal(decideGenerationContext([], null).blocked, true);
});

test('conversa "(Eu)" do caso real: as falas do cenário como saída são bloqueadas', () => {
  const { assessGenerationContext } = loadPanelHelpers();
  const selfChat = [
    { id: 'true_5544999999999@c.us_M2', direction: 'saida', kind: 'text', body: aparadorText },
    { id: 'true_5544999999999@c.us_M1', direction: 'saida', kind: 'text', body: scenarioText },
  ];
  assert.deepEqual({ ...assessGenerationContext(selfChat) },
    { blocked: true, reason: 'sem-mensagem-de-cliente' });
});

// ---------- cenário 10: a mensagem do aparador invalida o rascunho ----------

function loadCopyHelpers() {
  const source = read('panel.js');
  const start = source.indexOf('function redact');
  const end = source.indexOf('function clearLiveAdvice');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    chrome: { storage: { session: {}, local: {} } }, navigator: { locks: {} },
  });
  vm.runInContext(source.slice(start, end)
    + '\nglobalThis.__t={commercialHistoryKey,visibleDraftStale};', context);
  return context.__t;
}

test('cenário 10 completo: gerar do 9B, chegar o aparador, e a cópia fica recusada', () => {
  const panel = loadPanelHelpers();
  const copy = loadCopyHelpers();
  const decision = panel.decideGenerationContext([], visibleNewestFirst);
  assert.equal(decision.source, 'mensagens_visiveis');
  const storedHistory = copy.commercialHistoryKey(counterpartLead, decision.messages);
  // A conversa relida sem mudança: cópia liberada.
  assert.equal(copy.visibleDraftStale(counterpartLead, storedHistory, visibleNewestFirst), false);
  // Chega a mensagem nova do aparador (mais nova primeiro, como o painel lê).
  const afterAparador = [
    { id: 'false_5544987654321@c.us_M4', direction: 'entrada', kind: 'text', body: aparadorText },
    ...visibleNewestFirst,
  ];
  assert.equal(copy.visibleDraftStale(counterpartLead, storedHistory, afterAparador), true);
  // E a impressão digital da conversa aberta acusa a mesma mensagem nova.
  const api = loadActiveChat(buildRealConversation());
  const baseline = api.readConversationActivity();
  const nodes = buildRealConversation();
  const container = nodes[0];
  const wrapper = domNode('false_5544987654321@c.us_M4', { text: aparadorText, parent: container });
  nodes.push(wrapper, domNode('false_5544987654321@c.us_M4', { parent: wrapper }));
  const current = loadActiveChat(nodes).readConversationActivity();
  assert.equal(panel.activityHasNewIncoming(baseline, current), true);
});

test('cenário 10: conversa impossível de reler também bloqueia a cópia', () => {
  const copy = loadCopyHelpers();
  const storedHistory = copy.commercialHistoryKey(counterpartLead, visibleNewestFirst);
  assert.equal(copy.visibleDraftStale(counterpartLead, storedHistory, null), true);
  assert.equal(copy.visibleDraftStale(counterpartLead, storedHistory, undefined), true);
});

// ---------- fiação das correções no painel ----------

test('o fluxo de geração decide a fonte, bloqueia o vazio e registra a tentativa', () => {
  const panel = read('panel.js');
  const start = panel.indexOf("$('generate').addEventListener");
  const end = panel.indexOf("$('draft').addEventListener");
  assert.ok(start >= 0 && end > start);
  const handler = panel.slice(start, end);
  assert.match(handler, /decideGenerationContext\(historyMessages,null\)/);
  assert.match(handler, /decideGenerationContext\(\[\],visible\)/);
  assert.match(handler, /contextDecision\.blocked/);
  assert.match(handler, /noVisibleContextWarning/);
  assert.match(handler, /contextSource:'indisponivel'/);
  assert.match(handler, /outcome:'bloqueada_sem_contexto'/);
  assert.match(handler, /contextSource:messagesFromWhatsApp\?'mensagens_visiveis':'historico_crm'/);
});

test('o vínculo manual persiste na sessão e é restaurado ao abrir o painel', () => {
  const panel = read('panel.js');
  const linkStart = panel.indexOf("$('link-chat').addEventListener");
  const linkEnd = panel.indexOf("$('unlink-chat').addEventListener");
  const handler = panel.slice(linkStart, linkEnd);
  const assignAt = handler.indexOf('manualChatLink={contactId:contact.id,phone:contactPhoneKey(chat.phone)}');
  const persistAt = handler.indexOf('persistManualChatLink(active)');
  assert.ok(assignAt >= 0 && persistAt > assignAt);
  assert.match(panel, /okadaManualChatLink:/);
  assert.match(panel, /await restoreManualChatLink\(credentials\)/);
});

test('a cópia usa a trava fail-closed para rascunhos das mensagens visíveis', () => {
  const panel = read('panel.js');
  const start = panel.indexOf("$('copy').addEventListener");
  const end = panel.indexOf('function extractDraft');
  assert.ok(start >= 0 && end > start);
  const handler = panel.slice(start, end);
  assert.match(handler, /visibleDraftStale\(contact,history,messages\)/);
  assert.match(handler, /Não consegui reler a conversa aberta no WhatsApp/);
});

test('cenário 8: trocar de conversa com rascunho aberto limpa o rascunho', () => {
  const panel = read('panel.js');
  assert.match(panel, /message\?\.type==='okada-selection-changing'\)hidePreviousConversation\(\)/);
  const start = panel.indexOf('function hidePreviousConversation');
  const end = panel.indexOf('chrome.runtime?.onMessage', start);
  assert.ok(start >= 0 && end > start);
  const body = panel.slice(start, end);
  assert.match(body, /clearResult\(\)/);
  assert.match(body, /resetLive\(\)/);
});

test('a versão de homologação é a 0.3.78', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, '0.3.78');
});
