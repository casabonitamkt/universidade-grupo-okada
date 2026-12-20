'use strict';
/* Testes da métrica monetária valor_vendas no Master (crm-master.html):
   1) o formulário de metas oferece a métrica nova;
   2) o bloco "Metas do mês" renderiza valor_vendas em R$ (realizado = SOMA
      do sale_value dos leads 'ganho' do mês, por consultora), no formato
      "R$ X de R$ Y no mês · Z%" — nunca como contagem;
   3) as métricas de contagem seguem no formato antigo, sem regressão;
   4) lead de teste da Muse e lead de outro mês ficam fora da soma.
   Harness: executa o trecho real de metas do script da página (extraído do
   HTML) com DOM mínimo e relógio fixo em 15/01/2027. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'crm-master.html'), 'utf8');

const ALINE = 'b3ccd23e-905b-49fa-b9f2-a8679f031a58';
const JULIANA = '26a3b44c-39ad-44c7-a053-4a22043f9ece';
const GRASIELE = 'af95dee3-e9fe-44d3-b599-ce6a771992fe';

test('formulário de metas oferece valor_vendas', () => {
  assert.ok(html.includes('<option value="valor_vendas">Valor de vendas</option>'), 'option valor_vendas no select de métrica');
  assert.ok(html.includes("valor_vendas:'Valor de vendas'"), 'rótulo no mapa goalMetrics');
});

function runProgress(leads, goals) {
  const segStart = html.indexOf('const goalMetrics=');
  const segEnd = html.indexOf('function renderGoalsTable');
  assert.ok(segStart > 0 && segEnd > segStart, 'trecho de metas encontrado no script');
  const seg = html.slice(segStart, segEnd);
  const mTest = html.match(/const isTestLead=[^\n]+\nconst businessLeads=[^\n]+/);
  assert.ok(mTest, 'isTestLead/businessLeads encontrados');

  const mkEl = (tag, text) => ({
    tag, _text: text == null ? '' : String(text), children: [],
    append(...k) { this.children.push(...k); },
    replaceChildren(...k) { this.children = [...k]; },
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
  });
  const box = mkEl('div');
  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : ['2027-01-15T15:00:00.000Z'])); }
    static now() { return Date.parse('2027-01-15T15:00:00.000Z'); }
  }
  const sandbox = {
    Date: FakeDate, Intl, console,
    leads,
    consultants: [
      { id: ALINE, full_name: 'Aline Aguiar' },
      { id: JULIANA, full_name: 'Juliana Miguel' },
      { id: GRASIELE, full_name: 'Grasiele Cristina' }
    ],
    node: (tag, content, cls) => mkEl(tag, content),
    document: { createTextNode: t => mkEl('#text', t) },
    $: id => (id === 'overview-goals' ? box : mkEl('div'))
  };
  vm.createContext(sandbox);
  const driver = '\nmonthlyGoals=' + JSON.stringify(goals) + ';goalsLoaded=true;renderGoalsProgress();';
  vm.runInContext(mTest[0] + '\n' + seg + driver, sandbox);
  // o formato de moeda pt-BR usa espaço inquebrável após "R$": normaliza p/ comparar
  return box.textContent.replace(/ /g, ' ');
}

const baseLeads = [
  // venda real da Juliana em jan/2027: entra na soma (120.000)
  { created_at: '2027-01-10T15:00:00.000Z', stage: 'ganho', sale_value: 120000, owner_consultant_id: JULIANA, source: 'zapi', is_test: false, display_name: 'Cliente A' },
  // lead da Aline em jan/2027 ainda em proposta: conta em leads_atendidos, NÃO na soma
  { created_at: '2027-01-11T15:00:00.000Z', stage: 'proposta', sale_value: null, owner_consultant_id: ALINE, source: 'zapi', is_test: false, display_name: 'Cliente B' },
  // venda de teste da Muse: fora de tudo (businessLeads)
  { created_at: '2027-01-12T15:00:00.000Z', stage: 'ganho', sale_value: 999999, owner_consultant_id: JULIANA, source: 'muse', is_test: true, display_name: '[TESTE MUSE] X' },
  { created_at: '2027-01-13T15:00:00.000Z', stage: 'ganho', sale_value: 888888, owner_consultant_id: JULIANA, source: 'simulador', is_test: true, display_name: 'Venda do simulador' },
  // venda real de dez/2026: fora da janela de jan/2027
  { created_at: '2026-12-10T15:00:00.000Z', stage: 'ganho', sale_value: 777000, owner_consultant_id: GRASIELE, source: 'zapi', is_test: false, display_name: 'Cliente C' }
];
const janGoals = [
  { scope: 'consultora', consultant_id: JULIANA, consultant_slug: 'juliana', reference_month: '2027-01-01', metric: 'valor_vendas', monthly_target: 500000, daily_target: null },
  { scope: 'consultora', consultant_id: ALINE, consultant_slug: 'aline', reference_month: '2027-01-01', metric: 'valor_vendas', monthly_target: 350000, daily_target: null },
  { scope: 'consultora', consultant_id: GRASIELE, consultant_slug: 'grasiele', reference_month: '2027-01-01', metric: 'valor_vendas', monthly_target: 350000, daily_target: null },
  { scope: 'loja', consultant_id: null, consultant_slug: null, reference_month: '2027-01-01', metric: 'leads_atendidos', monthly_target: 60, daily_target: null }
];

test('Metas do mês: valor_vendas em R$ com soma do sale_value dos ganhos', () => {
  const text = runProgress(baseLeads, janGoals);
  assert.ok(text.includes('Juliana Miguel · Valor de vendas: R$ 120.000 de R$ 500.000 no mês · 24%'), 'juliana em R$: ' + text);
  assert.ok(text.includes('Aline Aguiar · Valor de vendas: R$ 0 de R$ 350.000 no mês · 0%'), 'aline em R$: ' + text);
  assert.ok(text.includes('Grasiele Cristina · Valor de vendas: R$ 0 de R$ 350.000 no mês · 0%'), 'grasiele em R$: ' + text);
  assert.ok(!text.includes('500.000 no mês ('), 'valor_vendas nunca como contagem');
});

test('Metas do mês: métrica de contagem mantém o formato antigo', () => {
  const text = runProgress(baseLeads, janGoals);
  assert.ok(text.includes('Loja · Leads atendidos: 2 de 60 no mês (3%)'), 'contagem inalterada: ' + text);
});
