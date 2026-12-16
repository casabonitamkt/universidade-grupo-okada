'use strict';
const m=require('../lib/muse-integration.cjs');
const auth=require('../lib/crm-auth.cjs');
const push=require('../lib/crm-notifications.cjs');
module.exports=async function handler(req,res){
  if(!['GET','POST'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    const {config,id}=await auth.actor(req);
    if(req.method==='GET'){
      const settings=push.settings();
      const rows=await push.list(config,id);
      return m.reply(res,200,{public_key:settings.publicKey,user_id:id,subscribed:rows.length>0,subscription_count:rows.length});
    }
    const input=await auth.body(req,8192);
    if(input.action==='subscription_status'){
      if(!push.endpointAllowed(input.endpoint))throw new m.ApiError(422,'invalid_push_endpoint');
      const rows=await m.rest(config,m.query('crm_push_subscriptions',{
        select:'endpoint',user_id:'eq.'+id,revoked_at:'is.null'
      }));
      return m.reply(res,200,{subscribed:rows.some(row=>row.endpoint===input.endpoint)});
    }
    if(input.action==='subscribe'){
      push.settings();
      const value=push.subscription(input.subscription);
      const rows=await push.list(config,id);
      if(rows.length>=push.MAX_DEVICES&&!rows.some(x=>x.endpoint===value.endpoint))throw new m.ApiError(422,'device_limit_reached');
      await m.rest(config,'crm_push_subscriptions?on_conflict=endpoint',{
        method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({...value,user_id:id,revoked_at:null,updated_at:new Date().toISOString()})
      });
      return m.reply(res,201,{subscribed:true});
    }
    if(input.action==='unsubscribe'){
      if(!push.endpointAllowed(input.endpoint))throw new m.ApiError(422,'invalid_push_endpoint');
      await m.rest(config,m.query('crm_push_subscriptions',{user_id:'eq.'+id,endpoint:'eq.'+input.endpoint}),{
        method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({revoked_at:new Date().toISOString(),updated_at:new Date().toISOString()})
      });
      return m.reply(res,200,{subscribed:false});
    }
    if(input.action==='test'){
      if(!push.endpointAllowed(input.endpoint))throw new m.ApiError(422,'invalid_push_endpoint');
      const rows=(await push.list(config,id)).filter(x=>x.endpoint===input.endpoint);
      if(!rows.length)throw new m.ApiError(409,'device_not_subscribed');
      const result=await push.sendOne(config,rows[0],{type:'test',title:'Teste de aviso do CRM',body:'Teste fictício. Os avisos deste aparelho foram ativados.',url:'/crm-piloto.html',tag:'crm-push-test'});
      if(!result.accepted)throw new m.ApiError(503,'push_not_accepted');
      return m.reply(res,200,{accepted_by_push_service:true,device_delivery_confirmed:false});
    }
    throw new m.ApiError(422,'invalid_action');
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
