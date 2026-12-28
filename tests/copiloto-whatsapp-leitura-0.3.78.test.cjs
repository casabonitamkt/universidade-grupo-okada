const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

// =====================================================================
// Correção 0.3.78 — parser "plain" após o reteste reprovado da 0.3.77
// (27/12/2026, 22:36: messageIds:43, envelopeIds:0, plainReadable:0).
//
// Desenho: arquitetura-0.3.78.md (regras R2'/R3'/R4'/R6'/R7', decisões
// D1/D2 do coordenador). Casos T1–T20 de §6.2 da Arquitetura.
//
// Harness ESTENDIDO em relação ao da suíte de leitura da 0.3.77 (é por
// isso que ela não reproduzia o real): nós com parentElement encadeado
// de verdade (irmãos compartilham o pai), getAttribute de
// data-testid/role, closest('[data-testid="msg-container"],
// div[role="row"]') funcional, querySelectorAll('.message-in,
// .message-out') devolvendo TODOS os descendentes com a classe,
// contains() real por cadeia de pais, e seleção/título configuráveis
// (o portão R7' lê a linha selecionada e o label do header — e
// readActiveChat roda de verdade sobre o fixture).
//
// Disciplina (§6.3): esta suíte FALHA contra a 0.3.77 intacta
// (COPILOTO_EXT_DIR apontando para a árvore da 0.3.77) — T1, T2, T3,
// T5, T6, T11, T12, T15 e T18 garantem a não-vacuidade — e PASSA
// integralmente contra a 0.3.78.
// =====================================================================

const folder = process.env.COPILOTO_EXT_DIR
  || path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const PHONE = '5544987654321';
const CHAT = `${PHONE}@c.us`;
const LID = '123456789012345';
const pid = stanza => `${CHAT}_${stanza}`;
const S1 = '3EB0A1B2C3D4E5F67890';
const S2 = '3A0123456789ABCDEF0';
const S3 = '0FE9F82C1A2B3C4D5E6F';

// ---------------------------------------------------------------------
// DOM falso com árvore real
// ---------------------------------------------------------------------
function makeNode(opts = {}) {
  const node = {
    tagName: opts.tag || 'DIV',
    parentElement: null,
    children: [],
    _attrs: {},
    _text: opts.text || '',
    _selectable: Boolean(opts.selectable),
    _titleNode: null,
  };
  if (opts.id !== undefined) node._attrs['data-id'] = opts.id;
  if (opts.cls) node._attrs['class'] = opts.cls;
  if (opts.testid) node._attrs['data-testid'] = opts.testid;
  if (opts.role) node._attrs['role'] = opts.role;
  if (opts.jid !== undefined) node._attrs['data-jid'] = opts.jid;
  if (opts.title !== undefined) node._attrs['title'] = opts.title;
  node.getAttribute = name => (name in node._attrs ? node._attrs[name] : null);
  node.append = (...kids) => {
    for (const kid of kids) { kid.parentElement = node; node.children.push(kid); }
    return node;
  };
  const descendants = () => {
    const out = [];
    const walk = current => { for (const kid of current.children) { out.push(kid); walk(kid); } };
    walk(node);
    return out;
  };
  node.querySelectorAll = selector => {
    const all = descendants();
    if (selector === '[data-id]') return all.filter(n => n.getAttribute('data-id') !== null);
    if (selector === '[data-id^="true_"], [data-id^="false_"]') {
      return all.filter(n => /^(?:true|false)_/.test(n.getAttribute('data-id') || ''));
    }
    if (selector === '.message-in, .message-out') {
      return all.filter(n => (n.getAttribute('class') || '').split(/\s+/)
        .some(token => token === 'message-in' || token === 'message-out'));
    }
    if (selector === 'span.selectable-text') return all.filter(n => n._selectable);
    if (selector === '[title]' || selector === '[title], [dir="auto"]') {
      return all.filter(n => n.getAttribute('title') !== null);
    }
    if (selector === '[data-jid]') return all.filter(n => n.getAttribute('data-jid') !== null);
    return [];
  };
  node.querySelector = selector => {
    if (selector === 'header') return node.children.find(c => c.tagName === 'HEADER') || null;
    if (selector === '[data-id]') return node.querySelectorAll('[data-id]')[0] || null;
    if (selector.includes('conversation-info-header-chat-title')) return node._titleNode;
    const all = descendants();
    if (selector === '[data-testid="msg-text"]') return all.find(n => n.getAttribute('data-testid') === 'msg-text') || null;
    if (selector === 'video') return all.find(n => n.tagName === 'VIDEO') || null;
    if (selector === 'audio, [data-testid="audio-play"]') {
      return all.find(n => n.tagName === 'AUDIO' || n.getAttribute('data-testid') === 'audio-play') || null;
    }
    if (selector === 'img') return all.find(n => n.tagName === 'IMG') || null;
    if (selector === '[data-testid="document-thumb"], [data-testid="doc-thumb"]') {
      return all.find(n => ['document-thumb', 'doc-thumb'].includes(n.getAttribute('data-testid'))) || null;
    }
    return null;
  };
  node.closest = selector => {
    if (!selector.includes('msg-container')) return null;
    for (let current = node; current; current = current.parentElement) {
      if (current.getAttribute('data-testid') === 'msg-container') return current;
      if (current.getAttribute('role') === 'row' && current.tagName === 'DIV') return current;
    }
    return null;
  };
  node.contains = other => {
    for (let current = other; current; current = current.parentElement) {
      if (current === node) return true;
    }
    return false;
  };
  Object.defineProperty(node, 'textContent', {
    get() { return node._text + node.children.map(kid => kid.textContent).join(''); },
  });
  return node;
}

function textSpan(text) {
  return makeNode({ tag: 'SPAN', selectable: true, text });
}
function msgNode(id, { text = null, cls = '' } = {}) {
  const node = makeNode({ id, cls });
  if (text !== null) node.append(textSpan(text));
  return node;
}
// Unidade de linha documentada: contêiner + bolha (irmã do nó data-id,
// com a classe de direção) + nó data-id com o texto.
function unitNode(kind, id, { text = null, bubbleCls = '' } = {}) {
  const unit = kind === 'msg-container'
    ? makeNode({ testid: 'msg-container' })
    : makeNode({ role: 'row' });
  if (bubbleCls) unit.append(makeNode({ cls: bubbleCls }));
  unit.append(msgNode(id, { text }));
  return unit;
}
function headerNode(label) {
  const header = makeNode({ tag: 'HEADER' });
  const title = makeNode({ tag: 'SPAN', title: label, text: label });
  header._titleNode = title;
  header.append(title);
  return header;
}
function mainNode(label, kids) {
  const main = makeNode({});
  main.append(headerNode(label), ...kids);
  return main;
}
function rowNode(label, { jid = null, extraIds = [] } = {}) {
  const row = makeNode({ jid });
  row._selected = true;
  row.append(makeNode({ tag: 'SPAN', title: label, text: label }));
  for (const extra of extraIds) row.append(makeNode({ id: extra }));
  return row;
}

function loadEnv({ main, rows }) {
  const state = { main, rows };
  let listener;
  const document = {
    body: {},
    documentElement: {},
    querySelector: selector => {
      if (selector === '#main') return state.main;
      if (selector.includes('conversation-info-header-chat-title')) {
        return state.main?.querySelector('header')?._titleNode || null;
      }
      return null;
    },
    querySelectorAll: selector => (selector.includes('aria-selected')
      ? state.rows.filter(row => row._selected) : []),
    addEventListener() {},
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  const context = vm.createContext({
    crypto: { randomUUID },
    setTimeout,
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        id: 'fixture-extension',
        onMessage: { addListener(handler) { listener = handler; } },
        sendMessage: async () => {},
      },
    },
    document,
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const source = read('active-chat.js').replace(/\}\)\(\);\s*$/,
    'globalThis.__t={readConversationActivity,readConversationMessages,readChatDiagnostic,readActiveChat};})();');
  vm.runInContext(source, context);
  return { api: context.__t, listener, state };
}

// Fixture F3 padrão: conversa 1:1 identificável (header + linha
// concordante com telefone) — readActiveChat resolve o telefone pela
// linha, como no ao vivo o caminho esperado é reason ∈ G4.
function loadBareConversation(units, { label = 'Fernanda', rowJid = CHAT } = {}) {
  const main = mainNode(label, units);
  const row = rowNode(label, { jid: rowJid });
  return loadEnv({ main, rows: [row] });
}
// A âncora F3 (G5) arma na primeira vista: a leitura estável é a
// segunda chamada em diante.
function readStable(api) {
  api.readConversationMessages();
  return plain(api.readConversationMessages());
}

// ---------------------------------------------------------------------
// T1 — F3 feliz: direção no contêiner msg-container, irmã do data-id
// ---------------------------------------------------------------------
test('T1 — F3: stanzas puras em msg-container com a classe de direção no contêiner são lidas', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'preciso de uma mesa', bubbleCls: 'message-in' }),
    unitNode('msg-container', S2, { text: 'Boa tarde! Só um instante.', bubbleCls: 'message-out' }),
    unitNode('msg-container', S3, { text: 'e as cadeiras?', bubbleCls: 'message-in' }),
  ]);
  const messages = readStable(api);
  assert.deepEqual(messages, [
    { id: S1, direction: 'entrada', kind: 'text', body: 'preciso de uma mesa' },
    { id: S2, direction: 'saida', kind: 'text', body: 'Boa tarde! Só um instante.' },
    { id: S3, direction: 'entrada', kind: 'text', body: 'e as cadeiras?' },
  ]);
  const diagnostic = api.readChatDiagnostic();
  assert.equal(diagnostic.plainReadable, 3);
  assert.equal(diagnostic.plainStages.readable.bare, 3);
});

// ---------------------------------------------------------------------
// T2 — F3 em div[role="row"] (sem testid)
// ---------------------------------------------------------------------
test('T2 — F3: direção em irmão dentro de div[role="row"] é lida pelo modo escopado', () => {
  const { api } = loadBareConversation([
    unitNode('row', S1, { text: 'quero um sofá', bubbleCls: 'message-in' }),
    unitNode('row', S2, { text: 'um instante', bubbleCls: 'message-out' }),
  ]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'quero um sofá' },
    { id: S2, direction: 'saida', kind: 'text', body: 'um instante' },
  ]);
});

// ---------------------------------------------------------------------
// T3 — regra da ausência (D1 ligada, A1–A4)
// ---------------------------------------------------------------------
test('T3 — F3: recebida sem message-in é lida pela ausência quando há evidência de sessão', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'resposta da loja', bubbleCls: 'message-out' }),
    unitNode('msg-container', S2, { text: 'pergunta um' }),
    unitNode('msg-container', S3, { text: 'pergunta dois' }),
  ]);
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [
    [S1, 'saida'], [S2, 'entrada'], [S3, 'entrada'],
  ]);
  assert.equal(api.readChatDiagnostic().plainStages.absenceUsed, 2);
});

// ---------------------------------------------------------------------
// T4 — ausência sem evidência de sessão: fail-closed
// ---------------------------------------------------------------------
test('T4 — F3: nenhuma unidade com token algum — nada é lido por ausência', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'sem sinal um' }),
    unitNode('msg-container', S2, { text: 'sem sinal dois' }),
  ]);
  assert.deepEqual(readStable(api), []);
  const stages = api.readChatDiagnostic().plainStages;
  assert.equal(stages.rejected.directionNone, 2);
  assert.equal(stages.absenceUsed, 0);
});

// ---------------------------------------------------------------------
// T5 — citação embutida com classe oposta dentro da hospedeira
// ---------------------------------------------------------------------
test('T5 — F3: citação com classe oposta dentro da hospedeira não conflita nem é lida', () => {
  const host = msgNode(S1, { text: 'resposta com citação' });
  const quoted = msgNode(S2, { text: 'citado', cls: 'message-out' });
  host.append(quoted);
  const unit = makeNode({ testid: 'msg-container' });
  unit.append(makeNode({ cls: 'message-in' }), host);
  const { api } = loadBareConversation([unit]);
  const messages = readStable(api);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, S1);
  assert.equal(messages[0].direction, 'entrada');
  assert.ok(messages[0].body.startsWith('resposta com citação'));
  assert.equal(api.readChatDiagnostic().plainStages.rejected.nested, 1);
});

// ---------------------------------------------------------------------
// T6 — F2: mesmo chat em @c.us e @lid, corroborado pela linha
// ---------------------------------------------------------------------
test('T6 — F2: janela @c.us + @lid corroborada pela linha selecionada é lida', () => {
  const container = makeNode({});
  const main = mainNode('Fernanda', [
    container.append(
      msgNode(pid('M1'), { text: 'entrada por telefone', cls: 'message-in' }),
      msgNode(`${LID}@lid_M2`, { text: 'saída por lid', cls: 'message-out' }),
    ),
  ]);
  const row = rowNode('Fernanda', { jid: CHAT, extraIds: [`${LID}@lid`] });
  const { api } = loadEnv({ main, rows: [row] });
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'text', body: 'entrada por telefone' },
    { id: `${LID}@lid_M2`, direction: 'saida', kind: 'text', body: 'saída por lid' },
  ]);
  const stages = api.readChatDiagnostic().plainStages;
  assert.deepEqual(plain(stages.distinctChats), { cus: 1, lid: 1, gus: 0, broadcast: 0, newsletter: 0 });
  assert.equal(stages.readable.legacy, 2);
});

// ---------------------------------------------------------------------
// T7 — F2: @c.us + @lid SEM corroboração: fail-closed
// ---------------------------------------------------------------------
test('T7 — F2: mistura @c.us + @lid sem as duas formas na linha não é lida', () => {
  const container = makeNode({});
  const main = mainNode('Fernanda', [
    container.append(
      msgNode(pid('M1'), { text: 'entrada', cls: 'message-in' }),
      msgNode(`${LID}@lid_M2`, { text: 'saída', cls: 'message-out' }),
    ),
  ]);
  const row = rowNode('Fernanda', { jid: CHAT });
  const { api } = loadEnv({ main, rows: [row] });
  assert.deepEqual(plain(api.readConversationMessages()), []);
  assert.equal(api.readChatDiagnostic().plainStages.rejected.window, 2);
});

// ---------------------------------------------------------------------
// T8 — F2: dois @lid distintos; dois @c.us distintos: fail-closed
// ---------------------------------------------------------------------
test('T8 — F2: dois chats distintos da mesma classe travam a janela', () => {
  const build = ids => {
    const container = makeNode({});
    const main = mainNode('Fernanda', [
      container.append(...ids.map((id, i) => msgNode(id, { text: `m${i}`, cls: 'message-in' }))),
    ]);
    return loadEnv({ main, rows: [rowNode('Fernanda', { jid: CHAT })] });
  };
  const twoLids = build([`${LID}@lid_M1`, '987654321098765@lid_M2']);
  assert.deepEqual(plain(twoLids.api.readConversationMessages()), []);
  assert.equal(twoLids.api.readChatDiagnostic().plainStages.rejected.window, 2);
  const twoPhones = build([pid('M1'), '5544911112222@c.us_M2']);
  assert.deepEqual(plain(twoPhones.api.readConversationMessages()), []);
  assert.equal(twoPhones.api.readChatDiagnostic().plainStages.rejected.window, 2);
});

// ---------------------------------------------------------------------
// T9 — F3 em conversa de grupo: nada lido
// ---------------------------------------------------------------------
test('T9 — F3: conversa de grupo (@g.us na linha) não é lida', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'alguém do grupo', bubbleCls: 'message-in' }),
    unitNode('msg-container', S2, { text: 'resposta', bubbleCls: 'message-out' }),
  ], { label: 'Grupo X', rowJid: '120363012345678901@g.us' });
  assert.deepEqual(readStable(api), []);
  const stages = api.readChatDiagnostic().plainStages;
  assert.equal(stages.rejected.group, 2);
});

// ---------------------------------------------------------------------
// T10 — F2 @broadcast/@newsletter e F3 com linha @newsletter
// ---------------------------------------------------------------------
test('T10 — broadcast/newsletter nunca são lidos, em nenhuma forma', () => {
  const buildLegacy = chatId => {
    const container = makeNode({});
    const main = mainNode('Canal', [
      container.append(msgNode(`${chatId}_M1`, { text: 'aviso', cls: 'message-in' })),
    ]);
    return loadEnv({ main, rows: [rowNode('Canal', { jid: CHAT })] });
  };
  for (const chatId of ['123456789@broadcast', '123456789@newsletter']) {
    const { api } = buildLegacy(chatId);
    assert.deepEqual(plain(api.readConversationMessages()), []);
    assert.equal(api.readChatDiagnostic().plainStages.rejected.group, 1);
  }
  const bare = loadBareConversation([
    unitNode('msg-container', S1, { text: 'aviso', bubbleCls: 'message-in' }),
  ], { label: 'Canal', rowJid: '123456789@newsletter' });
  assert.deepEqual(readStable(bare.api), []);
  assert.equal(bare.api.readChatDiagnostic().plainStages.rejected.group, 1);
});

// ---------------------------------------------------------------------
// T11 — F3: troca de conversa — âncora arma, re-arma e só então lê
// ---------------------------------------------------------------------
test('T11 — F3: troca de conversa só lê a nova conversa com a âncora estável', () => {
  const labelA = 'Conversa A';
  const labelB = 'Conversa B';
  const chatB = '5544999990002@c.us';
  const mainA = mainNode(labelA, [
    unitNode('msg-container', S1, { text: 'mensagem de A', bubbleCls: 'message-in' }),
  ]);
  const rowA = rowNode(labelA, { jid: CHAT });
  const env = loadEnv({ main: mainA, rows: [rowA] });
  // A estável: lê A.
  assert.equal(readStable(env.api).length, 1);
  // Linha/label já são de B, #main ainda é o de A: nada de B é lido.
  const rowB = rowNode(labelB, { jid: chatB });
  env.state.rows = [rowB];
  assert.deepEqual(plain(env.api.readConversationMessages())
    .filter(m => m.body === 'mensagem de B'), []);
  // #main troca para B: a primeira leitura re-arma a âncora, sem ler.
  const mainB = mainNode(labelB, [
    unitNode('msg-container', S2, { text: 'mensagem de B', bubbleCls: 'message-in' }),
  ]);
  env.state.main = mainB;
  assert.deepEqual(plain(env.api.readConversationMessages()), []);
  // Âncora estável: B é lida.
  assert.deepEqual(plain(env.api.readConversationMessages()), [
    { id: S2, direction: 'entrada', kind: 'text', body: 'mensagem de B' },
  ]);
});

// ---------------------------------------------------------------------
// T12 — agrupador F2 com id de chat-id puro contendo 3 mensagens
// ---------------------------------------------------------------------
test('T12 — F2: agrupador com id de chat-id puro é contêiner, não turno, e não mata as internas', () => {
  const wrapper = makeNode({ id: pid('WRAP') });
  wrapper.append(
    msgNode(pid('M1'), { text: 'um', cls: 'message-in' }),
    msgNode(pid('M2'), { text: 'dois', cls: 'message-out' }),
    msgNode(pid('M3'), { text: 'três', cls: 'message-in' }),
  );
  const container = makeNode({});
  const main = mainNode('Fernanda', [container.append(wrapper)]);
  const { api } = loadEnv({ main, rows: [rowNode('Fernanda', { jid: CHAT })] });
  const messages = plain(api.readConversationMessages());
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [
    [pid('M1'), 'entrada'], [pid('M2'), 'saida'], [pid('M3'), 'entrada'],
  ]);
  assert.equal(api.readChatDiagnostic().plainReadable, 3);
});

// ---------------------------------------------------------------------
// T13 — F3: casca duplicada com o mesmo stanza
// ---------------------------------------------------------------------
test('T13 — F3: casca duplicada com o mesmo stanza é lida uma única vez (a externa)', () => {
  const outer = msgNode(S1, { text: 'quero uma mesa' });
  outer.append(msgNode(S1, {}));
  const unit = makeNode({ testid: 'msg-container' });
  unit.append(makeNode({ cls: 'message-in' }), outer);
  const { api } = loadBareConversation([unit]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'quero uma mesa' },
  ]);
});

// ---------------------------------------------------------------------
// T14 — ids fora de qualquer gramática: todos 'other'
// ---------------------------------------------------------------------
test('T14 — ids fora das gramáticas F1/F2/F3 são other e nunca lidos', () => {
  const ids = ['A1', 'painel-da-conversa', '5544987654321_A1', '3eb0a1b2-c3d4e5'];
  const main = mainNode('Fernanda', ids.map(id => msgNode(id, { text: 'x', cls: 'message-in' })));
  const { api } = loadEnv({ main, rows: [rowNode('Fernanda', { jid: CHAT })] });
  assert.deepEqual(plain(api.readConversationMessages()), []);
  const diagnostic = api.readChatDiagnostic();
  assert.equal(diagnostic.messageIds, 4);
  assert.equal(diagnostic.plainStages.candidates.other, 4);
  assert.equal(diagnostic.plainReadable, 0);
});

// ---------------------------------------------------------------------
// T15 — diagnóstico: idShapes/plainStages exatos e sem vazamento
// ---------------------------------------------------------------------
test('T15 — diagnóstico estendido: formas e estágios exatos, sem telefone, stanza ou texto', () => {
  const SECRET = 'SEGREDO-T15-nao-pode-vazar';
  const envelopeId = `false_${pid(S1)}`;
  const main = mainNode('Fernanda', [
    makeNode({ id: 'painel-da-conversa' }),
    msgNode(envelopeId, { text: 'envelope' }),
    msgNode(pid('M1'), { text: SECRET, cls: 'message-in' }),
    msgNode(pid('M2'), { text: 'saída legada', cls: 'message-out' }),
    unitNode('msg-container', S2, { text: 'pura um', bubbleCls: 'message-in' }),
    unitNode('msg-container', S3, { text: 'pura dois', bubbleCls: 'message-out' }),
    msgNode('A1', { text: 'avulso', cls: 'message-in' }),
  ]);
  const { api } = loadEnv({ main, rows: [rowNode('Fernanda', { jid: CHAT })] });
  readStable(api); // arma a âncora F3
  const diagnostic = api.readChatDiagnostic();
  assert.deepEqual(plain(diagnostic.idShapes), [
    { sig: 'hexU:len17-24', n: 2 },
    { sig: 'num@c.us:len17-24_alnumU:len1-4', n: 2 },
    { sig: 'bool_num@c.us:len17-24_hexU:len17-24', n: 1 },
    { sig: 'hexU:len1-4', n: 1 },
    { sig: 'hyph:len17-24', n: 1 },
  ]);
  assert.equal(diagnostic.shapesOverflow, 0);
  assert.deepEqual(plain(diagnostic.plainStages), {
    candidates: { envelope: 1, legacy: 2, bare: 2, other: 2 },
    rejected: { nested: 0, window: 0, group: 0, gate: 0, directionNone: 0, directionConflict: 0 },
    readable: { legacy: 2, bare: 2 },
    distinctChats: { cus: 1, lid: 0, gus: 0, broadcast: 0, newsletter: 0 },
    absenceUsed: 0,
  });
  assert.equal(diagnostic.plainStages.readable.legacy + diagnostic.plainStages.readable.bare,
    diagnostic.plainReadable);
  assert.equal(diagnostic.plainReadable, 4);
  const json = JSON.stringify(diagnostic);
  for (const marker of [PHONE, S1, S2, S3, SECRET, envelopeId]) {
    assert.ok(!json.includes(marker), `diagnóstico vazou o marcador ${marker}`);
  }
});

// ---------------------------------------------------------------------
// T16 — F3 "(Eu)": só saídas — a trava do painel segue bloqueando
// ---------------------------------------------------------------------
test('T16 — F3: conversa "(Eu)" só com saídas mantém o bloqueio sem-mensagem-de-cliente', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'anotação um', bubbleCls: 'message-out' }),
    unitNode('msg-container', S2, { text: 'anotação dois', bubbleCls: 'message-out' }),
  ]);
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => m.direction), ['saida', 'saida']);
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

// ---------------------------------------------------------------------
// T17 — mistura F1 + F3 na mesma janela
// ---------------------------------------------------------------------
test('T17 — mistura envelope + F3: envelope pelo prefixo, F3 pelo escopo, plainReadable só conta F3', () => {
  const main = mainNode('Fernanda', [
    msgNode(`false_${pid('M1')}`, { text: 'envelope de entrada' }),
    msgNode(`true_${pid('M2')}`, { text: 'envelope de saída' }),
    unitNode('msg-container', S1, { text: 'pura de entrada', bubbleCls: 'message-in' }),
    unitNode('msg-container', S2, { text: 'pura de saída', bubbleCls: 'message-out' }),
  ]);
  const { api } = loadEnv({ main, rows: [rowNode('Fernanda', { jid: CHAT })] });
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [
    [`false_${pid('M1')}`, 'entrada'],
    [`true_${pid('M2')}`, 'saida'],
    [S1, 'entrada'],
    [S2, 'saida'],
  ]);
  assert.equal(api.readChatDiagnostic().plainReadable, 2);
});

// ---------------------------------------------------------------------
// T18 — direção ACIMA da unidade não conta nem conflita
// ---------------------------------------------------------------------
test('T18 — F3: token acima da raiz da unidade não conflita com o token da unidade', () => {
  const group = makeNode({ cls: 'message-out' });
  group.append(
    unitNode('msg-container', S1, { text: 'entrada um', bubbleCls: 'message-in' }),
    unitNode('msg-container', S2, { text: 'entrada dois', bubbleCls: 'message-in' }),
  );
  const { api } = loadBareConversation([group]);
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => m.direction), ['entrada', 'entrada']);
  assert.equal(api.readChatDiagnostic().plainReadable, 2);
});

// ---------------------------------------------------------------------
// T19 — token não-exato no contêiner (ADV8 no novo escopo)
// ---------------------------------------------------------------------
test('T19 — F3: classe parecida mas não exata (message-in-extra) não é direção', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'sem direção', bubbleCls: 'message-in-extra' }),
  ]);
  assert.deepEqual(readStable(api), []);
  assert.equal(api.readChatDiagnostic().plainStages.rejected.directionNone, 1);
});

// ---------------------------------------------------------------------
// T20 — F3 com readActiveChat em 'changing': portão G4 fecha
// ---------------------------------------------------------------------
test('T20 — F3: identidade em transição (changing) fecha o portão G4', () => {
  const labelA = 'Conversa A';
  const labelB = 'Conversa B';
  const chatB = '5544999990002@c.us';
  const mainA = mainNode(labelA, [
    msgNode(`false_${pid('A1')}`, { text: 'envelope de A' }),
    unitNode('msg-container', S1, { text: 'pura de A', bubbleCls: 'message-in' }),
  ]);
  const env = loadEnv({ main: mainA, rows: [rowNode(labelA, { jid: CHAT })] });
  // Conversa A estável e lida (identidade registrada).
  assert.equal(env.api.readActiveChat().phone, PHONE);
  readStable(env.api);
  // Troca para B: linha e header de B, #main ainda com os nós de A.
  env.state.rows = [rowNode(labelB, { jid: chatB })];
  env.state.main = mainNode(labelB, [
    msgNode(`false_${pid('A1')}`, { text: 'envelope de A' }),
    unitNode('msg-container', S1, { text: 'pura de A', bubbleCls: 'message-in' }),
  ]);
  // O header de B vem do #main novo na fixture; para reproduzir o
  // 'changing' da suíte de identidade, o header precisa divergir da
  // janela — aqui a janela (envelopes de A) é o histórico antigo.
  assert.equal(env.api.readActiveChat().reason, 'changing');
  const messages = plain(env.api.readConversationMessages());
  assert.ok(messages.every(m => /^(?:true|false)_/.test(m.id)),
    'nenhuma mensagem F3 é lida com a identidade em transição');
  assert.ok(env.api.readChatDiagnostic().plainStages.rejected.gate > 0);
});
