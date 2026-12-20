'use strict';
/* Testes da frente "Agendas da equipe" (pedido do Bruno, 18/12/2026):
   o Master ganha a área Agendas da equipe — escolhe a pessoa, clica no dia
   e cria a tarefa COM HORÁRIO; Kauã/Gesiel recebem em mkt_tasks (com a nova
   coluna scheduled_time) e as consultoras/Thiago em crm_staff_tasks, com o
   bloco "Tarefas do dia" na tela delas (contador no formato da casa).
   1) migração: coluna, tabela nova, policies e RPCs nos marcadores;
   2) Master: estrutura da área + renderAgenda real executado em harness
      (grade do mês com contadores e itens do dia com horário/status);
   3) Piloto: renderStaffTasks real em harness — "1 de 2 · 50%", estado
      vazio "0 de 0 · 0%" com a barra presente, atrasada fora do contador
      e supervisão sem botões;
   4) Marketing: a tela lê e exibe scheduled_time. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const master = fs.readFileSync(path.join(root, 'crm-master.html'), 'utf8');
const piloto = fs.readFileSync(path.join(root, 'crm-piloto.html'), 'utf8');
const marketing = fs.readFileSync(path.join(root, 'marketing-tarefas.html'), 'utf8');
const masterApi = fs.readFileSync(path.join(root, 'api', 'crm-master.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261218235500_staff_agendas.sql'), 'utf8');

const KAUA = 'b9354276-76f9-43f2-ae67-2af2a35e9a80';
const ALINE = 'b3ccd23e-905b-49fa-b9f2-a8679f031a58';

function mkEl(tag, text, cls) {
  const el = {
    tag, cls: cls || '', _text: text == null ? '' : String(text), children: [], attrs: {}, style: {},
    append(...k) { this.children.push(...k); },
    replaceChildren(...k) { this.children = [...k]; },
    setAttribute(n, v) { this.attrs[n] = String(v); },
    addEventListener() {}, querySelector() { return null; }
  };
  Object.defineProperty(el, 'textContent', {
    get() { return this._text + this.children.map(c => (c && c.textContent) || '').join(''); },
    set(v) { this._text = String(v); this.children = []; }
  });
  return el;
}
const nodeStub = (tag, content, cls) => mkEl(tag, content, cls);

/* ---------------- 1) Migração ---------------- */

test('migração: horário em mkt_tasks, tabela nova, policies e RPCs', () => {
  for (const marker of [
    'ADD COLUMN IF NOT EXISTS scheduled_time time',
    'CREATE TABLE IF NOT EXISTS public.crm_staff_tasks',
    'person_id uuid NOT NULL REFERENCES public.profiles(id)',
    'created_by uuid NOT NULL REFERENCES public.profiles(id)',
    'done_at timestamptz',
    'ALTER TABLE public.crm_staff_tasks ENABLE ROW LEVEL SECURITY',
    'crm_staff_tasks_select',
    'crm_staff_tasks_insert_admin',
    'mkt_tasks_select_admin',
    'mkt_tasks_insert_admin',
    'CREATE OR REPLACE FUNCTION public.staff_agenda(p_person_id uuid, p_from date, p_to date)',
    'CREATE OR REPLACE FUNCTION public.crm_complete_staff_task(task_id uuid)',
    'CREATE OR REPLACE FUNCTION public.crm_reopen_staff_task(task_id uuid)',
    "RAISE EXCEPTION 'forbidden'",
    'GRANT SELECT, INSERT ON public.crm_staff_tasks TO authenticated'
  ]) assert.ok(migration.includes(marker), 'marcador ausente na migração: ' + marker);
  // A migração NÃO pode tocar nas policies existentes de leitura própria.
  assert.ok(!migration.includes('DROP POLICY IF EXISTS mkt_tasks_select_own'), 'não derruba a policy existente de mkt_tasks');
  assert.ok(!/ALTER TABLE public\.crm_pilot_leads|POLICY .* ON public\.crm_pilot_leads/.test(migration), 'não altera tabela nem policies de crm_pilot_leads (só o JOIN de leitura na RPC)');
});

/* ---------------- 2) Master ---------------- */

test('master: estrutura da área Agendas da equipe', () => {
  for (const marker of [
    'data-view="agendas"',
    'Agendas da equipe',
    '<section id="agendas" class="section" hidden>',
    'id="agenda-person"',
    'id="agenda-grid"',
    'id="agenda-items"',
    'id="agenda-form"',
    'id="agenda-title"',
    'id="agenda-time" type="time"',
    'id="agenda-details"',
    "sb.rpc('staff_agenda'",
    "sb.from('mkt_tasks').insert({",
    "sb.from('crm_staff_tasks').insert({",
    "if(next==='agendas')void loadAgenda();",
    "agendas:'Agendas da equipe'"
  ]) assert.ok(master.includes(marker), 'marcador ausente no Master: ' + marker);
});

function extractBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, 'início encontrado: ' + startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, 'fim encontrado: ' + endMarker);
  return src.slice(start, end);
}

function runRenderAgenda(items) {
  const segFns = extractBetween(master, 'const calendarToday=', 'function calendarCommitments');
  const segAgenda = extractBetween(master, 'const AGENDA_TEST_PROFILE_ID', 'function renderTeamReturns');
  const ids = ['agenda-person', 'agenda-month', 'agenda-note', 'agenda-grid', 'agenda-day-title', 'agenda-form-title', 'agenda-items', 'agenda-title', 'agenda-time', 'agenda-details', 'agenda-form-status'];
  const els = {};
  for (const id of ids) els[id] = mkEl('div');
  els['agenda-grid'].querySelector = () => null;
  const sandbox = {
    console, Intl, Date, JSON, String, Number, Math, Promise,
    document: { createElement: (t) => mkEl(t), createTextNode: t => mkEl('#text', t) },
    $: id => els[id] || mkEl('div'),
    node: nodeStub,
    sb: { from() { throw new Error('sb não deve ser chamado no render'); }, rpc() { throw new Error('sb não deve ser chamado no render'); }, auth: { getSession: async () => ({ data: { session: null } }) } },
    consultants: [], leads: [], partial: false
  };
  vm.createContext(sandbox);
  const driver = `
    agendaPeople=[{id:'${KAUA}',full_name:'Kauã Souza',role:'marketing'}];
    agendaPersonId='${KAUA}';
    agendaDay='2026-12-18';
    agendaItems=${JSON.stringify(items)};
    renderAgenda();
  `;
  vm.runInContext(segFns + '\n' + segAgenda + '\n' + driver, sandbox);
  return els;
}

test('master: renderAgenda monta a grade do mês e os itens do dia com horário e status', () => {
  const els = runRenderAgenda([
    { kind: 'tarefa', ref_id: 't1', scheduled_on: '2026-12-18', scheduled_time: '09:30:00', title: 'Montar campanha da Troca', details: 'Público de Umuarama', done_at: null },
    { kind: 'tarefa', ref_id: 't2', scheduled_on: '2026-12-18', scheduled_time: null, title: 'Revisar criativos', details: null, done_at: '2026-12-18T12:00:00Z' },
    { kind: 'tarefa', ref_id: 't3', scheduled_on: '2026-12-21', scheduled_time: '14:00:00', title: 'Ligar o tráfego do recesso', details: null, done_at: null }
  ]);
  assert.equal(els['agenda-month'].textContent.toLowerCase().includes('dezembro'), true, 'mês exibido: ' + els['agenda-month'].textContent);
  const dayButtons = els['agenda-grid'].children.filter(c => c.tag === 'button');
  assert.equal(dayButtons.length, 31, '31 dias em dezembro/2026');
  const day18 = dayButtons.find(b => b.attrs['aria-pressed'] === 'true');
  assert.ok(day18, 'dia selecionado marcado');
  assert.ok(day18.textContent.includes('2'), 'dia 18 mostra o contador 2: ' + day18.textContent);
  const day21 = dayButtons[20];
  assert.ok(day21.textContent.includes('1'), 'dia 21 mostra o contador 1: ' + day21.textContent);
  const rows = els['agenda-items'].children;
  assert.equal(rows.length, 2, 'dois compromissos no dia 18');
  const allText = rows.map(r => r.textContent).join(' | ');
  assert.ok(allText.includes('09:30'), 'horário da tarefa exibido: ' + allText);
  assert.ok(allText.includes('Montar campanha da Troca'), 'título exibido');
  assert.ok(allText.includes('Pendente'), 'status pendente exibido');
  assert.ok(allText.includes('✓ Concluída'), 'status concluída exibido');
  assert.ok(allText.includes('Tarefa'), 'tipo exibido');
});

test('master: dia sem compromissos mostra o estado vazio honesto', () => {
  const els = runRenderAgenda([]);
  const rows = els['agenda-items'].children;
  assert.equal(rows.length, 1, 'uma linha de estado vazio');
  assert.ok(rows[0].textContent.includes('Nenhum compromisso registrado neste dia'), 'texto do estado vazio: ' + rows[0].textContent);
});

/* ---------------- 3) Piloto — Tarefas do dia ---------------- */

function runRenderStaffTasks({ todayRows, overdueRows, supervision }) {
  const seg = extractBetween(piloto, 'let staffTasksState=', 'async function loadStaffTasks');
  const ids = ['staff-tasks-count', 'staff-tasks-bar', 'staff-tasks-note', 'staff-tasks-list', 'staff-tasks-status'];
  const els = {};
  for (const id of ids) els[id] = mkEl('div');
  const sandbox = {
    console, Intl, Date, JSON, String, Number, Math,
    el: id => els[id] || null,
    node: nodeStub,
    isSupervision: Boolean(supervision),
    supervisionId: supervision ? ALINE : '',
    dayOwnerId: supervision ? '' : ALINE,
    REFRESH_MS: 15000
  };
  vm.createContext(sandbox);
  const driver = `
    staffTasksState={key:'k',status:'ok',todayRows:${JSON.stringify(todayRows)},overdueRows:${JSON.stringify(overdueRows)}};
    renderStaffTasks();
  `;
  vm.runInContext(seg + '\n' + driver, sandbox);
  return els;
}

const staffTask = (over) => Object.assign({
  id: 'x1', title: 'Tarefa', details: null, scheduled_on: '2026-12-18',
  scheduled_time: null, done_at: null
}, over || {});

test('piloto: bloco Tarefas do dia existe com contador no formato da casa', () => {
  for (const marker of [
    '<section id="staff-tasks"',
    'Tarefas do dia',
    'id="staff-tasks-count"',
    'id="staff-tasks-bar"',
    "sb.from('crm_staff_tasks')",
    "sb.rpc(rpc,{task_id:task.id})",
    "'crm_reopen_staff_task'",
    "'crm_complete_staff_task'",
    'void loadStaffTasks(today);'
  ]) assert.ok(piloto.includes(marker), 'marcador ausente no piloto: ' + marker);
});

test('piloto: contador conta só as de hoje; atrasada aparece na lista fora do contador', () => {
  const els = runRenderStaffTasks({
    todayRows: [
      staffTask({ id: 'a', title: 'Ligar para a arquiteta', scheduled_time: '10:00:00', done_at: '2026-12-18T13:00:00Z' }),
      staffTask({ id: 'b', title: 'Enviar o orçamento', scheduled_time: '15:30:00' })
    ],
    overdueRows: [staffTask({ id: 'c', title: 'Retornar para a cliente', scheduled_on: '2026-12-17' })],
    supervision: false
  });
  assert.equal(els['staff-tasks-count'].textContent, '1 de 2 · 50%', 'contador no formato da casa');
  assert.equal(els['staff-tasks-bar'].style.width, '50%', 'barra em 50%');
  const cards = els['staff-tasks-list'].children;
  assert.equal(cards.length, 3, 'atrasada + as duas de hoje na lista');
  assert.ok(cards[0].textContent.includes('Atrasada'), 'atrasada primeiro, com o selo: ' + cards[0].textContent);
  assert.ok(cards[0].textContent.includes('17/12/2026'), 'atrasada mostra a data original');
  const buttons = cards.flatMap(c => c.children.filter(k => k.tag === 'button'));
  assert.equal(buttons.length, 3, 'botão de ação em cada cartão (concluir/reabrir)');
  assert.ok(els['staff-tasks-note'].textContent.includes('atrasada'), 'nota avisa da atrasada');
});

test('piloto: sem tarefas, o bloco fica visível com 0 de 0 · 0% e a barra presente', () => {
  const els = runRenderStaffTasks({ todayRows: [], overdueRows: [], supervision: false });
  assert.equal(els['staff-tasks-count'].textContent, '0 de 0 · 0%', 'contador honesto no vazio');
  assert.equal(els['staff-tasks-bar'].style.width, '0%', 'barra renderizada em 0%');
  const cards = els['staff-tasks-list'].children;
  assert.equal(cards.length, 1, 'estado vazio na lista');
  assert.ok(cards[0].textContent.includes('Nenhuma tarefa por aqui'), 'texto do vazio');
});

test('piloto: na supervisão o bloco é somente leitura (sem botões)', () => {
  const els = runRenderStaffTasks({
    todayRows: [staffTask({ id: 'a', title: 'Tarefa supervisionada' })],
    overdueRows: [],
    supervision: true
  });
  const cards = els['staff-tasks-list'].children;
  assert.equal(cards.length, 1);
  const buttons = cards.flatMap(c => c.children.filter(k => k.tag === 'button'));
  assert.equal(buttons.length, 0, 'nenhum botão de ação na supervisão');
  assert.ok(els['staff-tasks-status'].textContent.includes('somente leitura'), 'status avisa da supervisão');
});

/* ---------------- 4) Marketing ---------------- */

test('marketing: a tela lê scheduled_time e exibe o horário no cartão da tarefa', () => {
  assert.ok(marketing.includes("select('id,scheduled_on,scheduled_time,title"), 'select inclui scheduled_time');
  assert.ok(marketing.includes('task.scheduled_time'), 'cartão usa scheduled_time');
  assert.ok(marketing.includes("String(task.scheduled_time).slice(0,5)"), 'horário formatado HH:MM');
  assert.ok(masterApi.includes("scheduled_on,scheduled_time,title"), 'API do Master (supervisão) também devolve scheduled_time');
});
