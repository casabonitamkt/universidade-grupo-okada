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
  // No WhatsApp Web real a bolha citada vive dentro do elemento-envelope
  // da mensagem que a contém; as demais mensagens têm ancestrais sem id de
  // envelope. O filtro de nós de topo distingue os dois casos pelo id do
  // ancestral, não por qualquer data-id.
  const parentElement = quoted
    ? { getAttribute: name => (name === 'data-id' ? 'false_5523960000001@c.us_M1' : null), parentElement: null }
    : { getAttribute: () => null, parentElement: null };
  return {
    getAttribute: name => (name === 'data-id' ? id : null),
    parentElement,
    querySelectorAll: selector => {
      if (selector === 'span.selectable-text' && text !== null && !viaMsgText) return [{ textContent: text }];
      if (viaMsgText && text !== null && selector === '[data-testid="msg-text"]') return [{ textContent: text }];
      if (media === 'image' && selector === 'img') return [{}];
      if (media === 'video' && selector === 'video') return [{}];
      if (media === 'audio' && selector === 'audio, [data-testid="audio-play"]') return [{}];
      if (media === 'document' && selector === '[data-testid="document-thumb"], [data-testid="doc-thumb"]') return [{}];
      return [];
    },
  };
}

function loadActiveChat(nodes, { open = true } = {}) {
  const header = { querySelector: () => ({ getAttribute: () => 'Contato de teste' }), querySelectorAll: () => [] };
  const main = {
    querySelector: selector => (selector === 'header' && open ? header : null),
    querySelectorAll: selector => (selector === '[data-id]' ? nodes : []),
  };
  let listener;
  const notifications = [];
  const context = vm.createContext({
    crypto: { randomUUID: () => 'fixture-key' },
    setTimeout,
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        id: 'fixture-extension',
        onMessage: { addListener(handler) { listener = handler; } },
        sendMessage: async message => { notifications.push(message.type); },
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
    'globalThis.__t={readConversationActivity,readConversationMessages,checkIncomingNotification};})();');
  vm.runInContext(source, context);
  return { api: context.__t, listener, notifications };
}

test('activity fingerprint tracks the incoming tail of the open conversation', () => {
  const nodes = [
    msgNode('false_5523960000001@c.us_M1', { text: 'quero uma mesa' }),
    msgNode('true_5523960000001@c.us_M2', { text: 'claro' }),
    msgNode('false_5523960000001@c.us_M3', { media: 'image' }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationActivity()), {
    incoming: 2, lastIncomingId: 'false_5523960000001@c.us_M3', total: 3,
    lastId: 'false_5523960000001@c.us_M3', previousIncomingIds: ['false_5523960000001@c.us_M1'],
  });
  nodes.push(msgNode('false_5523960000001@c.us_M4', { text: 'e as cadeiras?' }));
  const next = api.readConversationActivity();
  assert.equal(next.incoming, 3);
  assert.equal(next.lastIncomingId, 'false_5523960000001@c.us_M4');
});

test('a primeira resposta invalida uma orientação criada com a conversa aberta e vazia', () => {
  const nodes = [];
  const { api, notifications } = loadActiveChat(nodes);
  const { activityHasNewIncoming } = loadGuards();
  const before = api.readConversationActivity();
  assert.deepEqual(plain(before), { incoming: 0, lastIncomingId: null, total: 0, lastId: null, previousIncomingIds: [] });
  assert.equal(loadActiveChat([], { open: false }).api.readConversationActivity(), null);

  nodes.push(msgNode('true_5523960000001@c.us_M1', { text: 'Olá' }));
  assert.equal(activityHasNewIncoming(before, api.readConversationActivity()), false);
  api.checkIncomingNotification();
  assert.deepEqual(notifications, []);

  nodes.push(msgNode('false_5523960000001@c.us_M2', { text: 'Gostaria de uma mesa' }));
  assert.equal(activityHasNewIncoming(before, api.readConversationActivity()), true);
  api.checkIncomingNotification();
  assert.deepEqual(notifications, ['okada-incoming-message']);
});

test('detecta a nova entrada quando mensagens antigas saem da janela renderizada', () => {
  const rows = [1,2,3,4].map(n => msgNode('false_5523960000001@c.us_M'+n, { text: 'Mensagem fictícia '+n }));
  const nodes = rows.slice();
  const { api, notifications } = loadActiveChat(nodes);
  const { activityHasNewIncoming } = loadGuards();
  const before = api.readConversationActivity();

  nodes.splice(2);
  assert.equal(activityHasNewIncoming(before, api.readConversationActivity()), false, 'Rolar para cima não é uma entrada nova');

  const latest = msgNode('false_5523960000001@c.us_M5', { text: 'Resposta nova do cliente' });
  nodes.splice(0, nodes.length, rows[3], latest);
  const after = api.readConversationActivity();
  assert.equal(after.incoming, 2);
  assert.equal(activityHasNewIncoming(before, after), true, 'A entrada aparece depois da última, mesmo com menos bolhas na tela');
  api.checkIncomingNotification();
  assert.deepEqual(notifications, ['okada-incoming-message']);
});

test('preserva a sugestão quando a rolagem amplia a janela para mensagens anteriores', () => {
  const rows = [1,2,3,4,5].map(n => msgNode('false_5523960000001@c.us_M'+n, { text: 'Mensagem fictícia '+n }));
  const nodes = rows.slice(2);
  const { api, notifications } = loadActiveChat(nodes);
  const { activityHasNewIncoming } = loadGuards();
  const before = api.readConversationActivity();

  nodes.splice(0, nodes.length, ...rows.slice(0,4));
  const after = api.readConversationActivity();
  assert.equal(after.incoming, 4);
  assert.equal(activityHasNewIncoming(before, after), false, 'Uma entrada já visível antes da última não é nova, mesmo com mais bolhas na tela');
  api.checkIncomingNotification();
  assert.deepEqual(notifications, []);
});

test('visible messages keep direction, kind and caption; quoted inner nodes are skipped', () => {
  const nodes = [
    msgNode('false_5523960000001@c.us_M1', { text: 'preciso de uma mesa de 3 metros' }),
    msgNode('false_5523960000001@c.us_M2', { media: 'image' }),
    msgNode('false_5523960000001@c.us_M3', { media: 'image', text: 'foto do piso' }),
    msgNode('true_5523960000001@c.us_M4', { text: 'boa tarde' }),
    msgNode('false_5523960000001@c.us_M0', { text: 'citado', quoted: true }),
    msgNode('false_5523960000001@c.us_M5', { text: 'via msg-text', viaMsgText: true }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: 'false_5523960000001@c.us_M1', direction: 'entrada', kind: 'text', body: 'preciso de uma mesa de 3 metros' },
    { id: 'false_5523960000001@c.us_M2', direction: 'entrada', kind: 'image', body: '' },
    { id: 'false_5523960000001@c.us_M3', direction: 'entrada', kind: 'image', body: 'foto do piso' },
    { id: 'true_5523960000001@c.us_M4', direction: 'saida', kind: 'text', body: 'boa tarde' },
    { id: 'false_5523960000001@c.us_M5', direction: 'entrada', kind: 'text', body: 'via msg-text' },
  ]);
});

test('the panel can pull the visible messages through the conversation-messages message', () => {
  const nodes = [msgNode('false_5523960000001@c.us_M1', { text: 'Gostaria de ver as cores disponíveis' })];
  const { listener } = loadActiveChat(nodes);
  let reply;
  listener({ type: 'okada-conversation-messages' }, { id: 'fixture-extension' }, value => { reply = value; });
  assert.deepEqual(plain(reply), {
    messages: [{ id: 'false_5523960000001@c.us_M1', direction: 'entrada', kind: 'text', body: 'Gostaria de ver as cores disponíveis' }],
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
  const filled = sanitizePlaceholders(failing, { contactName: 'Exemplo Compradora', attendantName: 'Consultora Modelo' });
  assert.equal(filled.startsWith('Olá, Exemplo! Sou Consultora da Casa Bonita.'), true);
  assert.equal(filled.includes('['), false);
  const anonymous = sanitizePlaceholders(failing, { contactName: 'Exemplo Compradora' });
  assert.equal(anonymous.startsWith('Olá, Exemplo! Sou da Casa Bonita.'), true);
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
    { display_name: 'Exemplo Compradora', stage: 'novo' },
    [
      { id: 'm2', direction: 'entrada', kind: 'image', body: '' },
      { id: 'm1', direction: 'entrada', kind: 'text', body: 'quero uma mesa de 3 metros com tampo de madeira' },
    ],
    { purpose: 'resposta', question: '', attendantName: 'Consultora Modelo' });
  assert.match(briefing, /Cliente: Exemplo Compradora/);
  assert.match(briefing, /Consultor que está atendendo: Consultora Modelo/);
  assert.match(briefing, /Nunca escreva marcadores entre colchetes/);
  assert.match(briefing, /O cliente já escreveu nesta conversa/);
  assert.match(briefing, /mesa de 3 metros/);
});

// ---------- panel.js: wiring of the two fixes ----------

function invalidationHarness(){
  const panel=read('panel.js');
  const start=panel.indexOf('async function invalidateStaleDrafts(');
  const end=panel.indexOf('\n}',start)+2;
  const waitStart=panel.indexOf('function waitForLiveHistory(');
  const waitEnd=panel.indexOf('\n}',waitStart)+2;
  const messages=panel.match(/^const (?:live|manual)SyncMessage=.*;$/gm);
  assert.ok(start>=0&&end>start&&waitStart>=0&&waitEnd>waitStart&&messages?.length===2);
  const statuses={contact:{value:'contato-a'},status:{},'live-status':{}};
  const reads=[];
  const context=vm.createContext({
    session:{userId:'conta-ficticia'},
    draftActivity:null,
    liveActivity:null,
    historyAwaitingSync:new Map(),
    $:id=>statuses[id],
    readSelectedActivity:()=>new Promise(resolve=>reads.push(resolve)),
    activityHasNewIncoming:loadGuards().activityHasNewIncoming,
    clearResult(){context.draftActivity=null;},
    clearLiveAdvice(){context.liveActivity=null;},
  });
  vm.runInContext([...messages,panel.slice(waitStart,waitEnd),panel.slice(start,end)].join('\n'),context);
  return {context,statuses,reads};
}

test('verificação antiga não descarta o rascunho da conversa selecionada depois',async()=>{
  const {context,statuses,reads}=invalidationHarness();
  context.draftActivity={contactId:'contato-a',activity:{incoming:1,lastIncomingId:'a1'}};
  const finding=context.invalidateStaleDrafts();

  statuses.contact.value='contato-b';
  const current={contactId:'contato-b',activity:{incoming:1,lastIncomingId:'b1'}};
  context.draftActivity=current;
  reads[0]({incoming:2,lastIncomingId:'a2'});
  await finding;

  assert.equal(context.draftActivity,current);
  assert.equal(statuses.status.textContent,undefined);
});

test('verificação antiga não descarta uma nova sugestão ao vivo do mesmo contato',async()=>{
  const {context,statuses,reads}=invalidationHarness();
  context.liveActivity={contactId:'contato-a',activity:{incoming:1,lastIncomingId:'a1'}};
  const finding=context.invalidateStaleDrafts();

  const current={contactId:'contato-a',activity:{incoming:1,lastIncomingId:'a2'},latestIncoming:'resposta-a2'};
  context.liveActivity=current;
  reads[0]({incoming:2,lastIncomingId:'a3'});
  await finding;

  assert.equal(context.liveActivity,current);
  assert.equal(statuses['live-status'].textContent,undefined);

  const nextCheck=context.invalidateStaleDrafts();
  reads[1]({incoming:2,lastIncomingId:'a3'});
  await nextCheck;
  assert.equal(context.liveActivity,null);
  assert.equal(context.historyAwaitingSync.get('contato-a'),'resposta-a2');
  assert.match(statuses['live-status'].textContent,/Sugestão descartada/);
});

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
