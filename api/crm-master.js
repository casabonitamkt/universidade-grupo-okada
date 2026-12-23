'use strict';
// CRM Master: consulta gerencial SOMENTE leitura, para os dois diretores autorizados.
// Não altera RLS, não cria dados e não envia mensagens.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_TIMESTAMP=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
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
      select:'id,display_name,phone,store,source,owner_consultant_id,stage,last_message_at,last_read_at,created_at,next_contact_on,next_contact_action,is_builder,attack_position,crm_last_message_direction,proposal_value,sale_value,value_source,external_order_ref',
      owner_consultant_id:'in.('+ids.join(',')+')',order:'last_message_at.desc.nullslast,id.asc',
      offset:String(offset),limit:String(offset===maxLeads?1:pageSize)
    });
    if(offset===maxLeads)return {leads:[...leads.values()],partial:rows.length>0};
    for(const row of rows)leads.set(row.id,row);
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
  if(!['summary','messages','builders','return-execution','marketing','daily-summaries','architect-visits','copilot-scores','global','global-listings'].includes(view))return reply(res,400,{error:'invalid_view'});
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
      const {before_at:beforeAt,before_created_at:beforeCreatedAt,before_id:beforeId}=req.query;
      const hasCursor=[beforeAt,beforeCreatedAt,beforeId].some(value=>value!==undefined);
      const validTime=value=>typeof value==='string'&&MESSAGE_TIMESTAMP.test(value)&&Number.isFinite(Date.parse(value));
      if(hasCursor&&(typeof beforeId!=='string'||!UUID.test(beforeId)||!validTime(beforeAt)||!validTime(beforeCreatedAt)))
        return reply(res,400,{error:'invalid_message_cursor'});
      const found=await rest(cfg,'crm_pilot_leads',{
        select:'id,owner_consultant_id',id:'eq.'+leadId,
        owner_consultant_id:'in.('+ids.join(',')+')',limit:'1'
      });
      if(!found.length)return reply(res,404,{error:'not_found'});
      const pageSize=scoped?200:150;
      const page={select:'id,lead_id,direction,kind,body,media_name,event_at,created_at',
        lead_id:'eq.'+leadId,order:'event_at.desc,created_at.desc,id.desc',limit:String(pageSize+1)};
      if(hasCursor)page.or='(event_at.lt.'+beforeAt+
        ',and(event_at.eq.'+beforeAt+',created_at.lt.'+beforeCreatedAt+')'+
        ',and(event_at.eq.'+beforeAt+',created_at.eq.'+beforeCreatedAt+',id.lt.'+beforeId+'))';
      const rows=await rest(cfg,'crm_pilot_messages',page);
      const messages=rows.slice(0,pageSize);
      const oldest=messages.at(-1);
      const olderCursor=rows.length>pageSize?{id:oldest.id,eventAt:oldest.event_at,createdAt:oldest.created_at}:null;
      return reply(res,200,{messages:messages.reverse(),olderCursor});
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
