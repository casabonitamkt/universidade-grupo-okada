'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const handler=require('../api/crm-master.js');
const html=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
const BRUNO='4215da90-7c48-4c6b-bd96-af504c9557b5',FERNANDA='2846416e-03af-432d-b2d2-26431d5d069f';
const THIAGO='c6e732c0-30d8-4d70-85b1-573a853f71e8',MARKETING='b9354276-76f9-43f2-ae67-2af2a35e9a80';
const LEAD='11111111-1111-4111-8111-111111111111';
test('carteira Global usa a tabela própria e uma página estável por contato',async()=>{
  const rows=Array.from({length:26},(_,i)=>({id:99-i,contact_id:LEAD,contact_label:'Contato de teste'}));
  const h=harness(BRUNO,'global',undefined,rows);
  try{
    h.request.query.contact=LEAD;h.request.query.before='100';
    const res=mockRes();await handler(h.request,res);
    assert.equal(res.statusCode,200);assert.equal(res.data.activity.length,25);assert.equal(res.data.next,'75');
    const url=new URL(h.calls.at(-1).url);
    assert.equal(url.pathname,'/rest/v1/gdv_contact_activity');assert.equal(url.searchParams.get('contact_id'),'eq.'+LEAD);
    assert.equal(url.searchParams.get('id'),'lt.100');assert.equal(url.searchParams.get('order'),'id.desc');
    assert.ok(h.calls.every(call=>!call.url.includes('crm_pilot_')));
  }finally{h.restore()}
});
test('Global limita o histórico ao diretor autorizado, inclusive quando outra diretora tem acesso Master',async()=>{
  for(const user of [THIAGO,FERNANDA,MARKETING]){
    const h=harness(user,'global');
    try{const res=mockRes();await handler(h.request,res);assert.equal(res.statusCode,403);assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')))}
    finally{h.restore()}
  }
});
test('Resumo Master anuncia a aba Global apenas ao diretor autorizado',async()=>{
  for(const [userId,expected] of [[BRUNO,true],[FERNANDA,false]]){
    const h=harness(userId),res=mockRes();
    try{
      await handler(h.request,res);
      assert.equal(res.statusCode,200);
      assert.equal(res.data.canViewGlobal,expected);
      assert.ok(h.calls.every(call=>!call.url.includes('gdv_contact_activity')));
    }finally{h.restore()}
  }
});
test('carteira Global vazia não gera exemplos e rejeita filtros inválidos',async()=>{
  for(const [args,status] of [[{},200],[{before:'abc'},400],[{contact:'invalido'},400]]){
    const h=harness(BRUNO,'global');
    try{Object.assign(h.request.query,args);const res=mockRes();await handler(h.request,res);assert.equal(res.statusCode,status);
      if(status===200)assert.deepEqual(res.data,{activity:[],next:null});
      else assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')));
    }finally{h.restore()}
  }
});
function mockRes(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(data){this.data=data;return this}}}
test('os filtros da Global percorrem toda a base antes de paginar',async()=>{
  for(const [group,expected] of [
    ['prospeccao',{direction:'eq.enviado',stage:'eq.contato'}],
    ['atendimentos',{or:'(direction.in.(recebido,reuniao),stage.in.(entrevista,amostra,interesse))'}],
    ['vendas',{stage:'eq.compra'}]
  ]){
    const h=harness(BRUNO,'global'),res=mockRes();
    try{
      Object.assign(h.request.query,{group,before:'38',contact:LEAD});
      await handler(h.request,res);
      assert.equal(res.statusCode,200);
      const filters=new URL(h.calls.at(-1).url).searchParams;
      for(const [name,value] of Object.entries(expected))assert.equal(filters.get(name),value);
      assert.equal(filters.get('id'),'lt.38');
      assert.equal(filters.get('contact_id'),'eq.'+LEAD);
    }finally{h.restore()}
  }
  const h=harness(BRUNO,'global'),res=mockRes();
  try{
    h.request.query.group='constructor';
    await handler(h.request,res);
    assert.equal(res.statusCode,400);
    assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')));
  }finally{h.restore()}
});
function harness(userId,view='summary',leadId,globalRows=[],portfolioRows){
  const oldEnv={SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:process.env.SUPABASE_SERVICE_ROLE_KEY};
  process.env.SUPABASE_URL='https://test.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='service-test';
  const oldFetch=global.fetch;const calls=[];
  global.fetch=async(url,opts)=>{
    calls.push({url:String(url),method:opts?.method||'GET'});
    const u=new URL(url);
    let data=[];
    if(u.pathname==='/auth/v1/user')data={id:userId};
    else if(u.pathname==='/rest/v1/profiles'&&u.searchParams.get('id')?.startsWith('eq.'))data=[{id:userId,role:userId===BRUNO||userId===FERNANDA?'admin':'consultant'}];
    else if(u.pathname==='/rest/v1/profiles'){
      assert.equal(u.searchParams.get('id'),'neq.e83b95a9-49be-4577-b56e-1a57232df7ec');
      assert.equal(u.searchParams.get('limit'),'4');
      data=[{id:THIAGO,full_name:'Thiago Gomes',store:'Sierra',role:'consultant'}];
    }
    else if(['/rest/v1/gdv_contact_activity','/rest/v1/gdv_listings'].includes(u.pathname))data=globalRows;
    else if(u.pathname==='/rest/v1/crm_pilot_leads'&&u.searchParams.get('id'))data=leadId===LEAD?[{id:LEAD,owner_consultant_id:THIAGO}]:[];
    else if(u.pathname==='/rest/v1/crm_pilot_leads'){
      const fields=new Set(u.searchParams.get('select').split(','));
      const rows=portfolioRows??[{id:LEAD,owner_consultant_id:THIAGO,display_name:'Cliente real',stage:'novo'}];
      data=rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>fields.has(key))));
    }
    else if(u.pathname==='/rest/v1/rpc/crm_thiago_builder_prospecting')data=[{lead_id:LEAD,display_name:'Construtora exemplo'}];
    else if(u.pathname==='/rest/v1/crm_pilot_messages')data=[{id:'m1',lead_id:LEAD,kind:'text',body:'Teste'}];
    return {ok:true,json:async()=>data};
  };
  return {calls,restore(){global.fetch=oldFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}},
    request:{method:'GET',headers:{authorization:'Bearer token-valid-12345'},query:{view,...(leadId?{lead_id:leadId}:{})}}};
}
test('o indicador comercial do Master exclui os testes da carteira devolvida pela API',async()=>{
  const contacts=[
    {id:'real',display_name:'Cliente comercial',source:'zapi',is_test:false},
    {id:'muse-flag',display_name:'Contato fictício',source:'muse',is_test:true},
    {id:'zappy-flag',display_name:'Teste de WhatsApp',source:'zapi',is_test:true},
    {id:'muse-legado',display_name:'[TESTE MUSE] Contato fictício',source:'muse'},
    {id:'zappy-legado',display_name:'[TESTE MUSE] Nome exibido',source:'zapi'}
  ];
  const h=harness(BRUNO,'summary',undefined,[],contacts),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.leads.length,contacts.length);
    const helpers=html.slice(html.indexOf('const isTestLead='),html.indexOf('const leadActivity='));
    const commercial=new Function('leads',helpers+';return businessLeads();')(res.data.leads);
    assert.deepEqual(commercial.map(lead=>lead.id),['real','zappy-legado']);
  }finally{h.restore()}
});
test('CRM Master mantém interface de quatro consultores e acesso separado',()=>{
  assert.match(html,/CRM MASTER · DIRETORIA/);
  for(const view of ['overview','consultants','conversations','followup','results'])assert.match(html,new RegExp('data-view="'+view+'"'));
  assert.match(html,/id="kpi-consultants"/);
  assert.match(html,/id="overview-consultants"/);
  assert.match(html,/id="conversation-list"/);
  assert.match(html,/id="followup"/);
  assert.match(html,/id="result-conversion"/);
  assert.match(html,/id="result-proposals-value-note">Sem valores registrados ainda/);
  assert.doesNotMatch(html,/SUPABASE_SERVICE_ROLE_KEY/);
});
test('Master exige sessão e não aceita POST',async()=>{
  const res=mockRes();
  await handler({method:'POST',headers:{},query:{}},res);
  assert.equal(res.statusCode,405);
});
test('Master rejeita usuários que não são Bruno ou Fernanda, inclusive administrador do marketing',async()=>{
  for(const id of [THIAGO,MARKETING]){
    const h=harness(id),res=mockRes();
    try{await handler(h.request,res);assert.equal(res.statusCode,403);assert.equal(h.calls.filter(x=>x.url.includes('crm_pilot_leads')).length,0)}
    finally{h.restore()}
  }
});
test('Master autoriza Bruno e Fernanda, limita a 4 consultores e nunca modifica dados',async()=>{
  for(const id of [BRUNO,FERNANDA]){
    const h=harness(id),res=mockRes();
    try{await handler(h.request,res);assert.equal(res.statusCode,200);assert.equal(res.data.consultants.length,1);assert.equal(res.data.slots,4);assert.equal(res.data.leads.length,1);assert.ok(h.calls.every(c=>c.method==='GET'));assert.equal(res.headers['Cache-Control'],'private, no-store, max-age=0')}
    finally{h.restore()}
  }
});
test('Mensagens gerenciais exigem lead pertencente a consultor autorizado',async()=>{
  const h=harness(BRUNO,'messages',LEAD),res=mockRes();
  try{await handler(h.request,res);assert.equal(res.statusCode,200);assert.equal(res.data.messages.length,1);assert.ok(h.calls.every(c=>c.method==='GET'))}
  finally{h.restore()}
  const x=harness(FERNANDA,'messages','22222222-2222-4222-8222-222222222222'),notFound=mockRes();
  try{await handler(x.request,notFound);assert.equal(notFound.statusCode,404);assert.equal(x.calls.filter(c=>c.url.includes('crm_pilot_messages')).length,0)}
  finally{x.restore()}
});

test('visão Master combina etapa do funil, consultor e busca normalizada',()=>{
  const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const filters=script.slice(script.indexOf('function normalizeContactSearch'),script.indexOf('async function sessionToken'));
  const leads=[
    {id:'1',display_name:'João',owner_consultant_id:'thiago',stage:'proposta'},
    {id:'2',display_name:'João',owner_consultant_id:'thiago',stage:'novo'},
    {id:'3',display_name:'João',owner_consultant_id:'outro',stage:'proposta'},
  ];
  const controls={'conversation-filter':'thiago','conversation-stage':'proposta',search:'joao'};
  const filtered=new Function('$','leads',filters+';return filtered;')(id=>({value:controls[id]}),leads);
  assert.deepEqual(filtered().map(lead=>lead.id),['1']);
  controls['conversation-stage']='';
  assert.deepEqual(filtered().map(lead=>lead.id),['1','2']);
});

test('agenda Master agrupa retornos e permite filtrar pela carteira',()=>{
  const source=html.slice(html.indexOf('function groupTeamReturns'),html.indexOf('function renderTeamReturns'));
  const group=new Function(source+';return groupTeamReturns;')();
  const contacts=[
    {id:'late',owner_consultant_id:'thiago',stage:'proposta',next_contact_on:'2026-11-24'},
    {id:'today',stage:'negociacao',next_contact_on:'2026-11-25'},
    {id:'undated',stage:'em_atendimento'},
    {id:'won',stage:'ganho',next_contact_on:'2026-11-24'},
    {id:'new',stage:'novo'},
    {id:'future',owner_consultant_id:'thiago',stage:'proposta',next_contact_on:'2026-11-26'},
  ];
  const ids=result=>Object.values(result).map(items=>items.map(lead=>lead.id));
  assert.deepEqual(ids(group(contacts,'2026-11-25')),[['late'],['today'],['future'],['undated']]);
  assert.deepEqual(ids(group(contacts,'2026-11-25','thiago')),[['late'],[],['future'],[]]);
});

test('somente o Master consulta a prospecção semanal pela API gerencial',async()=>{
  for(const [user,status] of [[BRUNO,200],[THIAGO,403]]){
    const h=harness(user,'builders');
    try{
      const res=mockRes();
      await handler(h.request,res);
      assert.equal(res.statusCode,status);
      if(status===200)assert.equal(res.data.contacts[0].lead_id,LEAD);
      else assert.ok(h.calls.every(call=>!call.url.includes('/rpc/')));
    }finally{h.restore()}
  }
});

test('Master conta contatos com pendência uma vez por consultor',()=>{
  const source=html.slice(html.indexOf('function countPendingContacts'),html.indexOf('function renderDayExecution(owner'));
  const count=new Function(source+';return countPendingContacts;')();
  const result=count([
    {lead:{owner_consultant_id:THIAGO},folders:['resposta','retorno','todos']},
    {lead:{owner_consultant_id:THIAGO},folders:['aguardando']},
    {lead:{owner_consultant_id:MARKETING},folders:['proposta','todos']},
    {lead:{owner_consultant_id:THIAGO},folders:['orcamento','todos']}
  ]);
  assert.equal(result.get(THIAGO),2);
  assert.equal(result.get(MARKETING),1);
});

test('Master destaca proposta sem resposta pelo mesmo critério da fila do consultor',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',source+';return getTeamDayTasks;')(()=>false);
  const now=Date.parse('2026-12-04T15:00:00Z');
  const proposal={stage:'proposta',owner_consultant_id:THIAGO,crm_last_message_direction:'saida',last_message_at:'2026-12-02T15:00:00Z'};
  const rows=tasks([proposal,{...proposal,last_message_at:'2026-12-02T15:01:00Z'},
    {...proposal,crm_last_message_direction:'entrada'},{...proposal,next_contact_on:'2026-12-06'},
    {...proposal,stage:'negociacao'}],'2026-12-04',THIAGO,now);
  assert.deepEqual(rows.filter(row=>row.folders.includes('propostaSemResposta')).map(row=>row.lead),[proposal]);
});


test('Master filtra retornos vencidos por consultor e exclui os de hoje',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',source+';return getTeamDayTasks;')(()=>false);
  const base={stage:'negociacao',owner_consultant_id:THIAGO};
  const rows=tasks([
    {...base,id:'atrasado',next_contact_on:'2026-12-04'},
    {...base,id:'hoje',next_contact_on:'2026-12-05'},
    {...base,id:'amanha',next_contact_on:'2026-12-06'},
    {...base,id:'fechado',stage:'ganho',next_contact_on:'2026-12-04'},
    {...base,id:'outro',owner_consultant_id:MARKETING,next_contact_on:'2026-12-04'}
  ],'2026-12-05',THIAGO,Date.parse('2026-12-05T15:00:00Z'));
  assert.deepEqual(rows.filter(row=>row.folders.includes('atrasado')).map(row=>row.lead.id),['atrasado']);
  assert.deepEqual(rows.filter(row=>row.folders.includes('retornoHoje')).map(row=>row.lead.id),['hoje']);
  const tomorrow=rows.filter(row=>row.folders.includes('amanha'));
  assert.deepEqual(tomorrow.map(row=>row.lead.id),['amanha']);
  assert.ok(tomorrow[0].reasons.includes('Retorno amanhã · 06/12/2026'));
});

test('detalhe de execução mostra ação vigente apenas no retorno pendente da mesma data',()=>{
  const source=html.slice(html.indexOf('function renderDayExecutionDetails'),html.indexOf('function countPendingContacts'));
  const today='2026-12-05';
  const leads=[
    {id:'current',next_contact_on:today,next_contact_action:'Confirmar tecido'},
    {id:'moved',next_contact_on:'2026-12-06',next_contact_action:'Ação de outro dia'},
    {id:'done',next_contact_on:today,next_contact_action:'Ação atual de retorno concluído'}
  ];
  const elements=new Map();
  const node=(tag,text)=>({tag,text,children:[],append(...children){this.children.push(...children)},replaceChildren(...children){this.children=children}});
  const select=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id)};
  const render=new Function('$','leads','node','consultantName','clientName',source+';return renderDayExecutionDetails;')(select,leads,node,id=>id,lead=>lead.id);
  render(THIAGO,{[THIAGO]:leads.map(lead=>({lead_id:lead.id,scheduled_on:today,completed_at:lead.id==='done'?'2026-12-05T15:00:00Z':null}))});
  assert.equal(select('day-execution-pending').children[0].children[2].text,'Confirmar tecido');
  assert.equal(select('day-execution-pending').children[1].children.length,2);
  assert.equal(select('day-execution-done').children[0].children.length,2);
});

test('anúncios da Global protegem o catálogo e paginam pela chave estável',async()=>{
  for(const user of [FERNANDA,THIAGO,MARKETING]){
    const h=harness(user,'global-listings');
    try{
      const res=mockRes();await handler(h.request,res);
      assert.equal(res.statusCode,403);
      assert.ok(h.calls.every(c=>!c.url.includes('gdv_listings')));
    }finally{h.restore()}
  }
  const rows=Array.from({length:101},(_,i)=>({listing_key:'ml:'+String(i+10).padStart(3,'0')}));
  const h=harness(BRUNO,'global-listings',undefined,rows);
  try{
    h.request.query.after='ml:009';
    const res=mockRes();await handler(h.request,res);
    assert.equal(res.statusCode,200);assert.equal(res.data.listings.length,100);assert.equal(res.data.next,'ml:109');
    const url=new URL(h.calls.at(-1).url);
    assert.equal(url.pathname,'/rest/v1/gdv_listings');
    assert.equal(url.searchParams.get('listing_key'),'gt.ml:009');
    assert.equal(url.searchParams.get('order'),'listing_key.asc');
    h.request.query.after='inválido';await handler(h.request,res);assert.equal(res.statusCode,400);
  }finally{h.restore()}
});


test('cartões e tabela de retornos usam somente o relatório completo do dia',async()=>{
  const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const state=script.slice(script.indexOf('function summarizeDayExecution'),script.indexOf('let marketingData='));
  const loader=script.slice(script.indexOf('async function loadDayExecution'),script.indexOf('function renderDayExecutionDetails'));
  const execution=script.slice(script.indexOf('function renderDayExecution(owner'),script.indexOf('function renderDayWorkload'));
  const team=script.slice(script.indexOf('function renderTeamDay()'),script.indexOf('const calendarToday='));
  const agenda=script.slice(script.indexOf('function renderTeamReturns()'),script.indexOf('function renderSummary()'));
  const polling=script.slice(script.indexOf('setInterval(()=>{'),script.indexOf('function populateFilters()'));
  const calendarToday=script.split('\n').find(line=>line.startsWith('const calendarToday='));
  const days=['2026-12-17','2026-12-18'];
  const task={id:'fixture-return',owner_consultant_id:'fixture-owner',scheduled_on:days[0],completed_at:'2026-12-17T22:00:00Z'};
  const testTask={...task,id:'return-test',lead_id:'contact-test',completed_at:null};
  const responses=[
    {day:days[0],partial:false,tasks:[task,testTask]},
    {day:days[0],partial:true,tasks:[]},
    {day:days[0],partial:false,tasks:[task]},
    {day:days[1],partial:true,tasks:[]},
    {day:days[1],partial:false,tasks:[]},
    {day:days[1],partial:false,tasks:[{...task,scheduled_on:days[1],completed_at:'2026-12-18T03:00:00Z'}]}
  ];
  const consultants=[{id:'fixture-owner',full_name:'Consultora fictícia'}];
  const elements=new Map();
  const node=(tag,text)=>({tag,text,children:[],value:'',textContent:'',setAttribute(){},
    append(...children){this.children.push(...children)},replaceChildren(...children){this.children=children}});
  const $=id=>{
    if(!elements.has(id))elements.set(id,node('div'));
    return elements.get(id);
  };
  let now='2026-12-18T02:59:59Z';
  class TestDate extends Date{
    constructor(){super(now);}
    static now(){return Date.parse(now);}
  }
  let retries=0;
  let totalRequests=0;
  let poll;
  const document={hidden:false};
  const run=new Function('api','consultants','scheduleDayExecutionRetry','$','Date','document','setInterval','node',`
    let view='team-day';
    const dayFolder='todos', dayFolders={todos:'Pendências'}, leads=[{id:'contact-test',is_test:true}], partial=false;
    const getTeamDayTasks=()=>[], businessLeads=()=>[], isTestLead=lead=>lead.is_test===true;
    const groupTeamReturns=()=>({due:[],overdue:[],upcoming:[],undated:[]});
    const td=text=>node('td',text), fillTable=(id,rows)=>$(id).replaceChildren(...rows);
    const countPendingContacts=()=>new Map(), renderDayWorkload=()=>{}, renderDayExecutionDetails=()=>{};
    ${state}${loader}${execution}${team}${calendarToday}${polling}${agenda}
    return {loadDayExecution,renderTeamReturns,show(next){view=next;if(next==='team-day')renderTeamDay();}};
  `);
  const report=run(async()=>{totalRequests++;return responses.shift();},consultants,()=>retries++,$,TestDate,document,callback=>{poll=callback;},node);
  const total=$('day-execution-team-count');
  const note=$('day-execution-team-note');
  const agendaTotals=()=>$('team-day-table').children[0].children.slice(-2).map(cell=>cell.text);
  await report.loadDayExecution();
  assert.equal(total.textContent,'1 de 1 · 100%');
  report.renderTeamReturns();
  assert.deepEqual(agendaTotals(),[1,'100%'],'a tabela usa o mesmo relatório comercial dos cartões');
  await report.loadDayExecution();
  assert.equal(total.textContent,'1 de 1 · 100%');
  assert.match(note.textContent,/Exibindo os últimos dados carregados/);
  report.renderTeamReturns();
  assert.deepEqual(agendaTotals(),[1,'100%']);
  assert.match($('team-day-note').textContent,/último relatório completo de hoje/);

  const lateReport=report.loadDayExecution();
  now='2026-12-18T03:00:00Z';
  await lateReport;
  assert.equal(total.textContent,'—');
  assert.match(note.textContent,/Não foi possível consultar os retornos/);
  assert.equal(retries,2,'resposta completa da data anterior também precisa de nova consulta');
  report.show('followup');
  report.renderTeamReturns();
  assert.deepEqual(agendaTotals(),['—','—']);

  await report.loadDayExecution();
  assert.equal(total.textContent,'—');
  assert.match(note.textContent,/Não foi possível consultar os retornos/);
  assert.equal(retries,3);
  await report.loadDayExecution();
  assert.deepEqual(agendaTotals(),[0,'0%'],'relatório vazio do dia é um zero confirmado');
  report.show('team-day');
  assert.equal(total.textContent,'0 de 0 · 0%');
  assert.equal(note.textContent,'Nenhum retorno marcado para hoje.');

  const requestsBeforePoll=totalRequests;
  document.hidden=true;
  poll();
  assert.equal(totalRequests,requestsBeforePoll);
  document.hidden=false;
  poll();
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(totalRequests,requestsBeforePoll+1);
  assert.equal(total.textContent,'1 de 1 · 100%');
});
