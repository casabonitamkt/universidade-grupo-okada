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

function harness({ search = '' } = {}) {
  const UUID1 = '11111111-1111-4111-8111-111111111111';
  const UUID2 = '22222222-2222-4222-8222-222222222222';
  const leads = [
    { id: UUID1, display_name: 'Cliente Um', phone: '5544999991111', stage: 'novo', owner_consultant_id: 'carteira-a' },
    { id: UUID2, display_name: 'Cliente Dois', phone: '5544999992222', stage: 'proposta', owner_consultant_id: 'carteira-a' },
  ];
  const messages = { [UUID1]: [{ id: 'm1', direction: 'entrada', kind: 'text', body: 'Quero um sofá.', event_at: '2026-10-30T12:00:00Z' }], [UUID2]: [{ id: 'm2', direction: 'entrada', kind: 'text', body: 'Recebi o orçamento.', event_at: '2026-10-30T12:05:00Z' }] };
  const writes = [];
  const intervals = [];
  const documentListeners = {};
  const windowListeners = {};
  class Element {
    constructor(tag) { this.isConnected = true; this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attrs = {}; this.className = ''; this.onclick = null; this._text = ''; this.listeners = {}; this.hidden = false; this.value = ''; this.style = {}; this.classList = { toggle() {}, add() {}, remove() {} }; }
    set textContent(value) { this._text = String(value); this.children = []; (this.textHistory ??= []).push(this._text); }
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
  const window = { location: { search }, addEventListener: (type, handler) => { windowListeners[type] = handler; } };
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
          if (table === 'crm_pilot_messages') {
            if (this.productLeadIds) return Promise.resolve({ data: [], error: null });
            const items = (messages[this.filter?.value] || []).map(m => ({ ...m }));
            items.sort((a, b) => (this.ascending ? 1 : -1) * (new Date(a.event_at) - new Date(b.event_at)));
            return Promise.resolve({ data: items.slice(0, max), error: null });
          }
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
  return { elements, leads, writes, intervals, el, UUID1, UUID2 };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const settleAll = async h => { for (let i = 0; i < 6; i++) await settle(); };

test('?lead=<uuid da carteira> abre direto aquela conversa na carga', async () => {
  const h = harness({ search: '?lead=22222222-2222-4222-8222-222222222222' });
  await settleAll(h);
  assert.equal(h.el('title').textContent, 'Cliente Dois');
  assert.ok(h.elements.get('leads').children.length >= 2, 'a lista normal também renderizou');
});

test('?lead=<uuid fora da carteira>: lista normal, nada selecionado e o aviso é emitido na carga', async () => {
  const h = harness({ search: '?lead=33333333-3333-4333-8333-333333333333' });
  await settleAll(h);
  assert.notEqual(h.el('title').textContent, 'Cliente Um');
  assert.notEqual(h.el('title').textContent, 'Cliente Dois');
  assert.ok(h.elements.get('leads').children.length >= 2, 'lista normal renderizada');
  const syncHistory = h.el('sync').textHistory || [];
  assert.ok(syncHistory.includes('O lead da notificação não está mais nesta carteira.'),
    'a mensagem existente do CRM é emitida durante a carga (e a linha de atualização automática a sucede ao fim da mesma carga)');
});

test('?lead fora do formato UUID é ignorado pelo parser, sem erro', async () => {
  const h = harness({ search: '?lead=ana' });
  await settleAll(h);
  assert.notEqual(h.el('title').textContent, 'Cliente Um');
  assert.notEqual(h.el('title').textContent, 'Cliente Dois');
  assert.ok(h.elements.get('leads').children.length >= 2);
  const syncHistory = h.el('sync').textHistory || [];
  assert.ok(!syncHistory.includes('O lead da notificação não está mais nesta carteira.'));
});

test('sem parâmetro: comportamento atual intacto', async () => {
  const h = harness({ search: '' });
  await settleAll(h);
  assert.ok(h.elements.get('leads').children.length >= 2);
  assert.notEqual(h.el('title').textContent, 'Cliente Um');
  assert.notEqual(h.el('title').textContent, 'Cliente Dois');
});

test('o parâmetro é consumido uma vez: o refresh de 15s não reabre o lead após troca manual', async () => {
  const h = harness({ search: '?lead=22222222-2222-4222-8222-222222222222' });
  await settleAll(h);
  assert.equal(h.el('title').textContent, 'Cliente Dois');
  const byId = id => h.elements.get('leads').children.find(b => b.dataset.leadId === id);
  await byId(h.UUID1).onclick(); await settleAll(h);
  assert.equal(h.el('title').textContent, 'Cliente Um', 'a consultora trocou de conversa');
  const refresh = h.intervals.find(i => i.ms === 15000);
  assert.ok(refresh, 'intervalo de atualização existe');
  refresh.cb(); await settleAll(h);
  assert.equal(h.el('title').textContent, 'Cliente Um', 'o refresh não reabriu o lead do parâmetro');
});
