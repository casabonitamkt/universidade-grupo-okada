const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

// ---------- active-chat.js: activity fingerprint and visible messages ----------

function msgNode(id, { text = null, media = null, quoted = false, viaMsgText = false } = {}) {
  return {
    getAttribute: name => (name === 'data-id' ? id : null),
    parentElement: { closest: () => (quoted ? {} : null) },
    querySelectorAll: selector =>
      selector === 'span.selectable-text' && text !== null && !viaMsgText ? [{ textContent: text }] : [],
    querySelector: selector => {
      if (viaMsgText && text !== null && selector === '[data-testid="msg-text"]') return { textContent: text };
      if (media === 'image' && selector === 'img') return {};
      if (media === 'video' && selector === 'video') return {};
      if (media === 'audio' && selector === 'audio, [data-testid="audio-play"]') return {};
      if (media === 'document' && selector === '[data-testid="document-thumb"], [data-testid="doc-thumb"]') return {};
      return null;
    },
  };
}

function loadActiveChat(nodes) {
  const main = {
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-id]' ? nodes : []),
  };
  let listener;
  const context = vm.createContext({
    crypto: { randomUUID: () => 'fixture-key' },
    setTimeout,
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        id: 'fixture-extension',
        onMessage: { addListener(handler) { listener = handler; } },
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
  return { api: context.__t, listener };
}

test('activity fingerprint tracks the incoming tail of the open conversation', () => {
  const nodes = [
    msgNode('false_5544999999999@c.us_M1', { text: 'quero uma mesa' }),
    msgNode('true_5544999999999@c.us_M2', { text: 'claro' }),
    msgNode('false_5544999999999@c.us_M3', { media: 'image' }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationActivity()), {
    incoming: 2, lastIncomingId: 'false_5544999999999@c.us_M3', total: 3,
    lastId: 'false_5544999999999@c.us_M3',
  });
  nodes.push(msgNode('false_5544999999999@c.us_M4', { text: 'e as cadeiras?' }));
  const next = api.readConversationActivity();
  assert.equal(next.incoming, 3);
  assert.equal(next.lastIncomingId, 'false_5544999999999@c.us_M4');
});

test('visible messages keep direction, kind and caption; quoted inner nodes are skipped', () => {
  const nodes = [
    msgNode('false_5544999999999@c.us_M1', { text: 'preciso de uma mesa de 3 metros' }),
    msgNode('false_5544999999999@c.us_M2', { media: 'image' }),
    msgNode('false_5544999999999@c.us_M3', { media: 'image', text: 'foto do piso' }),
    msgNode('true_5544999999999@c.us_M4', { text: 'boa tarde' }),
    msgNode('false_5544999999999@c.us_M0', { text: 'citado', quoted: true }),
    msgNode('false_5544999999999@c.us_M5', { text: 'via msg-text', viaMsgText: true }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: 'false_5544999999999@c.us_M1', direction: 'entrada', kind: 'text', body: 'preciso de uma mesa de 3 metros' },
    { id: 'false_5544999999999@c.us_M2', direction: 'entrada', kind: 'image', body: '' },
    { id: 'false_5544999999999@c.us_M3', direction: 'entrada', kind: 'image', body: 'foto do piso' },
    { id: 'true_5544999999999@c.us_M4', direction: 'saida', kind: 'text', body: 'boa tarde' },
    { id: 'false_5544999999999@c.us_M5', direction: 'entrada', kind: 'text', body: 'via msg-text' },
  ]);
});

test('the panel can pull the visible messages through the conversation-messages message', () => {
  const nodes = [msgNode('false_5544999999999@c.us_M1', { text: 'sou de Umuarama' })];
  const { listener } = loadActiveChat(nodes);
  let reply;
  listener({ type: 'okada-conversation-messages' }, { id: 'fixture-extension' }, value => { reply = value; });
  assert.deepEqual(plain(reply), {
    messages: [{ id: 'false_5544999999999@c.us_M1', direction: 'entrada', kind: 'text', body: 'sou de Umuarama' }],
  });
});

// ---------- panel.js helpers: staleness rule and placeholder cleanup ----------

function loadGuards() {
  const source = read('panel.js');
  const start = source.indexOf('function activityHasNewIncoming');
  const end = source.indexOf('function buildBriefing');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(source.slice(start, end)
    + '\nmodule.exports={activityHasNewIncoming,sanitizePlaceholders,firstNameOf};', context);
  return context.module.exports;
}

test('a new incoming message after generation marks the draft stale', () => {
  const { activityHasNewIncoming } = loadGuards();
  const base = { incoming: 2, lastIncomingId: 'false_X_M3', total: 3, lastId: 'false_X_M3' };
  assert.equal(activityHasNewIncoming(base, { ...base }), false);
  assert.equal(activityHasNewIncoming(base,
    { incoming: 3, lastIncomingId: 'false_X_M4', total: 4, lastId: 'false_X_M4' }), true);
  // First client reply after a draft written before any incoming message.
  assert.equal(activityHasNewIncoming(
    { incoming: 0, lastIncomingId: null, total: 1, lastId: 'true_X_M1' },
    { incoming: 1, lastIncomingId: 'false_X_M2', total: 2, lastId: 'false_X_M2' }), true);
  // Scrolling up shrinks the rendered window: not a new message.
  assert.equal(activityHasNewIncoming(base,
    { incoming: 1, lastIncomingId: 'false_X_M1', total: 2, lastId: 'false_X_M1' }), false);
  assert.equal(activityHasNewIncoming(null, base), false);
  assert.equal(activityHasNewIncoming(base, null), false);
});

test('suggestions never keep raw [nome] or [seu nome] placeholders', () => {
  const { sanitizePlaceholders } = loadGuards();
  const failing = 'Olá, [nome]! Sou [seu nome] da Casa Bonita. Para indicar a melhor solução, você está buscando um projeto completo para o seu espaço ou só um móvel específico?';
  const filled = sanitizePlaceholders(failing, { contactName: 'Bruno Colamzi', attendantName: 'Thiago Gomes' });
  assert.equal(filled.startsWith('Olá, Bruno! Sou Thiago da Casa Bonita.'), true);
  assert.equal(filled.includes('['), false);
  const anonymous = sanitizePlaceholders(failing, { contactName: 'Bruno Colamzi' });
  assert.equal(anonymous.startsWith('Olá, Bruno! Sou da Casa Bonita.'), true);
  assert.equal(anonymous.includes('['), false);
  assert.equal(sanitizePlaceholders('Veja [endereço] e [nome]', { contactName: 'Ana' }), 'Veja e Ana');
});

// ---------- panel.js: briefing uses the client message and real names ----------

function loadBriefing() {
  const source = read('panel.js');
  const start = source.indexOf('const instruction=');
  const end = source.indexOf('async function loadContacts');
  assert.ok(start >= 0 && end > start);
  const slice = source.slice(start, end) + '\nglobalThis.__t={buildBriefing};';
  const context = vm.createContext({ chrome: { storage: { session: {}, local: {} } }, navigator: { locks: {} } });
  vm.runInContext(slice, context);
  return context;
}

test('briefing answers the substantive client message instead of reopening generically', () => {
  const context = loadBriefing();
  const briefing = context.__t.buildBriefing(
    { display_name: 'Bruno Colamzi', stage: 'novo' },
    [
      { id: 'm2', direction: 'entrada', kind: 'image', body: '' },
      { id: 'm1', direction: 'entrada', kind: 'text', body: 'sou de Umuarama, preciso de uma mesa de 3 metros com tampo de vidro e 8 cadeiras' },
    ],
    { purpose: 'resposta', question: '', attendantName: 'Thiago Gomes' });
  assert.match(briefing, /Cliente: Bruno Colamzi/);
  assert.match(briefing, /Consultor que está atendendo: Thiago Gomes/);
  assert.match(briefing, /Nunca escreva marcadores entre colchetes/);
  assert.match(briefing, /O cliente já escreveu nesta conversa/);
  assert.match(briefing, /mesa de 3 metros/);
});

// ---------- panel.js: wiring of the two fixes ----------

test('panel blocks the copy and discards drafts when the conversation moves on', () => {
  const panel = read('panel.js');
  assert.match(panel, /okada-conversation-messages/);
  assert.match(panel, /activityHasNewIncoming\(draftActivity\.activity,currentActivity\)/);
  assert.match(panel, /activityHasNewIncoming\(liveActivity\.activity,currentActivity\)/);
  assert.match(panel, /Chegou uma mensagem nova nesta conversa depois que a orientação foi gerada/);
  assert.match(panel, /Rascunho descartado: chegou uma mensagem nova nesta conversa/);
  assert.match(panel, /sanitizePlaceholders\(rawAnalysis/);
  assert.match(panel, /sanitizePlaceholders\(rawAdvice/);
});
