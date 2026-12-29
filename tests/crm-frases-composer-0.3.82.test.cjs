'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Suíte nova da 0.3.82 — item 4: chips de data e de ação no editor de
// retorno do CRM. Harness herdado de crm-piloto-copiloto-automatico.test.cjs
// (elementos por id auto-criados), com contador de escritas no Supabase.

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'crm-piloto.html'), 'utf8');
const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
const js = inlineScripts.at(-1)?.[1];
assert.ok(js && js.includes('REFRESH_MS=15000'));

function harness() {
  const sendCalls = [];
  const leads = [
    { id: 'lead-1', display_name: 'Cliente Um', phone: '5544999991111', stage: 'novo', owner_consultant_id: 'carteira-a' },
    { id: 'lead-2', display_name: 'Cliente Dois', phone: '5544999992222', stage: 'proposta', owner_consultant_id: 'carteira-a' },
  ];
  const messages = { 'lead-1': [], 'lead-2': [] };
  const writes = [];
  const intervals = [];
  const documentListeners = {};
  const windowListeners = {};
  class Element {
    constructor(tag) { this.isConnected = true; this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attrs = {}; this.className = ''; this.onclick = null; this._text = ''; this.listeners = {}; this.hidden = false; this.value = ''; this.style = {}; this.classList = { toggle() {}, add() {}, remove() {} }; }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    removeAttribute(name) { delete this.attrs[name]; }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null; }
    addEventListener(type, cb) { this.listeners[type] = cb; }
    replaceChildren(...children) { this._text = ''; this.children = children; }
    append(...children) { this.children.push(...children); }
    querySelectorAll(tag) { return this.children.filter(c => c.tagName === tag.toUpperCase()); }
    focus() {}
  }
  const elements = new Map(['status', 'sync', 'sync-light', 'search', 'filter-stage', 'empty-search', 'contact-tools', 'lead-stage', 'lead-notes', 'save-notes', 'action-status', 'reply-whatsapp', 'send-panel', 'send-content', 'send-button', 'send-status', 'leads', 'title', 'messages'].map(id => [id, new Element('div')]));
  elements.set('media-image-dialog', new Element('dialog'));
  elements.get('media-image-dialog').append(new Element('img'));
  const prospectingNav = new Element('button');
  prospectingNav.dataset.crmView = 'prospeccao';
  prospectingNav.hidden = true;
  elements.set('prospecting-nav', prospectingNav);
  const architectPortfolio = new Element('section');
  architectPortfolio.hidden = true;
  elements.set('architect-portfolio', architectPortfolio);
  const document = {
    hidden: false,
    getElementById: id => { if (!elements.has(id)) elements.set(id, new Element('div')); return elements.get(id); },
    querySelectorAll: selector => selector === '[data-crm-view]' ? [prospectingNav] : [],
    querySelector: () => new Element('div'),
    createElement: tag => new Element(tag),
    addEventListener: (type, handler) => { documentListeners[type] = handler; },
  };
  const window = { location: { search: '' }, addEventListener: (type, handler) => { windowListeners[type] = handler; } };
  const navigator = { onLine: true, clipboard: undefined };
  const localStorage = { getItem: () => null, removeItem: () => {} };
  const sessionStorage = { getItem: () => null, removeItem: () => {} };
  let onAuthChange;
  const supabase = { createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'thiago-test' } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: 'unit-token' } }, error: null }),
      onAuthStateChange(callback) { onAuthChange = callback; } },
    functions: { invoke: async () => ({ data: { analysis: 'Situação:\nX.\nMensagem para WhatsApp:\nOi.\nCuidado:\nNada.' }, error: null }) },
    rpc: async () => ({ data: [], error: null }),
    from: table => {
      const q = { filter: null, updated: null,
        select() { return this; },
        in(column, values) { this.productLeadIds = values; return this; },
        ilike() { return this; },
        gte(column, value) { this.fromDate = value; return this; },
        lt(column, value) { this.toDate = value; return this; },
        eq(column, value) { this.filter = { column, value }; return this; },
        async insert(data) { writes.push({ table, data }); return { error: null }; },
        update(data) { writes.push({ table, data }); this.updated = data; return this; },
        async single() {
          if (table !== 'crm_pilot_leads' || !this.updated) throw Error('Unexpected single()');
          const lead = leads.find(l => l.id === this.filter.value);
          if (!lead) return { data: null, error: { message: 'Contato não encontrado' } };
          Object.assign(lead, this.updated);
          return { data: { ...lead }, error: null };
        },
        order(column, options) { this.orderColumn = column; this.ascending = options?.ascending !== false; return this; },
        limit(max) {
          if (table === 'crm_pilot_leads') return Promise.resolve({ data: leads.map(l => ({ ...l })), error: null });
          if (table === 'crm_pilot_messages') return Promise.resolve({ data: [], error: null });
          throw new Error('Tabela não esperada: ' + table);
        } };
      return q;
    },
  }) };
  const context = { supabase, document, window, navigator, localStorage, sessionStorage, AbortController,
    URL: { createObjectURL: () => 'blob:media-test', revokeObjectURL: () => {} },
    crypto: { randomUUID: () => require('node:crypto').randomUUID() },
    fetch: async (path, options) => {
      if (String(path) === '/api/crm-send-text' && options?.method === 'POST') { sendCalls.push(JSON.parse(options.body)); return { ok: true, json: async () => ({ ok: true }) }; }
      return { json: async () => ({ enabled: true }) };
    },
    setInterval: (cb, ms) => { intervals.push({ cb, ms }); return 1; },
    console, Date, setTimeout: (cb) => { cb(); return 1; } };
  const checklist = fs.readFileSync(require('node:path').join(__dirname, '../assets/crm-checklist.js'), 'utf8');
  const museScript = fs.readFileSync(require('node:path').join(__dirname, '../assets/crm-muse.js'), 'utf8');
  vm.runInNewContext(checklist + '\n' + museScript + '\n' + js, context, { filename: 'crm-piloto.html' });
  const el = id => document.getElementById(id);
  return { elements, leads, writes, intervals, el, sendCalls };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

const bridge = fs.readFileSync(require('node:path').join(__dirname, '..', 'lib', 'muse-bridge.cjs'), 'utf8');
const tourUrl = bridge.match(/const TOUR_URL = '([^']+)'/)[1];
const tourBlockRaw = bridge.match(/const TOUR_BLOCK = `([\s\S]*?)`;/)[1];
const TOUR_BLOCK = tourBlockRaw.replace('${TOUR_URL}', tourUrl).replace(/\\n/g, '\n');
const composerMatch = html.match(/tour:'((?:[^'\\]|\\.)*)'/);
const COMPOSER_TOUR = composerMatch ? Function('return \'' + composerMatch[1] + '\'')() : null;

test('byte-igualdade: a frase do composer é idêntica ao TOUR_BLOCK da ponte', () => {
  assert.ok(composerMatch, 'COMPOSER_PHRASES.tour existe no CRM');
  assert.equal(COMPOSER_TOUR, TOUR_BLOCK);
  assert.ok(TOUR_BLOCK.includes(tourUrl));
});

test('estrutura: botões de frase (tour e troca), dentro do #send-panel e antes do campo; recorte do inventário travado', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.filter(x => x === 'composer-phrases').length, 1);
  assert.equal(ids.filter(x => x === 'phrase-tour').length, 1);
  assert.equal(ids.filter(x => x === 'phrase-troca').length, 1);
  assert.equal([...html.matchAll(/Inserir frase/g)].length, 2, 'dois botões "Inserir frase" no arquivo (tour + troca)');
  const panelAt = html.indexOf('id="send-panel"');
  const phrasesAt = html.indexOf('id="composer-phrases"');
  const fieldAt = html.indexOf('id="send-content"');
  assert.ok(panelAt < phrasesAt && phrasesAt < fieldAt, 'frases prontas dentro do composer, antes do campo');
  assert.ok(html.slice(phrasesAt, fieldAt).includes('id="phrase-tour"'));
  assert.ok(html.slice(phrasesAt, fieldAt).includes('id="phrase-troca"'));
  assert.match(html, /id="phrase-tour"[^>]*>Inserir frase: tour virtual</);
  assert.match(html, /id="phrase-troca"[^>]*>Inserir frase: troca de mostruário</);
  assert.ok(html.includes('Inserir frase: troca de mostruário'), 'botão da Troca presente (aprovação do Bruno de 29/12/2026, que supera a D-2 da 0.3.82)');
  assert.ok(!html.includes('Av. Brasil'), 'sem endereço inventado no arquivo');
  assert.ok(/COMPOSER_PHRASES\s*=\s*\{[^}]*troca/i.test(html), 'COMPOSER_PHRASES tem o tour e a troca');
});

test('comportamento: clique insere a frase (campo vazio e com rascunho), pede revisão e nunca envia nem grava', async () => {
  const h = harness(); await settle(); await settle();
  const byId = id => h.elements.get('leads').children.find(b => b.dataset.leadId === id);
  await byId('lead-1').onclick(); await settle();
  assert.equal(h.el('send-panel').hidden, false, 'composer habilitado para o lead');
  const field = h.el('send-content');
  field.focus = () => {};
  const writesBefore = h.writes.length;
  assert.equal(typeof h.el('phrase-tour').listeners.click, 'function', 'o botão de frase tem handler');
  h.el('phrase-tour').listeners.click();
  assert.equal(field.value, TOUR_BLOCK, 'campo vazio recebe a frase exata');
  assert.equal(h.el('send-status').textContent, 'Frase inserida no campo de resposta. Revise antes de enviar.');
  field.value = 'Texto da consultora';
  h.el('phrase-tour').listeners.click();
  assert.equal(field.value, 'Texto da consultora\n' + TOUR_BLOCK, 'com rascunho, acrescenta sem apagar nada');
  assert.equal(h.sendCalls.length, 0, 'nenhum envio disparado');
  assert.equal(h.writes.length, writesBefore, 'os cliques na frase não gravaram nada no Supabase');
});

test('comportamento: com o painel de envio escondido, o clique não insere nada', async () => {
  const h = harness(); await settle(); await settle();
  const byId = id => h.elements.get('leads').children.find(b => b.dataset.leadId === id);
  await byId('lead-1').onclick(); await settle();
  const field = h.el('send-content');
  field.focus = () => {};
  h.el('send-panel').hidden = true;
  assert.equal(typeof h.el('phrase-tour').listeners.click, 'function', 'o botão de frase tem handler');
  h.el('phrase-tour').listeners.click();
  assert.equal(field.value, '');
  assert.equal(h.sendCalls.length, 0);
});
