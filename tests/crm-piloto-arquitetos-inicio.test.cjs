'use strict';
/* Decisão do Bruno (18/12/2026): a prospecção de arquitetos de janeiro/2027
   começa em 07/01/2027 para Aline, Juliana e Grasiele. Este teste extrai as
   funções reais de rotação do crm-piloto.html e prova, por data:
   - o ciclo de jan/2027 vai de 07/01 a 29/01 (17 dias úteis), sem 04–06/01;
   - em 04, 05 e 06/01/2027 o painel mostra o estado honesto e nenhum cartão;
   - em 07/01/2027 a lista do dia aparece, com a carteira de cada consultora
     distribuída a ~3–4 por dia;
   - dezembro/2026 e fevereiro/2027 não mudam; a prévia de fim de semana
     dentro do ciclo continua funcionando. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'..','crm-piloto.html'),'utf8');

function sliceBetween(startMarker,endMarker){
  const start=html.indexOf(startMarker);
  assert.ok(start>=0,'trecho não encontrado: '+startMarker);
  const end=html.indexOf(endMarker,start);
  assert.ok(end>start,'fim do trecho não encontrado: '+endMarker);
  return html.slice(start,end);
}
const calendarLine=html.match(/const architectCalendar=new Intl\.DateTimeFormat\([^;]+;/);
assert.ok(calendarLine,'architectCalendar não encontrado');
const rotation=sliceBetween('const ARCHITECT_HOLIDAYS','async function loadArchitectsToday');
const render=sliceBetween('function renderArchitectsToday','\n/* Faixa');

const prelude=`
const __els={};
function __mkEl(id){return {id,textContent:'',style:{},children:[],className:'',hidden:false,
  parentElement:{attrs:{},setAttribute(k,v){this.attrs[k]=v;}},
  replaceChildren(...kids){this.children=kids;}};}
const el=id=>__els[id]||(__els[id]=__mkEl(id));
function node(tag,text){return {tagName:tag,textContent:text||'',className:'',children:[],style:{}};}
let dayOwnerId='consultora-uuid';
const THIAGO_PROSPECTING_ID='thiago-uuid';
let isSupervision=false;
const REFRESH_MS=15000;
async function loadArchitectsToday(){}
function architectTodayCard(row){return {card:true,name:row.architect_name};}
`;

function makeContext(){
  const ctx={console,assert};
  vm.createContext(ctx);
  vm.runInContext(prelude+calendarLine[0]+'\n'+rotation+'\n'+render,ctx);
  return ctx;
}
function rows(count,{prospects=0}={}){
  return Array.from({length:count},(_,i)=>({
    id:'arq-'+i,
    architect_name:'Arquiteto '+String(i+1).padStart(2,'0'),
    phone:'4499900'+String(1000+i),
    is_prospect:i>=count-prospects,
    last_contact_at:null,
    relationship_stage:null,city:'Umuarama',notes:null,next_action:null,
  }));
}
function renderOn(ctx,fixture,today){
  vm.runInContext(`architectsTodayRows=${JSON.stringify(fixture)};
    architectsTodayLoadedAt=Date.now();architectsTodaySignature='';
    renderArchitectsToday(${JSON.stringify(today)});`,ctx);
  const get=id=>vm.runInContext(`el(${JSON.stringify(id)})`,ctx);
  return {
    status:get('architects-today-status').textContent,
    count:get('architects-today-count').textContent,
    chip:get('architects-today-cycle').textContent,
    footer:get('architects-today-footer').textContent,
    list:get('architects-today-list').children,
  };
}

test('ciclo de janeiro/2027 começa em 07/01 e termina em 29/01, com 17 dias úteis',()=>{
  const ctx=makeContext();
  const cycle=vm.runInContext('architectCycleDays(2027,1)',ctx);
  assert.equal(cycle.length,17);
  assert.equal(cycle[0],'2027-01-07');
  assert.equal(cycle.at(-1),'2027-01-29');
  for(const excluded of ['2027-01-01','2027-01-04','2027-01-05','2027-01-06'])
    assert.ok(!cycle.includes(excluded),excluded+' não pode estar no ciclo');
});

test('ciclos sem decisão de início tardio não mudam (dez/2026 e fev/2027)',()=>{
  const ctx=makeContext();
  const dec=vm.runInContext('architectCycleDays(2026,12)',ctx);
  assert.equal(dec[0],'2026-12-01');
  assert.equal(dec.length,22);
  const feb=vm.runInContext('architectCycleDays(2027,2)',ctx);
  assert.equal(feb[0],'2027-02-01');
  assert.equal(feb.length,20);
});

test('distribuição de janeiro: carteiras de 55 e 57 a 3–4 por dia, sem perda',()=>{
  const ctx=makeContext();
  for(const total of [55,57]){
    const sizes=vm.runInContext(`Array.from({length:17},(_,i)=>architectDayBlock(new Array(${total}),17,i).length)`,ctx);
    assert.equal(sizes.reduce((a,b)=>a+b,0),total);
    assert.ok(sizes.every(size=>size===3||size===4),'blocos de '+total+': '+sizes.join(','));
  }
});

test('04, 05 e 06/01/2027: estado honesto e nenhum arquiteto do dia (55, 57 e carteira mista)',()=>{
  const ctx=makeContext();
  const fixtures=[rows(55),rows(57),rows(55,{prospects:25})];
  for(const fixture of fixtures){
    for(const day of ['2027-01-04','2027-01-05','2027-01-06']){
      const view=renderOn(ctx,fixture,day);
      assert.equal(view.status,'A prospecção de arquitetos começa em 07/01/2027.',day+' status');
      assert.equal(view.count,'0 de 0 · 0%',day+' contador');
      assert.equal(view.list.length,1,day+' lista só com o aviso');
      assert.ok(!view.list[0].card,day+' não pode ter cartão de arquiteto');
      assert.match(view.list[0].textContent,/rotação deste mês começa em 07\/01\/2027/);
      assert.match(view.chip,/Ciclo de 17 dias úteis · 01\/2027/);
    }
  }
});

test('07/01/2027: a lista do dia começa para as três carteiras',()=>{
  const ctx=makeContext();
  for(const [fixture,expected] of [[rows(55),4],[rows(57),4],[rows(55,{prospects:25}),4]]){
    const view=renderOn(ctx,fixture,'2027-01-07');
    assert.equal(view.count,'0 de '+expected+' · 0%');
    assert.equal(view.list.filter(item=>item.card).length,expected);
    assert.match(view.status,/para falar hoje, 07\/01\/2027/);
  }
});

test('prévia de fim de semana dentro do ciclo continua (sábado 09/01 mostra 11/01)',()=>{
  const ctx=makeContext();
  const view=renderOn(ctx,rows(55),'2027-01-09');
  assert.match(view.status,/próximo dia do ciclo, 11\/01\/2027/);
  assert.equal(view.list.filter(item=>item.card).length,4);
});

test('dezembro/2026 segue gerando o dia normalmente (sem estado de início tardio)',()=>{
  const ctx=makeContext();
  const view=renderOn(ctx,rows(55),'2026-12-18');
  assert.ok(!/começa em/.test(view.status));
  assert.ok(view.list.some(item=>item.card));
});
