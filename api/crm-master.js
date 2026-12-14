'use strict';
// CRM Master: consulta gerencial SOMENTE leitura, para os dois diretores autorizados.
// Não altera RLS, não cria dados e não envia mensagens.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_TIMESTAMP=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const RECENT_ACTIVITY_LIMIT=50;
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
  const response=await fetch(url,{headers,signal:AbortSignal.timeout(9000)});
  if(!response.ok)throw new Error('upstream_'+response.status);
  return response.json();
}
function rest(cfg,table,params){
  return fetchJson(cfg.url+'/rest/v1/'+table+'?'+new URLSearchParams(params),{
    apikey:cfg.service,Authorization:'Bearer '+cfg.service
  });
}
async function listMasterConsultants(cfg){
  const profiles=await rest(cfg,'profiles',{
    select:'id,full_name,store,role',role:'eq.consultant',id:'neq.'+TEST_CONSULTANT_ID,order:'full_name.asc,id.asc',limit:'4'
  });
  return profiles.filter(profile=>UUID.test(profile.id)&&profile.role==='consultant').slice(0,4);
}
async function fetchPortfolio(cfg,ids){
  const pageSize=400,maxLeads=2000;
  const leads=new Map();
  for(let offset=0;offset<=maxLeads;offset+=pageSize){
    const rows=await rest(cfg,'crm_pilot_leads',{
      select:'id,display_name,phone,store,source,is_test,owner_consultant_id,stage,last_message_at,last_read_at,created_at,next_contact_on,next_contact_action,is_builder,crm_last_message_direction,latest_outgoing:crm_pilot_messages!crm_pilot_messages_lead_id_fkey(event_at),latest_activity:crm_pilot_messages!crm_pilot_messages_lead_id_fkey(event_at,direction)',
      'latest_outgoing.source':'eq.zapi','latest_outgoing.direction':'eq.saida',
      'latest_outgoing.kind':'not.in.(protocol,reaction,unknown)',
      'latest_outgoing.order':'event_at.desc','latest_outgoing.limit':'1',
      'latest_activity.source':'eq.zapi','latest_activity.kind':'not.in.(protocol,reaction,unknown)',
      'latest_activity.order':'event_at.desc,id.desc','latest_activity.limit':String(RECENT_ACTIVITY_LIMIT),
      owner_consultant_id:'in.('+ids.join(',')+')',order:'last_message_at.desc.nullslast,id.asc',
      offset:String(offset),limit:String(offset===maxLeads?1:pageSize)
    });
    if(offset===maxLeads)return {leads:[...leads.values()],partial:rows.length>0};
    for(const row of rows)leads.set(row.id,row);
    if(rows.length<pageSize)return {leads:[...leads.values()],partial:false};
  }
}
async function verifyMaster(cfg,token){
  const response=await fetch(cfg.url+'/auth/v1/user',{
    headers:{apikey:cfg.service,Authorization:'Bearer '+token},signal:AbortSignal.timeout(7000)
  });
  if(response.status===429||response.status>=500)throw Error('authentication_unavailable');
  if(!response.ok)return false;
  const user=await response.json();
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
  try{authorized=await verifyMaster(cfg,token)}catch{return reply(res,503,{error:'authentication_unavailable'})}
  if(!authorized)return reply(res,403,{error:'forbidden'});
  const view=typeof req.query?.view==='string'?req.query.view:'summary';
  if(!['summary','messages','builders','return-execution','global','global-listings'].includes(view))return reply(res,400,{error:'invalid_view'});
  try{
    if((view==='global'||view==='global-listings') && authorized!==GLOBAL_DIRECTOR_ID)
      return reply(res,403,{error:'forbidden'});
    if(view==='global-listings'){
      const after=req.query.after;
      if(after!==undefined && (typeof after!=='string'||!/^[a-z0-9][a-z0-9:_-]{0,159}$/.test(after)))
        return reply(res,400,{error:'invalid_cursor'});
      const params={
        select:'listing_key,title,kind,channel,market,status,destination_url,source_url,commission_note,checked_at',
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
    if(view==='builders')return reply(res,200,{contacts:await rest(cfg,'rpc/crm_thiago_builder_prospecting',{})});
    // Somente os 4 consultores comerciais registrados, nunca usuários administrativos.
    const consultants=await listMasterConsultants(cfg);
    const consultantId=req.query?.consultant_id;
    const scoped=consultantId!==undefined;
    if(scoped&&(typeof consultantId!=='string'||!consultants.some(c=>c.id===consultantId)))
      return reply(res,404,{error:'not_found'});
    const selectedConsultants=scoped?consultants.filter(c=>c.id===consultantId):consultants;
    const ids=selectedConsultants.map(x=>x.id);
    if(view==='return-execution'){
      const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
      const tasks=ids.length?await rest(cfg,'crm_return_tasks',{
        select:'id,lead_id,owner_consultant_id,scheduled_on,completed_at,lead:crm_pilot_leads(owner_consultant_id,next_contact_on,stage)',
        owner_consultant_id:'in.('+ids.join(',')+')',scheduled_on:'eq.'+day,
        order:'id.asc',limit:'501'
      }):[];
      const report=tasks.slice(0,500)
        .filter(({completed_at,lead,owner_consultant_id,scheduled_on})=>completed_at||(lead&&
          lead.owner_consultant_id===owner_consultant_id&&lead.next_contact_on===scheduled_on&&
          !['ganho','perdido'].includes(lead.stage)
        ))
        .map(({lead,...task})=>task);
      return reply(res,200,{day,tasks:report,partial:tasks.length>500});
    }
    if(view==='messages'){
      const leadId=typeof req.query?.lead_id==='string'?req.query.lead_id:'';
      if(!UUID.test(leadId)||!ids.length)return reply(res,404,{error:'not_found'});
      const {before_at:beforeAt,before_id:beforeId}=req.query;
      const hasCursor=beforeAt!==undefined||beforeId!==undefined;
      if(hasCursor&&(typeof beforeId!=='string'||!UUID.test(beforeId)||typeof beforeAt!=='string'||
        !MESSAGE_TIMESTAMP.test(beforeAt)||!Number.isFinite(Date.parse(beforeAt))))
        return reply(res,400,{error:'invalid_message_cursor'});
      const found=await rest(cfg,'crm_pilot_leads',{
        select:'id,owner_consultant_id',id:'eq.'+leadId,
        owner_consultant_id:'in.('+ids.join(',')+')',limit:'1'
      });
      if(!found.length)return reply(res,404,{error:'not_found'});
      const pageSize=scoped?200:150;
      const page={select:'id,lead_id,direction,kind,body,media_name,event_at',
        lead_id:'eq.'+leadId,kind:'neq.protocol',order:'event_at.desc,id.desc',limit:String(pageSize+1)};
      if(hasCursor)page.or='(event_at.lt.'+beforeAt+',and(event_at.eq.'+beforeAt+',id.lt.'+beforeId+'))';
      const rows=await rest(cfg,'crm_pilot_messages',page);
      const messages=rows.slice(0,pageSize);
      const oldest=messages.at(-1);
      const olderCursor=rows.length>pageSize?{id:oldest.id,eventAt:oldest.event_at}:null;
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
module.exports.listMasterConsultants=listMasterConsultants;
