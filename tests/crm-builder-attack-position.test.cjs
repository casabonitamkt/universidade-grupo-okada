'use strict';
/* Ranking da frente corporativa do Thiago (pedido do Bruno, 21/12/2026):
   a ordem de ataque vivia só nas notas da operação e a lista "Thiago ·
   Construtoras" do Master (PR #348) saía em ordem alfabética. Agora
   crm_pilot_leads.attack_position guarda a posição: o Master ordena
   por ela (numeradas primeiro; sem posição no fim, em ordem
   alfabética) e mostra o número, e o Thiago ajusta a posição no
   editor do lead no crm-piloto, pelo mesmo mecanismo do is_builder. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const master=fs.readFileSync(path.join(root,'crm-master.html'),'utf8');
const piloto=fs.readFileSync(path.join(root,'crm-piloto.html'),'utf8');
const api=fs.readFileSync(path.join(root,'api','crm-master.js'),'utf8');
const migration=fs.readFileSync(path.join(root,'supabase','migrations','20261221090000_crm_builder_attack_position.sql'),'utf8');

test('migração cria attack_position inteiro, anulável, com trava e grant por coluna',()=>{
  assert.match(migration,/ADD COLUMN attack_position integer/);
  assert.match(migration,/CHECK \(attack_position IS NULL OR attack_position >= 1\)/);
  assert.match(migration,/GRANT UPDATE \(attack_position\) ON public\.crm_pilot_leads TO authenticated/);
});

test('migração semeia só as posições registradas na ordem de ataque das notas',()=>{
  // 1º Paseo by Plaenge e 12º LBX são os extremos registrados no arquivo
  // da operação; cada UPDATE só alcança lead já marcado como construtora
  // e ainda sem posição (nada é criado, nada é chutado).
  assert.match(migration,/SET attack_position = 1[\s\S]*?ILIKE '%paseo by plaenge%'/);
  assert.match(migration,/SET attack_position = 2[\s\S]*?ILIKE '%og3%'/);
  assert.match(migration,/SET attack_position = 12[\s\S]*?ILIKE '%lbx%'/);
  const seeds=migration.match(/UPDATE public\.crm_pilot_leads SET attack_position = \d+/g)||[];
  assert.equal(seeds.length,12,'a ordem registrada tem 12 posições');
  for(const s of seeds)assert.ok(s,'update de semeadura presente');
  assert.equal((migration.match(/WHERE is_builder AND attack_position IS NULL/g)||[]).length,12,
    'toda semeadura exige is_builder e posição ainda vazia');
});

test('API do Master busca attack_position junto dos leads',()=>{
  const select=api.match(/select:'[^']*is_builder[^']*'/);
  assert.ok(select,'select de leads da API não encontrado');
  assert.ok(select[0].includes('attack_position'),'attack_position fora do select da API');
});

test('Master ordena por posição, mostra o número e manda sem posição para o fim',()=>{
  const nodeSrc=master.match(/const node=\(tag,content,cls\)=>\{[^}]*\};/)[0];
  const fnSrc=master.slice(master.indexOf('function renderThiagoBuilderAll'),master.indexOf('async function loadBuilderProspecting'));
  const makeEl=()=>({children:[],textContent:'',className:'',type:'',onclick:null,
    append(...kids){this.children.push(...kids)},
    replaceChildren(...kids){this.children=kids}});
  const elements={'thiago-builder-all':makeEl(),'thiago-builder-all-count':makeEl()};
  const documentStub={createElement:()=>makeEl()};
  const leads=[
    {id:'b12',display_name:'LBX Construtora',is_builder:true,attack_position:12,stage:'novo',next_contact_on:null},
    {id:'b3',display_name:'Zeta Construções',is_builder:true,attack_position:null,stage:'novo',next_contact_on:null},
    {id:'b1',display_name:'Paseo by Plaenge',is_builder:true,attack_position:1,stage:'negociacao',next_contact_on:'2027-01-08'},
    {id:'c1',display_name:'Cliente Comum',is_builder:false,attack_position:1,stage:'novo',next_contact_on:null},
    {id:'b4',display_name:'Alfa Incorporadora',is_builder:true,stage:'novo',next_contact_on:null},
    {id:'b2',display_name:'OG3 Construtora',is_builder:true,attack_position:2,stage:'novo',next_contact_on:null},
  ];
  const labels={novo:'Novo contato',negociacao:'Negociação'};
  let selected=null;
  const render=new Function('document','$','leads','labels','selectLead',
    nodeSrc+';'+fnSrc+';return renderThiagoBuilderAll;')(
    documentStub,id=>elements[id],leads,labels,lead=>{selected=lead});
  render();
  assert.equal(elements['thiago-builder-all-count'].textContent,5,'cliente comum não entra, mesmo com posição');
  const rows=elements['thiago-builder-all'].children;
  assert.deepEqual(rows.map(r=>r.children[0].textContent),[
    '1º · Paseo by Plaenge',
    '2º · OG3 Construtora',
    '12º · LBX Construtora',
    'Alfa Incorporadora',
    'Zeta Construções',
  ],'numeradas primeiro na ordem; sem posição depois, em ordem alfabética, sem prefixo');
  assert.match(rows[0].children[1].textContent,/Negociação · Retorno: 08\/01\/2027/);
  rows[0].onclick();
  assert.equal(selected.id,'b1','o clique continua abrindo o lead');
});

test('piloto carrega e devolve attack_position nas consultas de leads',()=>{
  const selects=piloto.match(/select\('[^']*is_builder[^']*'\)/g)||[];
  assert.equal(selects.length,2,'carga da carteira e retorno do update');
  for(const s of selects)assert.ok(s.includes('attack_position'),'attack_position fora de: '+s.slice(0,60));
});

test('piloto tem o campo de posição no editor, visível só para construtora',()=>{
  for(const id of ['attack-position-field','lead-attack-position','save-attack-position'])
    assert.ok(piloto.includes('id="'+id+'"'),'faltou id="'+id+'" no crm-piloto.html');
  assert.match(piloto,/field\.hidden=!lead\.is_builder/,'o campo só aparece em lead marcado como construtora');
  assert.match(piloto,/el\('lead-attack-position'\)\.value=lead\.attack_position\?\?''/,'o campo abre com a posição atual');
});

test('piloto salva a posição pelo updateLeadFields, com validação e vazio virando null',()=>{
  assert.match(piloto,/el\('save-attack-position'\)\.addEventListener\('click'/);
  assert.match(piloto,/updateLeadFields\(\{attack_position:position\}\)/);
  assert.match(piloto,/const position=raw===''\?null:Number\(raw\)/,'campo vazio tira a posição');
  assert.match(piloto,/!Number\.isInteger\(position\)\|\|position<1/,'posição precisa ser inteiro a partir de 1');
});
