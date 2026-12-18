'use strict';
// Resumo diário das consultoras — escrita da Muse SOMENTE sobre
// public.crm_daily_consultant_summaries (uma linha por dia x consultora),
// a tabela que a aba "Resumo diário consultoras" do Master lê via
// /api/crm-master?view=daily-summaries. A rotina das 08:00 grava o resumo
// do dia anterior com POST /api/muse-daily-summary (upsert idempotente:
// regravar o mesmo dia atualiza a linha, sem duplicar).
// Autenticação e acesso ao banco reutilizam lib/muse-integration.cjs
// (Bearer com hash SHA-256 em MUSE_API_TOKEN_SHA256 + service role).
//
// Definição das métricas (dia em America/Sao_Paulo; a rotina calcula a
// partir das tabelas reais do CRM antes de gravar):
// - returns_planned/returns_done/returns_missed: crm_return_tasks com
//   scheduled_on = dia; feito = completed_at preenchido; não feito =
//   completed_at nulo (returns_missed nomeia cliente e ação de cada um).
// - clients_attended: clientes distintos da consultora (leads com
//   is_test = false) com mensagens registradas em crm_pilot_messages
//   naquele dia (event_at no fuso America/Sao_Paulo).
// - new_leads/new_leads_test/new_leads_detail: crm_pilot_leads criados
//   no dia para a consultora; testes (is_test) contados à parte.
// - next_steps: crm_return_tasks gravados naquele dia (recorded_at),
//   com cliente, ação e a data marcada (scheduled_on).
// - has_activity: true só com movimento de clientes reais (retorno
//   previsto, cliente atendido, lead novo real ou próximo passo). Lead
//   de teste não conta. Dia sem movimento é exibido no Master como
//   "sem movimento registrado", nunca como falha da consultora.
const m=require('./muse-integration.cjs');

const SLUGS=Object.freeze(['aline','juliana','grasiele']);
const SELECT='summary_date,consultant_id,consultant_slug,returns_planned,returns_done,returns_missed,clients_attended,new_leads,new_leads_test,new_leads_detail,next_steps,has_activity,note,metrics,generated_at,updated_at';
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS=200;

function object(value,field){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new m.ApiError(422,'invalid_payload',field);
  return value;
}
function onlyKeys(value,keys,field){
  object(value,field);
  if(Object.keys(value).some(k=>!keys.includes(k)))throw new m.ApiError(422,'unknown_field',field);
}
function text(value,max,field,required=false){
  if(value===null||value===undefined){if(required)throw new m.ApiError(422,'required_field',field);return null;}
  if(typeof value!=='string'||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new m.ApiError(422,'invalid_field',field);
  const normalized=value.normalize('NFC').trim();
  if(normalized.length>max||(!normalized&&required))throw new m.ApiError(422,'invalid_field',field);
  return normalized||null;
}
function dateField(value,field,required=false){
  if(value===null||value===undefined){if(required)throw new m.ApiError(422,'required_field',field);return null;}
  if(typeof value!=='string'||!DATE_RE.test(value))throw new m.ApiError(422,'invalid_field',field);
  const parsed=new Date(value+'T12:00:00Z');
  if(Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)
    throw new m.ApiError(422,'invalid_field',field);
  return value;
}
function count(value,field,required=false){
  if(value===null||value===undefined){if(required)throw new m.ApiError(422,'required_field',field);return 0;}
  if(!Number.isInteger(value)||value<0||value>100000)throw new m.ApiError(422,'invalid_field',field);
  return value;
}
function itemList(value,field,shape){
  if(value===null||value===undefined)return [];
  if(!Array.isArray(value)||value.length>MAX_ITEMS)throw new m.ApiError(422,'invalid_field',field);
  return value.map(item=>shape(object(item,field)));
}
function missedList(value){
  return itemList(value,'returns_missed',item=>{
    onlyKeys(item,['client','action'],'returns_missed');
    return {client:text(item.client,160,'returns_missed.client',true),action:text(item.action,500,'returns_missed.action',true)};
  });
}
function leadDetailList(value){
  return itemList(value,'new_leads_detail',item=>{
    onlyKeys(item,['name','source','is_test'],'new_leads_detail');
    if(item.is_test!==undefined&&typeof item.is_test!=='boolean')throw new m.ApiError(422,'invalid_field','new_leads_detail.is_test');
    return {name:text(item.name,160,'new_leads_detail.name',true),source:text(item.source,40,'new_leads_detail.source'),is_test:item.is_test===true};
  });
}
function nextStepsList(value){
  return itemList(value,'next_steps',item=>{
    onlyKeys(item,['client','action','scheduled_on'],'next_steps');
    return {client:text(item.client,160,'next_steps.client',true),action:text(item.action,500,'next_steps.action',true),scheduled_on:dateField(item.scheduled_on,'next_steps.scheduled_on',true)};
  });
}
function now(){return new Date().toISOString();}

async function upsertSummary(config,input){
  onlyKeys(input,['summary_date','consultant','returns_planned','returns_done','returns_missed','clients_attended','new_leads','new_leads_test','new_leads_detail','next_steps','has_activity','note','metrics'],'body');
  const slug=text(input.consultant,20,'consultant',true);
  if(!SLUGS.includes(slug))throw new m.ApiError(422,'invalid_field','consultant');
  const planned=count(input.returns_planned,'returns_planned');
  const done=count(input.returns_done,'returns_done');
  if(done>planned)throw new m.ApiError(422,'invalid_field','returns_done');
  const missed=missedList(input.returns_missed);
  const detail=leadDetailList(input.new_leads_detail);
  const steps=nextStepsList(input.next_steps);
  let hasActivity;
  if(input.has_activity===undefined){
    hasActivity=planned>0||count(input.clients_attended,'clients_attended')>0||count(input.new_leads,'new_leads')>0||steps.length>0;
  }else{
    if(typeof input.has_activity!=='boolean')throw new m.ApiError(422,'invalid_field','has_activity');
    hasActivity=input.has_activity;
  }
  let metrics={};
  if(input.metrics!==undefined){
    metrics=object(input.metrics,'metrics');
    if(JSON.stringify(metrics).length>20000)throw new m.ApiError(422,'invalid_field','metrics');
  }
  const stamp=now();
  const row={
    summary_date:dateField(input.summary_date,'summary_date',true),
    consultant_id:m.CONSULTANTS[slug],
    consultant_slug:slug,
    store_id:'casa_bonita',
    returns_planned:planned,
    returns_done:done,
    returns_missed:missed,
    clients_attended:count(input.clients_attended,'clients_attended'),
    new_leads:count(input.new_leads,'new_leads'),
    new_leads_test:count(input.new_leads_test,'new_leads_test'),
    new_leads_detail:detail,
    next_steps:steps,
    has_activity:hasActivity,
    note:text(input.note,2000,'note'),
    metrics,
    generated_at:stamp,
    updated_at:stamp
  };
  const saved=await m.rest(config,'crm_daily_consultant_summaries?on_conflict=summary_date,consultant_id',{
    method:'POST',
    headers:{Prefer:'resolution=merge-duplicates,return=representation'},
    body:JSON.stringify(row)
  });
  const summary=Array.isArray(saved)?saved[0]:saved;
  if(!summary||summary.consultant_id!==row.consultant_id||summary.summary_date!==row.summary_date)
    throw new Error('invalid_upsert_response');
  return summary;
}

async function listSummaries(config,filters={}){
  const params={select:SELECT,order:'summary_date.desc,consultant_slug.asc',limit:'93'};
  if(filters.date)params.summary_date='eq.'+dateField(filters.date,'date',true);
  if(filters.consultant){
    const slug=text(filters.consultant,20,'consultant',true);
    if(!SLUGS.includes(slug))throw new m.ApiError(422,'invalid_field','consultant');
    params.consultant_slug='eq.'+slug;
  }
  if(filters.limit!==undefined){
    if(!Number.isInteger(filters.limit)||filters.limit<1||filters.limit>93)throw new m.ApiError(422,'invalid_field','limit');
    params.limit=String(filters.limit);
  }
  const rows=await m.rest(config,m.query('crm_daily_consultant_summaries',params));
  return {summaries:rows||[]};
}

module.exports={SLUGS,SELECT,upsertSummary,listSummaries};
