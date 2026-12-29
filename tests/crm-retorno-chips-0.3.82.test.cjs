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
    fetch: async () => ({ json: async () => ({ enabled: false }) }),
    setInterval: (cb, ms) => { intervals.push({ cb, ms }); return 1; },
    console, Date, setTimeout: (cb) => { cb(); return 1; } };
  const checklist = fs.readFileSync(require('node:path').join(__dirname, '../assets/crm-checklist.js'), 'utf8');
  const museScript = fs.readFileSync(require('node:path').join(__dirname, '../assets/crm-muse.js'), 'utf8');
  vm.runInNewContext(checklist + '\n' + museScript + '\n' + js, context, { filename: 'crm-piloto.html' });
  const el = id => document.getElementById(id);
  return { elements, leads, writes, intervals, el };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const datePlus = days => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const base = new Date(today + 'T00:00:00Z');
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
};

const DATE_CHIPS = ['return-chip-today', 'return-chip-tomorrow', 'return-chip-plus2', 'return-chip-week'];
const ACTION_CHIPS = ['return-action-ligar', 'return-action-whatsapp', 'return-action-orcamento', 'return-action-proposta'];

test('estática: os oito chips existem uma vez, dentro do #return-editor, com os rótulos do vocabulário da tela', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  for (const id of [...DATE_CHIPS, ...ACTION_CHIPS, 'return-date-chips', 'return-action-chips'])
    assert.equal(ids.filter(x => x === id).length, 1, 'id ' + id);
  const editor = html.slice(html.indexOf('id="return-editor"'), html.indexOf('id="return-task-controls"'));
  for (const id of [...DATE_CHIPS, ...ACTION_CHIPS]) assert.ok(editor.includes('id="' + id + '"'), id + ' dentro do editor');
  assert.ok(editor.indexOf('id="return-date-chips"') > editor.indexOf('id="next-contact-on"'), 'chips de data logo após o campo de data');
  assert.ok(editor.indexOf('id="return-action-chips"') > editor.indexOf('id="next-contact-action"'), 'chips de ação logo após o campo de ação');
  const select = html.slice(html.indexOf('id="return-template-action"'), html.indexOf('</select>', html.indexOf('id="return-template-action"')));
  const optionLabels = [...select.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map(m => m[1]).sort();
  const chipLabels = ACTION_CHIPS.map(id => {
    const m = html.match(new RegExp('id="' + id + '"[^>]*>([^<]+)<'));
    return m[1];
  }).sort();
  assert.deepEqual(chipLabels, optionLabels, 'rótulos dos chips de ação = textos das opções de #return-template-action');
});

test('estática: o bloco de wiring dos chips não grava nada (sem updateLeadFields nem clique em salvar)', () => {
  const start = js.indexOf('function returnDatePlus');
  assert.ok(start >= 0, 'bloco de wiring existe');
  const block = js.slice(start, js.indexOf("el('save-next-contact')", start));
  assert.ok(!block.includes('updateLeadFields'), 'nenhuma gravação no bloco dos chips');
  assert.ok(!block.includes('save-next-contact'), 'o bloco não dispara o salvar');
});

test('comportamento: chips de data preenchem a data (hoje, amanhã, +2, +7) sem gravar', async () => {
  const h = harness(); await settle(); await settle();
  const editor = h.el('return-editor');
  editor.hidden = false;
  const field = h.el('next-contact-on');
  const cases = [['return-chip-today', 0], ['return-chip-tomorrow', 1], ['return-chip-plus2', 2], ['return-chip-week', 7]];
  for (const [id, days] of cases) {
    field.value = '';
    assert.equal(typeof h.el(id).listeners.click, 'function', 'chip ' + id + ' tem handler');
    h.el(id).listeners.click();
    assert.equal(field.value, datePlus(days), id + ' => hoje+' + days);
  }
  assert.equal(h.writes.length, 0, 'nenhum clique de chip gravou no Supabase');
  assert.equal(editor.hidden, false, 'o editor continua aberto');
});

test('comportamento: chips de ação preenchem o próximo passo (sobrescreve, não concatena) sem gravar', async () => {
  const h = harness(); await settle(); await settle();
  h.el('return-editor').hidden = false;
  const field = h.el('next-contact-action');
  assert.equal(typeof h.el('return-action-orcamento').listeners.click, 'function', 'chip return-action-orcamento tem handler');
  h.el('return-action-orcamento').listeners.click();
  assert.equal(field.value, 'Enviar o orçamento');
  assert.equal(typeof h.el('return-action-ligar').listeners.click, 'function', 'chip return-action-ligar tem handler');
  h.el('return-action-ligar').listeners.click();
  assert.equal(field.value, 'Ligar para o cliente', 'o segundo chip sobrescreve');
  assert.equal(typeof h.el('return-action-whatsapp').listeners.click, 'function', 'chip return-action-whatsapp tem handler');
  h.el('return-action-whatsapp').listeners.click();
  assert.equal(field.value, 'Retomar pelo WhatsApp');
  assert.equal(typeof h.el('return-action-proposta').listeners.click, 'function', 'chip return-action-proposta tem handler');
  h.el('return-action-proposta').listeners.click();
  assert.equal(field.value, 'Enviar a proposta');
  assert.equal(h.writes.length, 0, 'nada gravado sem o Salvar');
  assert.equal(h.el('return-editor').hidden, false);
});
