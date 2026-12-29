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
  'roteiro-item-apresentacao', 'roteiro-item-loja', 'roteiro-item-troca', 'roteiro-item-descoberta', 'roteiro-item-projeto_ou_foto',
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

// F3 — checklist vivo do roteiro (0.3.83, arquitetura §3.8).
const conv = (saidas, entrada = 'Quero uma mesa de jantar.') => ([
  { id: 'e1', direction: 'entrada', kind: 'text', body: entrada },
  ...saidas.map((body, i) => ({ id: 's' + i, direction: 'saida', kind: 'text', body })),
]);
const bPanel = (visible, extra = {}) => createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible, crm: [], ...extra });

test('F3.1: nenhum item cumprido => bloco visível com 3 pendentes e briefing cobra os três', async () => {
  const panel = bPanel(conv(['Boa tarde, vou verificar as opções.']));
  await flush(); await panel.open(2);
  assert.equal(panel.element('roteiro-checklist').hidden, false);
  for (const key of ['apresentacao', 'loja', 'descoberta']) {
    assert.equal(panel.element('roteiro-item-' + key).hidden, false, key);
    assert.equal(panel.element('roteiro-item-' + key).dataset.state, 'pending', key);
  }
  assert.equal(panel.element('roteiro-item-troca').hidden, true, 'fora da vigência, a Troca não aparece');
  assert.match(panel.briefings[0], /Apresentação — falta · Falar da loja — falta · Descoberta — falta/);
});

test('F3.2: apresentação + loja + descoberta + projeto/foto => 4 feitos e briefing diz todos cumpridos', async () => {
  const panel = bPanel(conv([
    'Sou a Juliana, da Casa Bonita.',
    'Temos 12 anos de mercado e um showroom de 2.000 m² na cidade.',
    'É projeto completo ou uma peça específica?',
    'Você pode me enviar uma foto do ambiente?',
  ]));
  await flush(); await panel.open(2);
  for (const key of ['apresentacao', 'loja', 'descoberta', 'projeto_ou_foto'])
    assert.equal(panel.element('roteiro-item-' + key).dataset.state, 'done', key);
  assert.match(panel.briefings[0], /todos os itens cumpridos/);
});

test('F3.3: conjunção da loja — só 12 anos ou só showroom não basta; os dois marcam', async () => {
  const soAnos = bPanel(conv(['Estamos há 12 anos no mercado.']));
  await flush(); await soAnos.open(2);
  assert.equal(soAnos.element('roteiro-item-loja').dataset.state, 'pending');
  const soShowroom = bPanel(conv(['Nosso showroom tem 2.000 m².']));
  await flush(); await soShowroom.open(2);
  assert.equal(soShowroom.element('roteiro-item-loja').dataset.state, 'pending');
  const ambos = bPanel(conv(['São 12 anos de mercado.', 'Venha conhecer o showroom de 2.000 m².']));
  await flush(); await ambos.open(2);
  assert.equal(ambos.element('roteiro-item-loja').dataset.state, 'done');
});

test('F3.4: vigência da Troca — presente em 15/01/2027, ausente em 29/12/2026 e em 05/02/2027', async () => {
  const jan = bPanel(conv(['Boa tarde.']), { now: Date.UTC(2027, 0, 15, 15, 0) });
  await flush(); await jan.open(2);
  assert.equal(jan.element('roteiro-item-troca').hidden, false);
  assert.match(jan.briefings[0], /Troca de Mostruário — falta/);
  const dez = bPanel(conv(['Boa tarde.']), { now: Date.UTC(2026, 11, 29, 15, 0) });
  await flush(); await dez.open(2);
  assert.equal(dez.element('roteiro-item-troca').hidden, true);
  const fev = bPanel(conv(['Boa tarde.']), { now: Date.UTC(2027, 1, 5, 15, 0) });
  await flush(); await fev.open(2);
  assert.equal(fev.element('roteiro-item-troca').hidden, true);
});

test('F3.5: descoberta — pedir foto (pattern antigo) NÃO marca; pergunta projeto×peça marca', async () => {
  const foto = bPanel(conv(['Você pode me enviar a foto do espaço?']));
  await flush(); await foto.open(2);
  assert.equal(foto.element('roteiro-item-descoberta').dataset.state, 'pending');
  const pergunta = bPanel(conv(['É projeto completo ou uma peça específica?']));
  await flush(); await pergunta.open(2);
  assert.equal(pergunta.element('roteiro-item-descoberta').dataset.state, 'done');
});

test('F3.6: sem ciclo — repetir o ciclo com as mesmas mensagens não regenera', async () => {
  const panel = bPanel(conv(['Boa tarde, vou verificar.']));
  await flush(); await panel.open(2);
  assert.equal(panel.briefings.length, 1);
  await panel.open(3);
  await panel.timers[30000](); await flush();
  assert.equal(panel.briefings.length, 1);
});

test('F3.7: trocar de conversa (clearLiveAdvice) => bloco hidden e itens escondidos', async () => {
  const panel = bPanel(conv(['Boa tarde, vou verificar.']));
  await flush(); await panel.open(2);
  assert.equal(panel.element('roteiro-checklist').hidden, false);
  panel.runtime({ type: 'okada-selection-changing' });
  await flush();
  assert.equal(panel.element('roteiro-checklist').hidden, true);
  assert.equal(panel.element('roteiro-item-apresentacao').hidden, true);
});
