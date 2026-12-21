'use strict';
/* Liberação temporária do crm-piloto para o Thiago concluir a homologação
   do Copiloto (decisão do Bruno, 21/12/2026: só para a sessão do teste,
   com reversão no fim do dia). A migração cria profiles.pilot_test_until
   e a função crm_pilot_test_access(); as policies novas só enxergam lead
   de TESTE dele (is_test = true) enquanto a expiração estiver no futuro.
   Lead de cliente continua invisível, o papel não muda e ele não volta
   ao rodízio da ponte. As telas (crm-piloto e index) honram a mesma
   expiração no redirecionamento do papel 'arquiteto'. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const migration=fs.readFileSync(path.join(root,'supabase','migrations','20261221120000_thiago_pilot_test_access.sql'),'utf8');
const piloto=fs.readFileSync(path.join(root,'crm-piloto.html'),'utf8');
const index=fs.readFileSync(path.join(root,'index.html'),'utf8');

test('migração cria a coluna de expiração e a função da exceção',()=>{
  assert.match(migration,/ALTER TABLE public\.profiles\s+ADD COLUMN IF NOT EXISTS pilot_test_until timestamptz/);
  const fn=migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.crm_pilot_test_access'));
  assert.match(fn,/role = 'arquiteto'/,'a exceção é só do papel arquiteto');
  assert.match(fn,/pilot_test_until IS NOT NULL/);
  assert.match(fn,/pilot_test_until > now\(\)/,'expiração por timestamp: vencido o prazo, a função volta a false sozinha');
  assert.match(fn,/SECURITY DEFINER/);
});

test('card da homologação é classificado como teste, sem policy especial por id',()=>{
  assert.match(migration,/UPDATE public\.crm_pilot_leads\s+SET is_test = true\s+WHERE id = '2766ffe1-b5a1-4127-a282-292541620d30'\s+AND source = 'muse'\s+AND is_test = false/);
  const policies=migration.slice(migration.indexOf('DROP POLICY IF EXISTS crm_pilot_leads_test_read'));
  assert.ok(!policies.includes('2766ffe1'),'nenhuma policy pode citar o id do card: a condição é is_test, uniforme');
});

test('policies novas: só lead de teste do próprio Thiago, sempre com a função da exceção',()=>{
  for(const policy of ['crm_pilot_leads_test_read','crm_pilot_leads_test_update','crm_pilot_messages_test_read','crm_return_tasks_test_read']){
    assert.match(migration,new RegExp('CREATE POLICY '+policy),'policy '+policy+' presente');
  }
  const read=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_leads_test_read'),
    migration.indexOf('DROP POLICY IF EXISTS crm_pilot_leads_test_update'));
  assert.match(read,/FOR SELECT TO authenticated/);
  assert.match(read,/owner_consultant_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(read,/AND is_test/);
  assert.match(read,/public\.crm_pilot_test_access\(\)/);
  const update=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_leads_test_update'),
    migration.indexOf('DROP POLICY IF EXISTS crm_pilot_messages_test_read'));
  assert.match(update,/FOR UPDATE TO authenticated/);
  assert.match(update,/WITH CHECK \(owner_consultant_id = \(SELECT auth\.uid\(\)\)/);
  assert.match(update,/AND is_test/);
  assert.match(update,/public\.crm_pilot_test_access\(\)/,'o WITH CHECK repete a função: vencido o prazo, nem a escrita passa');
  const messages=migration.slice(migration.indexOf('CREATE POLICY crm_pilot_messages_test_read'),
    migration.indexOf('DROP POLICY IF EXISTS crm_return_tasks_test_read'));
  assert.match(messages,/l\.is_test/);
  assert.match(messages,/public\.crm_pilot_test_access\(\)/);
  const returns=migration.slice(migration.indexOf('CREATE POLICY crm_return_tasks_test_read'),
    migration.indexOf('-- 5. A liberação de hoje'));
  assert.match(returns,/l\.is_test/);
  assert.match(returns,/public\.crm_pilot_test_access\(\)/);
});

test('a liberação é só do Thiago e só até as 19:00 de 21/12/2026',()=>{
  assert.match(migration,/SET pilot_test_until = '2026-12-21 19:00:00-03:00'::timestamptz\s+WHERE id = 'c6e732c0-30d8-4d70-85b1-573a853f71e8'\s+AND role = 'arquiteto'/);
  assert.ok(!/SET role\s*=/.test(migration),'a migração não muda o papel de ninguém de forma permanente');
  assert.ok(!/(UPDATE|INSERT INTO|DELETE FROM)\s+public\.crm_muse_consultants/.test(migration),'a migração não escreve no rodízio da ponte: o active dele segue false');
});

test('crm-piloto: o redirecionamento do arquiteto honra a expiração',()=>{
  const boot=piloto.slice(piloto.indexOf("select('role,pilot_test_until')")-200,
    piloto.indexOf("select('role,pilot_test_until')")+600);
  assert.match(piloto,/select\('role,pilot_test_until'\)/);
  assert.match(boot,/if\(profile\?\.role==='arquiteto'\)\{/);
  assert.match(boot,/testUntil>Date\.now\(\)/,'só redireciona quando a liberação não existe ou já venceu');
  assert.match(boot,/window\.location\.replace\('\/arquiteto-tarefas\.html'\);return;/);
});

test('index: o botão CRM do arquiteto honra a mesma expiração',()=>{
  assert.match(index,/role==='arquiteto'&&!\(Date\.parse\(profile\?\.pilot_test_until\|\|''\)>Date\.now\(\)\)\?'\/arquiteto-tarefas\.html'/);
});

test('index: o MENU do arquiteto ganha o item CRM · Atendimentos durante a liberação',()=>{
  // Regressão do vídeo de 21/12/2026: o menu do arquiteto só tinha o item
  // 'crmarq' (Minhas frentes → arquiteto-tarefas), que ignora a expiração;
  // o ramo 'crm' corrigido era inalcançável pelo menu e ele nunca chegava
  // ao piloto. Durante a liberação, o item 'crm' entra no menu dele.
  const nav=index.slice(index.indexOf("if(profile.role==='arquiteto'){items.splice"),
    index.indexOf("if(profile.role==='marketing')"));
  assert.match(nav,/id:'crmarq',icon:'▦',label:'CRM · Minhas frentes'/,'o item das frentes continua no menu');
  assert.match(nav,/if\(Date\.parse\(profile\.pilot_test_until\|\|''\)>Date\.now\(\)\)items\.splice\(1,0,\{id:'crm',icon:'▣',label:'CRM · Atendimentos'\}\)/,
    'com a liberação válida, o item do piloto entra no menu do arquiteto');
  assert.match(index,/if\(id==='crmarq'\)\{window\.location\.assign\('\/arquiteto-tarefas\.html'\);return\}/,
    'o item das frentes segue indo para a página de frentes');
});
