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
          if (url.includes('/rest/v1/profiles')) return fixture.profileRows ?? [];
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

// Item 1 (0.3.84, arquitetura §1.4) — a garantia determinística na PONTA:
// rascunho exibido, dataset.draft e suggestion gravado, nunca só o briefing.
const bVisible84 = (extra = []) => ([
  { id: 'f1', direction: 'entrada', kind: 'text', body: 'Quero um sofá para a sala.' },
  { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou verificar as opções.' },
  ...extra,
]);
const analysis84 = draft => 'Situação: cliente pediu um sofá.\nMensagem para WhatsApp: ' + draft + '\nCuidado: revisar antes de enviar.';
const bPanel84 = (analysis, displayName, extra = {}) => createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: bVisible84(), crm: [], displayName, analysis, ...extra });

test('84-1.1: andar B, saída real sem nome (consultora) => abertura imposta no exibido, no draft e no gravado', async () => {
  const panel = bPanel84(analysis84('Olá, sou consultora da Casa Bonita Móveis. Você procura um sofá de quantos lugares?'), 'Thiago Souza');
  await flush(); await panel.open(2);
  const draft = panel.element('live-copy').dataset.draft;
  assert.ok(draft.startsWith('Olá! Sou Thiago, da Casa Bonita.'), draft);
  assert.ok(draft.includes('Você procura um sofá de quantos lugares?'), draft);
  assert.equal(panel.element('advice-draft-text').textContent, draft);
  assert.ok(!/sou consultora/i.test(draft), draft);
  assert.equal((draft.match(/Olá/g) || []).length, 1, draft);
  assert.equal(panel.records.length, 1);
  assert.ok(panel.records[0].action_payload.suggestion.includes('Olá! Sou Thiago, da Casa Bonita.'), panel.records[0].action_payload.suggestion);
  assert.ok(!('attendant_name_missing' in panel.records[0].action_payload));
});

test('84-1.2: andar A, saída real sem nome (Sou da Casa Bonita) => abertura imposta', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], displayName: 'Juliana Silva',
    crm: [{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar.' }],
    analysis: analysis84('Olá! Sou da Casa Bonita. Temos opções lindas para você.') });
  await flush(); await panel.open(2);
  const draft = panel.element('live-copy').dataset.draft;
  assert.ok(draft.startsWith('Olá! Sou Juliana, da Casa Bonita.'), draft);
  assert.ok(draft.includes('Temos opções lindas para você.'), draft);
  assert.equal((draft.match(/Sou da Casa Bonita/g) || []).length, 0, draft);
  assert.ok(panel.records[0].action_payload.suggestion.includes('Olá! Sou Juliana, da Casa Bonita.'));
});

test('84-1.3: andar A, modelo obediente com nome e artigo => rascunho byte-idêntico', async () => {
  const original = 'Olá! Sou a Juliana, da Casa Bonita. Você procura um sofá de quantos lugares?';
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], displayName: 'Juliana Silva',
    crm: [{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero um sofá.' }],
    analysis: analysis84(original) });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-copy').dataset.draft, original);
});

test('84-1.4: sem saudação nem apresentação => abertura prefixada e pergunta capitalizada sobrevive', async () => {
  const panel = bPanel84(analysis84('você procura um sofá de quantos lugares?'), 'Thiago Souza');
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-copy').dataset.draft, 'Olá! Sou Thiago, da Casa Bonita. Você procura um sofá de quantos lugares?');
});

test('84-1.5: consultora já se apresentou na conversa => rascunho intacto (trava)', async () => {
  const original = 'Temos esse modelo em três cores. Qual você prefere?';
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), crm: [], displayName: 'Juliana Silva',
    visible: [
      { id: 'f1', direction: 'entrada', kind: 'text', body: 'Quero um sofá.' },
      { id: 'f2', direction: 'saida', kind: 'text', body: 'Sou a Juliana, da Casa Bonita. Como posso ajudar?' },
    ], analysis: analysis84(original) });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-copy').dataset.draft, original);
});

test('84-1.6: fluxo manual => #draft e suggestion gravado abrem com o nome', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], displayName: 'Thiago Souza',
    crm: [{ id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar.' }],
    analysis: analysis84('Olá, sou consultora da Casa Bonita Móveis. Você procura mesa de quantos lugares?') });
  await flush(60);
  panel.element('follow-whatsapp').checked = false;
  panel.element('contact').value = 'ana';
  await panel.element('generate').events.click();
  await flush(60);
  assert.ok(panel.element('draft').value.startsWith('Olá! Sou Thiago, da Casa Bonita.'), panel.element('draft').value);
  assert.ok(panel.element('analysis').textContent.includes('Olá! Sou Thiago, da Casa Bonita.'));
  const manual = panel.records.find(r => r.action_type === 'orientacao_manual');
  assert.ok(manual, 'registro manual gravado');
  assert.ok(manual.action_payload.suggestion.includes('Olá! Sou Thiago, da Casa Bonita.'));
});

test('84-1.7: fallback profiles.full_name => nome resolvido, usado na abertura e exibido na conta', async () => {
  const panel = bPanel84(analysis84('Olá! Sou da Casa Bonita. Posso ajudar?'), '', { profileRows: [{ full_name: 'Juliana Silva' }] });
  await flush(); await panel.open(2);
  assert.ok(panel.element('live-copy').dataset.draft.startsWith('Olá! Sou Juliana, da Casa Bonita.'), panel.element('live-copy').dataset.draft);
  assert.ok(panel.element('panel-account').textContent.includes('Juliana Silva'), panel.element('panel-account').textContent);
});

test('84-1.8: vazio genuíno => sem nome inventado, aviso na conta e attendant_name_missing no payload', async () => {
  const original = 'Olá! Sou da Casa Bonita. Posso ajudar?';
  const panel = bPanel84(analysis84(original), '', { profileRows: [] });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-copy').dataset.draft, original);
  assert.ok(panel.element('panel-account').textContent.includes('Nome não informado na conta'), panel.element('panel-account').textContent);
  assert.equal(panel.records[0].action_payload.attendant_name_missing, true);
});
