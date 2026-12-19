'use strict';
/* Testes das visões da tela de marketing (marketing-tarefas.html):
   1) item "Mês" na lateral, abaixo de "Semana", acionando a visão de mês existente;
   2) Tarefa geral (plano) abrindo na área principal, com voltar sem perder o estado;
   3) aba Planejamento Mensal pessoal (lê e salva via RPC, dono = usuário);
   4) aba Gerenciamento de Gastos (totais reais da tabela; vazio = "sem leitura", nunca R$ 0);
   5) aba Acompanhar Leads (RPC mkt_forwarded_leads; grupos por consultora na ordem
      do rodízio; bloco vazio não some; [TESTE] visível; somente leitura).
   Harness DOM mínimo no mesmo espírito dos demais testes do repo. */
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

function makeHarness({ spendRows = [], budgetRows = [], leadRows = [], leadsError = null, personalPlan = { content: 'Plano pessoal de teste', updated_at: '2026-12-18T10:00:00Z' } } = {}) {
  const byId = new Map();
  const mk = (id, tag = 'div') => { const e = new Element(tag); byId.set(id, e); return e; };
  for (const m of html.matchAll(/ id="([^"]+)"/g)) if (!byId.has(m[1])) mk(m[1]);
  // nav lateral: filtros + itens de visão, na ordem do HTML
  const nav = byId.get('mkt-nav');
  const navBtn = (filter, id) => { const b = new Element('button'); if (filter) b.dataset.filter = filter; if (id) byId.set(id, b); nav.append(b); return b; };
  const btnHoje = navBtn('hoje'); const btnSemana = navBtn('semana'); const btnMes = navBtn(null, 'mkt-nav-mes');
  const btnAtr = navBtn('atrasadas'); navBtn('concluidas'); navBtn('todas');
  const btnPlan = navBtn(null, 'mkt-nav-planejamento'); const btnGastos = navBtn(null, 'mkt-nav-gastos');
  const btnLeads = navBtn(null, 'mkt-nav-leads');
  // toggle Lista|Mês do topo
  const tglLista = new Element('button'); tglLista.dataset.vm = 'lista';
  const tglMes = new Element('button'); tglMes.dataset.vm = 'mes';
  // barra de progresso: o <i> precisa de parentElement
  const barParent = new Element('div'); barParent.append(byId.get('mkt-today-bar'));
  const syncEl = new Element('span'); const footEl = new Element('p');
  const documentStub = {
    getElementById: id => byId.get(id) ?? null,
    createElement: tag => new Element(tag),
    createTextNode: t => ({ textContent: String(t), parentElement: null }),
    querySelector: sel => sel === '.mkt-sync' ? syncEl : sel === '.mkt-foot' ? footEl : null,
    querySelectorAll: sel => sel === '.mkt-toggle button' ? [tglLista, tglMes] : []
  };
  const builder = result => {
    const b = { select: () => b, eq: () => b, gte: () => b, lte: () => b, order: () => b, maybeSingle: () => Promise.resolve(result), single: () => Promise.resolve(result), then: (res, rej) => Promise.resolve(result).then(res, rej) };
    return b;
  };
  const rpcCalls = [];
  const today = todaySP();
  const planRow = { area: 'Marketing Tráfego', title: 'Tarefa geral de janeiro — Teste', description: 'Linha 1 do plano oficial.\nLinha 2 do plano oficial.' };
  const taskRows = [{ id: 't1', scheduled_on: today, title: 'Tarefa de hoje', details: '', area: 'casa_bonita', sort_order: 1, post_url: null, completed_at: null }];
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'user-1' } } } }),
      signOut: async () => ({})
    },
    from(table) {
      if (table === 'profiles') return builder({ data: { id: 'user-1', full_name: 'Kauã Souza', role: 'marketing', store: null }, error: null });
      if (table === 'mkt_task_plans') return builder({ data: planRow, error: null });
      if (table === 'mkt_tasks') return builder({ data: taskRows, error: null });
      if (table === 'mkt_personal_plans') return builder({ data: personalPlan, error: null });
      if (table === 'mkt_ad_spend') return builder({ data: spendRows, error: null });
      if (table === 'mkt_ad_budgets') return builder({ data: budgetRows, error: null });
      return builder({ data: null, error: null });
    },
    rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'mkt_forwarded_leads') return Promise.resolve(leadsError ? { data: null, error: leadsError } : { data: leadRows, error: null });
      return Promise.resolve({ data: true, error: null });
    }
  };
  const store = new Map();
  const storageStub = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const context = {
    console, URLSearchParams, Intl, Date, Math, JSON, Promise, Set, Map, Array, Object, String, Number, Boolean,
    setTimeout, clearTimeout,
    localStorage: storageStub, sessionStorage: storageStub,
    location: { search: '', assign() {} },
    document: documentStub,
    fetch: () => Promise.reject(new Error('fetch não usado no caminho normal')),
    supabase: { createClient: () => client }
  };
  context.window = context;
  context.window.scrollTo = () => {};
  context.window.location = context.location;
  context.window.supabase = context.supabase;
  vm.createContext(context);
  vm.runInContext(js, context);
  const tick = () => new Promise(r => setTimeout(r, 30));
  return { byId, btnHoje, btnMes, btnPlan, btnGastos, btnLeads, tglMes, rpcCalls, tick, today };
}

test('ordem da navegação lateral: Hoje, Semana, Mês, Atrasadas, Concluídas, Todas, Planejamento, Gastos, Acompanhar Leads', () => {
  const idx = s => html.indexOf(s);
  assert.ok(idx('data-filter="semana"') > -1 && idx('data-filter="semana"') < idx('id="mkt-nav-mes"'), 'Mês vem depois de Semana');
  assert.ok(idx('id="mkt-nav-mes"') < idx('data-filter="atrasadas"'), 'Mês vem antes de Atrasadas');
  assert.ok(idx('data-filter="todas"') < idx('id="mkt-nav-planejamento"'), 'Planejamento depois de Todas');
  assert.ok(idx('id="mkt-nav-planejamento"') < idx('id="mkt-nav-gastos"'), 'Gastos depois de Planejamento');
  assert.ok(idx('id="mkt-nav-gastos"') < idx('id="mkt-nav-leads"'), 'Acompanhar Leads depois de Gastos');
  assert.ok(html.includes('>Mês</button>'), 'item Mês presente');
  assert.ok(html.includes('Planejamento Mensal') && html.includes('Gerenciamento de Gastos'), 'novas abas presentes');
  assert.ok(html.includes('>Acompanhar Leads</button>'), 'aba Acompanhar Leads presente com o nome exato');
});

test('item Mês da lateral abre a visão de mês existente e fica destacado', async () => {
  const h = makeHarness(); await h.tick();
  assert.equal(h.byId.get('mkt-listwrap').hidden, false, 'lista visível no início');
  h.btnMes.onclick(); await h.tick();
  assert.equal(h.byId.get('mkt-monthwrap').hidden, false, 'visão de mês visível');
  assert.equal(h.byId.get('mkt-listwrap').hidden, true, 'lista escondida');
  assert.equal(h.byId.get('mkt-view-title').textContent, 'Mês completo', 'é a visão de mês existente');
  assert.ok(h.btnMes.classList.contains('on'), 'item Mês destacado');
  assert.ok(!h.btnHoje.classList.contains('on'), 'filtro Hoje sem destaque no mês');
});

test('Tarefa geral abre na área principal e Voltar restaura a visão anterior', async () => {
  const h = makeHarness(); await h.tick();
  h.byId.get('mkt-plan').onclick(); await h.tick();
  assert.equal(h.byId.get('mkt-planwrap').hidden, false, 'plano aberto na área principal');
  assert.equal(h.byId.get('mkt-listwrap').hidden, true, 'lista escondida com o plano aberto');
  assert.ok(h.byId.get('mkt-plan-full-desc').textContent.includes('Linha 2 do plano oficial.'), 'texto completo do plano');
  assert.equal(h.byId.get('mkt-view-title').textContent, 'Tarefa geral de janeiro — Teste');
  assert.equal(h.byId.get('mkt-plan-toggle').textContent, 'Ocultar plano');
  h.byId.get('mkt-plan-back').onclick(); await h.tick();
  assert.equal(h.byId.get('mkt-planwrap').hidden, true, 'plano fechado');
  assert.equal(h.byId.get('mkt-listwrap').hidden, false, 'voltou para a lista (Hoje)');
});

test('Planejamento Mensal: carrega o texto do usuário e salva via RPC do próprio', async () => {
  const h = makeHarness(); await h.tick();
  h.btnPlan.onclick(); await h.tick(); await h.tick();
  assert.equal(h.byId.get('mkt-planningwrap').hidden, false, 'aba visível');
  assert.ok(h.btnPlan.classList.contains('on'), 'aba destacada na lateral');
  assert.equal(h.byId.get('mkt-planning-text').value, 'Plano pessoal de teste', 'carregou o planejamento salvo');
  assert.equal(h.byId.get('mkt-planning-status').textContent, 'Salvo ✓');
  h.byId.get('mkt-planning-text').value = 'Novo planejamento editado';
  h.byId.get('mkt-planning-text').oninput();
  assert.equal(h.byId.get('mkt-planning-status').textContent, 'Alterações não salvas');
  h.byId.get('mkt-planning-save').onclick(); await h.tick();
  const call = h.rpcCalls.find(c => c.name === 'mkt_save_personal_plan');
  assert.ok(call, 'RPC de salvar foi chamada');
  assert.equal(call.args.p_content, 'Novo planejamento editado');
  assert.equal(call.args.p_month, h.today.slice(0, 7) + '-01', 'mês atual como padrão');
  assert.equal(h.byId.get('mkt-planning-status').textContent, 'Salvo ✓');
});

test('Gerenciamento de Gastos: totais por loja a partir da tabela e referência rotulada', async () => {
  const today = todaySP();
  const rows = [
    { spend_date: today, store: 'casa_bonita', campaign_name: 'Troca — Alcance', amount: 100, impressions: 1000, clicks: 50, conversations: 5 },
    { spend_date: today, store: 'sierra', campaign_name: 'Sierra — Vídeo', amount: 50, impressions: 500, clicks: 20, conversations: 2 }
  ];
  const budgets = [{ store: 'geral', period_start: '2026-12-21', period_end: '2027-01-03', amount: 600, label: 'Teto do tráfego do recesso (21/12–03/01)' }];
  const h = makeHarness({ spendRows: rows, budgetRows: budgets }); await h.tick();
  h.btnGastos.onclick(); await h.tick(); await h.tick();
  assert.equal(h.byId.get('mkt-spendwrap').hidden, false, 'aba visível');
  const body = h.byId.get('mkt-spend-body').textContent;
  assert.ok(body.includes('R$ 100,00'), 'total Casa Bonita');
  assert.ok(body.includes('R$ 50,00'), 'total Sierra');
  assert.ok(body.includes('Troca — Alcance'), 'campanha listada');
  assert.ok(body.includes('Referência de verba (meta/teto — não é gasto)'), 'referência rotulada como meta/teto');
  assert.ok(body.includes('R$ 600,00'), 'teto do recesso como referência');
});

test('Gerenciamento de Gastos vazio: mostra "sem leitura" e nunca R$ 0,00', async () => {
  const h = makeHarness({ spendRows: [], budgetRows: [] }); await h.tick();
  h.btnGastos.onclick(); await h.tick(); await h.tick();
  const body = h.byId.get('mkt-spend-body').textContent;
  assert.ok(body.includes('Sem leitura'), 'estado vazio honesto');
  assert.ok(!body.includes('R$ 0,00'), 'nenhum zero inventado');
});

const LEAD_ROWS = [
  { lead_id: 'l3', display_name: 'Carlos', is_test: false, stage: 'novo', store: 'Casa Bonita Móveis', lead_created_at: '2026-12-17T19:10:44Z', owner_consultant_id: 'u-grasiele', owner_name: 'Grasiele Cristina', channel: 'whatsapp', product_interest: 'Mesa Dora tampo TS Cristallo Plus', room: null, city: 'Porto Alegre' },
  { lead_id: 'l2', display_name: 'Giu', is_test: false, stage: 'em_atendimento', store: 'Casa Bonita Móveis', lead_created_at: '2026-12-17T18:02:26Z', owner_consultant_id: 'u-juliana', owner_name: 'Juliana Miguel', channel: 'whatsapp', product_interest: 'Cadeira Manaus', room: null, city: 'São Carlos - SP' },
  { lead_id: 'l1', display_name: 'Patricia', is_test: false, stage: 'novo', store: 'Casa Bonita Móveis', lead_created_at: '2026-12-17T15:58:16Z', owner_consultant_id: 'u-aline', owner_name: 'Aline Aguiar', channel: 'whatsapp', product_interest: 'mesa redonda branca', room: null, city: 'Palotina' },
  { lead_id: 'l4', display_name: 'Cliente Sem Prefixo', is_test: true, stage: 'novo', store: 'Sierra', lead_created_at: '2026-12-17T14:22:40Z', owner_consultant_id: 'u-aline', owner_name: 'Aline Aguiar', channel: 'instagram', product_interest: 'sofá', room: 'sala', city: 'Umuarama' }
];

test('Acompanhar Leads: grupos por consultora na ordem do rodízio, com contador e dados do card', async () => {
  const h = makeHarness({ leadRows: LEAD_ROWS }); await h.tick();
  h.btnLeads.onclick(); await h.tick(); await h.tick();
  assert.equal(h.byId.get('mkt-leadswrap').hidden, false, 'aba visível');
  assert.ok(h.btnLeads.classList.contains('on'), 'aba destacada na lateral');
  assert.equal(h.byId.get('mkt-view-title').textContent, 'Acompanhar Leads');
  assert.ok(h.byId.get('mkt-view-sub').textContent.includes('últimos 30 dias'), 'período declarado na tela');
  const call = h.rpcCalls.find(c => c.name === 'mkt_forwarded_leads');
  assert.ok(call, 'RPC de leads foi chamada');
  assert.equal(call.args.p_days, 30, 'período de 30 dias');
  const body = h.byId.get('mkt-leads-body');
  const heads = body._descendants().filter(e => e.tagName === 'H3').map(e => e.textContent);
  assert.deepEqual(heads, ['Aline Aguiar', 'Juliana Miguel', 'Grasiele Cristina'], 'três grupos na ordem do rodízio');
  const text = body.textContent;
  assert.ok(text.includes('2 leads nos últimos 30 dias'), 'contador da Aline (2 leads)');
  assert.ok(text.includes('1 lead nos últimos 30 dias'), 'contador de 1 lead (Juliana e Grasiele)');
  assert.ok(text.includes('Patricia') && text.includes('mesa redonda branca') && text.includes('Palotina'), 'lead da Aline com produto e cidade');
  assert.ok(text.includes('Giu') && text.includes('Em atendimento'), 'status real do lead da Juliana');
  assert.ok(text.includes('Carlos') && text.includes('WhatsApp') && text.includes('Casa Bonita Móveis'), 'lead da Grasiele com canal e loja');
  assert.ok(text.includes('Direct · Instagram') && text.includes('Sierra'), 'canal Direct e loja Sierra no lead de teste');
  assert.ok(text.includes('[TESTE] Cliente Sem Prefixo'), 'lead de teste sem prefixo ganha a marca [TESTE]');
  assert.ok(!text.includes('Reatribuir') && !text.includes('Fechar lead'), 'somente leitura: nenhum botão de ação sobre o lead');
});

test('Acompanhar Leads: consultora sem lead no período mantém o bloco visível com "nenhum lead"', async () => {
  const only = LEAD_ROWS.filter(r => r.owner_consultant_id === 'u-aline');
  const h = makeHarness({ leadRows: only }); await h.tick();
  h.btnLeads.onclick(); await h.tick(); await h.tick();
  const body = h.byId.get('mkt-leads-body');
  const heads = body._descendants().filter(e => e.tagName === 'H3').map(e => e.textContent);
  assert.deepEqual(heads, ['Aline Aguiar', 'Juliana Miguel', 'Grasiele Cristina'], 'os três blocos continuam visíveis');
  const text = body.textContent;
  assert.ok(text.includes('0 leads nos últimos 30 dias'), 'contador zero declarado');
  assert.ok(text.includes('Nenhum lead encaminhado no período.'), 'estado vazio honesto nos blocos sem lead');
});

test('Acompanhar Leads: erro de leitura mostra "sem leitura" e nenhum lead inventado', async () => {
  const h = makeHarness({ leadsError: { message: 'forbidden' } }); await h.tick();
  h.btnLeads.onclick(); await h.tick(); await h.tick();
  const text = h.byId.get('mkt-leads-body').textContent;
  assert.ok(text.includes('Sem leitura de leads agora'), 'estado de erro honesto');
  assert.ok(!text.includes('Patricia'), 'nenhum lead exibido sem leitura');
});
