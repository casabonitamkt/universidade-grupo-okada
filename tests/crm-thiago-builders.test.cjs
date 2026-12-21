'use strict';
/* Item próprio "Thiago · Construtoras" no menu do Master (pedido do
   Bruno, 21/12/2026): a frente corporativa do Thiago só aparecia como
   painel dentro do Follow-up e o Bruno não achava. Agora tem item de
   menu e view própria, alimentados pela MESMA fonte do resumo do
   Follow-up (API view=builders → rpc crm_thiago_builder_prospecting),
   sem consulta duplicada nem número divergente. No Follow-up fica só
   o resumo em uma linha + o atalho para a view nova. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const master=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
const api=fs.readFileSync(path.join(__dirname,'..','api','crm-master.js'),'utf8');

test('menu do Master tem o item próprio do Thiago',()=>{
  assert.match(master,/data-view="thiago-builders"[^>]*>.*Thiago · Construtoras/s);
});

test('view thiago-builders existe com progresso, semana e lista completa',()=>{
  assert.ok(master.includes('<section id="thiago-builders" class="section" hidden>'));
  for(const id of ['thiago-builder-progress','thiago-builder-list','thiago-builder-all','thiago-builder-all-count'])
    assert.ok(master.includes('id="'+id+'"'),'faltou id="'+id+'" no crm-master.html');
  assert.ok(master.includes('Thiago · Construtoras'));
  assert.ok(master.includes('Prospecção da semana'));
  assert.ok(master.includes('Todas as construtoras da frente'));
});

test('setView reconhece a view nova e carrega a prospecção',()=>{
  assert.ok(master.includes("'thiago-builders':'Thiago · Construtoras'"),'título da view não registrado');
  assert.match(master,/if\(next==='thiago-builders'\)void loadBuilderProspecting\(\);/);
});

test('a fonte é a mesma do Follow-up: uma única consulta view=builders',()=>{
  const consultas=master.split("api('/api/crm-master?view=builders')").length-1;
  assert.equal(consultas,1,'a prospecção deve ser consultada uma única vez e reaproveitada');
  assert.ok(api.includes("view==='builders'"),'handler builders fora da API');
  assert.ok(api.includes('crm_thiago_builder_prospecting'),'RPC da prospecção fora da API');
  // O mesmo texto de progresso alimenta o resumo do Follow-up e a view nova.
  assert.match(master,/const progress=contacts\.length\+' de 5 construtoras distintas/);
  assert.match(master,/status\.textContent=progress;\s*if\(viewStatus\)viewStatus\.textContent=progress;/);
});

test('Follow-up perdeu o painel antigo e ganhou o atalho para a view nova',()=>{
  assert.ok(!master.includes('id="master-builder-list"'),'a lista completa não pode continuar no Follow-up');
  assert.ok(master.includes('id="master-builder-progress"'),'o resumo em uma linha continua no Follow-up');
  assert.ok(master.includes('id="master-builder-open"'),'faltou o botão de atalho no Follow-up');
  assert.ok(master.includes('Abrir Thiago · Construtoras'));
  assert.match(master,/\$\('master-builder-open'\)\?\.addEventListener\('click',\(\)=>setView\('thiago-builders'\)\)/);
});

test('lista completa sai dos leads já carregados, só construtoras, em ordem alfabética',()=>{
  const nodeSrc=master.match(/const node=\(tag,content,cls\)=>\{[^}]*\};/)[0];
  const fnSrc=master.slice(master.indexOf('function renderThiagoBuilderAll'),master.indexOf('async function loadBuilderProspecting'));
  const makeEl=()=>({children:[],textContent:'',className:'',type:'',onclick:null,
    append(...kids){this.children.push(...kids)},
    replaceChildren(...kids){this.children=kids}});
  const elements={'thiago-builder-all':makeEl(),'thiago-builder-all-count':makeEl()};
  const documentStub={createElement:()=>makeEl()};
  const leads=[
    {id:'b2',display_name:'Zeta Construções',is_builder:true,stage:'novo',next_contact_on:null},
    {id:'c1',display_name:'Cliente Comum',is_builder:false,stage:'novo',next_contact_on:null},
    {id:'b1',display_name:'Paseo Incorporadora',is_builder:true,stage:'negociacao',next_contact_on:'2027-01-08'},
  ];
  const labels={novo:'Novo contato',negociacao:'Negociação'};
  let selected=null;
  const render=new Function('document','$','leads','labels','selectLead',
    nodeSrc+';'+fnSrc+';return renderThiagoBuilderAll;')(
    documentStub,id=>elements[id],leads,labels,lead=>{selected=lead});
  render();
  assert.equal(elements['thiago-builder-all-count'].textContent,2);
  const rows=elements['thiago-builder-all'].children;
  assert.equal(rows.length,2,'só entram leads marcados como construtora');
  assert.equal(rows[0].children[0].textContent,'Paseo Incorporadora');
  assert.equal(rows[1].children[0].textContent,'Zeta Construções');
  assert.match(rows[0].children[1].textContent,/Negociação · Retorno: 08\/01\/2027/);
  rows[0].onclick();
  assert.equal(selected.id,'b1','o clique abre o lead da construtora');
});
