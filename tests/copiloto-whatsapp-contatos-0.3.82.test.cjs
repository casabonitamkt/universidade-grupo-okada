const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Suíte nova da 0.3.82 — itens 1 (nome junto da orientação), 2 (contatos
// identificáveis) e 7 (selo de fonte). Harness herdado da suíte 0.3.81 com
// as extensões do plano de arquitetura §8: Option guarda {text,value}, o
// select guarda os filhos de replaceChildren em .options, document/window
// registram listeners e o relógio (Date) é controlável.

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const html = fs.readFileSync(path.join(folder, 'panel.html'), 'utf8');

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
  const linked = { ...(fixture.linked || {}) };
  let onRuntimeMessage = null;
  let fakeNow = Date.now();
  class FakeDate extends Date { static now() { return fakeNow; } }
  const element = id => elements[id] ??= {
    value: '', textContent: '', dataset: {}, attributes: {}, options: [],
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
    fetch: async (url, options) => ({
      ok: true,
      json: async () => {
        if (url.includes('/rest/v1/crm_pilot_leads')) {
          const q = new URL(url).searchParams;
          const id = q.get('id')?.slice(3);
          return (fixture.contacts || []).filter(c => !id || c.id === id);
        }
        if (url.includes('/rest/v1/crm_pilot_messages')) return (fixture.crm || []).map(m => ({ ...m }));
        if (url.includes('/rest/v1/crm_copilot_generations')) { records.push(JSON.parse(options.body)[0]); return [{ id: 'registro-fixture' }]; }
        if (url.includes('/functions/v1/crm-copiloto')) return { analysis: fixture.analysis };
        if (url.includes('/rest/v1/profiles')) return [];
        return [];
      },
    }),
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers, records, docListeners, winListeners,
    open: async (cycles = 2) => { for (let i = 0; i < cycles; i++) { await timers[900](); await flush(); } },
    runtime: (msg, sender) => onRuntimeMessage && onRuntimeMessage(msg, sender || { id: 'fixture-extension', tab: { id: 1 } }),
    advance: ms => { fakeNow += ms; },
  };
}

const mariaSilva = { id: 'maria-silva', display_name: 'Maria Silva', phone: '5544988882222', stage: 'em_atendimento', next_contact_on: '2027-01-05', next_contact_action: 'Enviar o orçamento' };
const mariaSouza = { id: 'maria-souza', display_name: 'Maria Souza', phone: '5544977773333', stage: 'proposta' };
const anaContact = { id: 'ana', display_name: 'Ana Cliente', phone: '5544991119111', stage: 'novo', next_contact_on: '2027-01-08', next_contact_action: 'Ligar para o cliente' };
const noChat = { reason: 'no-chat' };
const anaChat = () => ({ phone: '5544991119111', label: 'Ana Cliente', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } });
const anaVisible = () => ([
  { id: 'v1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar para seis pessoas.' },
  { id: 'v2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou verificar as opções.' },
]);
const anaCrm = () => ([
  { id: 'c1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar para seis pessoas.' },
]);
const fernandaContact = { id: 'fernanda', display_name: 'Fernanda Teste', phone: '5544900000000', stage: 'novo' };
const fernandaChat = () => ({ reason: 'no-phone', label: 'Fernanda Teste', contextKey: 'ctx-fernanda', activity: { total: 2, lastId: 'f2', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } });
const fernandaVisible = () => ([
  { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá com chaise para a sala.' },
  { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou separar as opções.' },
]);
const ADVICE = 'A cliente quer uma mesa para seis pessoas.\n\nPergunte quando ela precisa da mesa.\nMensagem para WhatsApp: Olá! Separei opções de mesa para seis pessoas.\nCuidado: não prometa prazo sem confirmar o estoque.';
const optionValues = panel => panel.element('contact').options.map(o => o.value);
const optionTexts = panel => panel.element('contact').options.map(o => o.text);

test('estrutura: elementos novos existem uma vez e o #search anuncia nome ou telefone', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  for (const id of ['advice-client-name', 'advice-source', 'contact-context', 'open-contact-crm'])
    assert.equal(ids.filter(x => x === id).length, 1, 'id ' + id);
  assert.match(html, /<span id="advice-client-name" class="advice-client-name" hidden><\/span>/);
  assert.match(html, /<p id="advice-source" class="note" hidden><\/p>/);
  assert.match(html, /<p id="contact-context" class="note" role="status" hidden><\/p>/);
  assert.match(html, /placeholder="Buscar pelo nome ou telefone"/);
  assert.match(html, /aria-label="Buscar contato pelo nome ou telefone"/);
  assert.ok(html.indexOf('id="advice-source"') > html.indexOf('id="live-status"'));
  assert.ok(html.indexOf('id="advice-source"') < html.indexOf('id="live-advice"'));
  assert.ok(html.indexOf('id="contact-context"') > html.indexOf('id="contact"'));
  assert.ok(html.indexOf('id="contact-context"') < html.indexOf('id="refresh-contacts"'));
});

test('item 2a: busca casa por dígitos do telefone (cru e com 9) e mantém a busca por nome', async () => {
  const panel = createPanel({ contacts: [mariaSilva, mariaSouza, anaContact], chat: noChat, visible: [], crm: [], analysis: ADVICE });
  await flush();
  const search = panel.element('search');
  search.value = '9111'; search.events.input();
  assert.ok(optionValues(panel).includes('ana'), 'dígitos do telefone da Ana a encontram');
  assert.ok(!optionValues(panel).includes('maria-silva'));
  search.value = '2222'; search.events.input();
  assert.ok(optionValues(panel).includes('maria-silva'), 'final 2222 casa Maria Silva');
  assert.ok(!optionValues(panel).includes('maria-souza'), 'e não casa Maria Souza');
  search.value = 'maria'; search.events.input();
  assert.ok(optionValues(panel).includes('maria-silva') && optionValues(panel).includes('maria-souza'), 'busca por nome intacta');
  search.value = '22'; search.events.input();
  assert.ok(!optionValues(panel).includes('maria-silva'), 'menos de 3 dígitos não casa por telefone');
});

test('item 2b: opções discriminam homônimas por etapa do CRM e final do telefone', async () => {
  const panel = createPanel({ contacts: [mariaSilva, mariaSouza, { id: 'sem-fone', display_name: 'Sem Telefone', stage: 'novo' }], chat: noChat, visible: [], crm: [], analysis: ADVICE });
  await flush();
  const texts = optionTexts(panel);
  const silva = texts.find(t => t.startsWith('Maria Silva'));
  const souza = texts.find(t => t.startsWith('Maria Souza'));
  assert.notEqual(silva, souza);
  assert.equal(silva, 'Maria Silva · Em atendimento · final 2222');
  assert.equal(souza, 'Maria Souza · Orçamento enviado · final 3333');
  const semFone = texts.find(t => t.startsWith('Sem Telefone'));
  assert.equal(semFone, 'Sem Telefone · Novo lead');
  assert.ok(!semFone.includes('final'), 'sem telefone, sem trecho de final');
  for (const t of texts) assert.ok(!/final \d{4}/.test(t) || !t.includes('5544'), 'nunca o telefone inteiro');
});

test('item 2c: linha de contexto mostra etapa e retorno do contato selecionado', async () => {
  const panel = createPanel({ contacts: [mariaSilva, mariaSouza, anaContact], chat: noChat, visible: [], crm: [], analysis: ADVICE });
  await flush();
  const select = panel.element('contact');
  const search = panel.element('search');
  select.value = 'maria-silva'; search.value = ''; search.events.input();
  const note = panel.element('contact-context');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'Em atendimento · retorno 05/01/2027 — Enviar o orçamento');
  select.value = 'maria-souza'; search.events.input();
  assert.equal(note.textContent, 'Orçamento enviado · sem retorno combinado');
  select.value = 'ana'; search.events.input();
  assert.equal(note.textContent, 'Novo lead · retorno 08/01/2027 — Ligar para o cliente');
  select.value = ''; search.events.input();
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, '');
});

test('item 1 + 7 (andar A, histórico do CRM): nome da cliente e selo de fonte junto da orientação', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], crm: anaCrm(), analysis: ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-advice').hidden, false, 'orientação exibida');
  const name = panel.element('advice-client-name');
  assert.equal(name.hidden, false);
  assert.equal(name.textContent, 'Ana Cliente');
  const source = panel.element('advice-source');
  assert.equal(source.hidden, false);
  assert.equal(source.textContent, 'Fonte da orientação: histórico do CRM');
  const record = panel.records.at(-1);
  assert.equal(record.action_payload.context_source, 'historico_crm', 'selo e registro derivam da mesma fonte');
});

test('item 1 + 7 (andar A, mensagens visíveis): selo de conversa aberta, igual ao registro', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-client-name').textContent, 'Ana Cliente');
  assert.equal(panel.element('advice-source').textContent, 'Fonte da orientação: conversa aberta');
  assert.equal(panel.records.at(-1).action_payload.context_source, 'mensagens_visiveis');
});

test('item 1 + 7 (andar B): nome é o rótulo do WhatsApp e a fonte é a conversa aberta', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [], analysis: ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-advice').hidden, false);
  assert.equal(panel.element('advice-client-name').hidden, false);
  assert.equal(panel.element('advice-client-name').textContent, 'Fernanda Teste');
  assert.equal(panel.element('advice-source').textContent, 'Fonte da orientação: conversa aberta');
  assert.equal(panel.records.at(-1).action_payload.context_source, 'mensagens_visiveis');
});

test('item 1: trocar de conversa apaga o nome antes de qualquer nova orientação', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: [], crm: anaCrm(), analysis: ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-client-name').textContent, 'Ana Cliente');
  panel.runtime({ type: 'okada-selection-changing' });
  await flush();
  assert.equal(panel.element('advice-client-name').hidden, true);
  assert.equal(panel.element('advice-client-name').textContent, '');
});

test('item 7: descartar a orientação apaga o selo; textos sem promessa de horário', async () => {
  const fixture = { contacts: [anaContact], chat: anaChat(), visible: [], crm: anaCrm(), analysis: ADVICE };
  const panel = createPanel(fixture);
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-source').hidden, false);
  fixture.chat = { phone: '5544991119111', label: 'Ana Cliente', activity: { total: 3, lastId: 'v3', lastIncomingId: 'v3', incoming: 2, previousIncomingIds: ['v1'] } };
  panel.runtime({ type: 'okada-incoming-message' });
  await flush();
  assert.equal(panel.element('live-advice').hidden, true, 'orientação descartada pela mensagem nova');
  assert.equal(panel.element('advice-source').hidden, true, 'selo some junto');
  assert.equal(panel.element('advice-source').textContent, '');
  for (const text of ['Fonte da orientação: histórico do CRM', 'Fonte da orientação: conversa aberta']) {
    assert.ok(!/\d/.test(text), 'sem dígito de hora');
    assert.ok(!/atualizada|recente/i.test(text), 'sem palavra de frescor');
  }
});

test('invariante: active-chat.js é o leitor da 0.3.83 (campo time da F7)', () => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, 'active-chat.js'))).digest('hex');
  assert.equal(hash, 'a8e5bce52b9f2ca3c3f6a21954246793cc8a9ff56df647c5acb13e3bda6c8b40');
});
