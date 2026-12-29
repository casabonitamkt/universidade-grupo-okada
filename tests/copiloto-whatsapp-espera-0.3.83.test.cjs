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

// ---------- Harness de leitura (active-chat.js) ----------
const extFolder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const plain = value => JSON.parse(JSON.stringify(value));
const CHAT_ID = '5544987654321@c.us';
const pid = stanza => `${CHAT_ID}_${stanza}`;
function msgNode(id, { text = null, cls = '', pre = undefined, media = null } = {}) {
  const copyable = pre === undefined ? null : { getAttribute: name => (name === 'data-pre-plain-text' ? pre : null) };
  return {
    parentElement: null,
    getAttribute: name => (name === 'data-id' ? id : name === 'class' ? (cls || null) : null),
    querySelectorAll: selector => (selector === 'span.selectable-text' && text !== null ? [{ textContent: text }] : []),
    querySelector: selector => {
      if (selector === '.copyable-text') return copyable;
      if (media === 'image' && selector === 'img') return {};
      if (media === 'video' && selector === 'video') return {};
      return null;
    },
  };
}
function loadReader(nodes) {
  const header = { querySelector: () => null, querySelectorAll: () => [] };
  const main = {
    querySelector: selector => (selector === 'header' ? header : null),
    querySelectorAll: selector => {
      if (selector === '[data-id]') return nodes;
      if (selector === '[data-id^="true_"], [data-id^="false_"]') return nodes.filter(n => /^(?:true|false)_/.test(n.getAttribute('data-id') || ''));
      return [];
    },
    contains: () => true,
  };
  const context = vm.createContext({
    crypto: { randomUUID: () => 'fixture-key' }, setTimeout,
    MutationObserver: class { observe() {} },
    chrome: { runtime: { id: 'fixture-extension', onMessage: { addListener() {} }, sendMessage: async () => {} } },
    document: {
      documentElement: {}, body: {},
      querySelector: selector => (selector === '#main' ? main : null),
      querySelectorAll: () => [], addEventListener() {},
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    NodeFilter: { SHOW_TEXT: 4 },
  });
  const source = fs.readFileSync(path.join(extFolder, 'active-chat.js'), 'utf8').replace(/\}\)\(\);\s*$/,
    'globalThis.__t={readConversationMessages,readChatDiagnostic};})();');
  vm.runInContext(source, context);
  return context.__t;
}
const container = { parentElement: null, getAttribute: () => null, querySelectorAll: () => [], querySelector: () => null };
const withParent = node => { node.parentElement = container; return node; };

test('F7.1: [09:41, 29/12/2026] => time parseado correto', () => {
  const api = loadReader([container, withParent(msgNode(pid('M1'), { text: 'oi', cls: 'message-in', pre: '[09:41, 29/12/2026] Cliente Teste: ' }))]);
  const messages = plain(api.readConversationMessages());
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].time, { time: '09:41', date: '2026-12-29' });
});

test('F7.2: formas fora do fechado (12h, sem data, sem colchete, data inválida) => sem time, sem exceção', () => {
  for (const pre of ['[9:41 PM, 29/12/2026] Cliente: ', '[09:41] Cliente: ', '09:41, 29/12/2026 Cliente: ', '[09:41, 31/02/2026] Cliente: ']) {
    const api = loadReader([container, withParent(msgNode(pid('M1'), { text: 'oi', cls: 'message-in', pre }))]);
    const messages = plain(api.readConversationMessages());
    assert.equal(messages.length, 1, pre);
    assert.equal(messages[0].time, undefined, pre);
  }
  const anchor = loadReader([container, withParent(msgNode(pid('M9'), { text: 'oi', cls: 'message-in', pre: '[09:41, 29/12/2026] Cliente: ' }))]);
  assert.ok(anchor.readChatDiagnostic().timeCensus, 'âncora: o censo de horário existe na 0.3.83');
});

test('F7.3: mídia sem .copyable-text => sem time e demais campos intactos', () => {
  const api = loadReader([container, withParent(msgNode(pid('M1'), { text: 'foto', cls: 'message-in', media: 'image' }))]);
  assert.deepEqual(plain(api.readConversationMessages()), [
    { id: pid('M1'), direction: 'entrada', kind: 'image', body: 'foto' },
  ]);
  assert.ok(api.readChatDiagnostic().timeCensus, 'âncora: o censo de horário existe na 0.3.83');
});

test('F7.4: censo — contadores e formas fechadas exatos, sem vazar nome nem horário', () => {
  const api = loadReader([container,
    withParent(msgNode(pid('M1'), { text: 'oi', cls: 'message-in', pre: '[09:41, 29/12/2026] Maria Secreta: ' })),
    withParent(msgNode(pid('M2'), { text: 'oi', cls: 'message-out', pre: '[09:42, 29/12/2026] Loja Secreta: ' })),
  ]);
  const diagnostic = api.readChatDiagnostic();
  assert.ok(diagnostic.timeCensus, 'censo presente');
  assert.equal(diagnostic.timeCensus.units, 2);
  assert.equal(diagnostic.timeCensus.unitsWithCopyable, 2);
  assert.equal(diagnostic.timeCensus.unitsWithPrePlain, 2);
  assert.equal(diagnostic.timeCensus.shapes.bracketTimeDate, 2);
  assert.equal(diagnostic.timeCensus.timeParseOk, 2);
  assert.equal(diagnostic.timeCensus.monotonicOk, 1);
  assert.equal(diagnostic.timeCensus.lastIncomingHasTime, 1);
  const serialized = JSON.stringify(diagnostic);
  assert.doesNotMatch(serialized, /Maria Secreta|Loja Secreta|09:41|09:42/);
});

// ---------- Selo no painel ----------
const NOW = Date.UTC(2026, 11, 29, 13, 0); // 10:00 em America/Sao_Paulo
const timed = (id, direction, time) => ({ id, direction, kind: 'text', body: 'mensagem ' + id, time: { time, date: '2026-12-29' } });
const sealPanel = (visible) => createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible, crm: [], now: NOW });

test('F7.5: última entrada há 2h com condições íntegras => selo âmbar "esperando há 2h"', async () => {
  const panel = sealPanel([timed('f1', 'saida', '07:00'), timed('f2', 'entrada', '08:00')]);
  await flush(); await panel.open(2);
  const slot = panel.element('wait-slot');
  assert.equal(slot.hidden, false);
  assert.equal(slot.textContent, 'esperando há 2h');
  assert.equal(slot.dataset.kind, 'wait');
});

test('F7.6: última entrada há 5h => selo vermelho (wait-long)', async () => {
  const panel = sealPanel([timed('f1', 'saida', '04:00'), timed('f2', 'entrada', '05:00')]);
  await flush(); await panel.open(2);
  const slot = panel.element('wait-slot');
  assert.equal(slot.hidden, false);
  assert.equal(slot.textContent, 'esperando há 5h');
  assert.equal(slot.dataset.kind, 'wait-long');
});

test('F7.7: fail-closed — inversão, última entrada sem horário ou presença <95% => selo hidden e vazio', async () => {
  const anchor = sealPanel([timed('f1', 'saida', '07:00'), timed('f2', 'entrada', '08:00')]);
  await flush(); await anchor.open(2);
  assert.equal(anchor.element('wait-slot').hidden, false, 'âncora: com condições íntegras, o selo aparece');
  const inversao = sealPanel([timed('f1', 'entrada', '08:00'), timed('f2', 'entrada', '07:00')]);
  await flush(); await inversao.open(2);
  assert.equal(inversao.element('wait-slot').hidden, true);
  assert.equal(inversao.element('wait-slot').textContent, '');

  const semHora = sealPanel([timed('f1', 'saida', '07:00'), { id: 'f2', direction: 'entrada', kind: 'text', body: 'sem horário' }]);
  await flush(); await semHora.open(2);
  assert.equal(semHora.element('wait-slot').hidden, true);

  const many = [];
  for (let i = 0; i < 9; i++) many.push(timed('m' + i, i % 2 ? 'saida' : 'entrada', '0' + (i % 10) + ':00'));
  many.push({ id: 'm9', direction: 'entrada', kind: 'text', body: 'sem horário no meio' });
  many.push(timed('m10', 'entrada', '08:00'));
  const presenca = sealPanel(many);
  await flush(); await presenca.open(2);
  assert.equal(presenca.element('wait-slot').hidden, true, 'presença 10/11 < 95% derruba o selo');
});

test('F7.8: última mensagem de saída => sem selo (quem espera é a loja)', async () => {
  const anchor = sealPanel([timed('f1', 'saida', '07:00'), timed('f2', 'entrada', '08:00')]);
  await flush(); await anchor.open(2);
  assert.equal(anchor.element('wait-slot').hidden, false, 'âncora: com o cliente esperando, o selo aparece');
  const panel = sealPanel([timed('f1', 'entrada', '05:00'), timed('f2', 'saida', '06:00')]);
  await flush(); await panel.open(2);
  assert.equal(panel.element('wait-slot').hidden, true);
  assert.equal(panel.element('wait-slot').textContent, '');
});
