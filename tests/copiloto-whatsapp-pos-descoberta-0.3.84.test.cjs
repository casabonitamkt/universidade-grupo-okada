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

// Item 2 (0.3.84, arquitetura §2.5) — passo pós-descoberta no briefing.
// Mensagens em ordem cronológica reversa (mais recente primeiro), como o painel as recebe.
const pdPanel = visible => createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible, crm: [], displayName: 'Juliana Silva' });
const PD_APRES = { id: 's0', direction: 'saida', kind: 'text', body: 'Sou a Juliana, da Casa Bonita. Como posso ajudar?' };
const PD_PERGUNTA = { id: 's1', direction: 'saida', kind: 'text', body: 'É projeto completo ou uma peça específica?' };
const PD_PEDIDO = { id: 'e0', direction: 'entrada', kind: 'text', body: 'Quero mobiliar um ambiente.' };

test('84-2.1: descoberta respondida + casa nova/construindo => linha do caso imovel (pedir o projeto)', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'É uma casa nova, estamos construindo.' },
  ]);
  await flush(); await panel.open(2);
  assert.equal(panel.briefings.length, 1);
  assert.match(panel.briefings[0], /Passo pós-descoberta: o cliente respondeu à descoberta e o caso é imóvel novo/);
  assert.match(panel.briefings[0], /pede SOMENTE o projeto/);
});

test('84-2.2: descoberta respondida + trocar o sofá => linha do caso troca (foto do ambiente)', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'Quero trocar o sofá da sala.' },
  ]);
  await flush(); await panel.open(2);
  assert.match(panel.briefings[0], /Passo pós-descoberta: o cliente respondeu à descoberta e o caso é troca de produto/);
  assert.match(panel.briefings[0], /SOMENTE a foto do ambiente/);
});

test('84-2.3: descoberta respondida sem sinal de caso => linha condicional (null)', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'Entendi, pode me explicar melhor?' },
  ]);
  await flush(); await panel.open(2);
  assert.match(panel.briefings[0], /Passo pós-descoberta: o cliente respondeu à descoberta e ainda não foi pedido o material/);
  assert.match(panel.briefings[0], /o projeto, se for imóvel novo; uma foto do ambiente, se for troca de produto/);
});

test('84-2.4: descoberta perguntada sem resposta posterior => nenhuma linha pós-descoberta (trava)', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA]);
  await flush(); await panel.open(2);
  assert.equal(panel.briefings.length, 1);
  assert.doesNotMatch(panel.briefings[0], /Passo pós-descoberta/);
});

test('84-2.5: respondida (troca) mas a consultora já pediu a foto => nenhuma linha (trava de pedido)', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 's2', direction: 'saida', kind: 'text', body: 'Você pode me enviar uma foto do ambiente?' },
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'Quero trocar o sofá da sala.' },
  ]);
  await flush(); await panel.open(2);
  assert.doesNotMatch(panel.briefings[0], /Passo pós-descoberta/);
});

test('84-2.6: respondida (imovel) mas material já recebido (imagem / "já mandei") => nenhuma linha (trava de recebido)', async () => {
  const comImagem = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 'e3', direction: 'entrada', kind: 'text', body: 'É uma casa nova, estamos construindo.' },
    { id: 'e2', direction: 'entrada', kind: 'image', body: '' },
  ]);
  await flush(); await comImagem.open(2);
  assert.doesNotMatch(comImagem.briefings[0], /Passo pós-descoberta/);
  const comTexto = pdPanel([PD_PEDIDO, PD_APRES, PD_PERGUNTA,
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'Já te mandei o projeto ontem, é uma casa nova.' },
  ]);
  await flush(); await comTexto.open(2);
  assert.doesNotMatch(comTexto.briefings[0], /Passo pós-descoberta/);
});

test('84-2.7: respondida com caso fechado, mas apresentação devida => sem linha pós-descoberta e F1 presente', async () => {
  const panel = pdPanel([PD_PEDIDO, PD_PERGUNTA,
    { id: 'e2', direction: 'entrada', kind: 'text', body: 'Quero trocar o sofá da sala.' },
  ]);
  await flush(); await panel.open(2);
  assert.doesNotMatch(panel.briefings[0], /Passo pós-descoberta/);
  assert.match(panel.briefings[0], /AINDA NÃO se apresentou/);
});
