'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const handler=require('../api/crm-master.js');
const html=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
const checklist=fs.readFileSync(path.join(__dirname,'..','assets','crm-checklist.js'),'utf8');
const museLeadHelpers=html.slice(html.indexOf('const isMuseTest='),html.indexOf('const node='));
const BRUNO='4215da90-7c48-4c6b-bd96-af504c9557b5',FERNANDA='2846416e-03af-432d-b2d2-26431d5d069f';
const THIAGO='c6e732c0-30d8-4d70-85b1-573a853f71e8',MARKETING='b9354276-76f9-43f2-ae67-2af2a35e9a80';
const LEAD='11111111-1111-4111-8111-111111111111';
test('preserva os atalhos oficiais de login e do CRM na Vercel',()=>{
  const root=path.join(__dirname,'..');
  const {redirects}=JSON.parse(fs.readFileSync(path.join(root,'vercel.json'),'utf8'));
  for(const [source,destination,file] of [['/login','/','index.html'],['/crm.html','/crm-piloto.html','crm-piloto.html']]){
    assert.deepEqual(redirects.filter(route=>route.source===source),[{source,destination,permanent:true}]);
    assert.ok(fs.existsSync(path.join(root,file)));
  }
});
test('carteira Global usa a tabela própria e uma página estável por contato',async()=>{
  const rows=Array.from({length:26},(_,i)=>({id:99-i,contact_id:LEAD,contact_label:'Contato de teste'}));
  const h=harness(BRUNO,'global',undefined,{globalRows:rows});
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
function harness(userId,view='summary',leadId,{
  globalRows=[],listingRows=[],returnRows=[],messageRows=[{id:'m1',lead_id:LEAD,kind:'text',body:'Teste'}],authStatus=200
}={}){
  const oldEnv={SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:process.env.SUPABASE_SERVICE_ROLE_KEY};
  process.env.SUPABASE_URL='https://test.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='service-test';
  const oldFetch=global.fetch;const calls=[];
  global.fetch=async(url,opts)=>{
    calls.push({url:String(url),method:opts?.method||'GET'});
    const u=new URL(url);
    let data=[];
    if(u.pathname==='/auth/v1/user')return {ok:authStatus===200,status:authStatus,json:async()=>({id:userId})};
    else if(u.pathname==='/rest/v1/profiles'&&u.searchParams.get('id')?.startsWith('eq.'))data=[{id:userId,role:userId===BRUNO||userId===FERNANDA?'admin':'consultant'}];
    else if(u.pathname==='/rest/v1/profiles'){
      assert.equal(u.searchParams.get('id'),'neq.e83b95a9-49be-4577-b56e-1a57232df7ec');
      assert.equal(u.searchParams.get('limit'),'4');
      assert.equal(u.searchParams.get('order'),'full_name.asc,id.asc');
      data=[{id:THIAGO,full_name:'Thiago Gomes',store:'Sierra',role:'consultant'}];
    }
    else if(u.pathname==='/rest/v1/gdv_contact_activity')data=globalRows;
    else if(u.pathname==='/rest/v1/gdv_listings')data=listingRows;
    else if(u.pathname==='/rest/v1/crm_pilot_leads'&&u.searchParams.get('id'))data=leadId===LEAD?[{id:LEAD,owner_consultant_id:THIAGO}]:[];
    else if(u.pathname==='/rest/v1/crm_pilot_leads')data=[{id:LEAD,owner_consultant_id:THIAGO,display_name:'Cliente real',stage:'novo'}];
    else if(u.pathname==='/rest/v1/rpc/crm_thiago_builder_prospecting')data=[{lead_id:LEAD,display_name:'Construtora exemplo'}];
    else if(u.pathname==='/rest/v1/crm_pilot_messages')data=messageRows;
    else if(u.pathname==='/rest/v1/crm_return_tasks')data=returnRows;
    return {ok:true,json:async()=>data};
  };
  return {calls,restore(){global.fetch=oldFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}},
    request:{method:'GET',headers:{authorization:'Bearer token-valid-12345'},query:{view,...(leadId?{lead_id:leadId}:{})}}};
}
test('Master preserva retornos concluídos e conta somente pendências da agenda atual',async()=>{
  const scheduledOn='2026-12-12';
  const active={owner_consultant_id:THIAGO,next_contact_on:scheduledOn,stage:'proposta'};
  const pending={owner_consultant_id:THIAGO,scheduled_on:scheduledOn,completed_at:null};
  const previous={...pending,lead:{...active,owner_consultant_id:MARKETING}};
  const h=harness(BRUNO,'return-execution',undefined,{returnRows:[
    {...previous,id:'pending-before-transfer',completed_at:null},
    {...previous,id:'completed-before-transfer',completed_at:'2026-12-12T13:00:00Z'},
    {...pending,id:'rescheduled',lead:{...active,next_contact_on:'2026-12-13'}},
    {...pending,id:'cancelled',lead:{...active,next_contact_on:null}},
    {...pending,id:'closed',lead:{...active,stage:'ganho'}},
    {...pending,id:'completed-then-rescheduled',completed_at:'2026-12-12T14:00:00Z',lead:{...active,next_contact_on:'2026-12-13'}},
    {...pending,id:'pending-current-owner',lead:active}
  ]});
  try{
    const out=mockRes();await handler(h.request,out);
    assert.equal(out.statusCode,200);
    assert.deepEqual(out.data.tasks.map(task=>task.id),['completed-before-transfer','completed-then-rescheduled','pending-current-owner']);
    assert.ok(out.data.tasks.every(task=>!Object.hasOwn(task,'lead')));
  }finally{h.restore()}
});
test('ao voltar pelo histórico, o Master descarta os players antigos e mantém a conversa selecionada',()=>{
  const lifecycle=html.slice(html.indexOf("window.addEventListener('pageshow'"),html.indexOf("$('global-more').addEventListener"));
  const callbacks={};
  const messages={cleared:false,replaceChildren(){this.cleared=true}};
  const refresh={disabled:true};
  const $=id=>({messages,refresh})[id];
  const window={addEventListener:(name,callback)=>{callbacks[name]=callback}};
  const previous={req:4,pending:true,history:[{id:'video'}],expanded:true,historyKey:'old',nodes:new Map([['video',{}]])};
  const status=new Function('$','window','previous',`
    const musePanel=null,accessPanel=null,routingPanel=null,assignmentPanel=null;
    let activeConversation=previous,requestCounter=4,masterSessionVersion=0,loads=0,disposals=0;
    function load(){loads++;}function disposeMasterMedia(){disposals++;}
    ${lifecycle}
    return ()=>({activeConversation,loads,disposals});
  `)($,window,previous);
  callbacks.pagehide({persisted:true});
  const after=status().activeConversation;
  assert.equal(messages.cleared,true);
  assert.equal(after.historyKey,null);
  assert.equal(after.nodes.size,0);
  assert.equal(after.pending,false);
  assert.notEqual(after.req,previous.req);
  assert.equal(after.history,previous.history);
  assert.equal(after.expanded,true);
  callbacks.pageshow({persisted:true});
  assert.deepEqual([status().loads,status().disposals],[1,1]);
});
test('CRM Master mantém interface de quatro consultores e acesso separado',()=>{
  assert.match(html,/CRM MASTER · DIRETORIA/);
  for(const view of ['overview','consultants','conversations','followup','results'])assert.match(html,new RegExp('data-view="'+view+'"'));
  assert.match(html,/id="kpi-consultants"/);
  assert.match(html,/id="overview-consultants"/);
  assert.match(html,/id="conversation-list"/);
  assert.match(html,/id="followup"/);
  assert.match(html,/id="result-conversion"/);
  assert.match(html,/Aguardando integração de PDFs/);
  assert.doesNotMatch(html,/SUPABASE_SERVICE_ROLE_KEY/);
});
test('o login pelo atalho retorna ao CRM Master só com sessão e perfil autorizados',async()=>{
  const university=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const navigation=university.slice(university.indexOf('function isCrmMaster('),university.indexOf('async function loadBrunoOpeningVideo('));
  const boot=university.slice(university.indexOf('function resumeMasterLogin('),university.indexOf('async function loadConsult('));
  const login=new Function('sb','window','location','$','loadBrunoOpeningVideo','loadAdmin','loadConsult',
    `let user,profile;${navigation}\n${boot}\nreturn boot;`);
  const element={classList:{add(){},remove(){}}};
  for(const [search,sessionUser,role,expected,dashboard] of [
    ['?voltar=crm-master',BRUNO,'admin','/crm-master.html',false],
    ['?voltar=global-anuncios',BRUNO,'admin','/crm-master.html#global-anuncios',false],
    ['?voltar=global',BRUNO,'admin','/crm-master.html#global',false],
    ['?voltar=crm-master',FERNANDA,'admin','/crm-master.html',false],
    ['?voltar=crm-master',MARKETING,'admin',null,true],
    ['?voltar=crm-master',BRUNO,'consultant',null,true],
    ['?voltar=https://example.test',BRUNO,'admin',null,true],
    ['',BRUNO,'admin',null,true],
    ['?voltar=crm-master',null,'admin',null,false]
  ]){
    const redirects=[];
    let openedDashboard=false;
    const sb={auth:{getSession:async()=>({data:{session:sessionUser?{user:{id:sessionUser}}:null}})},
      from:()=>({select(){return this},eq(){return this},single:async()=>({data:{role}})})};
    const loadDashboard=()=>{openedDashboard=true;};
    const location={search,replace:route=>redirects.push(route)};
    await login(sb,{location},location,()=>element,()=>{},loadDashboard,loadDashboard)();
    assert.deepEqual(redirects,expected?[expected]:[],search+' '+role);
    assert.equal(openedDashboard,dashboard,search+' '+role);
  }
  assert.match(html,/href="\/\?voltar=crm-master"[^>]+id="master-login"/);
});
test('Master distingue o total comercial, os testes Muse e a hora da última mensagem, inclusive em carteira parcial',async()=>{
  const source=html.slice(html.indexOf('async function load(){'),html.indexOf("document.querySelectorAll('[data-view]').forEach"));
  const elements=new Map();
  const select=id=>{
    if(!elements.has(id))elements.set(id,{textContent:'',hidden:true,disabled:false});
    return elements.get(id);
  };
  const portfolio={consultants:[{}],leads:[
    {source:'zapi',latest_activity:[{event_at:'2026-12-09T16:40:00Z',direction:'saida'}]},
    {source:'zapi',latest_activity:[{event_at:'2026-12-09T13:54:00Z',direction:'entrada'}]},
    {source:'manual',last_message_at:'2026-12-10T16:40:00Z',latest_activity:[]},
    {source:'muse',is_test:true},
    {source:'muse',display_name:'[TESTE MUSE] Cadastro fictício anterior'}
  ]};
  const load=new Function('$','api',`${checklist}
    let masterSessionVersion=0,view='overview',openGlobalOnEntry=false,selectedLead=null,consultants,leads,partial;
    const populateFilters=()=>{},renderSummary=()=>{},renderConversations=()=>{},clearDeniedMaster=()=>false;
    ${museLeadHelpers}
    ${source}
    return load;
  `)(select,async()=>portfolio);
  await load();
  assert.match(select('status').textContent,/3 leads comerciais · 2 testes da Muse/);
  assert.match(select('status').textContent,/consulta às .*Mensagem comercial mais recente da Zappy na carteira.*09\/12\/2026.*13:40/);
  portfolio.partial=true;
  await load();
  assert.match(select('status').textContent,/Mensagem comercial mais recente da Zappy no recorte consultado/);
  portfolio.leads=[];
  await load();
  assert.match(select('status').textContent,/0 leads comerciais/);
  assert.doesNotMatch(select('status').textContent,/testes? da Muse/);
  assert.match(select('status').textContent,/Horário da última mensagem comercial da Zappy indisponível para a carteira parcial/);
});
test('atualizar a carteira do Master concilia o retorno e a etapa da conversa aberta sem refazer o histórico',async()=>{
  const source=html.slice(html.indexOf('async function load(){'),html.indexOf("document.querySelectorAll('[data-view]').forEach"));
  const elements=new Map();
  const element=()=>({textContent:'',hidden:true,disabled:false,append(){},replaceChildren(){}});
  const $=id=>{
    if(!elements.has(id))elements.set(id,element());
    return elements.get(id);
  };
  const lead={id:LEAD,stage:'proposta',next_contact_on:'2026-12-11',next_contact_action:'Confirmar tecido'};
  const card={id:'cartao-de-video-ficticio'};
  const recentHistory=[{direction:'saida',kind:'text',body:'Posso retornar na quinta?'}];
  const conversation={lead:{...lead},historyKey:'carregado',recentHistory,nodes:new Map([['video',card]])};
  const loadedFields=[];
  const load=new Function('$','api','activeConversation','document','loadedFields',`${checklist}
    let masterSessionVersion=0,view='conversations',openGlobalOnEntry=false,selectedLead=activeConversation.lead.id,consultants,leads,partial;
    const populateFilters=()=>{},renderSummary=()=>{},renderConversations=()=>{},clearDeniedMaster=()=>false;
    const renderConversationIdentity=lead=>loadedFields.push(lead.stage);
    const refreshConversation=()=>{throw Error('O histórico já está carregado');};
    ${museLeadHelpers}
    ${source}
    renderCrmReturnStatus($('conversation-next-contact'),activeConversation.lead);
    return load;
  `)($,async()=>({consultants:[{}],leads:[{...lead}]}),conversation,{createElement:element},loadedFields);
  assert.match($('conversation-next-contact').textContent,/Confirmar tecido/);
  Object.assign(lead,{next_contact_on:'2026-12-22',next_contact_action:'Revisar medidas'});
  await load();
  assert.match($('conversation-next-contact').textContent,/22\/12\/2026.*Revisar medidas/);
  assert.doesNotMatch($('conversation-next-contact').textContent,/Confirmar tecido/);
  lead.stage='ganho';
  await load();
  assert.equal($('conversation-next-contact').hidden,true);
  assert.match($('crm-review-summary').textContent,/Venda registrada como concluída/);
  assert.deepEqual(loadedFields,['ganho']);
  assert.equal(conversation.nodes.get('video'),card);
});
test('atualizar o Master confirma quem recebeu o lead Muse em outra sessão',async()=>{
  const source=html.slice(html.indexOf('async function load(){'),html.indexOf("document.querySelectorAll('[data-view]').forEach"));
  const elements=new Map();
  const $=id=>{
    if(!elements.has(id))elements.set(id,{textContent:'',hidden:true,disabled:false});
    return elements.get(id);
  };
  const lead={id:LEAD,source:'muse',stage:'novo',owner_consultant_id:THIAGO};
  const refreshed=[];
  const load=new Function('$','api','lead','assignmentPanel',`${checklist}
    let masterSessionVersion=0,view='conversations',openGlobalOnEntry=false,selectedLead=lead.id,consultants,leads,partial;
    const activeConversation={lead,historyKey:'carregado'};
    const populateFilters=()=>{},renderSummary=()=>{},renderConversations=()=>{},clearDeniedMaster=()=>false;
    ${museLeadHelpers}
    ${source}
    return load;
  `)($,async()=>({consultants:[],leads:[{...lead,owner_consultant_id:'nova-responsavel'}]}),lead,
    {refresh:(selected,observedOwner)=>refreshed.push([selected,observedOwner])});
  await load();
  assert.deepEqual(refreshed,[[lead,'nova-responsavel']]);
  assert.equal(lead.owner_consultant_id,THIAGO,'O painel confirma a atribuição antes de atualizar o responsável da conversa');
});
test('Master exige sessão e não aceita POST',async()=>{
  const res=mockRes();
  await handler({method:'POST',headers:{},query:{}},res);
  assert.equal(res.statusCode,405);
});
test('Master diferencia indisponibilidade de autenticação de sessão recusada',async()=>{
  for(const [authStatus,status,error] of [[429,503,'authentication_unavailable'],[503,503,'authentication_unavailable'],[401,403,'forbidden']]){
    const h=harness(BRUNO,'messages',LEAD,{authStatus});
    try{
      const res=mockRes();
      await handler(h.request,res);
      assert.equal(res.statusCode,status);
      assert.deepEqual(res.data,{error});
      assert.deepEqual(h.calls.map(call=>new URL(call.url).pathname),['/auth/v1/user']);
    }finally{h.restore()}
  }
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

const cursorTime='2026-12-01T12:00:00.123456+00:00';
function messageWithId(n){
  return {id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),event_at:cursorTime,lead_id:LEAD,kind:'text'};
}

test('mensagens da diretoria mantêm a janela atual e indicam se há outra página',async()=>{
  for(const [consultantId,pageSize] of [[undefined,150],[THIAGO,200]]){
    const rows=Array.from({length:pageSize+1},(_,i)=>messageWithId(pageSize+1-i));
    const h=harness(BRUNO,'messages',LEAD,{messageRows:rows}),result=mockRes();
    if(consultantId)h.request.query.consultant_id=consultantId;
    try{
      await handler(h.request,result);
      assert.equal(result.statusCode,200);
      assert.equal(result.data.messages.length,pageSize);
      assert.deepEqual(result.data.olderCursor,{id:rows[pageSize-1].id,eventAt:cursorTime});
      assert.equal(result.data.messages[0].id,rows[pageSize-1].id);
      const query=new URL(h.calls.at(-1).url).searchParams;
      assert.equal(query.get('lead_id'),'eq.'+LEAD);
      assert.equal(query.get('kind'),'neq.protocol');
      assert.equal(query.get('order'),'event_at.desc,id.desc');
      assert.equal(query.get('limit'),String(pageSize+1));
    }finally{h.restore()}
  }
});

test('histórico anterior desempata no mesmo horário e permanece limitado ao contato autorizado',async()=>{
  const h=harness(BRUNO,'messages',LEAD,{messageRows:[messageWithId(2),messageWithId(1)]}),result=mockRes();
  Object.assign(h.request.query,{before_id:messageWithId(3).id,before_at:cursorTime});
  try{
    await handler(h.request,result);
    assert.equal(result.statusCode,200);
    assert.equal(result.data.olderCursor,null);
    assert.deepEqual(result.data.messages.map(row=>row.id),[messageWithId(1).id,messageWithId(2).id]);
    const query=new URL(h.calls.at(-1).url).searchParams;
    assert.equal(query.get('lead_id'),'eq.'+LEAD);
    assert.equal(query.get('or'),'(event_at.lt.'+cursorTime+',and(event_at.eq.'+cursorTime+',id.lt.'+messageWithId(3).id+'))');
  }finally{h.restore()}
});

test('histórico anterior recusa cursores inválidos e contas fora da diretoria',async()=>{
  for(const [user,query,status] of [
    [BRUNO,{before_id:messageWithId(3).id},400],
    [BRUNO,{before_at:cursorTime,before_id:'invalid'},400],
    [BRUNO,{before_at:['2026-12-01'],before_id:messageWithId(3).id},400],
    [THIAGO,{before_at:cursorTime,before_id:messageWithId(3).id},403],
  ]){
    const h=harness(user,'messages',LEAD),result=mockRes();
    Object.assign(h.request.query,query);
    try{
      await handler(h.request,result);
      assert.equal(result.statusCode,status);
      assert.ok(!h.calls.some(call=>call.url.includes('crm_pilot_messages')));
    }finally{h.restore()}
  }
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

test('trocar o filtro de consultor fecha somente uma conversa de outra carteira',()=>{
  const teamSource=html.slice(html.indexOf('function renderConversationTeam('),html.indexOf('const conversationNames='));
  const filterListener=html.split('\n').find(line=>line.startsWith("$('conversation-filter').addEventListener('change'"));
  const openListener=html.slice(html.indexOf("$('open-filtered').addEventListener"),html.indexOf('\nload();\n</script>'));
  const control=value=>({value,listeners:{},addEventListener(event,callback){this.listeners[event]=callback}});
  const filter=control(''), consultantFilter=control(''), open=control('');
  const team={buttons:[],replaceChildren(...buttons){this.buttons=buttons;}};
  const ownerA={id:'a',full_name:'Consultora A'};
  const ownerB={id:'b',full_name:'Consultora B'};
  const lead={id:LEAD,owner_consultant_id:ownerA.id};
  const init=new Function('$','node','consultants','leads',`
    let selectedLead=leads[0].id, view='conversations';
    let closes=0, renders=0;
    function clearMasterConversation(){selectedLead=null;closes++;}
    function renderConversations(){renders++;}
    function setView(next){view=next;if(next==='conversations')renderConversations();}
    ${teamSource}
    ${filterListener}
    ${openListener}
    renderConversationTeam();
    return {get selected(){return selectedLead;},get closes(){return closes;},get renders(){return renders;},
      reopen(){selectedLead=leads[0].id;},goToTeam(){setView('consultants');}};
  `);
  const fields={'conversation-filter':filter,'consultant-filter':consultantFilter,'open-filtered':open,'conversation-team':team};
  const state=init(id=>fields[id],()=>({setAttribute(){}}),[ownerA,ownerB],[lead]);
  team.buttons[1].onclick();
  assert.equal(filter.value,ownerA.id);
  assert.equal(state.selected,LEAD);
  team.buttons[0].onclick();
  assert.equal(filter.value,'');
  assert.equal(state.selected,LEAD);

  team.buttons[2].onclick();
  assert.equal(filter.value,ownerB.id);
  assert.equal(state.selected,null);
  assert.equal(state.closes,1);

  state.reopen();
  filter.listeners.change({target:filter});
  assert.equal(state.selected,null);
  assert.equal(state.closes,2);
  assert.equal(state.renders,4);

  state.reopen();
  state.goToTeam();
  consultantFilter.value=ownerB.id;
  open.listeners.click();
  assert.equal(filter.value,ownerB.id);
  assert.equal(state.selected,null);
  assert.equal(state.closes,3);
  assert.equal(state.renders,5);
});

test('Master limpa o histórico ao perder acesso ou trocar de conta',async t=>{
  const loader=html.slice(html.indexOf('function clearMasterConversation(){'),html.indexOf("document.querySelectorAll('[data-view]').forEach"));
  const disposeMedia=html.slice(html.indexOf('function disposeMasterMedia(){'),html.indexOf('function setView('));
  const auth=html.slice(html.indexOf('let lastMasterUser='),html.indexOf("$('calendar-owner').addEventListener"));
  const history=html.slice(html.indexOf('function showHistoryControls('),html.indexOf("$('master-load-older').addEventListener"));
  const execution=html.slice(html.indexOf('let dayExecutionRecords='),html.indexOf('function renderDayExecutionDetails('));
  const elements=new Map();
  const audio={paused:false,pause(){this.paused=true}};
  const video={paused:false,pause(){this.paused=true}};
  const $=id=>{
    if(!elements.has(id))elements.set(id,{textContent:'',hidden:false,disabled:false,
      replaceChildren(){this.textContent=''},removeAttribute(){},
      querySelectorAll(selector){return id==='messages'&&selector==='audio,video'?[audio,video]:[]}});
    return elements.get(id);
  };
  let resolveSummary;
  const pendingSummary=new Promise(resolve=>{resolveSummary=resolve});
  let onAuthChange;
  const revoked=[];
  const getMasterState=new Function('$','sb','api','URL',`
    let consultants=[{}],leads=[{}],selectedLead='lead',partial=false,requestCounter=0;
    let activeConversation={lead:{id:'lead'},req:0,historyKey:'loaded',history:[],olderCursor:{id:'older',eventAt:'2026-12-01T12:00:00Z'}};
    let masterSessionVersion=0,dayFolder='todos';
    let calendarDay='',globalContact='client',globalLabel='Cliente',view='overview',openGlobalOnEntry=null;
    const conversationNames=new Map([['lead','Cliente']]);
    const mediaUrls=new Map([['message','blob:fixture']]);
    let mediaDownloadController=new AbortController();
    const noop=()=>{},musePanel={reset:()=>$('muse-qualification').replaceChildren()};
    const assignmentPanel={reset:()=>$('muse-assignment').replaceChildren()};
    const accessPanel={reset:()=>$('access').replaceChildren()};
    const renderCrmReturnStatus=noop,calendarToday=noop,clearGlobalActivity=noop,resetListings=noop;
    const setView=noop,populateFilters=noop,renderSummary=noop,renderConversations=noop,renderTeamDay=noop,renderCalendar=noop;
    ${disposeMedia}
    ${loader}
    ${history}
    ${execution}
    ${auth}
    return {load,refreshConversation,loadOlderMasterMessages,loadDayExecution,get leads(){return leads},get activeConversation(){return activeConversation},get mediaSignal(){return mediaDownloadController.signal}};
  `);
  const master=getMasterState($,{auth:{onAuthStateChange(callback){onAuthChange=callback}}},
    ()=>pendingSummary,{revokeObjectURL:url=>revoked.push(url)});
  $('messages').textContent='Histórico da conta anterior';
  $('muse-qualification').textContent='Qualificação da conta anterior';
  $('access').textContent='Acessos da conta anterior';
  const session=id=>({user:{id}});
  onAuthChange('INITIAL_SESSION',session('primeira'));
  const firstLoad=master.load();
  const mediaSignal=master.mediaSignal;
  onAuthChange('TOKEN_REFRESHED',session('primeira'));
  assert.equal($('master-data').hidden,false);
  onAuthChange('SIGNED_IN',session('segunda'));
  assert.equal($('master-data').hidden,true);
  assert.ok(audio.paused&&video.paused,'mídia da sessão anterior deve pausar ao ser descartada');
  assert.equal($('messages').textContent,'');
  assert.equal($('muse-qualification').textContent,'');
  assert.equal($('access').textContent,'');
  assert.equal(master.activeConversation,null);
  assert.equal(mediaSignal.aborted,true);
  assert.deepEqual(revoked,['blob:fixture']);
  resolveSummary({consultants:[{}],leads:[{}]});
  await firstLoad;
  assert.deepEqual(master.leads,[]);
  assert.equal($('master-data').hidden,true);
  onAuthChange('SIGNED_OUT',null);
  assert.equal($('master-login').hidden,false);

  await t.test('recusa nos retornos do dia limpa a carteira e uma falha temporária permite nova tentativa',async()=>{
    for(const code of [401,403,503]){
      elements.clear();
      revoked.length=0;
      const instance=getMasterState($,{auth:{onAuthStateChange(){}}},async path=>{
        assert.equal(path,'/api/crm-master?view=return-execution');
        throw Object.assign(Error('Retornos indisponíveis para o teste'),{status:code});
      },{revokeObjectURL:url=>revoked.push(url)});
      $('messages').textContent='Histórico carregado';
      $('day-execution-done').textContent='Retorno da conta anterior';
      await instance.loadDayExecution();
      if(code===503){
        assert.equal($('master-data').hidden,false);
        assert.equal($('messages').textContent,'Histórico carregado');
        assert.equal(instance.leads.length,1);
        assert.deepEqual(revoked,[]);
      }else{
        assert.equal($('master-data').hidden,true);
        assert.equal($('nav').hidden,true);
        assert.equal($('messages').textContent,'');
        assert.equal($('day-execution-done').textContent,'');
        assert.equal($('master-login').hidden,code!==401);
        assert.deepEqual(instance.leads,[]);
        assert.deepEqual(revoked,['blob:fixture']);
      }
    }
  });

  await t.test('recusas do histórico atual e da página anterior retiram o acesso imediatamente',async()=>{
    for(const [operation,code] of [['refreshConversation',401],['loadOlderMasterMessages',403]]){
      elements.clear();
      revoked.length=0;
      const denied=getMasterState($,{auth:{onAuthStateChange(){}}},async()=>{
        throw Object.assign(Error('Acesso recusado para o teste'),{status:code});
      },{revokeObjectURL:url=>revoked.push(url)});
      $('messages').textContent='Histórico carregado';
      const signal=denied.mediaSignal;
      await denied[operation](denied.activeConversation);
      assert.equal($('messages').textContent,'');
      assert.equal($('master-data').hidden,true);
      assert.equal($('master-login').hidden,code!==401);
      assert.equal(signal.aborted,true);
      assert.deepEqual(revoked,['blob:fixture']);
    }
  });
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
  const count=new Function(checklist+'\n'+source+';return countPendingContacts;')();
  const leads=[THIAGO,MARKETING,'sem-pendencias'].map(owner_consultant_id=>({owner_consultant_id}));
  const newer={...leads[0],last_message_at:'2026-12-04T14:00:00Z'};
  const oldest={...leads[0],last_message_at:'2026-12-05T14:00:00Z',reply_pending_since:'2026-11-27T14:00:00Z',reply_wait_partial:true};
  const answered={...leads[0],last_message_at:'2026-11-01T14:00:00Z'};
  const result=count([
    {lead:newer,folders:['resposta','prioridade','atrasado','prioridades','todos']},
    {lead:oldest,folders:['resposta','prioridade','prioridades','todos']},
    {lead:answered,folders:['aguardando']},
    {lead:leads[1],folders:['proposta','todos']}
  ],leads);
  assert.deepEqual(result.get(THIAGO),{pending:2,replies:2,overdue:1,oldestReplyAt:Date.parse(oldest.reply_pending_since),replyWaitPartial:true});
  assert.deepEqual(result.get(MARKETING),{pending:1,replies:0,overdue:0,oldestReplyAt:null,replyWaitPartial:false});
  assert.deepEqual(result.get('sem-pendencias'),{pending:0,replies:0,overdue:0,oldestReplyAt:null,replyWaitPartial:false});
  assert.equal(result.has('sem-carteira'),false);
});

test('Master mantém a espera anterior à última entrada e sinaliza o limite do histórico consultado',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const {portfolio,tasks}=new Function('unread',`${checklist}\n${source};return {portfolio:crmPortfolioActivity,tasks:getTeamDayTasks};`)(()=>false);
  const now=Date.parse('2026-12-04T15:00:00Z');
  const event=(minutes,direction='entrada')=>({direction,event_at:new Date(now-minutes*60000).toISOString()});
  const lead={source:'zapi',owner_consultant_id:THIAGO,stage:'novo'};
  const data=portfolio([
    {...lead,id:'long',latest_activity:[event(2),event(65),event(80,'saida'),event(120)]},
    {...lead,id:'medium',latest_activity:[event(45)]},
    {...lead,id:'limited',latest_activity:Array.from({length:50},(_,i)=>event(6+i))}
  ]);
  assert.equal(data.find(contact=>contact.id==='long').last_message_at,event(2).event_at);
  const rows=tasks(data,'2026-12-04',THIAGO,now);
  assert.deepEqual(rows.map(row=>row.lead.id),['long','limited','medium']);
  assert.ok(rows[0].reasons.includes('Resposta pendente há 1 h'));
  assert.ok(rows[1].reasons.includes('Resposta pendente há pelo menos 55 min'));
  assert.ok(rows.every(row=>row.folders.includes('prioridade')));
});

test('Master reúne respostas prioritárias e retornos vencidos sem repetir contatos',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',checklist+'\n'+source+';return getTeamDayTasks;')(()=>false);
  const now=Date.parse('2026-12-04T15:00:00Z');
  const lead={owner_consultant_id:THIAGO,stage:'proposta',crm_last_message_direction:'entrada',last_message_at:'2026-12-04T14:45:00Z'};
  const rows=tasks([
    {...lead,id:'ambos',next_contact_on:'2026-12-03'},
    {...lead,id:'apenas-retorno',crm_last_message_direction:'saida',next_contact_on:'2026-12-03'},
    {...lead,id:'recente',last_message_at:'2026-12-04T14:45:01Z',next_contact_on:'2026-12-04'},
    {...lead,id:'encerrado',stage:'ganho',next_contact_on:'2026-12-03'},
    {...lead,id:'outra-carteira',owner_consultant_id:MARKETING}
  ],'2026-12-04',THIAGO,now);
  assert.deepEqual(rows.filter(row=>row.folders.includes('prioridades')).map(row=>row.lead.id),['ambos','apenas-retorno']);
  assert.ok(rows.find(row=>row.lead.id==='ambos').reasons.includes('Resposta pendente há 15 min'));
  assert.ok(rows.find(row=>row.lead.id==='recente').reasons.includes('Possível resposta pendente há 14 min'));
});

test('Master destaca proposta sem resposta pelo mesmo critério da fila do consultor',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',checklist+'\n'+source+';return getTeamDayTasks;')(()=>false);
  const now=Date.parse('2026-12-04T15:00:00Z');
  const proposal={stage:'proposta',owner_consultant_id:THIAGO,crm_last_message_direction:'saida',last_message_at:'2026-12-02T15:00:00Z'};
  const rows=tasks([proposal,{...proposal,last_message_at:'2026-12-02T15:01:00Z'},
    {...proposal,crm_last_message_direction:'entrada'},{...proposal,next_contact_on:'2026-12-06'},
    {...proposal,stage:'negociacao'}],'2026-12-04',THIAGO,now);
  assert.deepEqual(rows.filter(row=>row.folders.includes('propostaSemResposta')).map(row=>row.lead),[proposal]);
});

test('Master inclui cada lead novo da Muse nas pendências da carteira responsável',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const now=Date.parse('2026-12-12T15:00:00Z');
  const base={owner_consultant_id:THIAGO,source:'muse',stage:'novo',created_at:'2026-12-12T14:30:00Z'};
  const contacts=[
    {...base,id:'novo',next_contact_on:'2026-12-12'},
    {...base,id:'teste',is_test:true,display_name:'Qualificação de ensaio'},
    {...base,id:'atendido',stage:'em_atendimento'},
    {...base,id:'com-mensagem',last_message_at:'2026-12-12T14:45:00Z'},
    {...base,id:'outro',owner_consultant_id:MARKETING}
  ];
  const dayTasks=new Function('leads','unread','now',checklist+'\n'+museLeadHelpers+'\n'+source+
    ';return getTeamDayTasks(businessLeads(),"2026-12-12",leads[0].owner_consultant_id,now);')(contacts,()=>false,now);
  const pending=dayTasks.filter(task=>task.folders.includes('novos-muse'));
  assert.deepEqual(pending.map(task=>task.lead.id),['novo']);
  assert.ok(pending[0].folders.includes('todos'));
  assert.ok(pending[0].folders.includes('retornoHoje'));
  assert.equal(pending[0].folders.includes('prospeccao'),false);
});


test('Master mantém o atendimento do dia mesmo quando a última mensagem é do cliente',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',checklist+'\n'+source+';return getTeamDayTasks;')(()=>false);
  const base={stage:'negociacao',owner_consultant_id:THIAGO,crm_last_message_direction:'entrada',last_message_at:'2026-12-05T15:00:00Z'};
  const rows=tasks([
    {...base,id:'replied',latest_outgoing:[{event_at:'2026-12-05T03:00:00Z'}]},
    {...base,id:'older',latest_outgoing:[{event_at:'2026-12-05T02:59:59Z'}]},
    {...base,id:'incoming',latest_outgoing:[]},
    {...base,id:'closed',stage:'ganho',latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
    {...base,id:'other',owner_consultant_id:MARKETING,latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
  ],'2026-12-05',THIAGO,Date.parse('2026-12-05T16:00:00Z'));
  assert.deepEqual(rows.filter(row=>row.folders.includes('atendidos')).map(row=>row.lead.id),['replied','closed']);
  assert.ok(rows.find(row=>row.lead.id==='replied').folders.includes('resposta'));
});

test('consulta Master limita os dados do atendimento à data do último envio por lead',async()=>{
  const h=harness(BRUNO),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    const query=new URL(h.calls.find(call=>call.url.includes('/crm_pilot_leads?')).url).searchParams;
    assert.match(query.get('select'),/latest_outgoing:crm_pilot_messages!crm_pilot_messages_lead_id_fkey\(event_at\)/);
    assert.equal(query.get('owner_consultant_id'),'in.('+THIAGO+')');
    assert.equal(query.get('latest_outgoing.source'),'eq.zapi');
    assert.equal(query.get('latest_outgoing.direction'),'eq.saida');
    assert.equal(query.get('latest_outgoing.kind'),'not.in.(protocol,reaction,unknown)');
    assert.equal(query.get('latest_outgoing.order'),'event_at.desc');
    assert.equal(query.get('latest_outgoing.limit'),'1');
    assert.match(query.get('select'),/latest_activity:crm_pilot_messages!crm_pilot_messages_lead_id_fkey\(event_at,direction\)/);
    assert.equal(query.get('latest_activity.source'),'eq.zapi');
    assert.equal(query.get('latest_activity.kind'),'not.in.(protocol,reaction,unknown)');
    assert.equal(query.get('latest_activity.order'),'event_at.desc,id.desc');
    assert.equal(query.get('latest_activity.limit'),'50');
  }finally{h.restore()}
});

test('Master filtra retornos vencidos por consultor e exclui os de hoje',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',checklist+'\n'+source+';return getTeamDayTasks;')(()=>false);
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

test('relatório do dia diferencia consulta em andamento, dados parciais, falha e zero retornos',async()=>{
  const loading=html.slice(html.indexOf('function summarizeDayExecution('),html.indexOf('function renderDayExecutionDetails('));
  const cards=html.slice(html.indexOf('function renderDayExecution(owner'),html.indexOf('function renderDayWorkload('));
  const node=(tag,text)=>({tag,text,children:[],setAttribute(){},append(...children){this.children.push(...children)},
    replaceChildren(...children){this.children=children}});
  const elements=new Map();
  const select=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id)};
  let finish;
  const load=new Function('$','node','api',`
    const consultants=[{id:'consultant',full_name:'Consultor fictício'}];
    const view='team-day',partial=false;
    const renderDayExecutionDetails=()=>{},clearDeniedMaster=()=>false;
    ${loading}
    ${cards}
    function renderTeamDay(){renderDayExecution('',dayExecutionRecords,new Map());}
    return loadDayExecution;
  `)(select,node,()=>new Promise((resolve,reject)=>{finish={resolve,reject}}));
  const notice=()=>select('day-execution-status').textContent;
  const card=()=>select('day-execution').children[0].children.map(child=>child.text).join(' ');

  let pending=load();
  assert.match(notice(),/Consultando os retornos do dia/);
  finish.resolve({day:'2026-12-05',tasks:[{owner_consultant_id:'consultant'}],partial:true});
  await pending;
  assert.match(notice(),/dados parciais/);
  assert.match(card(),/Totais de retornos indisponíveis/);
  assert.doesNotMatch(card(),/retornos previstos/);

  pending=load();
  finish.reject(new Error('Falha temporária'));
  await pending;
  assert.match(notice(),/Clique em Atualizar/);
  assert.match(card(),/Totais de retornos indisponíveis/);
  assert.doesNotMatch(card(),/retornos previstos/);

  pending=load();
  finish.resolve({day:'2026-12-05',tasks:[],partial:false});
  await pending;
  assert.match(notice(),/Selecione um consultor/);
  assert.match(card(),/0 retornos previstos/);
  assert.match(card(),/Nenhum retorno agendado para hoje/);

  const older=load();
  const finishOlder=finish;
  pending=load();
  finishOlder.resolve({day:'2026-12-05',tasks:[],partial:false});
  await older;
  assert.match(notice(),/totais exibidos são da última consulta concluída/);
  assert.match(card(),/0 retornos previstos/);
  finish.resolve({day:'2026-12-05',tasks:[{owner_consultant_id:'consultant',completed_at:'2026-12-05T15:00:00Z'}],partial:false});
  await pending;
  assert.match(notice(),/Selecione um consultor/);
  assert.match(card(),/1 retornos previstos · 1 feitos · 0 pendentes/);
});

test('abrir a fila de retornos atualiza a carteira antes de comparar agenda e execução',()=>{
  const source=html.slice(html.indexOf('function setView('),html.indexOf('let globalRequest='));
  const calls=[];
  const element={hidden:false,textContent:''};
  const open=new Function('$','document','calls',`
    let view='overview',listingRequest=0,globalRequest=0;
    const musePanel=null,assignmentPanel=null,routingPanel=null;
    function load(){calls.push('carteira');}
    function loadDayExecution(){calls.push('execução');}
    function loadBuilderProspecting(){}
    ${source}
    return setView;
  `)(()=>element,{querySelectorAll:()=>[]},calls);
  open('followup');
  open('team-day');
  assert.deepEqual(calls,['carteira','carteira']);
});

test('agenda da equipe usa as conclusões do relatório completo do dia',()=>{
  const grouping=html.slice(html.indexOf('function groupTeamReturns('),html.indexOf('const dayFolders='));
  const summary=html.slice(html.indexOf('function summarizeDayExecution('),html.indexOf('let dayExecutionRecords='));
  const agenda=html.slice(html.indexOf('function renderTeamReturns('),html.indexOf('function renderSummary('));
  const executionFilter=html.slice(html.indexOf('function commercialDayExecution('),html.indexOf('function renderTeamDay('));
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const leads=[
    {id:'due',owner_consultant_id:THIAGO,stage:'proposta',next_contact_on:today},
    {id:'test-muse',owner_consultant_id:THIAGO,stage:'proposta',next_contact_on:today,source:'muse',is_test:true}
  ];
  const maps=new Map();
  const node=(tag,text)=>({tag,text,children:[],append(...children){this.children.push(...children)},
    replaceChildren(...children){this.children=children}});
  const $=id=>{if(!maps.has(id))maps.set(id,node('div'));return maps.get(id)};
  const render=new Function('$','leads','consultant','node','dayExecutionDay','dayExecutionRecords','dayExecutionNotice','dayExecutionLoading',`
    const consultants=[{id:consultant,full_name:'Consultor fictício'}],partial=false;
    const td=text=>node('td',text),fillTable=(id,rows)=>$(id).replaceChildren(...rows);
    const clientName=lead=>lead.id,consultantName=()=>consultants[0].full_name;
    ${museLeadHelpers}
    ${grouping}
    ${summary}
    ${executionFilter}
    ${agenda}
    renderTeamReturns();
  `);
  const columns=()=>$('team-day-table').children[0].children.map(cell=>cell.text);
  const records={[THIAGO]:[
    {lead_id:'due',completed_at:'horário registrado'},
    {lead_id:'outro-retorno',completed_at:null},
    {lead_id:'test-muse',completed_at:'horário registrado'}
  ]};
  render($,leads,THIAGO,node,today,records,'');
  assert.deepEqual(columns(),['Consultor fictício',1,0,1,1,'50%']);
  render($,leads,THIAGO,node,today,records,'Consultando os retornos do dia…',true);
  assert.deepEqual(columns().slice(-2),[1,'50%']);
  assert.match($('team-day-note').textContent,/totais exibidos são da última consulta concluída/);
  render($,leads,THIAGO,node,today,{[THIAGO]:[]},'');
  assert.deepEqual(columns().slice(-2),[0,'—']);
  render($,leads,THIAGO,node,today,null,'O relatório recebeu dados parciais.');
  assert.deepEqual(columns().slice(-2),['—','—']);
  assert.match($('team-day-note').textContent,/dados parciais/);
  render($,leads,THIAGO,node,'2026-01-01',records,'Execução indisponível para a data atual.');
  assert.deepEqual(columns().slice(-2),['—','—']);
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

test('lista do Master diferencia conversa não lida de espera pelo cliente',()=>{
  const unread=html.slice(html.indexOf('const unread='),html.indexOf('const consultantName='));
  const list=html.slice(html.indexOf('const conversationClock='),html.indexOf('let activeConversation='));
  const at=new Date(Date.now()-60000).toISOString();
  const old=new Date(Date.now()-86400000).toISOString();
  const leads=[
    {id:'unread',stage:'novo',last_message_at:at,crm_last_message_direction:'entrada'},
    {id:'read',stage:'novo',last_message_at:at,last_read_at:at,crm_last_message_direction:'entrada'},
    {id:'waiting',stage:'proposta',last_message_at:old,crm_last_message_direction:'saida'},
    {id:'recent',stage:'novo',last_message_at:at,crm_last_message_direction:'saida'},
    {id:'closed',stage:'ganho',last_message_at:old,crm_last_message_direction:'saida'},
    {id:'empty',stage:'novo',last_message_at:null}
  ];
  const elements=new Map();
  const node=(tag,text)=>({tag,text,children:[],setAttribute(){},append(...children){this.children.push(...children)},
    replaceChildren(...children){this.children=children}});
  const $=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id)};
  new Function('$','leads','node',`
    const renderConversationTeam=()=>{},filtered=()=>leads,labels={},selectedLead=null;
    const hasClientName=()=>true,clientName=lead=>lead.id,consultantName=()=> 'Consultor fictício';
    ${museLeadHelpers}
    ${unread}
    ${list}
    renderConversations();
  `)($,leads,node);
  const rows=$('conversation-list').children;
  assert.match(rows[0].children.at(-1).text,/^Não lida/);
  assert.match(rows[1].children.at(-1).text,/^Última mensagem/);
  assert.match(rows[2].children.at(-1).text,/^Aguardando cliente/);
  assert.match(rows[3].children.at(-1).text,/^Aguardando cliente · envio recente/);
  assert.doesNotMatch(rows[4].children.at(-1).text,/Aguardando cliente/);
  assert.equal(rows[5].children.length,2);
});

test('histórico do Master identifica mídia enviada e cartões de contato sem download',()=>{
  const source=html.slice(html.indexOf('function renderConversationHistory('),html.indexOf('async function refreshConversation('));
  const node=(tag,text,cls)=>({tag,text,cls,children:[],append(...items){this.children.push(...items)}});
  const list={children:[],insertBefore(item,ref){this.children.splice(ref?this.children.indexOf(ref):this.children.length,0,item)}};
  const render=new Function('$','node','conversationClock',`${checklist}
${source}
return renderConversationHistory;`)(
    ()=>list,node,{format:()=> '10:30'}
  );
  const event_at='2026-10-30T13:30:00Z';
  render({lead:{id:LEAD},req:1,nodes:new Map(),historyKey:null},[
    {id:'card-out',direction:'saida',kind:'contact',body:null,event_at},
    {id:'video-out',direction:'saida',kind:'video',media_name:'video-ficticio.mp4',event_at},
    {id:'image-in',direction:'entrada',kind:'image',event_at}
  ]);
  assert.deepEqual(list.children[0].children.map(child=>child.text),['Consultor · 10:30','Cartão de contato enviado']);
  assert.match(list.children[1].children[1].text,/Vídeo enviado.*video-ficticio\.mp4/);
  assert.equal(list.children[1].children[2].text,'Abrir mídia');
  assert.match(list.children[2].children[1].text,/Imagem recebida/);
});

test('Master pausa e libera a mídia do cartão removido sem interromper o vídeo que continua no histórico',()=>{
  const viewers=html.slice(html.indexOf('function masterMediaElement('),html.indexOf('function disposeMasterMedia('));
  const pause=html.slice(html.indexOf('function pauseMasterMedia('),html.indexOf('function setView('));
  const history=html.slice(html.indexOf('function renderConversationHistory('),html.indexOf('async function refreshConversation('));
  const list={children:[],insertBefore(item,ref){this.children.splice(ref?this.children.indexOf(ref):this.children.length,0,item)}};
  function node(tag,text,cls){
    const children=[];
    return {tag,text,cls,children,append(...items){children.push(...items)},querySelectorAll(){return children.filter(item=>item.tag==='video')},remove(){list.children.splice(list.children.indexOf(this),1)}};
  }
  const mediaUrls=new Map(),revoked=[];
  const render=new Function('$','node','conversationClock','mediaUrls','URL',`${checklist}\n${viewers}\n${pause}\n${history}\nreturn renderConversationHistory;`)(
    ()=>list,node,{format:()=> '10:30'},mediaUrls,{revokeObjectURL:url=>revoked.push(url)}
  );
  const conversation={lead:{id:LEAD},req:1,nodes:new Map(),historyKey:null};
  const oldVideo={id:'video-antigo',direction:'entrada',kind:'video'};
  const currentVideo={id:'video-atual',direction:'entrada',kind:'video'};
  render(conversation,[oldVideo,currentVideo]);
  const [oldCard,currentCard]=list.children;
  const oldPlayer={tag:'video',paused:false,pause(){this.paused=true}};
  const currentPlayer={tag:'video',paused:false,pause(){this.paused=true}};
  oldCard.append(oldPlayer);
  currentCard.append(currentPlayer);
  mediaUrls.set(oldCard,'blob:video-antigo');
  mediaUrls.set(currentCard,'blob:video-atual');

  render(conversation,[currentVideo,{id:'new',direction:'entrada',kind:'text',body:'Mensagem fictícia'}]);
  assert.equal(list.children[0],currentCard);
  assert.equal(oldPlayer.paused,true);
  assert.equal(currentPlayer.paused,false);
  assert.deepEqual(revoked,['blob:video-antigo']);
  assert.deepEqual([...mediaUrls],[[currentCard,'blob:video-atual']]);
});

test('Master conta somente última mensagem recebida sem leitura registrada',()=>{
  const source=html.slice(html.indexOf('const unread='),html.indexOf('const consultantName='));
  const unread=new Function(source+';return unread;')();
  const lead={last_message_at:'2026-12-08T10:30:00Z'};
  assert.equal(unread({...lead,crm_last_message_direction:'entrada'}),true);
  assert.equal(unread({...lead,crm_last_message_direction:'saida'}),false);
  assert.equal(unread({...lead,crm_last_message_direction:'entrada',last_read_at:lead.last_message_at}),false);
  assert.equal(unread({...lead,crm_last_message_direction:'entrada',last_read_at:'2026-12-08T10:20:00Z'}),true);
  assert.equal(unread({...lead,last_message_at:'invalid',crm_last_message_direction:'entrada'}),false);
});

function renderMasterSummary(portfolio){
  const outputs=new Map();
  const $=id=>{
    if(!outputs.has(id))outputs.set(id,{replaceChildren(){}});
    return outputs.get(id);
  };
  const activity=html.slice(html.indexOf('const activityHours='),html.indexOf('function normalizeContactSearch('));
  const summary=html.slice(html.indexOf('function renderSummary(){'),html.indexOf('function renderConversationTeam('));
  const readStatus=html.slice(html.indexOf('const unread='),html.indexOf('const consultantName='));
  new Function('$','portfolio',`
    ${checklist}
    const leads=crmPortfolioActivity(portfolio);
    const consultants=[],view='overview',partial=false,labels={};
    const noop=()=>{};
    const count=(rows,stage)=>rows.filter(row=>row.stage===stage).length;
    const node=()=>({append:noop});
    ${readStatus}
    const td=()=>({append:noop});
    const fillTable=noop,renderTeamReturns=noop,consultantName=noop,clientName=noop;
    const groupTeamReturns=()=>({overdue:[],due:[]});
    ${museLeadHelpers}
    ${activity}
    ${summary}
    renderSummary();
  `)($,portfolio);
  return $;
}

test('o indicador de inatividade concorda com as listas e exige uma data de movimentação',()=>{
  const atTime=days=>new Date(Date.now()-days*86400000).toISOString();
  const $=renderMasterSummary([
    {stage:'novo',last_message_at:null},
    {stage:'novo',last_message_at:'inválido'},
    {stage:'novo',last_message_at:atTime(0.5)},
    {stage:'novo',last_message_at:atTime(4)},
    {stage:'novo',last_message_at:atTime(8)},
    {stage:'ganho',last_message_at:atTime(9)}
  ]);
  assert.match($('overview-activity').textContent,/2 contato\(s\) ativos sem movimentação/);
  assert.equal($('fu72-count').textContent,1);
  assert.equal($('fu168-count').textContent,1);
});

test('indicadores do Master usam a última mensagem comercial quando a atividade gravada diverge',()=>{
  const atTime=days=>new Date(Date.now()-days*86400000).toISOString();
  const base={source:'zapi',stage:'novo',crm_last_message_direction:'entrada',last_message_at:atTime(9)};
  const $=renderMasterSummary([
    {...base,latest_activity:[{event_at:atTime(4),direction:'saida'}]},
    {...base,crm_last_message_direction:'saida',latest_activity:[{event_at:atTime(1.5),direction:'entrada'}]},
    {...base,latest_activity:[]}
  ]);
  assert.equal($('kpi-unread').textContent,1);
  assert.match($('overview-activity').textContent,/1 contato\(s\) ativos sem movimentação/);
  assert.equal($('fu24-count').textContent,1);
  assert.equal($('fu72-count').textContent,1);
  assert.equal($('fu168-count').textContent,0);
});

test('o cartão Propostas e negociação soma as duas etapas da carteira',()=>{
  const $=renderMasterSummary([
    {stage:'proposta'},{stage:'negociacao'},{stage:'negociacao'},
    {stage:'orcamento_a_elaborar'},{stage:'ganho'},{stage:'perdido'},{stage:'novo'}
  ]);
  assert.equal($('kpi-proposals').textContent,3);
  assert.equal($('kpi-won').textContent,1);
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
  const h=harness(BRUNO,'global-listings',undefined,{listingRows:rows});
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
