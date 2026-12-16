'use strict';
const m=require('../lib/muse-integration.cjs');
const auth=require('../lib/crm-auth.cjs');

function validSelection(values){
  return Array.isArray(values)&&values.length<=Object.keys(m.CONSULTANTS).length&&
    new Set(values).size===values.length&&
    values.every(value=>typeof value==='string'&&Object.hasOwn(m.CONSULTANTS,value));
}

module.exports=async function handler(req,res){
  if(!['GET','POST'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    const {config}=await auth.actor(req,{directorOnly:true,allowDeploymentPreview:true});
    let args={};
    if(req.method==='POST'){
      const {enabled,expected}=await auth.body(req,2048);
      if(!validSelection(enabled)||!enabled.length||!validSelection(expected))
        throw new m.ApiError(422,'invalid_routing');
      args={p_enabled:enabled,p_expected:expected};
    }
    const consultants=await m.rest(config,'rpc/crm_muse_master_routing',{
      method:'POST',body:JSON.stringify(args)
    });
    if(!Array.isArray(consultants))throw new Error('invalid_routing_response');
    return m.reply(res,200,{consultants});
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
