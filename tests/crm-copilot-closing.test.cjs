'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../supabase/functions/crm-copiloto/index.ts'), 'utf8');
const owner = '11111111-1111-4111-8111-111111111111';
const leadId = '22222222-2222-4222-8222-222222222222';
const fixtureHost = 'supabase-fixture.invalid';

class FixtureDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : ['2026-12-20T15:00:00Z']));
  }
}

async function closeAppointment(editDuringAnalysis) {
  const row = {id:leadId, owner_consultant_id:owner, stage:'levantamento', next_contact_on:null, next_contact_action:null};
  const actions = [];
  const analyses = [];
  let handler;
  const Deno = {
    serve(fn) { handler = fn; },
    env:{get(name) {
      return {OPENAI_API_KEY:'fixture', SUPABASE_URL:`https://${fixtureHost}`, SUPABASE_ANON_KEY:'fixture-anon'}[name];
    }},
  };
  async function fetch(input, options) {
    const url = new URL(input);
    if (url.hostname === 'api.openai.com') {
      assert.equal(url.pathname, '/v1/responses');
      editDuringAnalysis?.(row);
      return Response.json({output_text:JSON.stringify({
        criteria:[{key:'apresentacao', applicable:true, obtained:10, evidence:'Apresentação fictícia.'}],
        stage_change:{to_stage:'proposta', reason:'Proposta fictícia preparada.'},
        return_created:{next_contact_on:'2026-12-23', next_contact_action:'Revisar proposta', reason:'Data fictícia combinada.'},
        summary:'Fechamento fictício.',
      })});
    }
    assert.equal(url.hostname, fixtureHost);
    assert.equal(options.headers.Authorization, 'Bearer sessao-ficticia');
    switch (url.pathname) {
      case '/auth/v1/user':
        return Response.json({id:owner});
      case '/rest/v1/crm_pilot_leads': {
        const matches = [...url.searchParams].every(([field, filter]) => field === 'select' || (
          filter === 'is.null' ? row[field] === null : filter === `eq.${row[field]}`
        ));
        if (!matches) return Response.json([]);
        if (options.method === 'PATCH') Object.assign(row, JSON.parse(options.body));
        return Response.json([row]);
      }
      case '/rest/v1/crm_copilot_generations':
        actions.push(JSON.parse(options.body));
        return Response.json([{}], {status:201});
      case '/rest/v1/crm_copilot_analyses':
        analyses.push(JSON.parse(options.body));
        return new Response(null, {status:201});
      default:
        assert.fail(`Requisição inesperada: ${url.pathname}`);
    }
  }
  vm.runInNewContext(source, {Deno, fetch, Date:FixtureDate, Intl, AbortSignal, Response, URLSearchParams});
  const response = await handler(new Request('https://copiloto-fixture.invalid', {
    method:'POST',
    headers:{Authorization:'Bearer sessao-ficticia', 'Content-Type':'application/json'},
    body:JSON.stringify({action:'fechamento', lead_id:leadId, briefing:'Atendimento fictício.'}),
  }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.saved, true);
  assert.equal(result.sent, false);
  assert.equal(analyses.length, 1);
  assert.equal(analyses[0].lead_id, leadId);
  return {row, actions, result};
}

test('preserva a etapa encerrada manualmente enquanto a análise estava em andamento', async () => {
  const {row, actions, result} = await closeAppointment((lead) => { lead.stage = 'ganho'; });
  assert.equal(row.stage, 'ganho');
  assert.equal(row.next_contact_on, null);
  assert.deepEqual(actions, []);
  assert.deepEqual(result.actions_applied, []);
  assert.equal(result.preserved_changes, true);
});

test('preserva o retorno agendado durante a análise e registra apenas a mudança de etapa', async () => {
  const {row, actions, result} = await closeAppointment((lead) => {
    lead.next_contact_on = '2026-12-22';
    lead.next_contact_action = 'Ligar conforme combinado';
  });
  assert.equal(row.stage, 'proposta');
  assert.equal(row.next_contact_on, '2026-12-22');
  assert.equal(row.next_contact_action, 'Ligar conforme combinado');
  assert.deepEqual(actions.map((action) => action.action_type), ['stage_change']);
  assert.equal(result.preserved_changes, true);
});

test('aplica e registra etapa e retorno quando o atendimento permaneceu estável', async () => {
  const {row, actions, result} = await closeAppointment();
  assert.equal(row.stage, 'proposta');
  assert.equal(row.next_contact_on, '2026-12-23');
  assert.deepEqual(actions.map((action) => action.action_type), ['stage_change', 'return_created']);
  assert.deepEqual(result.actions_applied.map((action) => action.action_type), ['stage_change', 'return_created']);
});
