'use strict';
const webpush=require('./crm-web-push.cjs');
const m=require('./muse-integration.cjs');
const MAX_DEVICES=8;
function settings(){
  const publicKey=process.env.CRM_PUSH_VAPID_PUBLIC_KEY,privateKey=process.env.CRM_PUSH_VAPID_PRIVATE_KEY;
  if(!publicKey||!privateKey)throw new m.ApiError(503,'push_not_configured');
  return {subject:'https://universidade-grupo-okada.vercel.app',publicKey,privateKey};
}
function endpointAllowed(value){
  try{
    const u=new URL(value);
    const h=u.hostname;
    return value.length<=2048&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&(
      h==='fcm.googleapis.com'||h==='updates.push.services.mozilla.com'||h==='push.services.mozilla.com'||h==='web.push.apple.com'||h.endsWith('.push.apple.com')||h.endsWith('.notify.windows.com')
    );
  }catch{return false;}
}
function subscription(input){
  if(!input||typeof input!=='object'||!endpointAllowed(input.endpoint))throw new m.ApiError(422,'unsupported_push_endpoint');
  const p256dh=input.keys?.p256dh,auth=input.keys?.auth;
  if(typeof p256dh!=='string'||!/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(p256dh)||Buffer.from(p256dh,'base64url').length!==65||typeof auth!=='string'||!/^[A-Za-z0-9_-]{20,30}={0,2}$/.test(auth)||Buffer.from(auth,'base64url').length!==16)throw new m.ApiError(422,'invalid_push_subscription');
  return {endpoint:input.endpoint,p256dh,auth};
}
async function list(config,userId){
  return m.rest(config,m.query('crm_push_subscriptions',{select:'id,endpoint,p256dh,auth',user_id:'eq.'+userId,revoked_at:'is.null',limit:String(MAX_DEVICES)}));
}
async function sendOne(config,row,payload){
  if(!endpointAllowed(row.endpoint))return {accepted:false,permanent:true,code:'endpoint_rejected'};
  try{
    await webpush.sendNotification({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},JSON.stringify(payload),{
      vapidDetails:settings(),TTL:3600,urgency:'high',timeout:6000,topic:m.sha256(payload.tag||'crm').slice(0,32)
    });
    try{await m.rest(config,m.query('crm_push_subscriptions',{id:'eq.'+row.id}),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({last_success_at:new Date().toISOString()})});}catch{}
    return {accepted:true};
  }catch(error){
    const status=Number(error?.statusCode)||0,permanent=status===404||status===410;
    try{await m.rest(config,m.query('crm_push_subscriptions',{id:'eq.'+row.id}),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({last_error_at:new Date().toISOString(),...(permanent?{revoked_at:new Date().toISOString()}: {})})});}catch{}
    return {accepted:false,permanent,code:status?'push_'+status:'push_unavailable'};
  }
}
async function dispatch(config,{leadId=null,limit=10}={}){
  try{settings();}catch{return {status:'not_configured',accepted:0};}
  const jobs=await m.rest(config,'rpc/crm_claim_notification_jobs',{method:'POST',body:JSON.stringify({p_limit:limit,p_lead_id:leadId})});
  let accepted=0;
  for(const job of jobs||[]){
    let change;
    const leads=await m.rest(config,m.query('crm_pilot_leads',{select:'id,owner_consultant_id,is_test,archived_at,display_name',id:'eq.'+job.lead_id,limit:'1'}));
    const lead=leads?.[0];
    let attended=false;
    if(lead&&job.kind==='stalled'){
      const current=await m.rest(config,m.query('crm_pilot_leads',{select:'first_contact_at,assigned_at,stage',id:'eq.'+job.lead_id,limit:'1'}));
      attended=!current?.[0]||!!current[0].first_contact_at||!current[0].assigned_at||['ganho','perdido'].includes(current[0].stage);
    }
    if(!lead||lead.owner_consultant_id!==job.user_id||lead.is_test||lead.archived_at||attended||String(lead.display_name||'').startsWith('[TESTE MUSE]'))change={status:'suppressed',error_code:'no_longer_eligible',locked_at:null};
    else{
      const rows=await list(config,job.user_id);
      const payload={type:job.kind==='stalled'?'sla':'lead',title:job.kind==='stalled'?'Lead aguardando atendimento':'Novo lead na sua carteira',body:job.kind==='stalled'?'Há um lead sem primeiro contato registrado. Abra o CRM para conferir.':'Abra o CRM para conferir a qualificação e iniciar o atendimento.',url:'/crm-piloto.html?lead='+lead.id,tag:'crm-'+job.id};
      // Provider acceptance is recorded; it is not proof the handset displayed it.
      const outcomes=await Promise.all(rows.map(row=>sendOne(config,row,payload)));
      if(outcomes.some(x=>x.accepted)){accepted++;change={status:'sent',accepted_at:new Date().toISOString(),locked_at:null,error_code:null};}
      else{
        const exhausted=job.attempts>=8;
        change={status:exhausted?'failed':'pending',locked_at:null,error_code:rows.length?'push_unavailable':'no_active_device',next_attempt_at:new Date(Date.now()+(rows.length?Math.min(3600,30*2**Math.min(job.attempts,7)):300)*1000).toISOString()};
      }
    }
    await m.rest(config,m.query('crm_notification_jobs',{id:'eq.'+job.id,status:'eq.sending'}),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify(change)});
  }
  return {status:accepted?'accepted_by_push_service':'queued',accepted,processed:(jobs||[]).length};
}
module.exports={MAX_DEVICES,settings,endpointAllowed,subscription,list,sendOne,dispatch};
