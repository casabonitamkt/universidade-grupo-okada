'use strict';
/* Acesso do Thiago à própria frente corporativa (aprovação do Bruno,
   21/12/2026): até aqui o papel 'arquiteto' não lia lead nenhum, nem
   os de construtora. A migração nova abre SÓ a frente dele
   (is_builder = true, dono = ele) para leitura/edição, a direção lê
   os leads de construtora para supervisionar, e a página
   arquiteto-tarefas.html ganha a lista editável das empresas.
   Lead de cliente continua inacessível para o Thiago — o corte de
   22/12/2026 segue valendo e é a RLS que trava, não a tela. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const migration=fs.readFileSync(path.join(root,'supabase','migrations','20261221110000_thiago_builder_access.sql'),'utf8');
const page=fs.readFileSync(path.join(root,'arquiteto-tarefas.html'),'utf8');

test('migração abre leitura e edição só da frente do Thiago (arquiteto + is_builder + dono)',()=>{
  assert.match(migration,/CREATE POLICY crm_pilot_leads_builder_read/);
  assert.match(migration,/CREATE POLICY crm_pilot_leads_builder_update/);
  for(const policy of ['crm_pilot_leads_builder_read','crm_pilot_leads_builder_update']){
    const start=migration.indexOf('CREATE POLICY '+policy);
    assert.ok(start>=0,policy+' presente');
  }
  const read=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_leads_builder_read'),
    migration.indexOf('CREATE POLICY crm_pilot_leads_builder_update'));
  assert.match(read,/FOR SELECT TO authenticated/);
  assert.match(read,/owner_consultant_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(read,/AND is_builder/);
  assert.match(read,/p\.role = 'arquiteto'/);
  const update=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_leads_builder_update'),
    migration.indexOf('CREATE POLICY crm_pilot_leads_builder_admin_read'));
  assert.match(update,/FOR UPDATE TO authenticated/);
  assert.match(update,/WITH CHECK \(owner_consultant_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(update,/AND is_builder/);
  assert.match(update,/p\.role = 'arquiteto'/,'o WITH CHECK repete a trava de papel: nada de desmarcar is_builder nem trocar o dono');
});

test('migração dá à direção leitura só de leads de construtora (supervisão)',()=>{
  const admin=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_leads_builder_admin_read'));
  assert.match(admin,/FOR SELECT TO authenticated/);
  assert.match(admin,/is_builder AND public\.crm_is_admin\(\)/);
  assert.ok(!/FOR UPDATE/.test(admin),'a direção não ganha escrita por esta policy');
});

test('página lê a frente filtrando dono e is_builder, com os campos editáveis',()=>{
  assert.match(page,/from\('crm_pilot_leads'\)/);
  assert.match(page,/\.eq\('owner_consultant_id',targetId\)/);
  assert.match(page,/\.eq\('is_builder',true\)/,'sem o filtro is_builder a página enxergaria cliente — proibido');
  const select=page.match(/\.select\('[^']*'\)/g)||[];
  const leadSelect=select.find(s=>s.includes('attack_position'));
  assert.ok(leadSelect,'select da frente não encontrado');
  for(const col of ['display_name','phone','stage','notes','next_contact_on','next_contact_action'])
    assert.ok(leadSelect.includes(col),col+' fora do select da frente');
  assert.ok(!page.includes('crm_pilot_messages'),'mensagens de cliente não entram na página do arquiteto');
});

test('ordenação da frente: numeradas primeiro, sem posição no fim por nome',()=>{
  const src=page.match(/function sortBuilders\(rows\)\{[\s\S]*?\n\}/);
  assert.ok(src,'sortBuilders não encontrada');
  const sort=new Function(src[0]+';return sortBuilders;')();
  const rows=[
    {display_name:'Zeta Urbanismo',attack_position:null},
    {display_name:'LBX Construtora',attack_position:12},
    {display_name:'Paseo by Plaenge',attack_position:1},
    {display_name:'Alfa Incorporadora',attack_position:null},
    {display_name:'OG3 Construtora',attack_position:2},
  ];
  assert.deepEqual(sort(rows).map(r=>r.display_name),[
    'Paseo by Plaenge','OG3 Construtora','LBX Construtora','Alfa Incorporadora','Zeta Urbanismo',
  ]);
});

test('edição salva posição, etapa, próximo contato e notas pelo update da frente',()=>{
  assert.match(page,/from\('crm_pilot_leads'\)\.update\(\{/);
  assert.match(page,/attack_position:position/);
  assert.match(page,/stage:fields\.stage\.value/);
  assert.match(page,/next_contact_on:on/);
  assert.match(page,/next_contact_action:action===''\?null:action/);
  assert.match(page,/notes:fields\.notes\.value/);
  assert.match(page,/\.eq\('id',lead\.id\)/);
});

test('edição valida a posição e o par data+ação do próximo contato',()=>{
  assert.match(page,/const position=raw===''\?null:Number\(raw\)/,'campo vazio tira a posição');
  assert.match(page,/!Number\.isInteger\(position\)\|\|position<1/);
  assert.match(page,/\(on===null\)!==\(action===''\)/,'data e ação do próximo contato andam juntas (trava do banco)');
});

test('supervisão é somente leitura: o formulário some no modo readOnly',()=>{
  const card=page.slice(page.indexOf('function builderCard'),page.indexOf('function renderBuilders'));
  assert.match(card,/if\(!readOnly\)\{[\s\S]*builder-form/,'o formulário de edição só existe fora da supervisão');
  assert.match(page,/await loadBuilders\(\);\n  await loadTasks\(\);/,'a frente carrega junto da página');
});
