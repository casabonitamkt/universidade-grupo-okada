'use strict';
const m=require('../lib/muse-integration.cjs');
const auth=require('../lib/crm-auth.cjs');
async function admin(config,path,options={}){
  const response=await fetch(config.url+'/auth/v1/admin/'+path,{...options,headers:{apikey:config.service,Authorization:'Bearer '+config.service,'Content-Type':'application/json',...options.headers},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new m.ApiError(503,'access_service_unavailable');
  return response.json();
}
function maskedEmail(email){
  if(typeof email!=='string'||!email.includes('@'))return null;
  const [name,domain]=email.split('@');return name.slice(0,2)+'***@'+domain;
}
module.exports=async function handler(req,res){
  if(!['GET','POST'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  let reservation;
  try{
    const {config,id}=await auth.actor(req,{directorOnly:true});
    if(req.method==='GET'){
      const profiles=[];
      for(let offset=0;;offset+=200){
        const page=await m.rest(config,m.query('profiles',{select:'id,full_name,role',role:'in.(consultant,marketing)',order:'full_name.asc,id.asc',limit:'200',offset:String(offset)}));
        profiles.push(...page);if(page.length<200)break;
      }
      const users=[];
      for(let start=0;start<profiles.length;start+=8){
        const group=await Promise.all(profiles.slice(start,start+8).map(async profile=>{
          try{
            const result=await admin(config,'users/'+profile.id),user=result.user||result;
            return {id:profile.id,full_name:profile.full_name,role:profile.role,email_masked:maskedEmail(user.email),first_login_pending:!user.last_sign_in_at,email_confirmed:!!user.email_confirmed_at,has_password:null,sign_in_allowed:!user.banned_until||Date.parse(user.banned_until)<=Date.now()};
          }catch{
            // A single unreadable auth user must not take down the whole list:
            // show that person as "needs review" instead of failing with 503.
            return {id:profile.id,full_name:profile.full_name,role:profile.role,email_masked:null,first_login_pending:true,email_confirmed:false,has_password:null,sign_in_allowed:false};
          }
        }));users.push(...group);
      }
      return m.reply(res,200,{users});
    }
    const input=await auth.body(req,2048);
    if(input.action!=='create_access_link'||!m.UUID.test(input.user_id||''))throw new m.ApiError(422,'invalid_access_request');
    try{reservation=await m.rest(config,'rpc/crm_reserve_access_link',{method:'POST',body:JSON.stringify({p_actor:id,p_target:input.user_id})});}
    catch(error){if(error instanceof m.ApiError)throw error;throw error;}
    if(!reservation?.reservation_id)throw new m.ApiError(503,'access_service_unavailable');
    const result=await admin(config,'users/'+input.user_id),user=result.user||result;
    if(user.id!==input.user_id||typeof user.email!=='string'||(user.banned_until&&Date.parse(user.banned_until)>Date.now()))throw new m.ApiError(422,'consultant_unavailable');
    const link=await admin(config,'generate_link',{method:'POST',body:JSON.stringify({type:'recovery',email:user.email,redirect_to:'https://universidade-grupo-okada.vercel.app/recuperar-senha.html'})});
    const hash=link.hashed_token||link.properties?.hashed_token;
    if(typeof hash!=='string'||!/^[a-f0-9]{32,256}$/i.test(hash))throw new m.ApiError(503,'access_link_unavailable');
    await m.rest(config,m.query('crm_access_link_audit',{id:'eq.'+reservation.reservation_id}),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status:'issued'})});
    return m.reply(res,201,{url:'https://universidade-grupo-okada.vercel.app/recuperar-senha.html?token_hash='+hash+'&type=recovery',single_use:true});
  }catch(error){
    if(reservation?.reservation_id){try{await m.rest(m.cfg(),m.query('crm_access_link_audit',{id:'eq.'+reservation.reservation_id}),{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status:'failed'})});}catch{}}
    return m.fail(res,error);
  }
};
module.exports.config={api:{bodyParser:false}};
