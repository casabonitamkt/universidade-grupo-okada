'use strict';
/* Aba "Visitas a arquitetos" (pedido do Bruno, 20/12/2026 + adendo das
   21:07): visita presencial mensal de cada consultora a arquitetos,
   planejada até o dia 05 (cidade + arquitetos da própria carteira) e
   SEMPRE com arquiteto novo (prospecção) — plano só com relacionamento
   é incompleto. A camada de dados (crm_architect_visit_plans +
   crm_architect_visit_plan_items) foi criada pela migração
   20261220210000; este teste garante a presença das peças de tela/API:
   seção da consultora no crm-piloto.html, view architect-visits na API
   do Master e aba no crm-master.html. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const piloto=fs.readFileSync(path.join(__dirname,'..','crm-piloto.html'),'utf8');
const master=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
const api=fs.readFileSync(path.join(__dirname,'..','api','crm-master.js'),'utf8');
const migrationPath=path.join(__dirname,'..','supabase','migrations','20261220210000_crm_architect_visit_plans.sql');

test('migração das tabelas de visitas está no repositório',()=>{
  assert.ok(fs.existsSync(migrationPath),'migração 20261220210000 não encontrada');
  const sql=fs.readFileSync(migrationPath,'utf8');
  assert.match(sql,/CREATE TABLE public\.crm_architect_visit_plans/);
  assert.match(sql,/CREATE TABLE public\.crm_architect_visit_plan_items/);
});

test('crm-piloto.html tem a seção de visitas com todos os campos',()=>{
  for(const id of ['architect-visits','architect-visits-status','architect-visits-month',
    'architect-visits-city','architect-visits-date','architect-visits-counts',
    'architect-visits-warning','architect-visits-groups','architect-visits-visit-status',
    'architect-visits-result','architect-visits-save','architect-visits-feedback',
    'architect-visits-history'])
    assert.ok(piloto.includes('id="'+id+'"'),'faltou id="'+id+'" no crm-piloto.html');
  assert.ok(piloto.includes('Visitas a arquitetos do mês'));
  assert.ok(piloto.includes('até o dia 05'));
});

test('aviso de arquiteto novo existe e não trava o salvamento',()=>{
  assert.ok(piloto.includes('Falta arquiteto novo'));
  assert.ok(piloto.includes('incompleto'));
  assert.match(piloto,/architect-visits-warning'\)\.hidden=!\((\w+)>0&&\1===0\)|architect-visits-warning'\)\.hidden=!\(total>0&&prospects===0\)/);
});

test('crm-piloto.html lê e grava nas tabelas de visitas',()=>{
  assert.match(piloto,/async function loadArchitectVisits\(owner\)/);
  assert.match(piloto,/async function saveArchitectVisits\(\)/);
  assert.ok(piloto.includes("from('crm_architect_visit_plans')"));
  assert.ok(piloto.includes("from('crm_architect_visit_plan_items')"));
  assert.ok(piloto.includes("onConflict:'month_start,consultant_id'"));
  assert.ok(piloto.includes('Prospecção (novos)'));
  assert.ok(piloto.includes('Relacionamento'));
});

test('API do Master expõe a view architect-visits',()=>{
  assert.ok(api.includes("'architect-visits'"),'view fora do allowlist');
  assert.ok(api.includes("view==='architect-visits'"),'handler da view não encontrado');
  assert.ok(api.includes('crm_architect_visit_plans'));
  assert.ok(api.includes('crm_architect_visit_plan_items'));
  assert.ok(api.includes('incomplete_no_prospect'));
});

test('crm-master.html tem a aba com os selos do planejamento',()=>{
  assert.ok(master.includes('data-view="architect-visits"'));
  assert.ok(master.includes('id="architect-visits"'));
  assert.ok(master.includes('id="avt-month"'));
  assert.ok(master.includes('id="avt-grid"'));
  assert.ok(master.includes("'architect-visits':'Visitas mensais a arquitetos'"));
  assert.match(master,/async function loadArchitectVisitsMaster\(\)/);
  assert.ok(master.includes('view=architect-visits'));
  assert.ok(master.includes('Incompleto — sem arquiteto novo'));
  assert.ok(master.includes('Preencheu'));
  assert.ok(master.includes('Não preencheu'));
});
