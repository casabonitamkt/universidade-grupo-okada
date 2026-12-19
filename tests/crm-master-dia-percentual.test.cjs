'use strict';
/* Testes da frente "cor + % do dia" do Master (crm-master.html):
   1) camada de cor por setor presente no CSS (bronze/dourado da marca,
      verde nas consultoras, dourado no marketing, bronze nas metas);
   2) card de execução do dia por consultora no formato da casa
      "feitos de total · Z%" com a barra SEMPRE renderizada — inclusive
      "0 de 0 · 0%" quando não há retorno agendado (nunca some);
   3) total da equipe segue no mesmo formato, somando as consultoras.
   Harness: executa summarizeDayExecution + renderDayExecution reais,
   extraídos do HTML, com DOM mínimo. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'crm-master.html'), 'utf8');

const ALINE = 'b3ccd23e-905b-49fa-b9f2-a8679f031a58';
const JULIANA = '26a3b44c-39ad-44c7-a053-4a22043f9ece';
const GRASIELE = 'af95dee3-e9fe-44d3-b599-ce6a771992fe';

test('camada de cor por setor presente', () => {
  for (const marker of [
    '--gold-strong:#A07C2C',
    'border-left:4px solid var(--bronze)',
    '#marketing>h2{border-left-color:var(--gold-strong)}',
    '#metas .panel{border-top:3px solid var(--bronze)}',
    '#team-day .panel',
    '.mktm-day-counter-bar i{background:linear-gradient(90deg,var(--gold-strong),#C9A86A)}'
  ]) assert.ok(html.includes(marker), 'marcador de cor ausente: ' + marker);
});

function extractFn(name, endMarker) {
  const start = html.indexOf('function ' + name);
  assert.ok(start > 0, 'função encontrada: ' + name);
  const end = html.indexOf(endMarker, start);
  assert.ok(end > start, 'fim encontrado: ' + name);
  return html.slice(start, end);
}

function runDayExecution(records) {
  const seg1 = extractFn('summarizeDayExecution', '\n}\n') + '\n}';
  const seg2 = extractFn('renderDayExecution', 'function renderDayWorkload');
  const mkEl = (tag, text, cls) => {
    const el = {
      tag, cls: cls || '', _text: text == null ? '' : String(text), children: [], attrs: {},
      append(...k) { this.children.push(...k); },
      replaceChildren(...k) { this.children = [...k]; },
      setAttribute(n, v) { this.attrs[n] = String(v); }
    };
    Object.defineProperty(el, 'textContent', {
      get() { return this._text + this.children.map(c => c.textContent || '').join(''); },
      set(v) { this._text = String(v); this.children = []; }
    });
    return el;
  };
  const els = {
    'day-execution-team-count': mkEl('strong'),
    'day-execution-team-bar': mkEl('progress'),
    'day-execution-team-note': mkEl('p'),
    'day-execution-status': mkEl('p'),
    'day-execution': mkEl('div')
  };
  const sandbox = {
    console,
    leads: [], partial: false, dayExecutionFailed: false,
    consultants: [
      { id: ALINE, full_name: 'Aline Aguiar' },
      { id: JULIANA, full_name: 'Juliana Miguel' },
      { id: GRASIELE, full_name: 'Grasiele Cristina' }
    ],
    node: (tag, content, cls) => mkEl(tag, content, cls),
    document: { createTextNode: t => mkEl('#text', t) },
    $: id => els[id] || mkEl('div'),
    renderDayExecutionDetails: () => {}
  };
  vm.createContext(sandbox);
  vm.runInContext(seg1 + '\n' + seg2 + '\nrenderDayExecution("", __records, new Map());'.replace('__records', JSON.stringify(records)), sandbox);
  return els;
}

const task = done => ({ completed_at: done ? '2027-01-15T13:00:00.000Z' : null });

test('medidor do dia por consultora: formato da casa e barra sempre presente', () => {
  const els = runDayExecution({
    [ALINE]: [],
    [JULIANA]: [task(true), task(true), task(true), task(false), task(false)],
    [GRASIELE]: [task(true), task(true)]
  });
  const cards = els['day-execution'].children;
  assert.equal(cards.length, 3, 'um card por consultora');
  const [aline, juliana, grasiele] = cards.map(c => c.textContent.replace(/ /g, ' '));
  assert.ok(aline.includes('0 de 0 · 0%'), 'aline sem retornos mostra 0 de 0 · 0%: ' + aline);
  assert.ok(aline.includes('Nenhum retorno agendado para hoje'), 'aline mantém o contexto honesto');
  assert.ok(juliana.includes('3 de 5 · 60%'), 'juliana no formato da casa: ' + juliana);
  assert.ok(grasiele.includes('2 de 2 · 100%'), 'grasiele no formato da casa: ' + grasiele);
  const bars = cards.map(c => c.children.find(k => k.tag === 'progress'));
  assert.ok(bars.every(Boolean), 'barra renderizada em TODOS os cards, inclusive o de 0 de 0');
  assert.deepEqual(bars.map(b => b.value), [0, 60, 100], 'valores das barras');
  assert.equal(els['day-execution-team-count'].textContent, '5 de 7 · 71%', 'total da equipe no formato da casa');
  assert.equal(els['day-execution-team-bar'].value, 71, 'barra da equipe');
});
