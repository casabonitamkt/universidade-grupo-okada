const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const flush = async (turns = 30) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };
const HIDDEN_AT_START = ['live-advice', 'live-copy', 'result', 'confirm-chat', 'unlink-chat', 'link-chat',
  'panel-account', 'workspace', 'link-body', 'manual-body', 'advice-sections', 'advice-situation',
  'advice-next', 'advice-draft', 'advice-care', 'link-badge', 'wait-slot', 'whatsapp-contact-name',
  'advice-client-name', 'advice-source', 'contact-context', 'open-contact-crm',
  'roteiro-checklist', 'combinados', 'advice-feedback',
  'roteiro-item-apresentacao', 'roteiro-item-loja', 'roteiro-item-troca', 'roteiro-item-descoberta',
  'combinados-item-0', 'combinados-item-1', 'combinados-item-2', 'combinados-item-3'];

function createPanel(fixture) {
  const elements = {};
  const timers = {};
  const records = [];
  const patches = [];
  const briefings = [];
  const clipboard = [];
  const linked = { ...(fixture.linked || {}) };
  let onRuntimeMessage = null;
  let fakeNow = fixture.now ?? Date.now();
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])); }
    static now() { return fakeNow; }
  }
  const element = id => elements[id] ??= {
    value: '', textContent: '', dataset: {}, attributes: {}, options: [],
    hidden: HIDDEN_AT_START.includes(id),
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    disabled: false,
    events: {},
    replaceChildren(...kids) { this.options = kids; this.value = ''; },
    querySelector() { return element('submit'); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(event, handler) { this.events[event] = handler; },
    focus() {}, select() {},
  };
  const chrome = {
    runtime: { id: 'fixture-extension', getManifest: () => ({ version: '0.3.83' }), onMessage: { addListener: h => { onRuntimeMessage = h; } } },
    tabs: {
      onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
      query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
      sendMessage: async (_tab, message) => {
        if (message.type === 'okada-conversation-messages') {
          if (fixture.channelDead) return null;
          return { messages: (fixture.visible || []).map(m => ({ ...m })) };
        }
        return fixture.chat;
      },
    },
    storage: {
      session: {
        get: async () => ({ okadaCopilotSession: { accessToken: 'test', userId: 'pilot', email: 'consultora@example.test', displayName: fixture.displayName ?? 'Consultora Teste', expiresAt: fakeNow + 600000 } }),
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
    navigator: {
      locks: { request: async (_k, cb) => cb() },
      clipboard: { writeText: async text => { if (fixture.clipboardFail) throw new Error('clipboard'); clipboard.push(text); } },
    },
    document: { getElementById: element, documentElement, hidden: false, addEventListener: () => {} },
    window: { addEventListener: () => {} },
    confirm: () => true,
    Option: function (text, value) { this.text = text; this.value = value; },
    URL, URLSearchParams, AbortSignal, AbortController, Date: FakeDate, Intl,
    supabaseUrl: 'https://example.test', publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: async (url, options = {}) => {
      if (options.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(options.body) });
        return { ok: !fixture.patchFail, status: fixture.patchFail ? 500 : 204, json: async () => ({}) };
      }
      return {
        ok: true,
        json: async () => {
          if (url.includes('/rest/v1/crm_pilot_leads')) {
            const q = new URL(url).searchParams;
            const id = q.get('id')?.slice(3);
            if (id && fixture.verifyEmpty) return [];
            return (fixture.contacts || []).filter(c => !id || c.id === id);
          }
          if (url.includes('/rest/v1/crm_pilot_messages')) return (fixture.crm || []).map(m => ({ ...m }));
          if (url.includes('/rest/v1/crm_copilot_generations')) {
            if (fixture.failGeneration) return { ok: false, json: async () => ({}) };
            records.push(JSON.parse(options.body)[0]);
            return [{ id: fixture.generationId || 'gen-fixture-1' }];
          }
          if (url.includes('/functions/v1/crm-copiloto')) {
            const { briefing } = JSON.parse(options.body);
            briefings.push(briefing);
            const analysis = typeof fixture.analysis === 'function' ? fixture.analysis(briefing) : fixture.analysis;
            return { analysis: analysis || 'Passo a passo do atendimento.\nMensagem para WhatsApp: Rascunho fictício.\nCuidado: revisar antes de enviar.' };
          }
          if (url.includes('/rest/v1/profiles')) return [];
          return [];
        },
      };
    },
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers, records, patches, briefings, clipboard, fixture,
    open: async (cycles = 2) => { for (let i = 0; i < cycles; i++) { await timers[900](); await flush(); } },
    runtime: (msg, sender) => onRuntimeMessage && onRuntimeMessage(msg, sender || { id: 'fixture-extension', tab: { id: 1 } }),
  };
}

const anaContact = { id: 'ana', display_name: 'Ana Cliente', phone: '5544991112222', stage: 'novo' };
const anaChat = () => ({ phone: '5544991112222', label: 'Ana Cliente', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } });
const fernandaContact = { id: 'fernanda', display_name: 'Fernanda Teste', phone: '5544900000000', stage: 'novo' };
const fernandaChat = () => ({ reason: 'no-phone', label: 'Fernanda Teste', contextKey: 'ctx-fernanda', activity: { total: 2, lastId: 'f2', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } });

// F5 — feedback Segui / Não se aplica (0.3.83, arquitetura §5.7).
const anaCrm = () => ([{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar.' }]);
const aPanel = (extra = {}) => createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], crm: anaCrm(), ...extra });

test('F5.1: geração do andar A registrada => bloco de feedback visível', async () => {
  const panel = aPanel();
  await flush(); await panel.open(2);
  assert.equal(panel.records.length, 1);
  assert.equal(panel.element('advice-feedback').hidden, false);
});

test('F5.2: Segui => PATCH por id com outcome usada e aria-pressed no botão', async () => {
  const panel = aPanel();
  await flush(); await panel.open(2);
  assert.equal(typeof panel.element('feedback-followed').events.click, 'function', 'handler de feedback existe');
  await panel.element('feedback-followed').events.click();
  await flush();
  assert.equal(panel.patches.length, 1);
  assert.match(panel.patches[0].url, /crm_copilot_generations\?id=eq\.gen-fixture-1/);
  assert.deepEqual(panel.patches[0].body, { outcome: 'usada' });
  assert.equal(panel.element('feedback-followed').getAttribute('aria-pressed'), 'true');
  assert.equal(panel.element('advice-feedback').dataset.outcome, 'usada');
});

test('F5.3: Não se aplica => PATCH com outcome descartada', async () => {
  const panel = aPanel();
  await flush(); await panel.open(2);
  assert.equal(typeof panel.element('feedback-followed').events.click, 'function', 'handler de feedback existe');
  await panel.element('feedback-not-applicable').events.click();
  await flush();
  assert.equal(panel.patches.length, 1);
  assert.deepEqual(panel.patches[0].body, { outcome: 'descartada' });
  assert.equal(panel.element('feedback-not-applicable').getAttribute('aria-pressed'), 'true');
});

test('F5.4: trocar de ideia => segundo PATCH com o novo valor e aria-pressed movido', async () => {
  const panel = aPanel();
  await flush(); await panel.open(2);
  assert.equal(typeof panel.element('feedback-followed').events.click, 'function', 'handler de feedback existe');
  await panel.element('feedback-followed').events.click(); await flush();
  await panel.element('feedback-not-applicable').events.click(); await flush();
  assert.equal(panel.patches.length, 2);
  assert.deepEqual(panel.patches[1].body, { outcome: 'descartada' });
  assert.equal(panel.element('feedback-followed').getAttribute('aria-pressed'), 'false');
  assert.equal(panel.element('feedback-not-applicable').getAttribute('aria-pressed'), 'true');
});

test('F5.5: PATCH com erro => status de falha visível, botões reabilitados, nenhum aria-pressed', async () => {
  const panel = aPanel({ patchFail: true });
  await flush(); await panel.open(2);
  assert.equal(typeof panel.element('feedback-followed').events.click, 'function', 'handler de feedback existe');
  await panel.element('feedback-followed').events.click();
  await flush();
  assert.equal(panel.element('live-status').textContent, 'Não consegui registrar seu retorno. A orientação continua valendo.');
  assert.equal(panel.element('feedback-followed').disabled, false);
  assert.notEqual(panel.element('feedback-followed').getAttribute('aria-pressed'), 'true');
});

test('F5.6: andar B registrado => botões visíveis e PATCH idêntico por id', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), crm: [],
    visible: [
      { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá.' },
      { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde.' },
    ] });
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-feedback').hidden, false);
  await panel.element('feedback-followed').events.click();
  await flush();
  assert.equal(panel.patches.length, 1);
  assert.match(panel.patches[0].url, /id=eq\.gen-fixture-1/);
  assert.deepEqual(panel.patches[0].body, { outcome: 'usada' });
});

test('F5.7: geração NÃO registrada => bloco de feedback hidden', async () => {
  const registered = aPanel();
  await flush(); await registered.open(2);
  assert.equal(registered.element('advice-feedback').hidden, false, 'âncora: com registro, o bloco aparece');
  const panel = aPanel({ failGeneration: true });
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-feedback').hidden, true);
});
