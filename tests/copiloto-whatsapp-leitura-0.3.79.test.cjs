const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

// =====================================================================
// Correção 0.3.79 — detecção de direção v2 após o reteste reprovado da
// 0.3.78 (28/12/2026, 00:09: F3 classificou 43/43, portão não rejeitou
// nenhum, e 43/43 morreram na etapa de direção — directionNone: 43,
// zero tokens message-in/message-out em qualquer varredura).
//
// Desenho: arquitetura-0.3.79.md (§2 sinais e conjuntos fechados, §3
// raiz v2, §4 resolveDirection/votos/geometria/ausência v2, §5 censo
// directionCensus, §6 suíte T1–T24). Decisões do coordenador: D1'
// ausência v2 LIGADA, D2' ícone nas duas formas, D3' geometria LIGADA
// com as constantes nomeadas.
//
// Harness ESTENDIDO a partir do da suíte 0.3.78: data-icon, dir,
// getBoundingClientRect (default zero = geometria indisponível) e um
// querySelectorAll GENÉRICO por predicado para os seletores de
// atributo — a suíte não depende da grafia exata do seletor da
// implementação.
//
// Disciplina (§6.3): esta suíte FALHA contra a 0.3.78 intacta
// (COPILOTO_EXT_DIR apontando para a árvore work-0.3.78) — T1, T2,
// T4, T5, T7, T8, T12, T16, T17 e T19 garantem a não-vacuidade, todos
// por AssertionError (helpers censusOf/stagesOf afirmam a existência
// do campo ANTES de indexar — lição OBS-1 do QA da 0.3.78) — e PASSA
// integralmente contra a 0.3.79.
// =====================================================================

const folder = process.env.COPILOTO_EXT_DIR
  || path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const PHONE = '5544987654321';
const CHAT = `${PHONE}@c.us`;
const pid = stanza => `${CHAT}_${stanza}`;
const S1 = '3EB0A1B2C3D4E5F67890';
const S2 = '3A0123456789ABCDEF0';
const S3 = '0FE9F82C1A2B3C4D5E6F';
const S4 = '1A2B3C4D5E6F70819293';
const S5 = '2B3C4D5E6F70819293A4';
const S6 = '4D5E6F70819293A4B5C6';
const PANEL = { left: 0, right: 1000 };

// ---------------------------------------------------------------------
// DOM falso com árvore real + geometria + seletores genéricos
// ---------------------------------------------------------------------
function matchesSelectorPart(node, part) {
  const selector = part.trim();
  if (!selector) return false;
  if (selector === 'span.selectable-text') return node.tagName === 'SPAN' && node._selectable;
  if (selector.startsWith('.')) {
    const wanted = selector.slice(1).split('.').filter(Boolean);
    const tokens = (node.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    return wanted.every(token => tokens.includes(token));
  }
  const attribute = selector.match(/^\[([a-zA-Z-]+)(?:([*^]?=)"([^"]*)")?\]$/);
  if (attribute) {
    const [, name, operator, value] = attribute;
    const actual = node.getAttribute(name);
    if (operator === undefined) return actual !== null;
    if (actual === null) return false;
    if (operator === '=') return actual === value;
    if (operator === '*=') return actual.includes(value);
    if (operator === '^=') return actual.startsWith(value);
  }
  return false;
}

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
  if (opts.icon !== undefined) node._attrs['data-icon'] = opts.icon;
  if (opts.dir !== undefined) node._attrs['dir'] = opts.dir;
  const rect = opts.rect || null;
  node.getBoundingClientRect = () => (rect
    ? {
      left: rect.left, right: rect.right,
      width: rect.width !== undefined ? rect.width : rect.right - rect.left,
      top: 0, bottom: 0, height: 0,
    }
    : { left: 0, right: 0, width: 0, top: 0, bottom: 0, height: 0 });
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
  node.querySelectorAll = selector => descendants()
    .filter(candidate => selector.split(',').some(part => matchesSelectorPart(candidate, part)));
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
// Unidade clássica da 0.3.78: contêiner + bolha-irmã com a classe.
function unitNode(kind, id, { text = null, bubbleCls = '' } = {}) {
  const unit = kind === 'msg-container'
    ? makeNode({ testid: 'msg-container' })
    : makeNode({ role: 'row' });
  if (bubbleCls) unit.append(makeNode({ cls: bubbleCls }));
  unit.append(msgNode(id, { text }));
  return unit;
}
// Unidade com cauda (irmã do nó data-id, dentro do msg-container).
function tailUnit(id, { text = null, tail = null } = {}) {
  const unit = makeNode({ testid: 'msg-container' });
  if (tail) unit.append(makeNode({ testid: tail }));
  unit.append(msgNode(id, { text }));
  return unit;
}
// Unidade com geometria: o rect fica NA RAIZ (é ela o elemento medido).
function geoUnit(id, { text = null, rect = null, tail = null, icon = null, iconTestid = null, bubbleCls = '' } = {}) {
  const unit = makeNode({ testid: 'msg-container', rect });
  if (tail) unit.append(makeNode({ testid: tail }));
  if (icon) unit.append(makeNode({ icon }));
  if (iconTestid) unit.append(makeNode({ testid: iconTestid }));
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
function mainNode(label, kids, { rect = null } = {}) {
  const main = makeNode({ rect });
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

function loadEnv({ main, rows, dir = '' }) {
  const state = { main, rows };
  let listener;
  const document = {
    body: {},
    documentElement: { getAttribute: name => (name === 'dir' ? (dir || null) : null) },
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
function loadBareConversation(units, { label = 'Fernanda', rowJid = CHAT, panelRect = null, dir = '' } = {}) {
  const main = mainNode(label, units, { rect: panelRect });
  const row = rowNode(label, { jid: rowJid });
  return loadEnv({ main, rows: [row], dir });
}
// A âncora F3 (G5) arma na primeira vista: a leitura estável é a
// segunda chamada em diante.
function readStable(api) {
  api.readConversationMessages();
  return plain(api.readConversationMessages());
}
// OBS-1 (QA 0.3.78): existência afirmada ANTES de indexar — contra a
// 0.3.78 intacta estes helpers falham por AssertionError, nunca por
// TypeError de indexar undefined.
function censusOf(api) {
  const diagnostic = api.readChatDiagnostic();
  assert.ok(diagnostic.directionCensus && typeof diagnostic.directionCensus === 'object',
    'directionCensus deve existir no diagnóstico');
  return plain(diagnostic.directionCensus);
}
function stagesOf(api) {
  const diagnostic = api.readChatDiagnostic();
  assert.ok(diagnostic.plainStages && typeof diagnostic.plainStages === 'object',
    'plainStages deve existir no diagnóstico');
  return plain(diagnostic.plainStages);
}

// ---------------------------------------------------------------------
// T1 — cauda isolada
// ---------------------------------------------------------------------
test('T1 — cauda isolada: tail-in/tail-out sem classe nenhuma decidem a direção', () => {
  const { api } = loadBareConversation([
    tailUnit(S1, { text: 'preciso de uma mesa', tail: 'tail-in' }),
    tailUnit(S2, { text: 'Boa tarde! Só um instante.', tail: 'tail-out' }),
  ]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'preciso de uma mesa' },
    { id: S2, direction: 'saida', kind: 'text', body: 'Boa tarde! Só um instante.' },
  ]);
  const census = censusOf(api);
  assert.equal(census.tailIn, 1);
  assert.equal(census.tailOut, 1);
  assert.equal(census.classNone, 2);
});

// ---------------------------------------------------------------------
// T2 — raiz descendente (H-B2)
// ---------------------------------------------------------------------
test('T2 — raiz descendente: nó data-id contendo o msg-container lê pela cauda de dentro', () => {
  const shell = msgNode(S1, {});
  const container = makeNode({ testid: 'msg-container' });
  container.append(makeNode({ testid: 'tail-in' }), textSpan('chegou por aqui'));
  shell.append(container);
  const { api } = loadBareConversation([shell]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'chegou por aqui' },
  ]);
  assert.equal(censusOf(api).rootDescendant, 1);
});

// ---------------------------------------------------------------------
// T3 — raiz descendente ambígua: conflito de cauda (nota normativa §6.2)
// ---------------------------------------------------------------------
test('T3 — raiz descendente ambígua: duas unidades sob o nó conflitam pela cauda, nada é lido', () => {
  const shell = msgNode(S1, {});
  const first = makeNode({ testid: 'msg-container' });
  first.append(makeNode({ testid: 'tail-in' }), textSpan('um'));
  const second = makeNode({ testid: 'msg-container' });
  second.append(makeNode({ testid: 'tail-out' }), textSpan('dois'));
  shell.append(first, second);
  const { api } = loadBareConversation([shell]);
  assert.deepEqual(readStable(api), []);
  assert.equal(stagesOf(api).rejected.directionConflict, 1);
  const census = censusOf(api);
  assert.equal(census.rootAmbiguous, 1);
  assert.equal(census.tailBoth, 1);
});

// ---------------------------------------------------------------------
// T4 — ícone por data-icon isolado
// ---------------------------------------------------------------------
test('T4 — ícone data-icon isolado: msg-dblcheck vota saída', () => {
  const unit = makeNode({ testid: 'msg-container' });
  unit.append(makeNode({ icon: 'msg-dblcheck' }), msgNode(S1, { text: 'resposta da loja' }));
  const { api } = loadBareConversation([unit]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'saida', kind: 'text', body: 'resposta da loja' },
  ]);
  const census = censusOf(api);
  assert.equal(census.iconByIcon, 1);
  assert.equal(census.iconAny, 1);
  assert.equal(census.iconDblcheck, 1);
});

// ---------------------------------------------------------------------
// T5 — ícone por data-testid isolado
// ---------------------------------------------------------------------
test('T5 — ícone data-testid isolado: msg-dblcheck por testid vota saída', () => {
  const unit = makeNode({ testid: 'msg-container' });
  unit.append(makeNode({ testid: 'msg-dblcheck' }), msgNode(S1, { text: 'resposta da loja' }));
  const { api } = loadBareConversation([unit]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'saida', kind: 'text', body: 'resposta da loja' },
  ]);
  const census = censusOf(api);
  assert.equal(census.iconByTestid, 1);
  assert.equal(census.iconByIcon, 0);
  assert.equal(census.iconDblcheck, 1);
});

// ---------------------------------------------------------------------
// T6 (REDEFINIDO) — ícone nunca vota entrada; "(Eu)" segue bloqueada
// ---------------------------------------------------------------------
test('T6 — ícone nunca vota entrada: saídas por ícone e por geometria mantêm incoming = 0', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'anotação um', icon: 'msg-check', rect: { left: 400, right: 943 } }),
    geoUnit(S2, { text: 'anotação dois', rect: { left: 500, right: 960 } }),
  ], { panelRect: PANEL });
  const messages = readStable(api);
  // A segunda unidade não tem ícone nenhum: lê 'saida' PELA GEOMETRIA —
  // nunca 'entrada' por falta de ícone (T6b embutido).
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [[S1, 'saida'], [S2, 'saida']]);
  assert.equal(api.readConversationActivity().incoming, 0);
});

// ---------------------------------------------------------------------
// T7 — geometria de saída isolada
// ---------------------------------------------------------------------
test('T7 — geometria saída isolada: gapRight = 57 vota saída', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'um instante', rect: { left: 443, right: 943 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'saida', kind: 'text', body: 'um instante' },
  ]);
  const census = censusOf(api);
  assert.equal(census.gapOut, 1);
  assert.equal(census.gapBandLe80, 1);
});

// ---------------------------------------------------------------------
// T8 — geometria de entrada isolada (zona estrita)
// ---------------------------------------------------------------------
test('T8 — geometria entrada isolada: gapLeft = 40 e gapRight = 320 votam entrada', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'quero um sofá', rect: { left: 40, right: 680 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'quero um sofá' },
  ]);
  const census = censusOf(api);
  assert.equal(census.gapIn, 1);
  assert.equal(census.gapBandGe200, 1);
});

// ---------------------------------------------------------------------
// T9 — geometria em zona ambígua
// ---------------------------------------------------------------------
test('T9 — geometria ambígua: gapRight = 150 sem encosto não vota, nada é lido', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'no meio', rect: { left: 300, right: 850 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), []);
  assert.equal(censusOf(api).gapAmbiguous, 1);
  assert.equal(stagesOf(api).rejected.directionNone, 1);
});

// ---------------------------------------------------------------------
// T10 — geometria com bolha larga (PG3)
// ---------------------------------------------------------------------
test('T10 — geometria bolha larga (PG3): largura 0,97 do painel desliga o sinal', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'documento largo', rect: { left: 0, right: 970 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), []);
  assert.equal(censusOf(api).gapUnavailable, 1);
});

// ---------------------------------------------------------------------
// T11 — geometria em RTL (PG4)
// ---------------------------------------------------------------------
test('T11 — geometria RTL (PG4): dir=rtl desliga o sinal sem inverter os lados', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'um instante', rect: { left: 443, right: 943 } }),
  ], { panelRect: PANEL, dir: 'rtl' });
  assert.deepEqual(readStable(api), []);
  assert.equal(censusOf(api).gapUnavailable, 1);
});

// ---------------------------------------------------------------------
// T12 — acordo cauda + geometria
// ---------------------------------------------------------------------
test('T12 — acordo cauda + geometria: tail-in com geometria de entrada lê entrada', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'acordo total', tail: 'tail-in', rect: { left: 40, right: 680 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'entrada', kind: 'text', body: 'acordo total' },
  ]);
  assert.equal(censusOf(api).votesAgree, 1);
});

// ---------------------------------------------------------------------
// T13 — conflito cauda × geometria
// ---------------------------------------------------------------------
test('T13 — conflito cauda × geometria: tail-in com geometria de saída não é lido', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'conflito', tail: 'tail-in', rect: { left: 443, right: 943 } }),
  ], { panelRect: PANEL });
  assert.deepEqual(readStable(api), []);
  assert.equal(stagesOf(api).rejected.directionConflict, 1);
  assert.equal(censusOf(api).votesConflict, 1);
});

// ---------------------------------------------------------------------
// T14 — conflito classe × cauda
// ---------------------------------------------------------------------
test('T14 — conflito classe × cauda: message-out com tail-in não é lido', () => {
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'conflito', bubbleCls: 'message-out', tail: 'tail-in' }),
  ]);
  assert.deepEqual(readStable(api), []);
  assert.equal(stagesOf(api).rejected.directionConflict, 1);
});

// ---------------------------------------------------------------------
// T15 — conflito interno de cauda
// ---------------------------------------------------------------------
test('T15 — conflito interno de cauda: tail-in e tail-out na mesma unidade não leem', () => {
  const unit = makeNode({ testid: 'msg-container' });
  unit.append(makeNode({ testid: 'tail-in' }), makeNode({ testid: 'tail-out' }),
    msgNode(S1, { text: 'duas caudas' }));
  const { api } = loadBareConversation([unit]);
  assert.deepEqual(readStable(api), []);
  assert.equal(stagesOf(api).rejected.directionConflict, 1);
  assert.equal(censusOf(api).tailBoth, 1);
});

// ---------------------------------------------------------------------
// T16 — meio de grupo consecutivo: a geometria cobre onde a cauda falta
// ---------------------------------------------------------------------
test('T16 — meio de grupo consecutivo: sem cauda, a geometria de entrada lê as três', () => {
  const rect = { left: 40, right: 680 };
  const { api } = loadBareConversation([
    geoUnit(S1, { text: 'primeira', tail: 'tail-in', rect }),
    geoUnit(S2, { text: 'segunda', rect }),
    geoUnit(S3, { text: 'terceira', rect }),
  ], { panelRect: PANEL });
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [
    [S1, 'entrada'], [S2, 'entrada'], [S3, 'entrada'],
  ]);
  assert.equal(censusOf(api).tailNone, 2);
});

// ---------------------------------------------------------------------
// T17 — ausência v2 ancorada por cauda (A3' sem classe)
// ---------------------------------------------------------------------
test('T17 — ausência v2 ancorada por cauda: presença de tail-out ancora as unidades sem sinal', () => {
  const { api } = loadBareConversation([
    tailUnit(S1, { text: 'resposta da loja', tail: 'tail-out' }),
    unitNode('msg-container', S2, { text: 'pergunta um' }),
    unitNode('msg-container', S3, { text: 'pergunta dois' }),
  ]);
  const messages = readStable(api);
  assert.deepEqual(messages.map(m => [m.id, m.direction]), [
    [S1, 'saida'], [S2, 'entrada'], [S3, 'entrada'],
  ]);
  assert.equal(stagesOf(api).absenceUsed, 2);
});

// ---------------------------------------------------------------------
// T18 — ausência v2 sem âncora nenhuma: o zero continua fechado
// ---------------------------------------------------------------------
test('T18 — ausência v2 sem âncora: nenhum sinal em nenhuma unidade, nada é lido', () => {
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'sem sinal um' }),
    unitNode('msg-container', S2, { text: 'sem sinal dois' }),
  ]);
  assert.deepEqual(readStable(api), []);
  const stages = stagesOf(api);
  assert.equal(stages.absenceUsed, 0);
  assert.equal(stages.rejected.directionNone, 2);
  assert.equal(censusOf(api).votesNone, 2);
});

// ---------------------------------------------------------------------
// T19 — censo exato calculado à mão + não-vazamento
// ---------------------------------------------------------------------
test('T19 — censo exato: fixture mista confere campo a campo e o diagnóstico não vaza', () => {
  const SECRET = 'SEGREDO-T19-nao-pode-vazar';
  const shell = msgNode(S2, {});
  const shellContainer = makeNode({ testid: 'msg-container' });
  shellContainer.append(makeNode({ testid: 'tail-out' }), textSpan('dois'));
  shell.append(shellContainer);
  const iconUnit = makeNode({ testid: 'msg-container' });
  iconUnit.append(makeNode({ testid: 'msg-dblcheck' }), msgNode(S4, { text: 'tres' }));
  const { api } = loadBareConversation([
    unitNode('msg-container', S1, { text: 'um', bubbleCls: 'message-in' }),
    shell,
    iconUnit,
    geoUnit(S5, { text: SECRET, rect: { left: 300, right: 850 } }),
    unitNode('msg-container', S6, { text: 'cinco' }),
    makeNode({ id: 'other-T19', cls: 'xmessage-in' }),
  ], { panelRect: PANEL });
  readStable(api);
  // U1 classe-in escopada; U2 cauda-out em raiz descendente; U3 ícone
  // por testid; U4 geometria ambígua; U5 sem sinal. U4 e U5 leem pela
  // ausência v2 (âncora = presença na janela) — o censo descreve os
  // SINAIS, não o desfecho da ausência.
  assert.deepEqual(censusOf(api), {
    units: 5,
    rootAncestor: 4, rootDescendant: 1, rootRow: 0, rootNone: 0, rootAmbiguous: 0,
    classIn: 1, classOut: 0, classBoth: 0, classNone: 4,
    classSubIn: 1, classSubOut: 0,
    tailIn: 0, tailOut: 1, tailBoth: 0, tailNone: 4,
    iconByIcon: 0, iconByTestid: 1, iconAny: 1,
    iconCheck: 0, iconDblcheck: 1, iconDblcheckAck: 0, iconTime: 0,
    gapOut: 0, gapIn: 0, gapAmbiguous: 1, gapUnavailable: 4,
    gapBandLe80: 0, gapBand81to199: 1, gapBandGe200: 0,
    votesAgree: 3, votesConflict: 0, votesNone: 2,
    mainMsgContainers: 5, mainClassIn: 1, mainClassOut: 0,
    mainTailIn: 0, mainTailOut: 1,
  });
  const diagnostic = api.readChatDiagnostic();
  const stages = stagesOf(api);
  assert.deepEqual(plain(stages.candidates), { envelope: 0, legacy: 0, bare: 5, other: 1 });
  assert.equal(stages.readable.bare, 5);
  assert.equal(stages.absenceUsed, 2);
  assert.equal(diagnostic.plainReadable, 5);
  const json = JSON.stringify(diagnostic);
  for (const marker of [PHONE, S1, S2, S3, S4, S5, S6, SECRET, 'xmessage-in']) {
    assert.ok(!json.includes(marker), `diagnóstico vazou o marcador ${marker}`);
  }
});

// ---------------------------------------------------------------------
// T20 — grupo/broadcast/newsletter com sinais novos: exclusão decide antes
// ---------------------------------------------------------------------
test('T20 — grupo, newsletter e broadcast com sinais novos continuam fora da leitura', () => {
  const group = loadBareConversation([
    tailUnit(S1, { text: 'alguém do grupo', tail: 'tail-in' }),
    geoUnit(S2, { text: 'resposta', rect: { left: 443, right: 943 } }),
  ], { label: 'Grupo X', rowJid: '120363012345678901@g.us', panelRect: PANEL });
  assert.deepEqual(readStable(group.api), []);
  assert.equal(stagesOf(group.api).rejected.group, 2);

  const newsletter = loadBareConversation([
    tailUnit(S1, { text: 'aviso do canal', tail: 'tail-in' }),
  ], { label: 'Canal', rowJid: '123456789@newsletter' });
  assert.deepEqual(readStable(newsletter.api), []);
  assert.equal(stagesOf(newsletter.api).rejected.group, 1);

  const broadcastNode = msgNode('123456789@broadcast_M1', { text: 'aviso', cls: 'message-in' });
  broadcastNode.append(makeNode({ testid: 'tail-in' }));
  const main = mainNode('Canal', [broadcastNode]);
  const { api } = loadEnv({ main, rows: [rowNode('Canal', { jid: CHAT })] });
  assert.deepEqual(plain(api.readConversationMessages()), []);
  assert.equal(stagesOf(api).rejected.group, 1);
});

// ---------------------------------------------------------------------
// T21 — troca de conversa com sinais novos (portão R7' intacto)
// ---------------------------------------------------------------------
test('T21 — troca de conversa: A por cauda, B só após a âncora rearmar, por geometria', () => {
  const env = loadBareConversation([
    tailUnit(S1, { text: 'mensagem de A', tail: 'tail-in' }),
  ], { label: 'Conversa A' });
  const fromA = readStable(env.api);
  assert.deepEqual(fromA.map(m => [m.id, m.direction]), [[S1, 'entrada']]);
  // Linha/label já são de B, #main ainda é o de A: nada de B é lido.
  env.state.rows = [rowNode('Conversa B', { jid: '5544999990002@c.us' })];
  assert.deepEqual(plain(env.api.readConversationMessages())
    .filter(m => m.body === 'mensagem de B'), []);
  // #main troca para B: a primeira leitura re-arma a âncora, sem ler.
  env.state.main = mainNode('Conversa B', [
    geoUnit(S2, { text: 'mensagem de B', rect: { left: 40, right: 680 } }),
  ], { rect: PANEL });
  assert.deepEqual(plain(env.api.readConversationMessages()), []);
  // Âncora estável: B é lida, pela geometria.
  assert.deepEqual(plain(env.api.readConversationMessages()), [
    { id: S2, direction: 'entrada', kind: 'text', body: 'mensagem de B' },
  ]);
});

// ---------------------------------------------------------------------
// T22 — variante antiga por classe + discriminador H4 (substring)
// ---------------------------------------------------------------------
test('T22 — classe exata lê como na 0.3.78; classe substring não vota e aparece no censo', () => {
  const exact = loadBareConversation([
    unitNode('msg-container', S1, { text: 'entrada antiga', bubbleCls: 'message-in' }),
    unitNode('msg-container', S2, { text: 'saída antiga', bubbleCls: 'message-out' }),
  ]);
  assert.deepEqual(readStable(exact.api).map(m => [m.id, m.direction]), [
    [S1, 'entrada'], [S2, 'saida'],
  ]);

  const substring = loadBareConversation([
    unitNode('msg-container', S1, { text: 'quase entrada', bubbleCls: 'message-in-extra' }),
    unitNode('msg-container', S2, { text: 'outra quase', bubbleCls: 'xmessage-in' }),
  ]);
  assert.deepEqual(readStable(substring.api), []);
  const census = censusOf(substring.api);
  assert.equal(census.classSubIn, 2);
  assert.equal(census.classIn, 0);
});

// ---------------------------------------------------------------------
// T23 — ícone × cauda: acordo e conflito
// ---------------------------------------------------------------------
test('T23 — ícone × cauda: acordo lê saída; cauda de entrada com ícone conflita', () => {
  const agree = loadBareConversation([
    geoUnit(S1, { text: 'saiu com confirmação', tail: 'tail-out', icon: 'msg-dblcheck-ack' }),
  ]);
  assert.deepEqual(readStable(agree.api).map(m => [m.id, m.direction]), [[S1, 'saida']]);
  assert.equal(censusOf(agree.api).iconDblcheckAck, 1);

  const conflict = loadBareConversation([
    geoUnit(S1, { text: 'conflito', tail: 'tail-in', icon: 'msg-check' }),
  ]);
  assert.deepEqual(readStable(conflict.api), []);
  assert.equal(stagesOf(conflict.api).rejected.directionConflict, 1);
});

// ---------------------------------------------------------------------
// T24 — sem raiz: escopo restrito (o irmão não é lido)
// ---------------------------------------------------------------------
test('T24 — sem raiz: cauda na própria subárvore lê; cauda no irmão não é lida', () => {
  const own = msgNode(S1, { text: 'saída solta' });
  own.append(makeNode({ testid: 'tail-out' }));
  const blind = msgNode(S2, { text: 'não lê' });
  const stray = makeNode({ testid: 'tail-in' });
  const { api } = loadBareConversation([own, blind, stray]);
  assert.deepEqual(readStable(api), [
    { id: S1, direction: 'saida', kind: 'text', body: 'saída solta' },
  ]);
  assert.equal(censusOf(api).rootNone, 2);
});
