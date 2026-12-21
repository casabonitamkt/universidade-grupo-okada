'use strict';
/* Testes da mudança de cargo do Thiago (decisão do Bruno, 19/12/2026):
   ele deixa de ser consultor de vendas e vira ARQUITETO ORÇAMENTISTA.
   1) migração: papel novo, policies de clientes exigindo role='consultant'
      e ramo 'arquiteto' da staff_agenda só com tarefas genéricas;
   2) página nova arquiteto-tarefas.html: portão por papel, frentes
      separadas pelo prefixo do título e concluir/reabrir pelas RPCs de
      staff tasks — sem nenhuma leitura de tabela de clientes (a frente
      de construtoras chegou depois, por aprovação de 21/12/2026, e só
      lê leads com is_builder = true — ver crm-thiago-builder-access);
   3) roteamento: index manda o arquiteto para a página de frentes (e
      nunca para o crm-piloto), crm-piloto redireciona o arquiteto e a
      página de acesso aponta a carteira para a página nova;
   4) Master: Agendas da equipe inclui o arquiteto com o rótulo novo. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const migration = read('supabase/migrations/20261219120000_thiago_arquiteto_orcamentista.sql');
const page = read('arquiteto-tarefas.html');
const index = read('index.html');
const piloto = read('crm-piloto.html');
const master = read('crm-master.html');
const access = read('assets/crm-access.js');

test('migração: papel arquiteto, policies por papel e agenda sem cliente', () => {
  for (const marker of [
    "ADD VALUE IF NOT EXISTS 'arquiteto'",
    "SET role = 'arquiteto'",
    "p.role = 'consultant'",
    'crm_pilot_leads_owner_read',
    'crm_pilot_messages_owner_read',
    'crm_return_tasks_read_own',
    "v_role = 'arquiteto'"
  ]) assert.ok(migration.includes(marker), 'falta marcador: ' + marker);
});

test('página do arquiteto: portão por papel e só tarefas genéricas', () => {
  assert.ok(page.includes("profile.role!=='arquiteto'") || page.includes('myProfile.role!==\'arquiteto\''));
  assert.ok(page.includes("from('crm_staff_tasks')"));
  assert.ok(page.includes('crm_complete_staff_task'));
  assert.ok(page.includes('crm_reopen_staff_task'));
  // Mensagens e retornos de cliente seguem proibidos na página dele.
  // crm_pilot_leads só entra pela frente de construtoras (is_builder),
  // liberada pelo Bruno em 21/12/2026 e travada pela RLS.
  for (const forbidden of ['crm_pilot_messages', 'crm_return_tasks'])
    assert.ok(!page.includes(forbidden), 'página do arquiteto não pode tocar em ' + forbidden);
  assert.ok(page.includes("from('crm_pilot_leads')"), 'a frente de construtoras lê os leads de construtora');
  assert.ok(page.includes(".eq('is_builder',true)"), 'a leitura da frente é sempre filtrada por is_builder');
});

test('página do arquiteto: frentes separadas pelo prefixo do título', () => {
  assert.ok(page.includes('construtoras'));
  assert.ok(page.includes('licitacoes'));
  assert.ok(page.includes('Construtoras — prospecção corporativa'));
  assert.ok(page.includes('Licitações — orçamento e precificação'));
});

test('roteamento: arquiteto nunca cai na caixa de clientes', () => {
  assert.ok(index.includes("id==='crmarq'"));
  // Regra atualizada pela decisão do Bruno de 21/12/2026: o arquiteto vai
  // para a página de frentes, EXCETO durante a liberação temporária do
  // teste do Copiloto (profiles.pilot_test_until no futuro) — e mesmo nela
  // a RLS só mostra os leads de teste dele, nunca os de cliente.
  assert.ok(index.includes("profile?.role==='arquiteto'&&!(Date.parse(profile?.pilot_test_until||'')>Date.now())?'/arquiteto-tarefas.html'"));
  assert.ok(piloto.includes("profile?.role==='arquiteto'"));
  assert.ok(piloto.includes("window.location.replace('/arquiteto-tarefas.html')"));
  assert.ok(access.includes("profile.role==='arquiteto'"));
  assert.ok(access.includes("'/arquiteto-tarefas.html'"));
});

test('Master: agendas incluem o arquiteto com o rótulo novo', () => {
  assert.ok(master.includes("'marketing','consultant','arquiteto'"));
  assert.ok(master.includes('Arquiteto orçamentista'));
});
