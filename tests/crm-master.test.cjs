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
test('Master pausa os players antes de liberar a mídia ao trocar de contato',async()=>{
  const source=html.slice(html.indexOf('let activeConversation=null;'),html.indexOf('async function refreshConversation(conversation)'));
  const calls=[];
  const elements=new Map();
  const players=[{pause(){calls.push('pausa áudio')}},{pause(){calls.push('pausa vídeo')}}];
  const thread={
    querySelectorAll(selector){assert.equal(selector,'audio,video');return players},
    replaceChildren(){calls.push('substituição do histórico')}
  };
  const context={
    $:id=>{
      if(id==='messages')return thread;
      if(!elements.has(id))elements.set(id,{});
      return elements.get(id);
    },
    mediaUrls:new Map([['video','blob:video-ficticio']]),
    URL:{revokeObjectURL(url){assert.equal(url,'blob:video-ficticio');calls.push('liberação da mídia')}},
    refreshConversation(conversation){assert.equal(conversation.lead.id,LEAD);calls.push('histórico do próximo contato')}
  };
  const selectLead=new Function('context',`
    const {$,mediaUrls,URL,refreshConversation}=context;
    const musePanel=null,labels={novo:'Novo'};
    let selectedLead='outro-contato',requestCounter=0;
    const clientName=lead=>lead.display_name;
    const consultantName=()=> 'Consultora fictícia';
    const setView=()=>{},renderConversations=()=>{},renderCrmReturnStatus=()=>{},node=()=>({});
    ${source}
    return selectLead;
  `)(context);

  await selectLead({id:LEAD,display_name:'Próximo contato',stage:'novo'});
  assert.deepEqual(calls,['pausa áudio','pausa vídeo','liberação da mídia','substituição do histórico','histórico do próximo contato']);
  assert.equal(context.mediaUrls.size,0);
});

test('Master pausa somente o player retirado durante a atualização do histórico',async()=>{
  const historyStart=html.indexOf('let activeConversation=null;');
  const historyEnd=html.indexOf("setInterval(()=>{\n  if(view!=='conversations'",historyStart);
  const source=html.slice(historyStart,historyEnd);
  const removed={id:'video-removido',direction:'entrada',kind:'video'};
  const kept={id:'video-mantido',direction:'entrada',kind:'video'};
  const events=[];
  const thread={children:[],scrollHeight:10,scrollTop:0,clientHeight:10};
  const makeCard=id=>({
    querySelectorAll(){return [{pause(){events.push('pausa '+id)}}];},
    remove(){events.push('remove '+id);thread.children.splice(thread.children.indexOf(this),1);}
  });
  const removedCard=makeCard(removed.id),keptCard=makeCard(kept.id);
  thread.children=[removedCard,keptCard];
  const messages=new Map([[JSON.stringify(removed),removedCard],[JSON.stringify(kept),keptCard]]);
  const refresh=new Function('thread','history','leadId',`
    const $=id=>id==='messages'?thread:{};
    const api=async()=>({messages:history});
    const musePanel=null,view='conversations',selectedLead=leadId,requestCounter=1,masterCopilotConfig=null;
    const hasClientName=()=>true,renderCrmChecklist=()=>{};
    ${source}
    return refreshConversation;
  `)(thread,[kept],LEAD);

  await refresh({lead:{id:LEAD},req:1,pending:false,historyKey:JSON.stringify([removed,kept]),nodes:messages});
  assert.deepEqual(events,['pausa video-removido','remove video-removido']);
  assert.deepEqual(thread.children,[keptCard]);
});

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
function harness(userId,view='summary',leadId,globalRows=[]){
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
    else if(u.pathname==='/rest/v1/crm_pilot_leads')data=[{id:LEAD,owner_consultant_id:THIAGO,display_name:'Cliente real',stage:'novo'}];
    else if(u.pathname==='/rest/v1/rpc/crm_thiago_builder_prospecting')data=[{lead_id:LEAD,display_name:'Construtora exemplo'}];
    else if(u.pathname==='/rest/v1/crm_pilot_messages')data=[{id:'m1',lead_id:LEAD,kind:'text',body:'Teste'}];
    return {ok:true,json:async()=>data};
  };
  return {calls,restore(){global.fetch=oldFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}},
    request:{method:'GET',headers:{authorization:'Bearer token-valid-12345'},query:{view,...(leadId?{lead_id:leadId}:{})}}};
}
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

test('Master limpa o histórico apenas quando a conversa sai da carteira selecionada',()=>{
  const source=html.slice(html.indexOf('function renderConversationTeam('),html.indexOf('async function selectLead('));
  const change=html.split('\n').find(line=>line.startsWith("$('conversation-filter').addEventListener('change'"));
  const elements=new Map();
  const actions=[];
  const $=id=>{
    if(!elements.has(id))elements.set(id,{
      value:'',textContent:'',hidden:false,
      replaceChildren(...children){this.children=children;this.textContent='';},
      addEventListener(_event,listener){this.change=listener;},
      querySelectorAll(){return id==='messages'?[{pause(){actions.push('pause');}}]:[];},
    });
    return elements.get(id);
  };
  const ownerA={id:'a',full_name:'Consultora fictícia A'};
  const ownerB={id:'b',full_name:'Consultora fictícia B'};
  const lead={id:LEAD,owner_consultant_id:ownerA.id};
  const run=new Function('$','node','consultants','leads','actions',`
    let selectedLead=leads[0].id,requestCounter=7;
    const musePanel={reset(){actions.push('reset');}};
    const mediaUrls=new Map([['media','blob:fixture']]);
    const URL={revokeObjectURL(url){actions.push(url);}};
    const filtered=()=>[];
    ${source}
    ${change}
    activeConversation={lead:leads[0]};
    renderConversations();
    return {
      state(){return [selectedLead,activeConversation?.lead.id??null,requestCounter];},
      reopen(){selectedLead=leads[0].id;activeConversation={lead:leads[0]};},
    };
  `);
  const controller=run($,()=>({setAttribute(){}}),[ownerA,ownerB],[lead],actions);
  const filter=$('conversation-filter');
  const team=$('conversation-team');
  const history=$('messages');
  history.textContent='Histórico fictício A';

  team.children[1].onclick();
  assert.equal(filter.value,ownerA.id);
  assert.equal(history.textContent,'Histórico fictício A');
  team.children[0].onclick();
  assert.equal(filter.value,'');
  assert.deepEqual(controller.state(),[LEAD,LEAD,7]);

  team.children[2].onclick();
  assert.equal(filter.value,ownerB.id);
  assert.deepEqual(controller.state(),[null,null,8]);
  assert.equal(history.textContent,'');
  assert.equal($('conversation-title').textContent,'Histórico do cliente');
  assert.equal($('conversation-live').hidden,true);
  assert.deepEqual(actions,['reset','pause','blob:fixture']);

  controller.reopen();
  filter.change({target:filter});
  assert.deepEqual(controller.state(),[null,null,9]);
});

test('Master mostra a conversa aberta pelo Meu Dia mesmo com filtros antigos incompatíveis',async()=>{
  const filters=new Map();
  const $=id=>{
    if(!filters.has(id))filters.set(id,{value:'',replaceChildren(){}});
    return filters.get(id);
  };
  const leadA={id:'a',display_name:'Contato Alfa',owner_consultant_id:'carteira-a',stage:'novo'};
  const leadB={id:'b',display_name:'Contato Beta',owner_consultant_id:'carteira-b',stage:'proposta',phone:'5500000000002'};
  $('conversation-filter').value=leadA.owner_consultant_id;
  $('conversation-stage').value=leadA.stage;
  $('search').value='Alfa';
  const search=html.slice(html.indexOf('function normalizeContactSearch('),html.indexOf('async function sessionToken('));
  const select=html.slice(html.indexOf('async function selectLead('),html.indexOf('async function refreshConversation('));
  const rendered=[],opened=[];
  const open=new Function('$','leads','rendered','opened',`
    let selectedLead=null,activeConversation=null,requestCounter=0;
    const musePanel=null,mediaUrls=new Map();
    const pauseMasterMedia=()=>{},setView=()=>{},renderConversationDetails=()=>{},node=()=>({});
    const renderConversations=()=>rendered.push(filtered().map(lead=>lead.id));
    const refreshConversation=async conversation=>opened.push(conversation.lead.id);
    ${search}
    ${select}
    return selectLead;
  `)($,[leadA,leadB],rendered,opened);

  await open(leadB);
  assert.equal($('conversation-filter').value,leadB.owner_consultant_id);
  assert.equal($('conversation-stage').value,'');
  assert.equal($('search').value,'');
  assert.deepEqual(rendered.at(-1),[leadB.id]);
  assert.deepEqual(opened,[leadB.id]);

  $('conversation-stage').value=leadA.stage;
  $('search').value='+55 (00) 00000-0002';
  await open(leadB);
  assert.equal($('conversation-stage').value,'');
  assert.equal($('search').value,'+55 (00) 00000-0002');
  assert.deepEqual(rendered.at(-1),[leadB.id]);
  $('conversation-stage').value=leadB.stage;
  await open(leadB);
  assert.equal($('conversation-stage').value,leadB.stage);
});

test('Master atualiza a carteira e a etapa da conversa aberta sem reconstruir o histórico',async()=>{
  const start=html.indexOf('function renderConversationTeam(');
  const end=html.indexOf("setInterval(()=>{\n  if(view!=='conversations'",start);
  const source=html.slice(start,end);
  const history=[{id:'media',kind:'video',direction:'entrada'}];
  const mediaCard={querySelectorAll(){throw new Error('A atualização pausou a mídia aberta');}};
  const thread={
    children:[mediaCard],scrollHeight:120,scrollTop:20,clientHeight:30,
    insertBefore(){throw new Error('A atualização recriou o histórico');},
    replaceChildren(){throw new Error('A atualização limpou o histórico');},
  };
  const elements=new Map([['messages',thread]]);
  const $=id=>{
    if(!elements.has(id))elements.set(id,{value:'',replaceChildren(){}});
    return elements.get(id);
  };
  let resolveHistory;
  const api=()=>new Promise(resolve=>{resolveHistory=resolve;});
  const createRuntime=new Function('$','api','history','mediaCard','id',`
    const consultants=[{id:'a',full_name:'Consultora A'},{id:'b',full_name:'Consultora B'}];
    const original={id,display_name:'Cliente fictício',owner_consultant_id:'a',stage:'novo'};
    let leads=[original],selectedLead=id,requestCounter=1;
    const view='conversations',masterCopilotConfig=null,musePanel=null;
    const labels={novo:'Novo contato',proposta:'Proposta'};
    const node=()=>({setAttribute(){},append(){}});
    const filtered=()=>leads;
    const consultantName=owner=>consultants.find(item=>item.id===owner).full_name;
    const leadActivity=lead=>lead.last_message_at;
    const isMuseTest=()=>false;
    const renderCrmReturnStatus=(element,lead)=>{element.textContent=lead.next_contact_on;};
    const renderCrmChecklist=(element,_history,_summary,stage)=>{element.textContent=stage;};
    ${source}
    const conversation={lead:original,req:1,pending:false,history,historyKey:JSON.stringify(history),nodes:new Map([[JSON.stringify(history[0]),mediaCard]])};
    activeConversation=conversation;
    return {
      refresh(){return refreshConversation(conversation);},
      updateSummary(){
        leads=[{...original,owner_consultant_id:'b',stage:'proposta',next_contact_on:'2027-01-05'}];
        renderConversations();
      }
    };
  `);
  const runtime=createRuntime($,api,history,mediaCard,LEAD);
  const pending=runtime.refresh();
  runtime.updateSummary();
  assert.equal($('crm-checklist').textContent,'proposta');
  resolveHistory({messages:history});
  await pending;

  assert.equal($('conversation-meta').textContent,'Consultora B · Sem telefone · Proposta');
  assert.equal($('conversation-next-contact').textContent,'2027-01-05');
  assert.equal($('crm-checklist').textContent,'proposta');
  assert.equal(thread.children[0],mediaCard);
  assert.equal(thread.scrollTop,20);
});

test('Master descarta o resumo antigo sem interferir na consulta da nova sessão',async()=>{
  const helpers=html.slice(html.indexOf('function pauseMasterMedia('),html.indexOf('async function selectLead('));
  const loader=html.slice(html.indexOf('function clearMasterSession(){'),html.indexOf('// ===== Metas mensais'));
  const auth=html.slice(html.indexOf('let lastGlobalUser='),html.indexOf("$('calendar-owner').addEventListener"));
  const elements=new Map();
  const $=id=>{
    if(!elements.has(id))elements.set(id,{
      textContent:'',hidden:false,disabled:false,
      replaceChildren(){this.textContent='';},querySelectorAll(){return [];},removeAttribute(){},
    });
    return elements.get(id);
  };
  let onAuthChange;
  const pending=[];
  const api=()=>new Promise(resolve=>pending.push(resolve));
  const sb={auth:{onAuthStateChange(callback){onAuthChange=callback;}}};
  const init=new Function('$','sb','api',`
    let consultants=[],leads=[{id:'old'}],selectedLead='old',activeConversation={},partial=false,requestCounter=0;
    let masterSessionVersion=0,dayExecutionRequest=0,dayExecutionRecords={},dayExecutionDay='',dayFolder='todos';
    let dayExecutionNotice='',globalRequest=0,globalContact=null,globalLabel='',view='conversations',openGlobalOnEntry=null;
    let dailySummariesRequest=0,copilotScoresRequest=0,monthlyGoals=[],goalsLoaded=false;
    const conversationNames=new Map(),mediaUrls=new Map(),accessPanel=null,musePanel=null;
    const clearGlobalActivity=()=>{},resetListings=()=>{},populateFilters=()=>{},renderSummary=()=>{},renderConversations=()=>{};
    const renderTeamDay=()=>{},renderCalendar=()=>{};
    const loadMonthlyGoals=()=>{},resetGoalForm=()=>{};
    const setView=next=>{view=next;};
    ${helpers}
    ${loader}
    ${auth}
    return {load,ids:()=>leads.map(lead=>lead.id)};
  `);
  const master=init($,sb,api);
  const session=id=>({user:{id}});
  $('messages').textContent='Histórico fictício anterior';
  onAuthChange('INITIAL_SESSION',session('old'));
  const oldLoad=master.load();
  onAuthChange('TOKEN_REFRESHED',session('old'));
  assert.equal($('master-data').hidden,false);

  onAuthChange('SIGNED_IN',session('new'));
  assert.equal($('master-data').hidden,true);
  assert.equal($('nav').hidden,true);
  assert.equal($('messages').textContent,'');
  assert.deepEqual(master.ids(),[]);
  const newLoad=master.load();

  pending[0]({consultants:[],leads:[{id:'old'}]});
  await oldLoad;
  assert.deepEqual(master.ids(),[]);
  assert.equal($('master-data').hidden,true);
  assert.equal($('refresh').disabled,true);

  pending[1]({consultants:[],leads:[{id:'new'}]});
  await newLoad;
  assert.deepEqual(master.ids(),['new']);
  assert.equal($('master-data').hidden,false);
  assert.equal($('refresh').disabled,false);

  onAuthChange('SIGNED_OUT',null);
  assert.equal($('master-data').hidden,true);
  assert.equal($('master-login').hidden,false);
  assert.deepEqual(master.ids(),[]);
});

test('Master limpa a sessão quando o histórico ativo perde acesso e ignora recusas antigas',async()=>{
  const historyStart=html.indexOf('async function refreshConversation(');
  const history=html.slice(historyStart,html.indexOf('setInterval(',historyStart));
  const accessStart=html.indexOf('function showMasterAccessError(');
  const access=html.slice(accessStart,html.indexOf('async function load()',accessStart));
  const makeRuntime=new Function('$','api',`
    const musePanel=null,view='conversations';
    let selectedLead='atual',requestCounter=1;
    function clearMasterSession(){
      requestCounter++;
      selectedLead=null;
      $('master-data').hidden=true;
      $('messages').textContent='';
    }
    ${access}
    ${history}
    return {refreshConversation,switchConversation(){requestCounter++;selectedLead='novo';}};
  `);
  for(const scenario of [
    {status:401,clears:true,login:true},
    {status:403,clears:true,login:false},
    {status:503,clears:false},
    {status:403,clears:false,old:true}
  ]){
    const elements={
      messages:{textContent:'Histórico fictício'},
      'master-data':{hidden:false},'master-login':{hidden:true},
      'conversation-live':{textContent:''},status:{textContent:''}
    };
    let rejectHistory;
    const runtime=makeRuntime(id=>elements[id],()=>new Promise((_,reject)=>{rejectHistory=reject;}));
    const conversation={lead:{id:'atual'},req:1,pending:false,historyKey:'carregado'};
    const refresh=runtime.refreshConversation(conversation);
    if(scenario.old)runtime.switchConversation();
    rejectHistory(Object.assign(new Error('Falha simulada'),{status:scenario.status}));
    await refresh;
    assert.equal(elements['master-data'].hidden,scenario.clears);
    assert.equal(elements.messages.textContent,scenario.clears?'':'Histórico fictício');
    if(scenario.clears)assert.equal(elements['master-login'].hidden,!scenario.login);
    if(scenario.old)assert.equal(elements['conversation-live'].textContent,'');
    if(scenario.status===503)assert.match(elements['conversation-live'].textContent,/Falha na atualização/);
    assert.equal(conversation.pending,false);
  }
});

test('Master esvazia os painéis e descarta resumos, notas e metas da sessão anterior',async()=>{
  const start=html.indexOf('function clearMasterSession(){');
  const reset=html.slice(start,html.indexOf('async function load(){',start));
  const reports=html.slice(html.indexOf('let dailySummariesRequest=0;'),html.indexOf('function dsmDayLabel('));
  const goals=html.slice(html.indexOf('async function loadMonthlyGoals(){'),html.indexOf('function fillGoalForm('));
  const pending=new Map();
  const read=path=>new Promise((resolve,reject)=>pending.set(path,{resolve,reject}));
  const sb={from:table=>{
    assert.equal(table,'crm_monthly_goals');
    return {select(){return this},order(){return read('goals')}};
  }};
  const elements=new Map();
  const $=id=>{
    if(!elements.has(id))elements.set(id,{textContent:'',replaceChildren(){this.textContent='';}});
    return elements.get(id);
  };
  const runtime=new Function('$','api','sb',`
    let masterSessionVersion=0,dayExecutionRequest=0,consultants=[],leads=[],partial=false;
    let dayExecutionRecords=null,dayExecutionDay=null,dayExecutionNotice='',dayFolder='todos';
    let globalContact=null,globalLabel='',monthlyGoals=[],goalsLoaded=false;
    const accessPanel=null,conversationNames=new Map();
    const clearMasterConversation=()=>{},resetGoalForm=()=>{},clearGlobalActivity=()=>{},resetListings=()=>{};
    const setView=()=>{},populateFilters=()=>{},renderSummary=()=>{},renderConversations=()=>{};
    const renderTeamDay=()=>{},renderCalendar=()=>{};
    const renderDailySummaries=result=>{$('dsm-days').textContent=result.label};
    const renderGoalsTable=()=>{$('goals-rows').textContent=monthlyGoals[0]?.note||''};
    const renderGoalsProgress=()=>{};
    ${reset}
    ${reports}
    ${goals}
    return {clearMasterSession,loadDailySummaries,loadCopilotScores,loadMonthlyGoals};
  `)($,read,sb);
  for(const id of ['dsm-days','csm-list','goals-rows','overview-goals'])$(id).textContent='Sessão anterior';
  const requests=[runtime.loadDailySummaries(),runtime.loadCopilotScores(),runtime.loadMonthlyGoals()];
  runtime.clearMasterSession();
  pending.get('/api/crm-master?view=daily-summaries&days=14').resolve({label:'Resumo anterior entregue tarde'});
  pending.get('/api/crm-master?view=copilot-scores').resolve({scores:[]});
  pending.get('goals').resolve({data:[{note:'Meta anterior entregue tarde'}],error:null});
  await Promise.all(requests);
  for(const id of ['dsm-days','csm-list','goals-rows','overview-goals'])assert.equal($(id).textContent,'',id);

  const newGoal=runtime.loadMonthlyGoals();
  pending.get('goals').resolve({data:[{note:'Meta da sessão atual'}],error:null});
  await newGoal;
  assert.equal($('goals-rows').textContent,'Meta da sessão atual');

  for(const [load,path,status] of [
    [runtime.loadDailySummaries,'/api/crm-master?view=daily-summaries&days=14',403],
    [runtime.loadCopilotScores,'/api/crm-master?view=copilot-scores',401],
  ]){
    $('master-data').hidden=$('nav').hidden=false;
    $('dsm-days').textContent='Resumo privado fictício';
    $('csm-list').textContent='Nota privada fictícia';
    const request=load();
    pending.get(path).reject(Object.assign(new Error('Acesso recusado'),{status}));
    await request;
    assert.equal($('master-data').hidden,true);
    assert.equal($('nav').hidden,true);
    assert.equal($('master-login').hidden,status!==401);
    assert.equal($('dsm-days').textContent,'');
    assert.equal($('csm-list').textContent,'');
    assert.equal($('status').textContent,'Acesso recusado');
  }
});

test('Master preserva a edição de meta da nova sessão quando a anterior termina tarde',async()=>{
  const start=html.indexOf('async function deleteGoal(');
  const source=html.slice(start,html.indexOf("document.querySelectorAll('[data-view]')",start));
  const elements=new Map();
  const $=id=>{
    if(!elements.has(id))elements.set(id,{
      value:'',textContent:'',listeners:{},
      addEventListener(event,listener){this.listeners[event]=listener;},
    });
    return elements.get(id);
  };
  const writes=[];
  const defer=()=>new Promise(resolve=>writes.push(resolve));
  const sb={from:()=>({insert:defer,delete:()=>({eq:defer})})};
  const lifecycle={resets:0,loads:0};
  const controller=new Function('$','sb','lifecycle',`
    let masterSessionVersion=0;
    const confirm=()=>true,goalScopeLabel=()=> 'Equipe',goalMonthLabel=value=>value;
    const goalMetrics={valor_vendas:'Vendas'};
    const resetGoalForm=()=>{lifecycle.resets++;$('goal-note').value='';};
    const loadMonthlyGoals=async()=>{lifecycle.loads++;};
    ${source}
    return {deleteGoal,switchAccount(){masterSessionVersion++;}};
  `)($,sb,lifecycle);
  const form=$('goal-form');
  const note=$('goal-note');
  const status=$('goal-form-status');
  $('goal-scope').value='equipe';
  $('goal-month').value='2026-12';
  $('goal-metric').value='valor_vendas';
  $('goal-monthly').value='20000';
  note.value='Meta fictícia da primeira sessão';
  const saving=form.listeners.submit({preventDefault(){}});
  const deleting=controller.deleteGoal({id:'meta-antiga',metric:'valor_vendas',reference_month:'2026-12-01'});
  assert.equal(writes.length,2);

  controller.switchAccount();
  note.value='Rascunho da nova sessão';
  status.textContent='Editando a meta da nova sessão';
  for(const resolve of writes)resolve({error:null});
  await Promise.all([saving,deleting]);
  assert.equal(note.value,'Rascunho da nova sessão');
  assert.equal(status.textContent,'Editando a meta da nova sessão');
  assert.deepEqual(lifecycle,{resets:0,loads:0});

  const current=form.listeners.submit({preventDefault(){}});
  writes.at(-1)({error:null});
  await current;
  assert.equal(status.textContent,'Meta salva.');
  assert.deepEqual(lifecycle,{resets:1,loads:1});
});
