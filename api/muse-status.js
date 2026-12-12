'use strict';
const m=require('../lib/muse-integration.cjs');
module.exports=async function handler(req,res){
  if(req.method!=='GET')return m.reply(res,405,{error:'method_not_allowed'});
  try{m.authenticateMuse(req);m.cfg();return m.reply(res,200,{authenticated:true,integration:'muse',scopes:['leads:write','uploads:write'],customer_data_returned:false});}
  catch(error){return m.fail(res,error);}
};
