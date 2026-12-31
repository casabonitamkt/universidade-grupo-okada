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
test('Master exibe a data e o selo de resposta com base na última mensagem comercial',async()=>{
  let now=Date.parse('2026-12-24T15:00:00Z');
  const FixedDate=class extends Date {static now(){return now;}};
  const recentRaw='2026-12-24T14:59:00Z';
  const zappy={source:'zapi',stage:'negociacao',owner_consultant_id:THIAGO,last_message_at:recentRaw};
  const row=(id,event_at,direction='saida')=>({...zappy,id,display_name:id,
    commercial_message:event_at?[{event_at,direction}]:[]});
  const rows=[
    row('antiga','2026-12-24T14:40:00Z'),
    row('recente','2026-12-24T14:55:00Z'),
    row('recebida','2026-12-24T14:58:00Z','entrada'),
    row('tecnica',null),
    {id:'muse',display_name:'muse',source:'muse',created_at:'2026-12-24T14:00:00Z'}
  ];
  const h=harness(BRUNO,'summary',undefined,[],rows),response=mockRes();
  try{
    await handler(h.request,response);
    assert.equal(response.statusCode,200);
  }finally{h.restore();}
  const contacts=response.data.leads;
  const legacy={...zappy,id:'legado',display_name:'legado',crm_last_message_direction:'saida'};
  const element={replaceChildren(...children){this.children=children;}};
  const node=(tag,text,cls)=>({tag,text,cls,children:[],setAttribute(){},
    append(...children){this.children.push(...children);}});
  const timing=html.slice(html.indexOf('const businessLeads='),html.indexOf('const node='));
  const conversation=html.slice(html.indexOf('const conversationClock='),html.indexOf('let activeConversation='));
  const render=new Function('contacts','element','node','Date',`
    const $=()=>element, filtered=()=>contacts, labels={}, selectedLead=null;
    const renderConversationTeam=()=>{}, isTestLead=()=>false, hasClientName=()=>true;
    const clientName=lead=>lead.display_name, consultantName=()=> 'Consultora fictícia';
    ${timing}
    ${conversation}
    return renderConversations;
  `)([...contacts,legacy],element,node,FixedDate);
  const descriptions=id=>element.children.find(card=>card.children[0].text===id).children.map(child=>child.text);
  render();
  assert.match(descriptions('antiga').at(-1),/Última mensagem.*11:40:00/);
  assert.match(descriptions('recente').at(-1),/Respondido há pouco.*11:55:00/);
  assert.match(descriptions('recebida').at(-1),/Última mensagem.*11:58:00/);
  assert.equal(descriptions('tecnica').length,2);
  assert.match(descriptions('muse').at(-1),/Entrada da qualificação.*11:00:00/);
  assert.match(descriptions('legado').at(-1),/Respondido há pouco.*11:59:00/);

  now+=1000;
  render();
  assert.match(descriptions('recente').at(-1),/Última mensagem.*11:55:00/);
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
    else if(u.pathname==='/rest/v1/crm_pilot_leads')data=portfolioRows??[{id:LEAD,owner_consultant_id:THIAGO,display_name:'Cliente real',stage:'novo'}];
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
test('Master lê a marca de teste da carteira e a aplica aos indicadores',async()=>{
  const h=harness(BRUNO);
  try{
    await handler(h.request,mockRes());
    const portfolio=new URL(h.calls.find(call=>call.url.includes('/crm_pilot_leads?')).url);
    assert.ok(portfolio.searchParams.get('select').split(',').includes('is_test'));
  }finally{h.restore()}
  const definitions=html.split('\n').filter(line=>
    /^(const isMuseTest=|const isTestLead=|const businessLeads=)/.test(line)).join('\n');
  const leads=[
    {id:'regular',source:'zapi'},
    {id:'flagged',source:'muse',is_test:true,display_name:'Contato sem prefixo'},
    {id:'simulation',source:'simulador',is_test:true},
    {id:'legacy-test',source:'muse',display_name:'[TESTE MUSE] Contato antigo'}
  ];
  const filtered=new Function('leads',definitions+';return businessLeads();')(leads);
  assert.deepEqual(filtered.map(lead=>lead.id),['regular']);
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

test('Master mede respostas prioritárias pela última mensagem comercial e preserva a ordem de espera',async()=>{
  const base={stage:'negociacao',owner_consultant_id:THIAGO,last_message_at:'2026-12-19T14:58:00Z'};
  const row=(id,direction,event_at)=>({...base,id,crm_last_message_direction:direction,commercial_message:[{direction,event_at}]});
  const h=harness(BRUNO,'summary',undefined,[],[
    row('second','entrada','2026-12-19T14:40:00Z'),
    row('first','entrada','2026-12-19T14:30:00Z'),
    row('recent','entrada','2026-12-19T14:56:00Z'),
    {...base,id:'technical-only',crm_last_message_direction:'saida',commercial_message:[]}
  ]);
  try{
    const res=mockRes();
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
    const tasks=new Function('unread',source+';return getTeamDayTasks;')(()=>false);
    const rows=tasks(res.data.leads,'2026-12-19',THIAGO,Date.parse('2026-12-19T15:00:00Z'));
    assert.deepEqual(rows.filter(item=>item.priority).map(item=>item.lead.id),['first','second']);
    assert.ok(rows.some(item=>item.lead.id==='recent'&&item.folders.includes('resposta')&&!item.priority));
    assert.ok(!rows.some(item=>item.lead.id==='technical-only'));
    assert.equal(res.data.leads[0].last_message_at,base.last_message_at);

    const params=new URL(h.calls.at(-1).url).searchParams;
    assert.match(params.get('select'),/commercial_message:crm_pilot_messages\(direction,event_at\)/);
    assert.equal(params.get('commercial_message.source'),'eq.zapi');
    assert.equal(params.get('commercial_message.kind'),'not.in.(protocol,reaction,unknown)');
    assert.equal(params.get('commercial_message.order'),'event_at.desc,created_at.desc,id.desc');
    assert.equal(params.get('commercial_message.limit'),'1');
  }finally{h.restore()}
});


test('Master mantém o atendimento do dia mesmo quando a última mensagem é do cliente',()=>{
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',source+';return getTeamDayTasks;')(()=>false);
  const base={stage:'negociacao',owner_consultant_id:THIAGO,crm_last_message_direction:'entrada',last_message_at:'2026-12-05T15:00:00Z'};
  const rows=tasks([
    {...base,id:'replied',latest_outgoing:[{event_at:'2026-12-05T03:00:00Z'}]},
    {...base,id:'older',latest_outgoing:[{event_at:'2026-12-05T02:59:59Z'}]},
    {...base,id:'incoming',latest_outgoing:[]},
    {...base,id:'protocol-only',crm_last_message_direction:'saida',last_message_at:'2026-12-05T12:45:00Z',latest_outgoing:[]},
    {...base,id:'closed',stage:'ganho',latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
    {...base,id:'other',owner_consultant_id:MARKETING,latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
  ],'2026-12-05',THIAGO,Date.parse('2026-12-05T16:00:00Z'));
  assert.deepEqual(rows.filter(row=>row.folders.includes('atendidos')).map(row=>row.lead.id),['replied','closed']);
  assert.ok(rows.find(row=>row.lead.id==='replied').folders.includes('resposta'));
});

test('Master usa atividade comercial no Follow-up e mantém contatos só com eventos técnicos na prospecção',()=>{
  const now='2026-12-23T14:00:00Z';
  class FixedDate extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return Date.parse(now);}
  }
  const contacts=[
    {id:'technical',display_name:'Só evento técnico',source:'zapi',stage:'novo',
      last_message_at:'2026-12-17T14:00:00Z',crm_last_commercial_message_at:null},
    {id:'conversation',display_name:'Última mensagem há quatro dias',source:'zapi',stage:'novo',
      last_message_at:'2026-12-23T13:00:00Z',crm_last_commercial_message_at:'2026-12-19T14:00:00Z'},
    {id:'muse',display_name:'Qualificação de teste',source:'muse',stage:'novo',
      created_at:'2026-12-22T08:00:00Z',crm_last_commercial_message_at:null}
  ].map(lead=>({...lead,owner_consultant_id:THIAGO}));
  const elements={};
  const timing=html.match(/^const (?:leadActivity|followUpActivity|activityHours)=.*$/gm).join('\n');
  const summary=html.slice(html.indexOf('function renderSummary()'),html.indexOf('function renderConversationTeam'));
  new Function('contacts','elements','Date',`
    const node=(tag,text)=>({textContent:text,style:{},children:[],append(...children){this.children.push(...children)},
      replaceChildren(...children){this.children=children}});
    const $=id=>elements[id]??=node('div','');
    const td=text=>node('td',text),fillTable=()=>{},renderTeamReturns=()=>{},renderGoalsProgress=()=>{};
    const consultants=[],labels={},view='overview',partial=false;
    const businessLeads=()=>contacts,unread=()=>false,count=(items,stage)=>items.filter(l=>l.stage===stage).length;
    const groupTeamReturns=()=>({overdue:[],due:[]}),clientName=lead=>lead.display_name,consultantName=()=> 'Consultora fictícia';
    ${timing}
    ${summary}
    renderSummary();
  `)(contacts,elements,FixedDate);
  assert.match(elements['overview-activity'].textContent,/1 contato\(s\) ativos sem movimentação/);
  assert.equal(elements['fu72-count'].textContent,1);
  assert.equal(elements.fu72.children[0].children[0].textContent,'Última mensagem há quatro dias');
  assert.match(elements.fu72.children[0].children[1].textContent,/19\/12\/2026/);
  assert.match(elements.fu24.children[0].children[1].textContent,/Qualificação recebida em 22\/12\/2026/);

  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const tasks=new Function('unread',source+';return getTeamDayTasks;')(()=>false);
  const prospecting=tasks(contacts,'2026-12-23',THIAGO,Date.parse(now)).filter(item=>item.folders.includes('prospeccao'));
  assert.deepEqual(prospecting.map(item=>item.lead.id),['technical']);
});

test('Resumo Master mantém posição da construtora e distingue leitura de resposta após evento técnico',async()=>{
  const readAt='2026-12-19T12:00:00Z';
  const base={stage:'negociacao',owner_consultant_id:THIAGO,is_builder:true,attack_position:2,
    commercial_message:[{direction:'entrada',event_at:readAt}],last_message_at:'2026-12-19T12:06:00Z'};
  const h=harness(BRUNO,'summary',undefined,[],[
    {...base,id:'read',last_read_at:readAt},
    {...base,id:'unread',last_read_at:'2026-12-19T11:59:00Z'}
  ]);
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  const unreadSource=html.slice(html.indexOf('const unread='),html.indexOf('const consultantName='));
  const unread=new Function(unreadSource+';return unread;')();
  const tasks=new Function('unread',source+';return getTeamDayTasks;')(unread);
  try{
    const res=mockRes();
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    const portfolio=new URL(h.calls.find(call=>call.url.includes('/crm_pilot_leads?')).url);
    const columns=portfolio.searchParams.get('select').split(',');
    assert.ok(columns.includes('attack_position'));
    assert.ok(columns.includes('last_read_at'));
    assert.equal(res.data.leads[0].attack_position,2);
    assert.deepEqual(res.data.leads.filter(unread).map(lead=>lead.id),['unread']);
    const rows=tasks(res.data.leads,'2026-12-19',THIAGO,Date.parse('2026-12-19T13:00:00Z'));
    assert.deepEqual(rows.filter(row=>row.folders.includes('naoLida')).map(row=>row.lead.id),['unread']);
    assert.deepEqual(rows.filter(row=>row.folders.includes('resposta')).map(row=>row.lead.id),['read','unread']);
  }finally{h.restore()}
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
  }finally{h.restore()}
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
