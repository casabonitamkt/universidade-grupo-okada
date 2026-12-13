'use strict';
const m=require('../lib/muse-integration.cjs');
const auth=require('../lib/crm-auth.cjs');

module.exports=async function handler(req,res){
  if(!['GET','POST'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    const {config,id}=await auth.actor(req,{directorOnly:true,allowDeploymentPreview:true});
    const leadId=req.query?.lead_id;
    if(typeof leadId!=='string'||!m.UUID.test(leadId))throw new m.ApiError(400,'invalid_lead_id');
    let args={p_lead:leadId,p_actor:id};
    if(req.method==='POST'){
      const {target,expected_owner,request_id,revision}=await auth.body(req,2048);
      if(![target,expected_owner,request_id].every(value=>typeof value==='string'&&m.UUID.test(value))||
        (revision!==null&&(typeof revision!=='string'||!m.UUID.test(revision))))
        throw new m.ApiError(422,'invalid_routing');
      args={...args,p_target:target,p_expected_owner:expected_owner,p_request_id:request_id,p_expected_move:revision};
    }
    const result=await m.rest(config,'rpc/crm_muse_master_assignment',{method:'POST',body:JSON.stringify(args)});
    if(!result?.owner_consultant_id||!Array.isArray(result.candidates)||!Array.isArray(result.history))
      throw new Error('invalid_assignment_response');
    return m.reply(res,200,result);
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
