'use strict';
// CRM Master: consulta gerencial SOMENTE leitura, para os dois diretores autorizados.
// Não altera RLS, não cria dados e não envia mensagens.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Perfil de homologação, fora da lista comercial no Master.
const TEST_CONSULTANT_ID='e83b95a9-49be-4577-b56e-1a57232df7ec';
const GLOBAL_DIRECTOR_ID='4215da90-7c48-4c6b-bd96-af504c9557b5';
const MASTER_IDS=new Set([GLOBAL_DIRECTOR_ID,'2846416e-03af-432d-b2d2-26431d5d069f']);
function reply(res,status,payload){
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Vary','Authorization');
  return res.status(status).json(payload);
}
async function fetchJson(url,headers){
  // Falhas transitórias do Supabase (abort por latência, erro de rede ou 5xx)
  // derrubavam a view inteira sem nova tentativa; 4xx é definitivo e não repete.
  let lastError=null;
  for(let attempt=0;attempt<3;attempt++){
    if(attempt)await new Promise(resolve=>setTimeout(resolve,attempt===1?400:1200));
    let response;
    try{
      response=await fetch(url,{headers,signal:AbortSignal.timeout(9000)});
    }catch(error){
      lastError=error;
      continue;
    }
    if(response.ok)return response.json();
    if(response.status<500)throw new Error('upstream_'+response.status);
    lastError=new Error('upstream_'+response.status);
  }
  throw lastError||new Error('upstream_unavailable');
}
function rest(cfg,table,params){
  return fetchJson(cfg.url+'/rest/v1/'+table+'?'+new URLSearchParams(params),{
    apikey:cfg.service,Authorization:'Bearer '+cfg.service
  });
}
async function fetchPortfolio(cfg,ids){
  const pageSize=400,maxLeads=2000;
  const leads=new Map();
  for(let offset=0;offset<=maxLeads;offset+=pageSize){
    const rows=await rest(cfg,'crm_pilot_leads',{
      select:'id,display_name,phone,store,source,is_test,owner_consultant_id,stage,last_message_at,last_read_at,created_at,next_contact_on,next_contact_action,is_builder,attack_position,proposal_value,sale_value,value_source,external_order_ref,commercial_message:crm_pilot_messages(direction,event_at),latest_outgoing:crm_pilot_messages!crm_pilot_messages_lead_id_fkey(event_at)',
      'latest_outgoing.source':'eq.zapi','latest_outgoing.direction':'eq.saida',
      'latest_outgoing.kind':'not.in.(protocol,reaction,unknown)',
      'latest_outgoing.order':'event_at.desc','latest_outgoing.limit':'1',
      'commercial_message.source':'eq.zapi','commercial_message.kind':'not.in.(protocol,reaction,unknown)',
      'commercial_message.order':'event_at.desc,created_at.desc,id.desc','commercial_message.limit':'1',
      owner_consultant_id:'in.('+ids.join(',')+')',order:'last_message_at.desc.nullslast,id.asc',
      offset:String(offset),limit:String(offset===maxLeads?1:pageSize)
    });
    if(offset===maxLeads)return {leads:[...leads.values()],partial:rows.length>0};
    for(const {commercial_message,...row} of rows){
      const latest=commercial_message?.[0];
      leads.set(row.id,{...row,crm_last_message_direction:latest?.direction??null,
        crm_last_commercial_message_at:latest?.event_at??null});
    }
    if(rows.length<pageSize)return {leads:[...leads.values()],partial:false};
  }
}
async function fetchAuthUser(cfg,token){
  // O /auth/v1/user é o elo mais sensível da cadeia: um pico de latência do
  // Supabase Auth estourava o abort de 7s e a view caía em 503 sem log.
  // Token inválido (4xx) é definitivo; abort/rede/5xx ganha uma nova tentativa.
  let lastError=null;
  for(let attempt=0;attempt<2;attempt++){
    if(attempt)await new Promise(resolve=>setTimeout(resolve,500));
    let response;
    try{
      response=await fetch(cfg.url+'/auth/v1/user',{
        headers:{apikey:cfg.service,Authorization:'Bearer '+token},signal:AbortSignal.timeout(7000)
      });
    }catch(error){
      lastError=error;
      continue;
    }
    if(response.ok)return response.json();
    if(response.status<500)return null;
    lastError=new Error('auth_upstream_'+response.status);
  }
  throw lastError||new Error('auth_unavailable');
}
async function verifyMaster(cfg,token){
  const user=await fetchAuthUser(cfg,token);
  if(!user)return false;
  if(!UUID.test(user?.id||'')||!MASTER_IDS.has(user.id))return false;
  const profile=await rest(cfg,'profiles',{select:'id,role',id:'eq.'+user.id,limit:'1'});
  return profile[0]?.id===user.id && profile[0]?.role==='admin' ? user.id : false;
}

// ===== Encaminhados pela ponte (relatório gerencial, somente leitura) =====
// Universo: conversa crm_bridge_conversations status='handed_off', is_test=false,
// com lead ligado a uma das três consultoras comerciais (Aline, Juliana, Grasiele).
// A conversa cliente x consultora vive no lead source='zapi' do mesmo telefone:
// a junção é por sufixo de 8 dígitos + guarda de dono (ver loadHandoffs).
const HANDOFF_SLUGS=['aline','juliana','grasiele'];
function phoneSuffix8(phone){
  const digits=String(phone||'').replace(/\D/g,'');
  return digits.length>=8?digits.slice(-8):null;
}
// Guarda de dono + casamento por sufixo: devolve só os leads zapi do MESMO
// telefone (sufixo de 8 dígitos) E da MESMA consultora do card da ponte.
// Candidato de outro dono é descartado por completo (falso positivo Kauã x Thiago).
function matchZappyLeads(cardPhone,ownerConsultantId,zappyLeads){
  const suffix=phoneSuffix8(cardPhone);
  if(!suffix||!ownerConsultantId)return [];
  return zappyLeads.filter(z=>z.owner_consultant_id===ownerConsultantId&&phoneSuffix8(z.phone)===suffix);
}
// Estado da conversa com a consultora: found | none | unverifiable.
// unverifiable: sem mensagens, mas a gravação Zappy da consultora parou ANTES
// do encaminhamento — a ausência pode ser falha de gravação, não de conversa.
function handoffConversationStatus(messageCount,coverageLastAt,handedOffAt){
  if(messageCount>0)return 'found';
  if(coverageLastAt&&handedOffAt&&coverageLastAt<handedOffAt)return 'unverifiable';
  return 'none';
}
async function loadHandoffs(cfg){
  const convs=(await rest(cfg,'crm_bridge_conversations',{
    select:'id,lead_id,channel,collected',status:'eq.handed_off',is_test:'eq.false',
    lead_id:'not.is.null',order:'updated_at.desc',limit:'200'
  })).filter(c=>UUID.test(c.lead_id||''));
  const leadIds=[...new Set(convs.map(c=>c.lead_id))];
  if(!leadIds.length)return {items:[],coverage:{},convsByLead:new Map(),zappyLeads:[]};
  const leads=await rest(cfg,'crm_pilot_leads',{
    select:'id,display_name,phone,owner_consultant_id,created_at',
    id:'in.('+leadIds.join(',')+')',limit:'200'
  });
  const leadById=new Map(leads.map(l=>[l.id,l]));
  const consultantRows=(await rest(cfg,'crm_muse_consultants',{
    select:'slug,consultant_id',limit:'20'
  })).filter(r=>HANDOFF_SLUGS.includes(r.slug)&&UUID.test(r.consultant_id||''));
  const slugByConsultant=new Map(consultantRows.map(r=>[r.consultant_id,r.slug]));
  const consultantIds=consultantRows.map(r=>r.consultant_id);
  const people=consultantIds.length?await rest(cfg,'profiles',{
    select:'id,full_name',id:'in.('+consultantIds.join(',')+')',limit:'10'
  }):[];
  const nameById=new Map(people.map(p=>[p.id,p.full_name]));
  const details=await rest(cfg,'crm_muse_lead_details',{
    select:'lead_id,city,channel,product_interest,qualification_summary',
    lead_id:'in.('+leadIds.join(',')+')',limit:'200'
  });
  const detailByLead=new Map(details.map(d=>[d.lead_id,d]));
  const zappyLeads=await rest(cfg,'crm_pilot_leads',{
    select:'id,phone,owner_consultant_id',source:'eq.zapi',
    owner_consultant_id:'in.('+consultantIds.join(',')+')',limit:'1000'
  });
  // Cobertura Zappy por consultora: última mensagem gravada (max event_at)
  // dos leads zapi dela. NÃO usar crm_consultant_channels (campos NULL).
  const coverage={};
  for(const slug of HANDOFF_SLUGS){
    const cid=consultantRows.find(r=>r.slug===slug)?.consultant_id;
    const mine=zappyLeads.filter(z=>z.owner_consultant_id===cid);
    let last=null;
    if(mine.length){
      const rows=await rest(cfg,'crm_pilot_messages',{
        select:'event_at',source:'eq.zapi',lead_id:'in.('+mine.map(z=>z.id).join(',')+')',
        order:'event_at.desc',limit:'1'
      });
      last=rows[0]?.event_at||null;
    }
    coverage[slug]=last;
  }
  // Mensagens pós-encaminhamento de todos os candidatos, numa leitura só.
  const candidateIds=[...new Set(convs.flatMap(c=>{
    const lead=leadById.get(c.lead_id);
    if(!lead||!slugByConsultant.has(lead.owner_consultant_id))return [];
    return matchZappyLeads(lead.phone,lead.owner_consultant_id,zappyLeads).map(z=>z.id);
  }))];
  const candidateMessages=candidateIds.length?await rest(cfg,'crm_pilot_messages',{
    select:'lead_id,event_at',source:'eq.zapi',
    lead_id:'in.('+candidateIds.join(',')+')',order:'event_at.asc',limit:'2000'
  }):[];
  const convsByLead=new Map();
  const items=[];
  for(const conv of convs){
    const lead=leadById.get(conv.lead_id);
    if(!lead)continue;
    const slug=slugByConsultant.get(lead.owner_consultant_id);
    if(!slug)continue;
    if(convsByLead.has(lead.id))continue;
    convsByLead.set(lead.id,conv);
    const handedOffAt=lead.created_at;
    const candidates=matchZappyLeads(lead.phone,lead.owner_consultant_id,zappyLeads);
    const candIds=new Set(candidates.map(z=>z.id));
    const count=candidateMessages.filter(m=>candIds.has(m.lead_id)&&m.event_at>=handedOffAt).length;
    const detail=detailByLead.get(lead.id)||{};
    items.push({
      lead_id:lead.id,
      display_name:lead.display_name,
      city:detail.city??null,
      consultant_slug:slug,
      consultant_name:nameById.get(lead.owner_consultant_id)||slug,
      handed_off_at:handedOffAt,
      channel:detail.channel||conv.channel||null,
      consultant_conversation:handoffConversationStatus(count,coverage[slug],handedOffAt),
      _detail:detail,
      _candidates:candidates.map(z=>z.id)
    });
  }
  items.sort((a,b)=>a.handed_off_at<b.handed_off_at?1:a.handed_off_at>b.handed_off_at?-1:(a.lead_id<b.lead_id?-1:1));
  return {items,coverage,convsByLead,zappyLeads};
}
module.exports=async function handler(req,res){
  if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
  const env=process.env;
  if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)
    return reply(res,503,{error:'service_unavailable'});
  const token=/^Bearer (.{10,6000})$/.exec(req.headers.authorization||'')?.[1];
  if(!token)return reply(res,401,{error:'authentication_required'});
  const cfg={url:env.SUPABASE_URL.replace(/\/$/,''),service:env.SUPABASE_SERVICE_ROLE_KEY};
  let authorized=false;
  try{authorized=await verifyMaster(cfg,token)}catch(error){
    console.error('crm_master_auth_unavailable',String(error?.message||'unknown').slice(0,80));
    return reply(res,503,{error:'authentication_unavailable'})
  }
  if(!authorized)return reply(res,403,{error:'forbidden'});
  const view=typeof req.query?.view==='string'?req.query.view:'summary';
  if(!['summary','messages','builders','return-execution','marketing','daily-summaries','architect-visits','copilot-scores','global','global-listings','handoffs','handoff-detail'].includes(view))return reply(res,400,{error:'invalid_view'});
  try{
    if((view==='global'||view==='global-listings') && authorized!==GLOBAL_DIRECTOR_ID)
      return reply(res,403,{error:'forbidden'});
    if(view==='global-listings'){
      const after=req.query.after;
      if(after!==undefined && (typeof after!=='string'||!/^[a-z0-9][a-z0-9:_-]{0,159}$/.test(after)))
        return reply(res,400,{error:'invalid_cursor'});
      const params={
        select:'listing_key,title,kind,channel,market,status,destination_url,source_url,commission_note,note,checked_at',
        order:'listing_key.asc', limit:'101'
      };
      if(after)params.listing_key='gt.'+after;
      const rows=await rest(cfg,'gdv_listings',params);
      const listings=rows.slice(0,100);
      return reply(res,200,{listings,next:rows.length>100?listings[99].listing_key:null});
    }
    if(view==='global'){
      const {before,contact,group='todos'}=req.query;
      const groups={
        todos:{},
        prospeccao:{direction:'eq.enviado',stage:'eq.contato'},
        atendimentos:{or:'(direction.in.(recebido,reuniao),stage.in.(entrevista,amostra,interesse))'},
        vendas:{stage:'eq.compra'}
      };
      if(typeof group!=='string'||!Object.hasOwn(groups,group))
        return reply(res,400,{error:'invalid_group'});
      if(before!==undefined && (typeof before!=='string'||!/^\d{1,15}$/.test(before)||Number(before)<1))
        return reply(res,400,{error:'invalid_cursor'});
      if(contact!==undefined && (typeof contact!=='string'||!UUID.test(contact)))
        return reply(res,400,{error:'invalid_contact'});
      const filters={select:'id,contact_id,contact_label,occurred_at,channel,direction,stage,summary,next_action,next_contact_on',order:'id.desc',limit:'26'};
      if(before)filters.id='lt.'+before;
      if(contact)filters.contact_id='eq.'+contact;
      const rows=await rest(cfg,'gdv_contact_activity',{...filters,...groups[group]});
      const activity=rows.slice(0,25);
      return reply(res,200,{activity,next:rows.length>25?String(activity[24].id):null});
    }
    if(view==='marketing'){
      const people=await rest(cfg,'profiles',{
        select:'id,full_name,store,role',role:'eq.marketing',order:'full_name.asc',limit:'10'
      });
      const peopleIds=people.map(p=>p.id).filter(id=>UUID.test(id));
      const plans=peopleIds.length?await rest(cfg,'mkt_task_plans',{
        select:'assignee_id,month,area,title,description',
        assignee_id:'in.('+peopleIds.join(',')+')',limit:'50'
      }):[];
      const tasks=peopleIds.length?await rest(cfg,'mkt_tasks',{
        select:'id,assignee_id,scheduled_on,scheduled_time,title,details,area,sort_order,post_url,completed_at',
        assignee_id:'in.('+peopleIds.join(',')+')',order:'scheduled_on.asc,sort_order.asc',limit:'2000'
      }):[];
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const byPerson=people.filter(p=>UUID.test(p.id)).map(p=>{
        const mine=tasks.filter(t=>t.assignee_id===p.id);
        const done=mine.filter(t=>t.completed_at);
        const todayTasks=mine.filter(t=>t.scheduled_on===day);
        return {id:p.id,full_name:p.full_name,plan:plans.find(x=>x.assignee_id===p.id)||null,
          total:mine.length,completed:done.length,
          percent:mine.length?Math.round(100*done.length/mine.length):null,
          today_total:todayTasks.length,today_done:todayTasks.filter(t=>t.completed_at).length,
          overdue:mine.filter(t=>!t.completed_at&&t.scheduled_on<day).length,
          links:mine.filter(t=>t.post_url).length,
          links_today:todayTasks.filter(t=>t.post_url).length,
          tasks:mine};
      });
      return reply(res,200,{day,people:byPerson});
    }
    if(view==='daily-summaries'){
      // Resumo diário das consultoras: linhas gravadas pela rotina das 08:00
      // da Muse em crm_daily_consultant_summaries (uma por dia x consultora).
      const daysRaw=req.query?.days;
      const days=daysRaw===undefined?14:Number(daysRaw);
      if(!Number.isInteger(days)||days<1||days>62)return reply(res,400,{error:'invalid_days'});
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const sinceDate=new Date(day+'T12:00:00-03:00');
      sinceDate.setDate(sinceDate.getDate()-(days-1));
      const since=sinceDate.toISOString().slice(0,10);
      const rows=await rest(cfg,'crm_daily_consultant_summaries',{
        select:'summary_date,consultant_id,consultant_slug,returns_planned,returns_done,returns_missed,clients_attended,new_leads,new_leads_test,new_leads_detail,next_steps,has_activity,note,generated_at',
        summary_date:'gte.'+since,order:'summary_date.desc,consultant_slug.asc',limit:'200'
      });
      const ids=[...new Set(rows.map(r=>r.consultant_id).filter(id=>UUID.test(id||'')))];
      const people=ids.length?await rest(cfg,'profiles',{select:'id,full_name',id:'in.('+ids.join(',')+')',limit:'10'}):[];
      const names=new Map(people.map(p=>[p.id,p.full_name]));
      const summaries=rows.map(r=>({...r,consultant_name:names.get(r.consultant_id)||r.consultant_slug}));
      return reply(res,200,{day,summaries});
    }
    if(view==='architect-visits'){
      // Visitas mensais a arquitetos: planejamento do mês por consultora
      // (crm_architect_visit_plans + itens), com contagem prospecção x
      // relacionamento via architect_portfolio.is_prospect.
      const monthRaw=req.query?.month;
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const month=monthRaw===undefined?day.slice(0,7):monthRaw;
      if(typeof month!=='string'||!/^\d{4}-\d{2}$/.test(month))return reply(res,400,{error:'invalid_month'});
      const monthStart=month+'-01';
      const people=await rest(cfg,'profiles',{select:'id,full_name,role',role:'eq.consultant',order:'full_name.asc',limit:'20'});
      const targets=people.filter(p=>['Aline','Juliana','Grasiele'].includes(String(p.full_name||'').trim().split(/\s+/)[0]));
      const plans=await rest(cfg,'crm_architect_visit_plans',{
        select:'id,month_start,consultant_id,consultant_slug,city,planned_date,status,result_notes,updated_at',
        month_start:'eq.'+monthStart,order:'consultant_slug.asc',limit:'10'
      });
      const planIds=plans.map(p=>p.id).filter(id=>UUID.test(id||''));
      const items=planIds.length?await rest(cfg,'crm_architect_visit_plan_items',{
        select:'plan_id,architect_id',plan_id:'in.('+planIds.join(',')+')',limit:'500'
      }):[];
      const archIds=[...new Set(items.map(i=>i.architect_id).filter(id=>UUID.test(id||'')))];
      const architects=archIds.length?await rest(cfg,'architect_portfolio',{
        select:'id,architect_name,city,is_prospect',id:'in.('+archIds.join(',')+')',limit:'500'
      }):[];
      const archById=new Map(architects.map(a=>[a.id,a]));
      const byConsultant=new Map(plans.map(p=>[p.consultant_id,p]));
      const result=targets.map(person=>{
        const plan=byConsultant.get(person.id)||null;
        const mine=plan?items.filter(i=>i.plan_id===plan.id):[];
        const list=mine.map(i=>archById.get(i.architect_id)).filter(Boolean)
          .map(a=>({id:a.id,name:a.architect_name,city:a.city,is_prospect:!!a.is_prospect}));
        const prospects=list.filter(a=>a.is_prospect).length;
        return {
          consultant_id:person.id,
          consultant_name:person.full_name,
          consultant_slug:plan?plan.consultant_slug:null,
          plan:plan?{id:plan.id,city:plan.city,planned_date:plan.planned_date,status:plan.status,result_notes:plan.result_notes}:null,
          filled:!!(plan&&plan.city&&list.length>0),
          incomplete_no_prospect:list.length>0&&prospects===0,
          counts:{total:list.length,prospects,relationships:list.length-prospects},
          architects:list
        };
      });
      return reply(res,200,{month,plans:result});
    }
    if(view==='copilot-scores'){
      // M4: média da nota do atendimento (crm_copilot_analyses, Fase 2 do
      // Copiloto) por consultora no mês corrente (America/Sao_Paulo).
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const monthStart=day.slice(0,8)+'01';
      const rows=await rest(cfg,'crm_copilot_analyses',{
        select:'consultant_id,score,created_at',
        created_at:'gte.'+monthStart+'T00:00:00-03:00',order:'created_at.desc',limit:'1000'
      });
      const byConsultant=new Map();
      for(const r of rows){
        const item=byConsultant.get(r.consultant_id)||{consultant_id:r.consultant_id,count:0,total:0,last_at:null};
        item.count+=1;item.total+=Number(r.score)||0;
        if(!item.last_at||r.created_at>item.last_at)item.last_at=r.created_at;
        byConsultant.set(r.consultant_id,item);
      }
      const ids=[...byConsultant.keys()].filter(id=>UUID.test(id||''));
      const people=ids.length?await rest(cfg,'profiles',{select:'id,full_name',id:'in.('+ids.join(',')+')',limit:'20'}):[];
      const names=new Map(people.map(x=>[x.id,x.full_name]));
      const scores=[...byConsultant.values()].map(item=>({
        consultant_id:item.consultant_id,
        consultant_name:names.get(item.consultant_id)||'Consultora',
        count:item.count,last_at:item.last_at,
        average:Math.round((item.total/item.count)*10)/10
      })).sort((x,y)=>y.average-x.average);
      return reply(res,200,{day,month:day.slice(0,7),scores});
    }
    if(view==='builders')return reply(res,200,{contacts:await rest(cfg,'rpc/crm_thiago_builder_prospecting',{})});
    if(view==='handoffs'){
      const {items,coverage}=await loadHandoffs(cfg);
      const byConsultant={aline:0,juliana:0,grasiele:0};
      for(const item of items)byConsultant[item.consultant_slug]+=1;
      const consultantParam=req.query?.consultant;
      const filtered=typeof consultantParam==='string'&&HANDOFF_SLUGS.includes(consultantParam)
        ?items.filter(i=>i.consultant_slug===consultantParam):items;
      return reply(res,200,{
        view:'handoffs',
        generated_at:new Date().toISOString(),
        total:items.length,
        by_consultant:byConsultant,
        zappy_coverage:HANDOFF_SLUGS.map(slug=>({consultant_slug:slug,last_message_at:coverage[slug]??null})),
        items:filtered.map(({_detail,_candidates,...item})=>item)
      });
    }
    if(view==='handoff-detail'){
      const leadId=typeof req.query?.lead_id==='string'?req.query.lead_id:'';
      if(!UUID.test(leadId))return reply(res,400,{error:'invalid_lead_id'});
      const {items,coverage,convsByLead}=await loadHandoffs(cfg);
      const item=items.find(i=>i.lead_id===leadId);
      if(!item)return reply(res,404,{error:'handoff_not_found'});
      const conv=convsByLead.get(leadId);
      const bridgeRows=conv?await rest(cfg,'crm_bridge_messages',{
        select:'role,text,created_at',conversation_id:'eq.'+conv.id,
        order:'created_at.asc',limit:'500'
      }):[];
      let consultantRows=[];
      if(item._candidates.length){
        consultantRows=await rest(cfg,'crm_pilot_messages',{
          select:'lead_id,direction,kind,body,media_name,event_at,external_message_id',
          source:'eq.zapi',lead_id:'in.('+item._candidates.join(',')+')',
          event_at:'gte.'+item.handed_off_at,order:'event_at.asc',limit:'1000'
        });
      }
      const seenExternal=new Set();
      const messages=[
        ...bridgeRows.map(m=>({source:'bridge',speaker:m.role==='user'?'client':'bridge',text:m.text??'',kind:'text',media_name:null,at:m.created_at})),
        ...consultantRows.filter(m=>{
          if(!m.external_message_id)return true;
          if(seenExternal.has(m.external_message_id))return false;
          seenExternal.add(m.external_message_id);return true;
        }).map(m=>({source:'consultant',speaker:m.direction==='entrada'?'client':'consultant',
          text:m.body||m.media_name||'',kind:m.kind||'text',media_name:m.media_name||null,at:m.event_at}))
      ].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:(a.source===b.source?0:a.source==='bridge'?-1:1));
      return reply(res,200,{
        view:'handoff-detail',
        lead:{
          lead_id:item.lead_id,display_name:item.display_name,city:item.city,
          consultant_slug:item.consultant_slug,consultant_name:item.consultant_name,
          handed_off_at:item.handed_off_at,channel:item.channel,
          product_interest:item._detail.product_interest??null,
          qualification_summary:item._detail.qualification_summary??null,
          handoff_note:conv?.collected?.handoff_note??null
        },
        consultant_conversation_status:item.consultant_conversation,
        zappy_last_message_at:coverage[item.consultant_slug]??null,
        messages
      });
    }
    // Somente os 4 consultores comerciais registrados, nunca usuários administrativos.
    const consultants=(await rest(cfg,'profiles',{
      select:'id,full_name,store,role',role:'eq.consultant',id:'neq.'+TEST_CONSULTANT_ID,order:'full_name.asc',limit:'4'
    })).filter(x=>UUID.test(x.id)&&x.role==='consultant').slice(0,4);
    const consultantId=req.query?.consultant_id;
    const scoped=consultantId!==undefined;
    if(scoped&&(typeof consultantId!=='string'||!consultants.some(c=>c.id===consultantId)))
      return reply(res,404,{error:'not_found'});
    const selectedConsultants=scoped?consultants.filter(c=>c.id===consultantId):consultants;
    const ids=selectedConsultants.map(x=>x.id);
    if(view==='return-execution'){
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const tasks=ids.length?await rest(cfg,'crm_return_tasks',{
        select:'id,lead_id,owner_consultant_id,scheduled_on,completed_at',
        owner_consultant_id:'in.('+ids.join(',')+')',scheduled_on:'eq.'+day,
        order:'id.asc',limit:'501'
      }):[];
      return reply(res,200,{day,tasks:tasks.slice(0,500),partial:tasks.length>500});
    }
    if(view==='messages'){
      const leadId=typeof req.query?.lead_id==='string'?req.query.lead_id:'';
      if(!UUID.test(leadId)||!ids.length)return reply(res,404,{error:'not_found'});
      const found=await rest(cfg,'crm_pilot_leads',{
        select:'id,owner_consultant_id',id:'eq.'+leadId,
        owner_consultant_id:'in.('+ids.join(',')+')',limit:'1'
      });
      if(!found.length)return reply(res,404,{error:'not_found'});
      const messages=await rest(cfg,'crm_pilot_messages',{
        select:'id,lead_id,direction,kind,body,media_name,event_at',
        lead_id:'eq.'+leadId,order:'event_at.desc,created_at.desc,id.desc',limit:scoped?'200':'150'
      });
      return reply(res,200,{messages:messages.reverse()});
    }
    const canViewGlobal=authorized===GLOBAL_DIRECTOR_ID;
    if(!ids.length)return reply(res,200,{consultants:[],leads:[],slots:4,partial:false,canViewGlobal});
    const portfolio=await fetchPortfolio(cfg,ids);
    return reply(res,200,{consultants:selectedConsultants,slots:4,...portfolio,canViewGlobal});
  }catch(error){
    console.error('crm_master_read_failure',String(error.message||'unknown').slice(0,80));
    return reply(res,503,{error:'temporarily_unavailable'});
  }
};
module.exports.MASTER_IDS=MASTER_IDS;
module.exports.handoffHelpers={phoneSuffix8,matchZappyLeads,handoffConversationStatus,HANDOFF_SLUGS};
