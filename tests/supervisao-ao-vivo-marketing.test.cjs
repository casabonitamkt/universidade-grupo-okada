'use strict';
/* Supervisão AO VIVO da tela de marketing (marketing-tarefas.html?supervisao=<id>):
   decisão do Bruno (18/12/2026) — acompanhamento ao vivo, somente leitura.
   Prova, executando o script real da página com DOM mínimo:
   1) a supervisão abre com o selo "AO VIVO · atualizado às HH:MM:SS" e registra
      um único polling de 20s;
   2) uma mudança feita "pela pessoa" (aqui: tarefa concluída na fonte de dados)
      aparece na supervisão no ciclo seguinte, sem recarregar a página;
   3) o polling preserva a visão aberta: mês navegado não volta ao mês atual;
   4) uma falha pontual de rede NÃO derruba a tela (nada de supFail): o selo
      marca a falha e o ciclo seguinte se recupera sozinho;
   5) com a aba oculta o polling pausa (nenhuma consulta nova). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'marketing-tarefas.html'), 'utf8');
const js = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
assert.ok(js, 'script inline encontrado');

const todaySP = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());

class Element {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attrs = {};
    this._text = '';
    this._classes = new Set();
    this.hidden = false;
    this.value = '';
    this.disabled = false;
    this.style = {};
    this.parentElement = null;
    this.onclick = null; this.onchange = null; this.oninput = null;
    const self = this;
    this.classList = {
      add(...n) { n.forEach(x => self._classes.add(x)); },
      remove(...n) { n.forEach(x => self._classes.delete(x)); },
      toggle(name, force) { const on = force === undefined ? !self._classes.has(name) : Boolean(force); if (on) self._classes.add(name); else self._classes.delete(name); return on; },
      contains(name) { return self._classes.has(name); }
    };
  }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
  set innerHTML(v) { if (v === '') { this._text = ''; this.children = []; } else { this._text = String(v); } }
  get innerHTML() { return this._text; }
  append(...kids) { for (const k of kids) { if (k && typeof k === 'object') { k.parentElement = this; this.children.push(k); } } }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  getAttribute(n) { return this.attrs[n] ?? null; }
  removeAttribute(n) { delete this.attrs[n]; }
  _descendants(out = []) { for (const c of this.children) { out.push(c); if (c._descendants) c._descendants(out); } return out; }
  querySelectorAll(sel) {
    const all = this._descendants();
    if (sel === 'button') return all.filter(e => e.tagName === 'BUTTON');
    if (sel === 'button[data-filter]') return all.filter(e => e.tagName === 'BUTTON' && e.dataset.filter !== undefined);
    if (sel.startsWith('.')) return all.filter(e => e._classes && e._classes.has(sel.slice(1)));
    return [];
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function makeHarness() {
  const byId = new Map();
  const mk = (id, tag = 'div') => { const e = new Element(tag); byId.set(id, e); return e; };
  for (const m of html.matchAll(/ id="([^"]+)"/g)) if (!byId.has(m[1])) mk(m[1]);
  // respeita o atributo hidden do HTML real (ex.: mkt-denied nasce escondido)
  for (const m of html.matchAll(/<[^>]*>/g)) {
    const idM = / id="([^"]+)"/.exec(m[0]);
    if (idM && /\bhidden\b/.test(m[0]) && byId.has(idM[1])) byId.get(idM[1]).hidden = true;
  }
  const nav = byId.get('mkt-nav');
  const navBtn = (filter, id) => { const b = new Element('button'); if (filter) b.dataset.filter = filter; if (id) byId.set(id, b); nav.append(b); return b; };
  navBtn('hoje'); navBtn('semana'); const btnMes = navBtn(null, 'mkt-nav-mes');
  navBtn('atrasadas'); navBtn('concluidas'); navBtn('todas');
  navBtn(null, 'mkt-nav-planejamento'); navBtn(null, 'mkt-nav-gastos');
  const tglLista = new Element('button'); tglLista.dataset.vm = 'lista';
  const tglMes = new Element('button'); tglMes.dataset.vm = 'mes';
  const barParent = new Element('div'); barParent.append(byId.get('mkt-today-bar'));
  const syncEl = new Element('span'); const footEl = new Element('p');
  const docListeners = {};
  const documentStub = {
    hidden: false,
    getElementById: id => byId.get(id) ?? null,
    createElement: tag => new Element(tag),
    createTextNode: t => ({ textContent: String(t), parentElement: null }),
    querySelector: sel => sel === '.mkt-sync' ? syncEl : sel === '.mkt-foot' ? footEl : null,
    querySelectorAll: sel => sel === '.mkt-toggle button' ? [tglLista, tglMes] : [],
    addEventListener: (type, cb) => { docListeners[type] = cb; }
  };
  const today = todaySP();
  const state = {
    fail: false,
    fetches: 0,
    leadsRows: [],
    data: {
      people: [{
        id: 'person-1', full_name: 'Kauã Souza',
        plan: { area: 'Marketing Tráfego', title: 'Tarefa geral de janeiro', description: 'Plano oficial.' },
        tasks: [{ id: 't1', scheduled_on: today, title: 'Tráfego do recesso', details: '', area: 'casa_bonita', sort_order: 1, post_url: null, completed_at: null }]
      }]
    }
  };
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'master-1' } } } }),
      signOut: async () => ({})
    },
    from() { throw new Error('supervisão não lê tabelas direto'); },
    rpc: async name => name === 'mkt_forwarded_leads' ? { data: state.leadsRows, error: null } : { data: true, error: null }
  };
  const store = new Map();
  const storageStub = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const intervals = [];
  const winListeners = {};
  const scrollCalls = [];
  const context = {
    console, URLSearchParams, Intl, Date, Math, JSON, Promise, Set, Map, Array, Object, String, Number, Boolean,
    setTimeout, clearTimeout,
    setInterval: (cb, ms) => { intervals.push({ cb, ms }); return intervals.length; },
    clearInterval: () => {},
    localStorage: storageStub, sessionStorage: storageStub,
    location: { search: '?supervisao=person-1', assign() {} },
    document: documentStub,
    fetch: async url => {
      state.fetches++;
      assert.ok(String(url).startsWith('/api/crm-master?view=marketing'), 'supervisão lê a API do Master');
      if (state.fail) throw new Error('rede caiu');
      return { ok: true, json: async () => state.data };
    },
    supabase: { createClient: () => client },
    addEventListener: (type, cb) => { winListeners[type] = cb; },
    scrollTo: (x, y) => { scrollCalls.push([x, y]); context.scrollY = y; },
    scrollY: 0
  };
  context.window = context;
  context.window.location = context.location;
  context.window.supabase = context.supabase;
  vm.createContext(context);
  vm.runInContext(js, context);
  const tick = () => new Promise(r => setTimeout(r, 30));
  return { byId, btnMes, btnLeads: byId.get('mkt-nav-leads'), syncEl, intervals, state, tick, today, documentStub, scrollCalls, context };
}

test('supervisão abre AO VIVO com carimbo de hora e polling de 20s', async () => {
  const h = makeHarness(); await h.tick();
  assert.equal(h.byId.get('mkt-app').hidden, false, 'app visível');
  assert.equal(h.byId.get('mkt-supbar').hidden, false, 'barra de supervisão visível');
  assert.match(h.syncEl.textContent, /AO VIVO · atualizado às \d{2}:\d{2}:\d{2}/, 'selo AO VIVO com horário');
  assert.ok(h.syncEl.classList.contains('live'), 'selo com classe live (ponto pulsante)');
  assert.equal(h.intervals.length, 1, 'um único polling');
  assert.equal(h.intervals[0].ms, 20000, 'intervalo de 20 segundos');
  assert.equal(h.byId.get('ms-hoje').textContent, '0 de 1', 'tarefa do dia pendente no início');
});

test('mudança feita pela pessoa aparece na supervisão no ciclo seguinte, sem recarregar', async () => {
  const h = makeHarness(); await h.tick();
  // a pessoa conclui a tarefa na tela dela -> a fonte de dados muda
  h.state.data.people[0].tasks[0].completed_at = new Date().toISOString();
  await h.intervals[0].cb(); await h.tick();
  assert.equal(h.byId.get('ms-hoje').textContent, '1 de 1', 'contador do dia atualizou sozinho');
  assert.equal(h.byId.get('mkt-today-count').textContent, '1 de 1 · 100%', 'contador do topo atualizou');
  assert.match(h.syncEl.textContent, /AO VIVO · atualizado às/, 'selo renovado no ciclo');
});

test('polling preserva o mês navegado e a rolagem', async () => {
  const h = makeHarness(); await h.tick();
  h.btnMes.onclick(); await h.tick();
  h.byId.get('mkt-month-next').onclick(); await h.tick();
  const labelAntes = h.byId.get('mkt-month-label').textContent;
  assert.ok(labelAntes.length > 0, 'mês navegado exibido');
  h.context.scrollY = 333;
  await h.intervals[0].cb(); await h.tick();
  assert.equal(h.byId.get('mkt-month-label').textContent, labelAntes, 'mês NÃO voltou ao atual após o polling');
  assert.equal(h.byId.get('mkt-monthwrap').hidden, false, 'visão de mês continua aberta');
  assert.deepEqual(h.scrollCalls.at(-1), [0, 333], 'rolagem restaurada após o ciclo');
});

test('falha pontual de rede não derruba a supervisão; o ciclo seguinte se recupera', async () => {
  const h = makeHarness(); await h.tick();
  h.state.fail = true;
  await h.intervals[0].cb(); await h.tick();
  assert.equal(h.byId.get('mkt-app').hidden, false, 'app continua visível após a falha');
  assert.equal(h.byId.get('mkt-denied').hidden, true, 'tela de erro NÃO tomou o lugar');
  assert.match(h.syncEl.textContent, /AO VIVO · falha ao atualizar às \d{2}:\d{2}:\d{2}/, 'selo marca a falha com horário');
  h.state.fail = false;
  await h.intervals[0].cb(); await h.tick();
  assert.match(h.syncEl.textContent, /AO VIVO · atualizado às/, 'selo volta ao normal sozinho');
  assert.equal(h.byId.get('ms-hoje').textContent, '0 de 1', 'dados seguem íntegros');
});

test('aba oculta pausa o polling (nenhuma consulta nova)', async () => {
  const h = makeHarness(); await h.tick();
  const antes = h.state.fetches;
  h.documentStub.hidden = true;
  await h.intervals[0].cb(); await h.tick();
  assert.equal(h.state.fetches, antes, 'sem consulta com a aba oculta');
  h.documentStub.hidden = false;
  await h.intervals[0].cb(); await h.tick();
  assert.ok(h.state.fetches > antes, 'retoma ao voltar ao primeiro plano');
});

test('aba Acompanhar Leads aberta na supervisão também atualiza ao vivo', async () => {
  const h = makeHarness();
  const row = (id, owner, name, client) => ({ id, owner_consultant_id: owner, owner_name: name, display_name: client, is_test: false, stage: 'novo', lead_created_at: new Date().toISOString(), channel: 'whatsapp', store: 'Casa Bonita', product_interest: 'Sofá', room: 'Sala', city: 'Umuarama' });
  h.state.leadsRows = [row('l1', 'aline-id', 'Aline Aguiar', 'Cliente Um')];
  await h.tick();
  h.btnLeads.onclick(); await h.tick(); await h.tick();
  assert.equal(h.byId.get('mkt-leadswrap').hidden, false, 'aba de leads aberta');
  assert.match(h.byId.get('mkt-leads-body').textContent, /Cliente Um/, 'primeiro lead visível');
  // a ponte encaminha um lead novo para outra consultora
  h.state.leadsRows = [row('l1', 'aline-id', 'Aline Aguiar', 'Cliente Um'), row('l2', 'juliana-id', 'Juliana Miguel', 'Cliente Dois')];
  await h.intervals[0].cb(); await h.tick(); await h.tick();
  assert.match(h.byId.get('mkt-leads-body').textContent, /Cliente Dois/, 'lead novo apareceu sem recarregar');
  assert.match(h.byId.get('mkt-leads-body').textContent, /Juliana/, 'grupo da Juliana presente');
  assert.equal(h.byId.get('mkt-leadswrap').hidden, false, 'aba continua aberta após o ciclo');
});
