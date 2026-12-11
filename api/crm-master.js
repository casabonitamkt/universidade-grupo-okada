'use strict';
// Consulta gerencial da Casa Bonita e lançamentos financeiros restritos à diretoria da Global.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Perfil de homologação, fora da lista comercial no Master.
const TEST_CONSULTANT_ID='e83b95a9-49be-4577-b56e-1a57232df7ec';
const GLOBAL_DIRECTOR_ID='4215da90-7c48-4c6b-bd96-af504c9557b5';
const MASTER_IDS=new Set([GLOBAL_DIRECTOR_ID,'2846416e-03af-432d-b2d2-26431d5d069f']);
const LISTING_KEY=/^[a-z0-9][a-z0-9:_-]{0,159}$/;
const FINANCE_CURRENCIES=new Set(['BRL','USD','EUR','GBP','MXN']);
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
async function fetchPortfolio(cfg,ids){
  const pageSize=400,maxLeads=2000;
  const leads=new Map();
  for(let offset=0;offset<=maxLeads;offset+=pageSize){
    const rows=await rest(cfg,'crm_pilot_leads',{
      select:'id,display_name,phone,store,source,owner_consultant_id,stage,last_message_at,last_read_at,created_at,next_contact_on,next_contact_action,is_builder,crm_last_message_direction',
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
  if(!response.ok)return false;
  const user=await response.json();
  if(!UUID.test(user?.id||'')||!MASTER_IDS.has(user.id))return false;
  const profile=await rest(cfg,'profiles',{select:'id,role',id:'eq.'+user.id,limit:'1'});
  return profile[0]?.id===user.id && profile[0]?.role==='admin' ? user.id : false;
}
function financeEntry(body){
  let input;
  try{input=typeof body==='string'?JSON.parse(body):body}catch{return null}
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  const {listing_key,kind,amount_cents,currency,occurred_on}=input;
  const reference=typeof input.reference==='string'?input.reference.trim():'';
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  if(typeof listing_key!=='string'||!LISTING_KEY.test(listing_key)||!['sale','commission'].includes(kind)||
    !Number.isInteger(amount_cents)||amount_cents<1||amount_cents>2147483647||!FINANCE_CURRENCIES.has(currency)||
    !reference||reference.length>120||/[\u0000-\u001f\u007f]/.test(reference)||
    typeof occurred_on!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(occurred_on)||occurred_on<'1000-01-01'||occurred_on>today)return null;
  const timestamp=Date.parse(occurred_on+'T00:00:00Z');
  if(!Number.isFinite(timestamp)||new Date(timestamp).toISOString().slice(0,10)!==occurred_on)return null;
  return {listing_key,kind,amount_cents,currency,occurred_on,reference};
}
async function globalFinance(req,res,cfg){
  if(req.method==='POST'){
    const entry=financeEntry(req.body);
    if(!entry)return reply(res,400,{error:'invalid_finance_entry'});
    const listings=await rest(cfg,'gdv_listings',{
      select:'listing_key',listing_key:'eq.'+entry.listing_key,kind:'in.(proprio,afiliado)',limit:'1'
    });
    if(!listings.length)return reply(res,400,{error:'unknown_listing'});
    const response=await fetch(cfg.url+'/rest/v1/gdv_finance_entries',{
      method:'POST',signal:AbortSignal.timeout(9000),
      headers:{apikey:cfg.service,Authorization:'Bearer '+cfg.service,'Content-Type':'application/json',Prefer:'return=minimal'},
      body:JSON.stringify(entry)
    });
    if(response.ok)return reply(res,201,{recorded:true});
    if(response.status===409){
      const failure=await response.json().catch(()=>({}));
      if(failure.code==='23505')return reply(res,409,{error:'duplicate_finance_entry'});
      if(failure.code==='23503')return reply(res,400,{error:'unknown_listing'});
    }
    return reply(res,503,{error:'finance_unavailable'});
  }
  const {month,after}=req.query;
  if(typeof month!=='string'||!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)||month>'9998-12'||
    (after!==undefined&&(typeof after!=='string'||!/^\d{1,15}$/.test(after)||Number(after)<1)))
    return reply(res,400,{error:'invalid_finance_period'});
  const [year,monthNumber]=month.split('-').map(Number);
  const nextMonth=new Date(Date.UTC(year,monthNumber,1)).toISOString().slice(0,10);
  const filters={select:'id,listing_key,kind,amount_cents,currency,occurred_on,reference,source,status,gdv_listings(title)',
    and:'(occurred_on.gte.'+month+'-01,occurred_on.lt.'+nextMonth+')',order:'id.desc',limit:'101'};
  if(after)filters.id='lt.'+after;
  const rows=await rest(cfg,'gdv_finance_entries',filters);
  const entries=rows.slice(0,100);
  return reply(res,200,{entries,next:rows.length>100?String(entries[99].id):null});
}
module.exports=async function handler(req,res){
  const view=typeof req.query?.view==='string'?req.query.view:'summary';
  if(req.method!=='GET'&&!(req.method==='POST'&&view==='global-finance'))return reply(res,405,{error:'method_not_allowed'});
  const env=process.env;
  if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)
    return reply(res,503,{error:'service_unavailable'});
  const token=/^Bearer (.{10,6000})$/.exec(req.headers.authorization||'')?.[1];
  if(!token)return reply(res,401,{error:'authentication_required'});
  const cfg={url:env.SUPABASE_URL.replace(/\/$/,''),service:env.SUPABASE_SERVICE_ROLE_KEY};
  let authorized=false;
  try{authorized=await verifyMaster(cfg,token)}catch{return reply(res,503,{error:'authentication_unavailable'})}
  if(!authorized)return reply(res,403,{error:'forbidden'});
  if(!['summary','messages','builders','return-execution','global','global-listings','global-finance'].includes(view))return reply(res,400,{error:'invalid_view'});
  try{
    if(['global','global-listings','global-finance'].includes(view) && authorized!==GLOBAL_DIRECTOR_ID)
      return reply(res,403,{error:'forbidden'});
    if(view==='global-finance')return await globalFinance(req,res,cfg);
    if(view==='global-listings'){
      const after=req.query.after;
      if(after!==undefined && (typeof after!=='string'||!LISTING_KEY.test(after)))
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
        lead_id:'eq.'+leadId,order:'event_at.desc',limit:scoped?'200':'150'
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
