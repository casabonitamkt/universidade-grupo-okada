'use strict';
/* Testes das views handoffs / handoff-detail do CRM Master
   (relatório "Encaminhados pela ponte", somente leitura):
   - universo: conversa handed_off, is_test=false, consultoras Aline/Juliana/Grasiele;
   - junção da conversa da consultora por telefone (sufixo de 8 dígitos)
     com guarda de dono e janela event_at >= encaminhamento;
   - estados found / none / unverifiable calculados no servidor;
   - auth igual à das demais views do Master; não-GET responde 405. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const handler=require('../api/crm-master.js');
const {phoneSuffix8,matchZappyLeads,handoffConversationStatus}=handler.handoffHelpers;
const html=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');

const BRUNO='4215da90-7c48-4c6b-bd96-af504c9557b5',FERNANDA='2846416e-03af-432d-b2d2-26431d5d069f';
const ALINE='b3ccd23e-905b-49fa-b9f2-a8679f031a58',JULIANA='26a3b44c-39ad-44c7-a053-4a22043f9ece',
  GRASIELE='af95dee3-e9fe-44d3-b599-ce6a771992fe',THIAGO='c6e732c0-30d8-4d70-85b1-573a853f71e8';
const BETH='0de42b55-fd43-4584-8708-050669c1f724',LARISSA='22222222-2222-4222-8222-222222222222',
  SUELY='33333333-3333-4333-8333-333333333333',CARD_THIAGO='44444444-4444-4444-8444-444444444444';
const Z_GRAS_BETH='a6666666-6666-4666-8666-666666666666',Z_ALINE_1='a7777777-7777-4777-8777-777777777777',
  Z_ALINE_2='a8888888-8888-4888-8888-888888888888',Z_JUL_SUELY='a5555555-5555-4555-8555-555555555555',
  Z_JUL_OUTRA='a9999999-9999-4999-8999-999999999999';
const JULIANA_PAROU='2026-12-21T19:28:45.000Z'; // 21/12/2026 16:28:45 em America/Sao_Paulo

const CARDS=[
  {id:BETH,display_name:'Beth',phone:'554391904400',owner_consultant_id:ALINE,created_at:'2026-12-24T01:07:00.000Z'},
  {id:LARISSA,display_name:'Larissa',phone:'5544998877665',owner_consultant_id:ALINE,created_at:'2026-12-21T14:19:00.000Z'},
  {id:SUELY,display_name:'Suely',phone:'5544991112222',owner_consultant_id:JULIANA,created_at:'2026-12-22T17:30:00.000Z'},
  {id:CARD_THIAGO,display_name:'Card do Thiago',phone:'5544000000001',owner_consultant_id:THIAGO,created_at:'2026-12-20T10:00:00.000Z'}
];
const CONVS=[
  {id:'c1111111-1111-4111-8111-111111111111',lead_id:BETH,channel:'whatsapp',collected:{handoff_note:'nota da Beth'}},
  {id:'c2222222-2222-4222-8222-222222222222',lead_id:LARISSA,channel:'whatsapp',collected:{}},
  {id:'c3333333-3333-4333-8333-333333333333',lead_id:SUELY,channel:'whatsapp',collected:{}},
  {id:'c4444444-4444-4444-8444-444444444444',lead_id:CARD_THIAGO,channel:'whatsapp',collected:{}}
];
const DETAILS=[
  {lead_id:BETH,city:'Apucarana',channel:'whatsapp',product_interest:'Sofá',qualification_summary:'Resumo da Beth'},
  {lead_id:LARISSA,city:null,channel:'whatsapp',product_interest:null,qualification_summary:null},
  {lead_id:SUELY,city:'Umuarama',channel:'whatsapp',product_interest:null,qualification_summary:null},
  {lead_id:CARD_THIAGO,city:'Umuarama',channel:'whatsapp',product_interest:null,qualification_summary:null}
];
const ZAPPY=[
  // Mesmo telefone da Beth, mas de OUTRA consultora: a guarda de dono descarta.
  {id:Z_GRAS_BETH,phone:'+55 43 9190-4400',owner_consultant_id:GRASIELE},
  {id:Z_ALINE_1,phone:'44998877665',owner_consultant_id:ALINE},
  {id:Z_ALINE_2,phone:'554498877665',owner_consultant_id:ALINE},
  {id:Z_JUL_SUELY,phone:'5544991112222',owner_consultant_id:JULIANA},
  {id:Z_JUL_OUTRA,phone:'5544000000000',owner_consultant_id:JULIANA}
];
// Linhas (lead_id, event_at) usadas na contagem da lista.
const COUNT_ROWS=[
  {lead_id:Z_GRAS_BETH,event_at:'2026-12-24T02:00:00.000Z'}, // depois do handoff da Beth, mas de outra dona
  {lead_id:Z_ALINE_1,event_at:'2026-12-21T13:00:00.000Z'},   // antes do handoff da Larissa: fora
  {lead_id:Z_ALINE_1,event_at:'2026-12-21T15:03:00.000Z'},
  {lead_id:Z_ALINE_1,event_at:'2026-12-21T15:10:00.000Z'},
  {lead_id:Z_ALINE_2,event_at:'2026-12-21T15:49:00.000Z'},
  {lead_id:Z_JUL_SUELY,event_at:'2026-12-20T10:00:00.000Z'}  // só antes do handoff da Suely: não conta
];
const DETAIL_MESSAGES=[
  {lead_id:Z_ALINE_1,direction:'entrada',kind:'text',body:'antes do encaminhamento',media_name:null,event_at:'2026-12-21T13:00:00.000Z',external_message_id:'ext-0'},
  {lead_id:Z_ALINE_1,direction:'entrada',kind:'text',body:'Oi, tudo bem?',media_name:null,event_at:'2026-12-21T15:03:00.000Z',external_message_id:'ext-1'},
  {lead_id:Z_ALINE_1,direction:'saida',kind:'text',body:'Olá! Sou a Aline.',media_name:null,event_at:'2026-12-21T15:10:00.000Z',external_message_id:'ext-2'},
  {lead_id:Z_ALINE_2,direction:'saida',kind:'text',body:'Olá! Sou a Aline.',media_name:null,event_at:'2026-12-21T15:10:00.000Z',external_message_id:'ext-2'},
  {lead_id:Z_ALINE_2,direction:'saida',kind:'audio',body:'',media_name:null,event_at:'2026-12-21T15:49:00.000Z',external_message_id:'ext-3'},
  {lead_id:Z_GRAS_BETH,direction:'saida',kind:'text',body:'conversa de outra consultora',media_name:null,event_at:'2026-12-24T02:00:00.000Z',external_message_id:'ext-x'}
];
const BRIDGE_MESSAGES={
  'c1111111-1111-4111-8111-111111111111':[
    {role:'user',text:'Quero um sofá',created_at:'2026-12-23T20:00:00.000Z'},
    {role:'assistant',text:'Conte-me mais sobre o ambiente.',created_at:'2026-12-23T20:01:00.000Z'}
  ],
  'c2222222-2222-4222-8222-222222222222':[
    {role:'user',text:'Oi',created_at:'2026-12-21T14:00:00.000Z'},
    {role:'assistant',text:'Olá!',created_at:'2026-12-21T14:05:00.000Z'}
  ],
  'c3333333-3333-4333-8333-333333333333':[
    {role:'user',text:'Boa tarde',created_at:'2026-12-22T17:00:00.000Z'}
  ]
};
const NAMES={[ALINE]:'Aline Aguiar',[JULIANA]:'Juliana Miguel',[GRASIELE]:'Grasiele Cristina',[THIAGO]:'Thiago Gomes'};

function mockRes(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(data){this.data=data;return this}}}
const inList=v=>typeof v==='string'&&v.startsWith('in.(')?v.slice(4,-1).split(','):[];
function harness(userId,view,query={}){
  const oldEnv={SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:process.env.SUPABASE_SERVICE_ROLE_KEY};
  process.env.SUPABASE_URL='https://test.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='service-test';
  const oldFetch=global.fetch;const calls=[];
  global.fetch=async(url,opts)=>{
    calls.push({url:String(url),method:opts?.method||'GET'});
    const u=new URL(url);const p=u.searchParams;let data=[];
    if(u.pathname==='/auth/v1/user')data={id:userId};
    else if(u.pathname==='/rest/v1/profiles'&&p.get('id')?.startsWith('eq.'))
      data=[{id:userId,role:userId===BRUNO||userId===FERNANDA?'admin':'consultant'}];
    else if(u.pathname==='/rest/v1/profiles')
      data=inList(p.get('id')).map(id=>({id,full_name:NAMES[id]})).filter(x=>x.full_name);
    else if(u.pathname==='/rest/v1/crm_muse_consultants')
      data=[{slug:'aline',consultant_id:ALINE},{slug:'juliana',consultant_id:JULIANA},{slug:'grasiele',consultant_id:GRASIELE},{slug:'thiago',consultant_id:THIAGO}];
    else if(u.pathname==='/rest/v1/crm_bridge_conversations')data=CONVS;
    else if(u.pathname==='/rest/v1/crm_pilot_leads'&&p.get('source')==='eq.zapi'){
      const owners=inList(p.get('owner_consultant_id'));
      data=ZAPPY.filter(z=>owners.includes(z.owner_consultant_id));
    }
    else if(u.pathname==='/rest/v1/crm_pilot_leads'){
      const ids=inList(p.get('id'));
      data=CARDS.filter(c=>ids.includes(c.id));
    }
    else if(u.pathname==='/rest/v1/crm_muse_lead_details'){
      const ids=inList(p.get('lead_id'));
      data=DETAILS.filter(d=>ids.includes(d.lead_id));
    }
    else if(u.pathname==='/rest/v1/crm_bridge_messages')
      data=BRIDGE_MESSAGES[p.get('conversation_id')?.replace('eq.','')]||[];
    else if(u.pathname==='/rest/v1/crm_pilot_messages'){
      const select=p.get('select')||'';
      const ids=inList(p.get('lead_id'));
      if(select==='event_at'){
        if(ids.includes(Z_JUL_OUTRA)||ids.includes(Z_JUL_SUELY))data=[{event_at:JULIANA_PAROU}];
        else if(ids.includes(Z_ALINE_1))data=[{event_at:'2026-12-24T12:07:00.000Z'}];
        else if(ids.includes(Z_GRAS_BETH))data=[{event_at:'2026-12-24T16:04:00.000Z'}];
      }else if(select==='lead_id,event_at'){
        data=COUNT_ROWS.filter(m=>ids.includes(m.lead_id));
      }else if(select.includes('external_message_id')){
        const gte=p.get('event_at')?.replace('gte.','');
        data=DETAIL_MESSAGES.filter(m=>ids.includes(m.lead_id)&&(!gte||m.event_at>=gte));
      }
    }
    return {ok:true,json:async()=>data};
  };
  return {calls,restore(){global.fetch=oldFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}},
    request:{method:'GET',headers:{authorization:'Bearer token-de-teste'},query:{view,...query}}};
}

test('sufixo de 8 dígitos absorve 55, DDD e nono dígito',()=>{
  assert.equal(phoneSuffix8('554391904400'),'91904400');
  assert.equal(phoneSuffix8('+55 (44) 99887-7665'),'98877665');
  assert.equal(phoneSuffix8('44998877665'),'98877665');
  assert.equal(phoneSuffix8('123'),null);
  assert.equal(phoneSuffix8(null),null);
  assert.equal(phoneSuffix8(''),null);
});

test('guarda de dono: candidato zapi de outro dono é descartado',()=>{
  const candidates=[
    {id:'do-thiago',phone:'554391904400',owner_consultant_id:THIAGO},
    {id:'da-grasiele',phone:'554391904400',owner_consultant_id:GRASIELE},
    {id:'da-aline',phone:'+55 43 9190-4400',owner_consultant_id:ALINE},
    {id:'outro-numero',phone:'5544000000000',owner_consultant_id:ALINE}
  ];
  assert.deepEqual(matchZappyLeads('554391904400',ALINE,candidates).map(z=>z.id),['da-aline']);
  assert.deepEqual(matchZappyLeads(null,ALINE,candidates),[]);
});

test('status: found, none e unverifiable pela cobertura anterior ao encaminhamento',()=>{
  const handoff='2026-12-22T17:30:00.000Z';
  assert.equal(handoffConversationStatus(2,JULIANA_PAROU,handoff),'found');
  assert.equal(handoffConversationStatus(0,JULIANA_PAROU,handoff),'unverifiable');
  assert.equal(handoffConversationStatus(0,'2026-12-24T12:07:00.000Z','2026-12-24T01:07:00.000Z'),'none');
  assert.equal(handoffConversationStatus(0,null,handoff),'none');
});

test('lista: universo handed_off sem testes, totais por consultora e estados',async()=>{
  const h=harness(BRUNO,'handoffs'),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.total,3);
    assert.deepEqual(res.data.by_consultant,{aline:2,juliana:1,grasiele:0});
    assert.deepEqual(res.data.items.map(i=>i.display_name),['Beth','Suely','Larissa']);
    const byName=Object.fromEntries(res.data.items.map(i=>[i.display_name,i]));
    assert.equal(byName.Beth.consultant_conversation,'none'); // guarda descartou a candidata da Grasiele
    assert.equal(byName.Larissa.consultant_conversation,'found');
    assert.equal(byName.Suely.consultant_conversation,'unverifiable');
    assert.equal(byName.Larissa.city,null);
    const coverage=Object.fromEntries(res.data.zappy_coverage.map(c=>[c.consultant_slug,c.last_message_at]));
    assert.equal(coverage.juliana,JULIANA_PAROU);
    // Telefone nunca sai da API.
    const raw=JSON.stringify(res.data);
    for(const frag of ['91904400','998877665','991112222','554391904400'])assert.ok(!raw.includes(frag),'telefone vazou: '+frag);
    for(const item of res.data.items)assert.ok(!('phone' in item));
    // Universo filtrado na query: handed_off + is_test=false.
    const convCall=h.calls.find(c=>c.url.includes('crm_bridge_conversations'));
    const cp=new URL(convCall.url).searchParams;
    assert.equal(cp.get('status'),'eq.handed_off');
    assert.equal(cp.get('is_test'),'eq.false');
    assert.ok(h.calls.every(c=>c.method==='GET'));
  }finally{h.restore()}
});

test('lista: filtro opcional por consultora não muda os totais',async()=>{
  const h=harness(FERNANDA,'handoffs',{consultant:'juliana'}),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.deepEqual(res.data.items.map(i=>i.display_name),['Suely']);
    assert.equal(res.data.total,3);
  }finally{h.restore()}
});

test('detalhe: une ponte e consultora, filtra event_at >= encaminhamento e deduplica',async()=>{
  const h=harness(BRUNO,'handoff-detail',{lead_id:LARISSA}),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.consultant_conversation_status,'found');
    assert.equal(res.data.lead.display_name,'Larissa');
    assert.equal(res.data.lead.city,null);
    assert.equal(res.data.lead.handoff_note,null);
    const texts=res.data.messages.map(m=>m.text);
    assert.deepEqual(texts,['Oi','Olá!','Oi, tudo bem?','Olá! Sou a Aline.','']);
    assert.ok(!texts.includes('antes do encaminhamento'));
    assert.equal(res.data.messages.filter(m=>m.text==='Olá! Sou a Aline.').length,1);
    assert.deepEqual(res.data.messages.map(m=>m.source),['bridge','bridge','consultant','consultant','consultant']);
    assert.equal(res.data.messages.at(-1).kind,'audio');
    const msgCall=h.calls.filter(c=>c.url.includes('crm_pilot_messages')).at(-1);
    assert.equal(new URL(msgCall.url).searchParams.get('event_at'),'gte.2026-12-21T14:19:00.000Z');
    assert.ok(!JSON.stringify(res.data).includes('98877665'));
  }finally{h.restore()}
});

test('detalhe: conversa de outro dono nunca entra (caso Beth)',async()=>{
  const h=harness(BRUNO,'handoff-detail',{lead_id:BETH}),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.consultant_conversation_status,'none');
    assert.equal(res.data.lead.handoff_note,'nota da Beth');
    assert.deepEqual(res.data.messages.map(m=>m.text),['Quero um sofá','Conte-me mais sobre o ambiente.']);
    assert.ok(res.data.messages.every(m=>m.source==='bridge'));
  }finally{h.restore()}
});

test('detalhe: Juliana parada gera unverifiable com a data vinda do banco',async()=>{
  const h=harness(BRUNO,'handoff-detail',{lead_id:SUELY}),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.consultant_conversation_status,'unverifiable');
    assert.equal(res.data.zappy_last_message_at,JULIANA_PAROU);
    assert.deepEqual(res.data.messages.map(m=>m.source),['bridge']);
  }finally{h.restore()}
});

test('detalhe: lead_id inválido é 400 e fora do universo é 404',async()=>{
  const h=harness(BRUNO,'handoff-detail',{lead_id:'invalido'}),res=mockRes();
  try{await handler(h.request,res);assert.equal(res.statusCode,400)}finally{h.restore()}
  const x=harness(BRUNO,'handoff-detail',{lead_id:'99999999-9999-4999-8999-999999999999'}),res2=mockRes();
  try{await handler(x.request,res2);assert.equal(res2.statusCode,404);assert.equal(res2.data.error,'handoff_not_found')}finally{x.restore()}
  const y=harness(BRUNO,'handoff-detail'),res3=mockRes();
  try{await handler(y.request,res3);assert.equal(res3.statusCode,400)}finally{y.restore()}
});

test('handoffs: não-GET é 405, sem Bearer é 401 e não-diretor é 403',async()=>{
  const post=mockRes();
  await handler({method:'POST',headers:{authorization:'Bearer token-de-teste'},query:{view:'handoffs'}},post);
  assert.equal(post.statusCode,405);
  const put=mockRes();
  await handler({method:'PUT',headers:{authorization:'Bearer token-de-teste'},query:{view:'handoff-detail',lead_id:LARISSA}},put);
  assert.equal(put.statusCode,405);
  const h=harness(BRUNO,'handoffs'),res=mockRes();
  try{
    h.request.headers={};
    await handler(h.request,res);
    assert.equal(res.statusCode,401);
  }finally{h.restore()}
  const t=harness(THIAGO,'handoffs'),res2=mockRes();
  try{
    await handler(t.request,res2);
    assert.equal(res2.statusCode,403);
    assert.ok(t.calls.every(c=>!c.url.includes('crm_bridge_conversations')));
  }finally{t.restore()}
});

test('HTML: seção Encaminhados pela ponte no menu OPERAÇÃO, só leitura, textos degradados',()=>{
  const opStart=html.indexOf('OPERAÇÃO');
  const opEnd=html.indexOf('SISTEMA',opStart);
  const menuItem=html.indexOf('data-view="handoffs"');
  assert.ok(menuItem>opStart&&menuItem<opEnd,'item de menu fora do grupo OPERAÇÃO');
  assert.match(html,/<section id="handoffs" class="section" hidden>/);
  assert.ok(html.includes('Somente encaminhamentos concluídos pela ponte (conversa com status de entrega). Cards criados manualmente fora da ponte não entram nesta lista.'));
  for(const text of [
    'Sem conversa com a consultora registrada ainda.',
    'Não é possível confirmar a conversa com a consultora.',
    'Conversa da ponte não localizada para este encaminhamento.',
    'Cidade não informada',
    'Leitura de conversas interrompida',
    'Leitura interrompida — não confirmável',
    'Sem conversa com a consultora ainda',
    'Encaminhado para '
  ])assert.ok(html.includes(text),'texto ausente: '+text);
  const section=html.slice(html.indexOf('<section id="handoffs"'),html.indexOf('<section id="global"'));
  assert.ok(!/enviar|responder|editar|reatribuir|arquivar|excluir/i.test(section),'seção tem ação de escrita');
  assert.ok(!section.includes('phone'),'seção não pode exibir telefone');
});
