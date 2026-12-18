'use strict';
// Muse — leitura e escrita do inventário da Global (gdv_listings).
// Escopo restrito a essa tabela; nenhuma outra área do CRM é tocada.
// Autenticação idêntica aos demais endpoints /api/muse-* (lib/muse-integration).
const m=require('../lib/muse-integration.cjs');
const ads=require('../lib/muse-global-ads.cjs');

module.exports=async function handler(req,res){
  if(!['GET','POST','PATCH'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    m.authenticateMuse(req);
    const config=m.cfg();
    if(req.method==='GET'){
      const key=typeof req.query?.key==='string'?req.query.key:'';
      if(key)return m.reply(res,200,{listing:await ads.getListing(config,key)});
      const after=typeof req.query?.after==='string'?req.query.after:null;
      if(after!==null&&!ads.KEY.test(after))throw new m.ApiError(400,'invalid_cursor');
      return m.reply(res,200,await ads.listListings(config,after));
    }
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw new m.ApiError(415,'json_required');
    const raw=await m.readRaw(req,m.MAX_JSON_BYTES);
    let input;try{input=JSON.parse(raw.toString('utf8'))}catch{throw new m.ApiError(400,'invalid_json')}
    if(req.method==='POST')return m.reply(res,201,{listing:await ads.createListing(config,input)});
    return m.reply(res,200,{listing:await ads.updateListing(config,input)});
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
