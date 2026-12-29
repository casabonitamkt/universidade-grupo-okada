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

// F2 — copiar em todos os andares (0.3.83, arquitetura §2.4).
const fernandaVisible = () => ([
  { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá com chaise para a sala.' },
  { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou separar as opções.' },
]);

test('F2.1: andar B com draft => botão visível, draft e floor=B', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] });
  await flush(); await panel.open(2);
  const button = panel.element('live-copy');
  assert.equal(button.hidden, false);
  assert.equal(button.dataset.draft, 'Olá! Sou Consultora, da Casa Bonita. Rascunho fictício.');
  assert.equal(button.dataset.floor, 'B');
});

test('F2.2: clique no B com conversa idêntica => clipboard recebe o draft e o status diz Copiado', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] });
  await flush(); await panel.open(2);
  await panel.element('live-copy').events.click();
  await flush();
  assert.deepEqual(panel.clipboard, ['Olá! Sou Consultora, da Casa Bonita. Rascunho fictício.']);
  assert.match(panel.element('live-status').textContent, /^Copiado\./);
});

test('F2.3: clique no B com a conversa relida diferente => não copia, limpa a orientação e avisa', async () => {
  const fixture = { contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  fixture.visible = [...fernandaVisible(), { id: 'f3', direction: 'entrada', kind: 'text', body: 'Mudei de ideia, quero uma mesa.' }];
  await panel.element('live-copy').events.click();
  await flush();
  assert.deepEqual(panel.clipboard, []);
  assert.equal(panel.element('live-advice').hidden, true);
  assert.equal(panel.element('live-status').textContent, 'A conversa mudou. Aguarde a sugestão atualizada.');
});

test('F2.4: andar A intacto — copia pelo caminho A; sem contato na carteira, não copia', async () => {
  const ok = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], crm: [{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa.' }] });
  await flush(); await ok.open(2);
  assert.equal(ok.element('live-copy').hidden, false);
  await ok.element('live-copy').events.click();
  await flush();
  assert.deepEqual(ok.clipboard, ['Olá! Sou Consultora, da Casa Bonita. Rascunho fictício.']);

  const blocked = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], crm: [{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa.' }], verifyEmpty: true });
  await flush(); await blocked.open(2);
  await blocked.element('live-copy').events.click();
  await flush();
  assert.deepEqual(blocked.clipboard, [], 'verifyCopyAccess barra a cópia do A sem contato na carteira');
});

test('F2.5: orientação do B sem bloco Mensagem para WhatsApp => botão hidden e draft vazio', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [],
    analysis: 'Orientação sem rascunho aproveitável.' });
  await flush(); await panel.open(2);
  const html = fs.readFileSync(path.join(folder, 'panel.html'), 'utf8');
  assert.match(html, /id="live-copy" type="button" hidden>Copiar mensagem pronta</);
  assert.equal(panel.element('live-copy').hidden, true);
  assert.equal(panel.element('live-copy').dataset.draft, '');
});
