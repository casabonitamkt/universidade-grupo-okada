const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// =====================================================================
// Correção 0.3.77 — leitura das mensagens visíveis SEM envelope
// true_/false_.
//
// Evidência ao vivo (24/12/2026, extensão 0.3.76, 3 conversas):
//   {"status":"no-phone","header":true,"titleCandidates":2,
//    "headerLinks":0,"messageIds":10,"envelopeIds":0,
//    "probeStatus":"close_requested","selectedRows":1}
// O DOM atual expõe as mensagens em elementos com data-id, mas NENHUM
// casa o prefixo de envelope que messageNodes exigia — por isso
// readConversationMessages voltava vazio e o Gerar recusava com "as
// mensagens visíveis desta conversa não foram lidas".
//
// Modelo de DOM adotado (lastro):
// - O data-id sem prefixo carrega o id do chat na mesma posição que a
//   regex de identidade de readActiveChat já aceita com o prefixo
//   OPCIONAL (active-chat.js, remoteIds): "<chat-id>_<stanza>".
// - A direção vem das classes message-in (recebida) / message-out
//   (enviada) que o WhatsApp Web põe no elemento da mensagem ou em
//   descendente/ancestral dele — o sinal que os parsers externos do
//   WhatsApp Web sempre usaram para autoria. Sem ocorrência, ou com
//   ocorrências conflitantes, a direção é indeterminável: o item NÃO
//   é lido (fail-closed). Grupo (@g.us), broadcast e newsletter ficam
//   fora: direção sozinha não determina autor nesses chats.
// =====================================================================

const folder = process.env.COPILOTO_EXT_DIR
  || path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const CHAT = '5544987654321@c.us';
const pid = stanza => `${CHAT}_${stanza}`;

// Nó falso de mensagem. cls = classe no próprio elemento; bubbleCls =
// classe num DESCENDENTE (a bolha dentro da linha da mensagem);
// parentCls = classe num ANCESTRAL (a bolha que envolve o data-id).
function msgNode(id, { text = null, media = null, cls = '', bubbleCls = '', parent = null } = {}) {
  return {
    parentElement: parent,
    getAttribute: name => (name === 'data-id' ? id : name === 'class' ? (cls || null) : null),
    querySelectorAll: selector => {
      if (selector === 'span.selectable-text' && text !== null) return [{ textContent: text }];
      if (selector === '.message-in, .message-out' && bubbleCls) {
        return [{ getAttribute: name => (name === 'class' ? bubbleCls : null) }];
      }
      return [];
    },
    querySelector: selector => {
      if (media === 'image' && selector === 'img') return {};
      if (media === 'video' && selector === 'video') return {};
      if (media === 'audio' && selector === 'audio, [data-testid="audio-play"]') return {};
      if (media === 'document' && selector === '[data-testid="document-thumb"], [data-testid="doc-thumb"]') return {};
      return null;
    },
  };
}

function containerNode(id = 'painel-da-conversa', cls = '') {
  return {
    parentElement: null,
    getAttribute: name => (name === 'data-id' ? id : name === 'class' ? (cls || null) : null),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
}

function loadActiveChat(nodes, { withHeader = true } = {}) {
  const header = { querySelector: () => null, querySelectorAll: () => [] };
  const main = {
    querySelector: selector => (selector === 'header' && withHeader ? header : null),
    querySelectorAll: selector => {
      if (selector === '[data-id]') return nodes;
      if (selector === '[data-id^="true_"], [data-id^="false_"]') {
        return nodes.filter(node => /^(?:true|false)_/.test(node.getAttribute('data-id') || ''));
      }
      return [];
    },
    contains: () => true,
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
      body: {},
      querySelector: selector => (selector === '#main' ? main : null),
      querySelectorAll: () => [],
      addEventListener() {},
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const source = read('active-chat.js').replace(/\}\)\(\);\s*$/,
    'globalThis.__t={readConversationActivity,readConversationMessages,readChatDiagnostic};})();');
  vm.runInContext(source, context);
  return { api: context.__t, listener };
}

// Conversa na forma do diagnóstico ao vivo: contêiner + linhas com
// data-id "<chat>_<stanza>", NENHUM envelope true_/false_.
function buildLiveConversation() {
  const container = containerNode();
  return [
    container,
    msgNode(pid('M1'), { text: 'preciso de uma mesa de 3 metros', cls: 'message-in', parent: container }),
    msgNode(pid('M2'), { text: 'Boa tarde! Só um instante.', bubbleCls: 'message-out', parent: container }),
    msgNode(pid('M3'), { text: 'foto do ambiente', media: 'image', cls: 'message-in', parent: container }),
    msgNode(pid('M4'), { text: 'e as cadeiras?', cls: 'message-in', parent: container }),
  ];
}

test('forma do diagnóstico ao vivo (messageIds>0, envelopeIds:0): as mensagens são lidas com direção e ordem', () => {
  const { api } = loadActiveChat(buildLiveConversation());
  const diagnostic = api.readChatDiagnostic();
  assert.equal(diagnostic.envelopeIds, 0);
  assert.ok(diagnostic.messageIds > 0);
  assert.equal(diagnostic.plainReadable, 4);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'text', body: 'preciso de uma mesa de 3 metros' },
    { id: pid('M2'), direction: 'saida', kind: 'text', body: 'Boa tarde! Só um instante.' },
    { id: pid('M3'), direction: 'entrada', kind: 'image', body: 'foto do ambiente' },
    { id: pid('M4'), direction: 'entrada', kind: 'text', body: 'e as cadeiras?' },
  ]);
});

test('atividade sem envelope: a cauda de entrada vem das mensagens message-in', () => {
  const { api } = loadActiveChat(buildLiveConversation());
  assert.deepEqual(plain(api.readConversationActivity()), {
    incoming: 3, lastIncomingId: pid('M4'), total: 4,
    lastId: pid('M4'), previousIncomingIds: [pid('M1'), pid('M3')],
  });
});

test('o painel recebe as mensagens do caminho novo via okada-conversation-messages', () => {
  const { listener } = loadActiveChat(buildLiveConversation());
  let reply;
  listener({ type: 'okada-conversation-messages' }, { id: 'fixture-extension' }, value => { reply = value; });
  assert.equal(reply.messages.length, 4);
  assert.equal(reply.messages[0].direction, 'entrada');
  assert.equal(reply.messages[1].direction, 'saida');
});

test('fail-closed: sem classe de direção em nenhum lugar, nada é lido', () => {
  const container = containerNode();
  const nodes = [
    container,
    msgNode(pid('M1'), { text: 'sem sinal', parent: container }),
    msgNode(pid('M2'), { text: 'também sem sinal', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), []);
  assert.deepEqual(plain(api.readConversationActivity()), {
    incoming: 0, lastIncomingId: null, total: 0, lastId: null, previousIncomingIds: [],
  });
  assert.equal(api.readChatDiagnostic().plainReadable, 0);
});

test('fail-closed por item: classes conflitantes excluem só aquele item', () => {
  const container = containerNode();
  const nodes = [
    container,
    msgNode(pid('M1'), { text: 'entrada clara', cls: 'message-in', parent: container }),
    // O próprio elemento diz entrada e um descendente diz saída:
    // autoria indeterminável — o item não pode ser lido.
    msgNode(pid('M2'), { text: 'quem disse?', cls: 'message-in', bubbleCls: 'message-out', parent: container }),
    msgNode(pid('M3'), { text: 'saída clara', cls: 'message-out', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'text', body: 'entrada clara' },
    { id: pid('M3'), direction: 'saida', kind: 'text', body: 'saída clara' },
  ]);
});

test('fail-closed: grupo @g.us com classes de direção não é lido (direção não determina autor)', () => {
  const container = containerNode();
  const group = '120363012345678901@g.us';
  const nodes = [
    container,
    msgNode(`${group}_M1`, { text: 'alguém do grupo', cls: 'message-in', parent: container }),
    msgNode(`${group}_M2`, { text: 'resposta da loja', cls: 'message-out', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), []);
  assert.equal(api.readChatDiagnostic().plainReadable, 0);
});

test('fail-closed: dois chats distintos na mesma janela (troca de conversa) não são lidos', () => {
  const container = containerNode();
  const nodes = [
    container,
    msgNode(pid('M1'), { text: 'conversa A', cls: 'message-in', parent: container }),
    msgNode('5544911112222@c.us_M1', { text: 'conversa B', cls: 'message-in', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), []);
});

test('mensagem citada com data-id próprio dentro de outra: só a externa é lida', () => {
  const container = containerNode();
  const outer = msgNode(pid('M1'), { text: 'resposta com citação', cls: 'message-out', parent: container });
  const quoted = msgNode(pid('M0'), { text: 'citado', cls: 'message-in', parent: outer });
  const { api } = loadActiveChat([container, outer, quoted]);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'saida', kind: 'text', body: 'resposta com citação' },
  ]);
});

test('casca duplicada com o mesmo data-id (forma do caso-real): a mensagem é lida uma única vez', () => {
  const container = containerNode();
  const wrapper = msgNode(pid('M1'), { text: 'quero uma mesa', cls: 'message-in', parent: container });
  const inner = msgNode(pid('M1'), { parent: wrapper });
  const { api } = loadActiveChat([container, wrapper, inner]);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'text', body: 'quero uma mesa' },
  ]);
});

test('direção herdada de ancestral: a bolha message-in envolve o elemento com data-id', () => {
  const container = containerNode();
  const bubble = containerNode('contêiner-da-bolha', 'message-in');
  bubble.parentElement = container;
  const inner = msgNode(pid('M1'), { text: 'dentro da bolha', parent: bubble });
  const { api } = loadActiveChat([container, bubble, inner]);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'text', body: 'dentro da bolha' },
  ]);
});

test('conversa "(Eu)" sem envelope: só há saídas e o painel bloqueia por falta de mensagem de cliente', () => {
  const container = containerNode();
  const nodes = [
    container,
    msgNode(pid('M1'), { text: 'anotação para mim', cls: 'message-out', parent: container }),
    msgNode(pid('M2'), { text: 'outra anotação', cls: 'message-out', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  const messages = plain(api.readConversationMessages());
  assert.deepEqual(messages.map(message => message.direction), ['saida', 'saida']);
  assert.equal(api.readConversationActivity().incoming, 0);

  const panelSource = read('panel.js');
  const start = panelSource.indexOf('const instruction=');
  const end = panelSource.indexOf('async function loadContacts');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    chrome: { storage: { session: {}, local: {} } }, navigator: { locks: {} },
  });
  vm.runInContext(panelSource.slice(start, end)
    + '\nglobalThis.__t={assessGenerationContext};', context);
  const newestFirst = [...messages].reverse();
  assert.deepEqual({ ...context.__t.assessGenerationContext(newestFirst) },
    { blocked: true, reason: 'sem-mensagem-de-cliente' });
});

test('regressão: envelopes true_/false_ continuam lidos pelo prefixo, sem classe nenhuma', () => {
  const container = containerNode();
  const nodes = [
    container,
    msgNode(`false_${pid('M1')}`, { text: 'envelope de entrada', parent: container }),
    msgNode(`true_${pid('M2')}`, { text: 'envelope de saída', parent: container }),
  ];
  const { api } = loadActiveChat(nodes);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: `false_${pid('M1')}`, direction: 'entrada', kind: 'text', body: 'envelope de entrada' },
    { id: `true_${pid('M2')}`, direction: 'saida', kind: 'text', body: 'envelope de saída' },
  ]);
  assert.equal(api.readChatDiagnostic().plainReadable, 0);
});
