const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Suíte nova da 0.3.82 — item 3 (carteira se atualiza sozinha, com a guarda
// de 6 passos) e item 5 lado painel (link "Abrir este contato no CRM").
// Harness com fetch contável, carteira mutável entre chamadas e relógio
// falso (Date controlável), conforme o plano de arquitetura §8.2.

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const flush = async (turns = 30) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };
const HIDDEN_AT_START = ['live-advice', 'live-copy', 'result', 'confirm-chat', 'unlink-chat', 'link-chat',
  'panel-account', 'workspace', 'link-body', 'manual-body', 'advice-sections', 'advice-situation',
  'advice-next', 'advice-draft', 'advice-care', 'link-badge', 'wait-slot', 'whatsapp-contact-name',
  'advice-client-name', 'advice-source', 'contact-context', 'open-contact-crm'];

function createPanel(fixture) {
  const elements = {};
  const timers = {};
  const records = [];
  const docListeners = {};
  const winListeners = {};
  const linked = {};
  let onRuntimeMessage = null;
  let fakeNow = Date.now();
  let leadsFetches = 0;
  class FakeDate extends Date { static now() { return fakeNow; } }
  const element = id => elements[id] ??= {
    value: '', textContent: '', dataset: {}, attributes: {}, options: [], href: '',
    hidden: HIDDEN_AT_START.includes(id),
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    events: {},
    replaceChildren(...kids) { this.options = kids; this.value = ''; },
    querySelector() { return element('submit'); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(event, handler) { this.events[event] = handler; },
    focus() {},
  };
  const chrome = {
    runtime: { id: 'fixture-extension', getManifest: () => ({ version: '0.3.82' }), onMessage: { addListener: h => { onRuntimeMessage = h; } } },
    tabs: {
      onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
      query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
      sendMessage: async (_tab, message) => {
        if (message.type === 'okada-conversation-messages') return { messages: (fixture.visible || []).map(m => ({ ...m })) };
        return fixture.chat;
      },
    },
    storage: {
      session: {
        get: async () => ({ okadaCopilotSession: { accessToken: 'test', userId: 'pilot', email: 'consultora@example.test', displayName: 'Consultora Teste', expiresAt: fakeNow + 600000 } }),
        set: async () => {}, remove: async () => {},
      },
      local: {
        get: async key => ({ [key]: linked[key] }),
        set: async values => { Object.assign(linked, values); },
        remove: async key => { delete linked[key]; },
        setAccessLevel: async () => {},
      },
    },
  };
  const documentElement = { dataset: { theme: 'light' } };
  const context = {
    chrome,
    navigator: { locks: { request: async (_k, cb) => cb() }, clipboard: { writeText: async () => {} } },
    document: { getElementById: element, documentElement, hidden: false, addEventListener: (t, h) => { docListeners[t] = h; } },
    window: { addEventListener: (t, h) => { winListeners[t] = h; } },
    confirm: () => true,
    Option: function (text, value) { this.text = text; this.value = value; },
    URL, URLSearchParams, AbortSignal, AbortController, Date: FakeDate,
    supabaseUrl: 'https://example.test', publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: async (url, options) => {
      if (url.includes('/rest/v1/crm_pilot_leads')) {
        leadsFetches++;
        if (fixture.failLeads) return { ok: false, status: 500, json: async () => ({}) };
        const q = new URL(url).searchParams;
        const id = q.get('id')?.slice(3);
        return { ok: true, json: async () => fixture.getContacts().filter(c => !id || c.id === id) };
      }
      return {
        ok: true,
        json: async () => {
          if (url.includes('/rest/v1/crm_pilot_messages')) return (fixture.crm || []).map(m => ({ ...m }));
          if (url.includes('/rest/v1/crm_copilot_generations')) { records.push(JSON.parse(options.body)[0]); return [{ id: 'registro-fixture' }]; }
          if (url.includes('/functions/v1/crm-copiloto')) return { analysis: fixture.analysis };
          return [];
        },
      };
    },
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers, records, docListeners, winListeners,
    leadsFetches: () => leadsFetches,
    open: async (cycles = 2) => { for (let i = 0; i < cycles; i++) { await timers[900](); await flush(); } },
    runtime: (msg, sender) => onRuntimeMessage && onRuntimeMessage(msg, sender || { id: 'fixture-extension', tab: { id: 1 } }),
    advance: ms => { fakeNow += ms; },
    fireVisibility: () => { docListeners.visibilitychange && docListeners.visibilitychange(); },
    fireFocus: () => { winListeners.focus && winListeners.focus(); },
  };
}

const anaContact = { id: 'ana', display_name: 'Ana Cliente', phone: '5544991119111', stage: 'novo' };
const novoContact = { id: 'novo', display_name: 'Cliente Nova', phone: '5544977776666', stage: 'novo' };
const anaChat = () => ({ phone: '5544991119111', label: 'Ana Cliente', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } });
const strangerChat = () => ({ phone: '5544977776666', label: 'Cliente Nova', activity: { total: 1, lastId: 's1', lastIncomingId: 's1', incoming: 1, previousIncomingIds: [] } });
const anaCrm = () => ([{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar para seis pessoas.' }]);
const ADVICE = 'A cliente quer uma mesa para seis pessoas.\n\nPergunte quando ela precisa da mesa.\nMensagem para WhatsApp: Olá! Separei opções.\nCuidado: não prometa prazo.';
const optionValues = panel => panel.element('contact').options.map(o => o.value);

function anaFixture(extra = {}) {
  let portfolio = [anaContact];
  return {
    fixture: { getContacts: () => portfolio, chat: anaChat(), visible: [], crm: anaCrm(), analysis: ADVICE, ...extra },
    setPortfolio: next => { portfolio = next; },
  };
}

test('item 3a: reexibição do painel aplica a carteira nova sem tocar seleção, busca nem orientação', async () => {
  const { fixture, setPortfolio } = anaFixture();
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  assert.equal(panel.element('contact').value, 'ana');
  assert.equal(panel.element('live-advice').hidden, false);
  const adviceBefore = panel.element('live-advice').textContent;
  const liveStatusBefore = panel.element('live-status').textContent;
  panel.element('search').value = '';
  const fetchesBefore = panel.leadsFetches();
  setPortfolio([anaContact, novoContact]);
  panel.advance(61000);
  panel.fireVisibility();
  await flush();
  assert.equal(panel.leadsFetches(), fetchesBefore + 1, 'uma busca extra de carteira');
  assert.ok(optionValues(panel).includes('novo'), 'o contato novo entrou nas opções');
  assert.equal(panel.element('contact').value, 'ana', 'seleção preservada');
  assert.equal(panel.element('search').value, '', 'busca intacta');
  assert.equal(panel.element('live-advice').textContent, adviceBefore, 'orientação intacta');
  assert.equal(panel.element('live-advice').hidden, false);
  assert.equal(panel.element('live-status').textContent, liveStatusBefore, 'status ao vivo intacto');
});

test('item 3a (gatilho B): conversa aberta sem correspondente dispara a recarga e o card novo passa a existir', async () => {
  let portfolio = [anaContact];
  const fixture = { getContacts: () => portfolio, chat: strangerChat(), visible: [], crm: [], analysis: ADVICE };
  const panel = createPanel(fixture);
  await flush(); await panel.open(1);
  const afterOpen = panel.leadsFetches();
  assert.ok(afterOpen > 1, 'o gatilho B já disparou uma recarga no primeiro ciclo');
  portfolio = [anaContact, novoContact];
  panel.advance(61000);
  await panel.open(1);
  await flush();
  assert.ok(optionValues(panel).includes('novo'), 'com a carteira aplicada, o card da conversa aberta existe nas opções');
});

test('item 3b: intervalo mínimo de 60s — três gatilhos na janela viram uma busca só', async () => {
  const { fixture } = anaFixture();
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  panel.advance(61000);
  panel.fireVisibility(); await flush();
  const afterFirst = panel.leadsFetches();
  panel.fireVisibility(); panel.fireFocus(); await panel.open(1); await flush();
  assert.equal(panel.leadsFetches(), afterFirst, 'dentro da janela, nenhum gatilho busca de novo');
  panel.advance(61000);
  panel.fireFocus(); await flush();
  assert.equal(panel.leadsFetches(), afterFirst + 1, 'passada a janela, o próximo gatilho busca');
});

test('item 3c: adiamento — carteira nova sem a selecionada NÃO é aplicada', async () => {
  const { fixture, setPortfolio } = anaFixture();
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  const adviceBefore = panel.element('live-advice').textContent;
  const liveStatusBefore = panel.element('live-status').textContent;
  const optionsBefore = optionValues(panel);
  setPortfolio([novoContact]);
  panel.advance(61000);
  const fetchesBefore = panel.leadsFetches();
  panel.fireVisibility(); await flush();
  assert.equal(panel.leadsFetches(), fetchesBefore + 1, 'a busca aconteceu');
  assert.deepEqual(optionValues(panel), optionsBefore, 'a aplicação não: opções idênticas');
  assert.equal(panel.element('contact').value, 'ana');
  assert.equal(panel.element('live-advice').textContent, adviceBefore);
  assert.equal(panel.element('live-status').textContent, liveStatusBefore);
});

test('item 3d: adiamento — selecionada sairia do filtro atual, NÃO aplica', async () => {
  const { fixture, setPortfolio } = anaFixture();
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  panel.element('search').value = 'Ana';
  panel.element('search').events.input();
  assert.equal(panel.element('contact').value, 'ana');
  const optionsBefore = panel.element('contact').options.map(o => o.text);
  setPortfolio([{ ...anaContact, display_name: 'Zuleica Cliente' }]);
  panel.advance(61000);
  panel.fireVisibility(); await flush();
  assert.deepEqual(panel.element('contact').options.map(o => o.text), optionsBefore, 'carteira antiga mantida');
  assert.equal(panel.element('contact').value, 'ana');
  assert.equal(panel.element('search').value, 'Ana');
});

test('item 3e: recarga que falha é silenciosa — nenhum status muda e a carteira fica', async () => {
  const { fixture } = anaFixture({ failLeads: false });
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  const before = ['status', 'live-status', 'follow-status'].map(id => panel.element(id).textContent);
  fixture.failLeads = true;
  panel.advance(61000);
  panel.fireVisibility(); await flush();
  assert.deepEqual(['status', 'live-status', 'follow-status'].map(id => panel.element(id).textContent), before);
  assert.ok(optionValues(panel).includes('ana'), 'carteira antiga mantida');
  assert.equal(panel.element('contact').value, 'ana');
});

test('item 5 (painel): link abre o contato selecionado no CRM; andar B puro e logout escondem', async () => {
  const { fixture } = anaFixture();
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  const link = panel.element('open-contact-crm');
  assert.equal(link.hidden, false);
  assert.ok(link.href.endsWith('crm-piloto.html?lead=ana'), 'href com o contrato ?lead=<id>: ' + link.href);
  panel.element('sign-out').events.click();
  await flush();
  assert.equal(link.hidden, true, 'após sair, o link some');

  const fernandaContact = { id: 'fernanda', display_name: 'Fernanda Teste', phone: '5544900000000', stage: 'novo' };
  const bFixture = {
    getContacts: () => [fernandaContact],
    chat: { reason: 'no-phone', label: 'Fernanda Teste', contextKey: 'ctx-fernanda', activity: { total: 2, lastId: 'f2', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } },
    visible: [
      { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá com chaise.' },
      { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou separar as opções.' },
    ],
    crm: [], analysis: ADVICE,
  };
  const bPanel = createPanel(bFixture);
  await flush(); await bPanel.open(2);
  assert.equal(bPanel.element('live-advice').hidden, false, 'andar B exibindo orientação');
  assert.equal(bPanel.element('open-contact-crm').hidden, true, 'sem contato, sem vínculo e sem confirmação: link escondido');
});
