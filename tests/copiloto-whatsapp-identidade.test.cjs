const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const EMOJI = '\u2764\uFE0F'; // ❤️ como caractere Unicode (atributo title)
const NAME = 'Fernanda Esposa';
const NAME_EMOJI = NAME + ' ' + EMOJI;
const PHONE = '5544999992222';

// ---------------------------------------------------------------------------
// Harness de DOM falso para active-chat.js, no padrão de
// copiloto-whatsapp-selection.test.cjs (node:test + node:vm).
// O estado é mutável entre leituras para modelar troca de conversa,
// histórico reutilizado e ficha de detalhes aberta/fechada.
// Um elemento de título pode expor o emoji de três formas distintas:
// atributo title (caractere), textContent (sem o emoji) e <img alt="❤️">
// (o alt NÃO entra no textContent — é assim que o WhatsApp Web renderiza).
// ---------------------------------------------------------------------------

function imgNodes(alts) {
  return (alts || []).map(alt => ({ getAttribute: name => (name === 'alt' ? alt : null) }));
}

function titleNode(spec) {
  return {
    getAttribute: name => (name === 'title' ? (spec.attr ?? null) : null),
    get textContent() { return spec.text ?? ''; },
    querySelectorAll: selector => (selector === 'img[alt]' ? imgNodes(spec.imgAlts) : []),
    click() { spec.onClick?.(); },
    getClientRects: () => [{}],
  };
}

function leafNode(spec) {
  return {
    get textContent() { return spec.text ?? ''; },
    childElementCount: spec.childCount ?? (spec.imgAlts?.length || 0),
    getClientRects: () => [{}],
    querySelectorAll: selector => (selector === 'img[alt]' ? imgNodes(spec.imgAlts) : []),
  };
}

function loadChat(state) {
  const timers = [];
  const body = { contains: () => false, querySelector: () => null, querySelectorAll: () => [], parentElement: null };
  const headerTitle = () => titleNode(state.headerTitle);
  const header = { querySelector: () => headerTitle(), querySelectorAll: () => [] };
  const anchor = { getAttribute: () => state.messages[0] ?? null, parentElement: null };
  const main = {
    querySelector: selector => (selector === 'header' ? header : (state.messages.length ? anchor : null)),
    querySelectorAll: selector => (selector === '[data-id]'
      ? state.messages.map(id => ({ getAttribute: () => id, parentElement: null,
          querySelectorAll: sel => (sel === 'span.selectable-text' ? [{ textContent: 'Mensagem fictícia' }] : []),
          querySelector: () => null })) : []),
    contains: node => node === anchor,
  };
  const row = {
    getAttribute: name => (name === 'data-jid' ? (state.rowJid ?? null)
      : name === 'data-id' ? (state.rowDataId ?? null) : null),
    querySelectorAll(selector) {
      if (selector === '[title]') return state.rowTitles.map(titleNode);
      if (selector === '[data-jid]') return state.rowJid ? [{ getAttribute: () => state.rowJid }] : [];
      if (selector === '[data-id]') return state.rowDataId ? [{ getAttribute: () => state.rowDataId }] : [];
      return [];
    },
    contains: () => false,
  };
  const detailsPanel = {
    getClientRects: () => [{}],
    contains: () => false,
    parentElement: body,
    querySelector: selector => (selector === '#pane-side' ? null : { click() { state.detailsOpen = false; } }),
    querySelectorAll: () => (state.details ? state.details.leaves.map(leafNode) : []),
  };
  const heading = { nodeValue: 'Dados do contato', parentElement: detailsPanel };
  const document = {
    body,
    documentElement: {},
    querySelector: selector => (selector === '#main' ? main : headerTitle()),
    querySelectorAll: selector => {
      if (!selector.includes('aria-selected')) return [];
      if (state.selectedRows === 1) return [row];
      if (state.selectedRows > 1) return [row, row];
      return [];
    },
    createTreeWalker() {
      let pending = state.detailsOpen && state.details ? heading : null;
      return { nextNode() { const node = pending; pending = null; return node; } };
    },
    addEventListener() {},
  };
  let listener;
  const context = vm.createContext({
    NodeFilter: { SHOW_TEXT: 4 },
    crypto: { randomUUID },
    setTimeout: fn => timers.push(fn),
    chrome: { runtime: { id: 'fixture-extension', onMessage: { addListener(fn) { listener = fn; } }, sendMessage: async () => {} } },
    document,
  });
  const source = fs.readFileSync(path.join(folder, 'active-chat.js'), 'utf8').replace(/\}\)\(\);\s*$/,
    'Object.assign(globalThis,{readActiveChat,followActiveChat,readChatDiagnostic,readConversationMessages,readConversationActivity,scopeNameConfirmation,getProbeStatus:()=>probeStatus});})();');
  vm.runInContext(source, context);
  const send = type => new Promise(resolve => listener({ type }, { id: 'fixture-extension' }, resolve));
  return { api: context, state, timers, send,
    runTimers() { for (const fn of timers.splice(0)) fn(); } };
}

function baseState(overrides = {}) {
  return {
    headerTitle: { attr: NAME_EMOJI, text: NAME_EMOJI },
    rowTitles: [{ attr: NAME_EMOJI, text: NAME_EMOJI }],
    rowJid: PHONE + '@c.us',
    rowDataId: null,
    messages: ['false_' + PHONE + '@c.us_M1', 'true_' + PHONE + '@c.us_M2'],
    details: null,
    detailsOpen: false,
    selectedRows: 1,
    ...overrides,
  };
}

// ============================ Classe "Fernanda" ============================

test('F1 — emoji no nome: title com caractere × textContent sem o emoji', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: null, text: NAME, imgAlts: [EMOJI] },
  }));
  const result = api.readActiveChat();
  assert.equal(result.phone, PHONE);
  assert.equal(result.label, NAME_EMOJI);
  assert.equal(api.readChatDiagnostic().status, 'phone');
});

test('F2 — @lid mascarado pela divergência de título', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: null, text: NAME, imgAlts: [EMOJI] },
    rowJid: '123456789@lid',
    messages: ['false_123456789@lid_M1'],
  }));
  const result = api.readActiveChat();
  assert.equal(result.reason, 'private-id');
  assert.equal(result.privateId, '123456789@lid');
  assert.equal(result.phone, undefined);
});

test('F3 — detalhes abertos com telefone visível + título divergente (nome não-folha)', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: null, text: NAME, imgAlts: [EMOJI] },
    rowJid: null,
    messages: [],
    detailsOpen: true,
    details: { leaves: [
      { text: NAME, imgAlts: [EMOJI], childCount: 1 },
      { text: '+55 44 99999-2222' },
    ] },
  }));
  const result = api.readActiveChat();
  assert.equal(result.phone, PHONE);
});

test('F3b — detalhes abertos, nome como folha de textContent sem o emoji', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: null, text: NAME, imgAlts: [EMOJI] },
    rowJid: null,
    messages: [],
    detailsOpen: true,
    details: { leaves: [
      { text: NAME, childCount: 0 },
      { text: '+55 44 99999-2222' },
    ] },
  }));
  const result = api.readActiveChat();
  assert.equal(result.phone, PHONE);
});

test('F4 — sem envelopes, com identidade pela linha', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: 'Contato F4', text: 'Contato F4' },
    rowTitles: [{ attr: 'Contato F4', text: 'Contato F4' }],
    rowJid: '5544999993333@c.us',
    messages: ['container-1', 'container-2'],
  }));
  const result = api.readActiveChat();
  assert.equal(result.phone, '5544999993333');
  assert.deepEqual(JSON.parse(JSON.stringify(api.readConversationMessages())), []);
});

test('F5 — conversa longa/virtualizada em dois tempos', () => {
  const state = baseState({
    headerTitle: { attr: 'Conversa A', text: 'Conversa A' },
    rowTitles: [{ attr: 'Conversa A', text: 'Conversa A' }],
    rowJid: '5544999990001@c.us',
    messages: ['false_5544999990001@c.us_A1'],
  });
  const { api } = loadChat(state);
  assert.equal(api.readActiveChat().phone, '5544999990001');
  // A janela ainda exibe os ids da conversa anterior: changing transitório.
  state.headerTitle = { attr: 'Conversa B', text: 'Conversa B' };
  state.rowTitles = [{ attr: 'Conversa B', text: 'Conversa B' }];
  state.rowJid = '5544999990002@c.us';
  const transitioning = api.readActiveChat();
  assert.equal(transitioning.reason, 'changing');
  assert.equal(transitioning.phone, undefined);
  // A janela troca para os ids da conversa B: a identidade fecha sozinha.
  state.messages = ['false_5544999990002@c.us_B1'];
  assert.equal(api.readActiveChat().phone, '5544999990002');
});

// ================================ Regressão ================================

test('R1 — conversa comum com telefone (caminho feliz do seguir)', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: 'Bruno', text: 'Bruno' },
    rowTitles: [{ attr: 'Bruno', text: 'Bruno' }],
  }));
  const followed = api.followActiveChat();
  assert.equal(followed.phone, PHONE);
  assert.equal(followed.label, 'Bruno');
});

test('R2 — conversa "(Eu)": nenhuma mensagem de entrada, geração sem contexto de cliente', () => {
  const own = '5544000000000';
  const { api } = loadChat(baseState({
    headerTitle: { attr: 'Eu', text: 'Eu' },
    rowTitles: [{ attr: 'Eu', text: 'Eu' }],
    rowJid: own + '@c.us',
    messages: ['true_' + own + '@c.us_M1', 'true_' + own + '@c.us_M2'],
  }));
  const activity = api.readConversationActivity();
  assert.equal(activity.incoming, 0);
  assert.equal(activity.lastIncomingId, null);
  const messages = api.readConversationMessages();
  assert.ok(messages.length > 0);
  assert.ok(messages.every(message => message.direction === 'saida'));
});

test('R3 — troca de conversa com histórico reutilizado (homônimo)', () => {
  const state = baseState({
    headerTitle: { attr: 'Contato', text: 'Contato' },
    rowTitles: [{ attr: 'Contato', text: 'Contato' }],
    rowJid: '5544999990001@c.us',
    messages: ['false_5544999990001@c.us_A1'],
  });
  const { api } = loadChat(state);
  assert.equal(api.readActiveChat().phone, '5544999990001');
  // Mesma linha e mesmo título, ids da conversa B, janela ainda com ids de A.
  state.rowJid = '5544999990002@c.us';
  const result = api.readActiveChat();
  assert.equal(result.reason, 'changing');
  assert.equal(result.phone, undefined, 'nunca retornar o telefone de A para B');
  state.messages = ['false_5544999990002@c.us_B1'];
  assert.equal(api.readActiveChat().phone, '5544999990002');
});

test('R4 — private-id legítimo e ambíguo', () => {
  const single = loadChat(baseState({
    headerTitle: { attr: 'Interno', text: 'Interno' },
    rowTitles: [{ attr: 'Interno', text: 'Interno' }],
    rowJid: '123456789@lid',
    messages: ['false_123456789@lid_M1'],
  }));
  assert.equal(single.api.readActiveChat().privateId, '123456789@lid');
  const double = loadChat(baseState({
    headerTitle: { attr: 'Interno', text: 'Interno' },
    rowTitles: [{ attr: 'Interno', text: 'Interno' }],
    rowJid: '123456789@lid',
    messages: ['false_123456789@lid_M1', 'false_987654321@lid_M2'],
  }));
  assert.equal(double.api.readActiveChat().reason, 'ambiguous');
  assert.equal(double.api.readActiveChat().privateId, undefined);
});

test('R5 — nome confirmado (no-phone) emite contextKey estável', () => {
  const { api } = loadChat(baseState({
    headerTitle: { attr: 'Sem Telefone', text: 'Sem Telefone' },
    rowTitles: [{ attr: 'Sem Telefone', text: 'Sem Telefone' }],
    rowJid: null,
    messages: ['opaque-anchor-1'],
  }));
  const chat = api.readActiveChat();
  assert.equal(chat.reason, 'no-phone');
  const first = api.scopeNameConfirmation(chat);
  assert.ok(first.contextKey);
  const second = api.scopeNameConfirmation(api.readActiveChat());
  assert.equal(second.contextKey, first.contextKey, 'clique na mesma linha não invalida a confirmação');
});

test('R5b — ficha de detalhes de outro contato não é adotada para a conversa aberta', () => {
  const { api } = loadChat(baseState({
    detailsOpen: true,
    details: { leaves: [
      { text: 'Outra Pessoa', childCount: 0 },
      { text: '+55 44 98888-7777' },
    ] },
  }));
  const result = api.readActiveChat();
  assert.equal(result.phone, PHONE, 'o telefone vem da linha/envelopes, nunca da ficha de homônimo');
});

// ===================== Painel: seguir padrão + vínculo @lid =================

function loadPanel({ state, contacts }) {
  const chat = loadChat(state);
  const elements = new Map();
  const actions = new Map();
  const intervals = new Map();
  const localStore = {};
  const writtenLinks = [];
  const element = id => elements.get(id) ?? elements.set(id, {
    value: '', dataset: {}, hidden: false, disabled: false, textContent: '',
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    replaceChildren() { this.value = ''; },
    querySelector() { return element('submit'); },
    addEventListener(type, callback) { actions.set(id + ':' + type, callback); },
  }).get(id);
  const account = 'fixture-consultant';
  const context = {
    chrome: {
      runtime: { id: 'fixture-extension', onMessage: { addListener() {} } },
      tabs: {
        query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
        sendMessage: (_tab, message) => chat.send(message.type),
        onActivated: { addListener() {} }, onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      },
      storage: {
        session: {
          get: async key => ({ [key]: { accessToken: 'fixture', userId: account, expiresAt: Date.now() + 60000 } }),
          set: async () => {}, remove: async () => {},
        },
        local: {
          get: async key => ({ [key]: localStore[key] }),
          set: async values => { Object.assign(localStore, values); writtenLinks.push(values); },
          remove: async key => { delete localStore[key]; },
        },
      },
    },
    document: { getElementById: element },
    navigator: { locks: { request: async (_key, callback) => callback() }, clipboard: { writeText: async () => {} } },
    confirm: () => true,
    Option: function () {},
    URL, URLSearchParams, AbortSignal, AbortController,
    supabaseUrl: 'https://example.test',
    publicKey: 'fixture',
    setInterval: (fn, ms) => intervals.set(ms, fn),
    fetch: async input => {
      const url = new URL(input);
      if (url.pathname === '/auth/v1/user') return { ok: true, json: async () => ({ id: account, email: 'consultor@example.test' }) };
      if (url.pathname === '/rest/v1/crm_pilot_leads') return { ok: true, json: async () => contacts };
      if (url.pathname === '/rest/v1/crm_pilot_messages') return { ok: true, json: async () => [] };
      throw new Error('Consulta inesperada: ' + url.pathname);
    },
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  const flush = () => new Promise(setImmediate);
  return { element, intervals, localStore, writtenLinks, chat, flush,
    follow: async () => { await intervals.get(900)(); await flush(); } };
}

test('R1-painel — seguir é o padrão: conversa com telefone seleciona o contato sem opt-in manual', async () => {
  const panel = loadPanel({
    state: baseState({ headerTitle: { attr: 'Bruno', text: 'Bruno' }, rowTitles: [{ attr: 'Bruno', text: 'Bruno' }] }),
    contacts: [{ id: 'bruno', display_name: 'Bruno', phone: PHONE }],
  });
  await panel.flush();
  await panel.follow();
  assert.equal(panel.element('follow-whatsapp').checked, true);
  assert.equal(panel.element('contact').value, 'bruno');
  assert.match(panel.element('follow-status').textContent, /Conversa localizada na carteira do CRM/);
});

test('B2 — vínculo @lid automático a partir do telefone confirmado pelo probe', async () => {
  const state = baseState({
    headerTitle: { attr: 'Fernanda Teste', text: 'Fernanda Teste', onClick: () => { state.detailsOpen = true; } },
    rowTitles: [{ attr: 'Fernanda Teste', text: 'Fernanda Teste' }],
    rowJid: '123456789@lid',
    messages: ['false_123456789@lid_M1'],
    details: { leaves: [{ text: 'Fernanda Teste' }, { text: '+55 44 99999-2222' }] },
  });
  const panel = loadPanel({ state, contacts: [{ id: 'fernanda', display_name: 'Fernanda Teste', phone: PHONE }] });
  await panel.flush();
  await panel.follow();
  panel.chat.runTimers(); // o probe lê a ficha aberta e retém o telefone verificado
  await panel.follow();
  assert.equal(panel.element('contact').value, 'fernanda');
  assert.equal(panel.localStore['okadaChatLink:fixture-consultant:123456789@lid'], 'fernanda',
    'o vínculo privateId→contato é persistido automaticamente a partir da fonte verificada (probe)');
  assert.doesNotMatch(panel.element('follow-status').textContent, /clique em Vincular/);
});
