'use strict';
// Muse — resumo diário das consultoras (crm_daily_consultant_summaries).
// Caminho de escrita da rotina das 08:00: POST grava (upsert) o resumo do
// dia anterior de UMA consultora; GET lista os resumos gravados.
// Escopo restrito a essa tabela; nenhuma outra área do CRM é tocada.
// Autenticação idêntica aos demais endpoints /api/muse-* (lib/muse-integration).
//
// Exemplo de payload (POST):
// {
//   "summary_date": "2026-12-16",
//   "consultant": "aline",
//   "returns_planned": 4, "returns_done": 3,
//   "returns_missed": [{"client": "Maria Silva", "action": "Enviar orçamento do sofá"}],
//   "clients_attended": 6,
//   "new_leads": 2, "new_leads_test": 0,
//   "new_leads_detail": [{"name": "João Pedro", "source": "muse", "is_test": false}],
//   "next_steps": [{"client": "Maria Silva", "action": "Retornar com medidas", "scheduled_on": "2026-12-18"}],
//   "note": "Contexto factual do dia, quando houver."
// }
const m=require('../lib/muse-integration.cjs');
const daily=require('../lib/muse-daily-summary.cjs');

module.exports=async function handler(req,res){
  if(!['GET','POST'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    m.authenticateMuse(req);
    const config=m.cfg();
    if(req.method==='GET'){
      const filters={};
      if(typeof req.query?.date==='string'&&req.query.date)filters.date=req.query.date;
      if(typeof req.query?.consultant==='string'&&req.query.consultant)filters.consultant=req.query.consultant;
      if(typeof req.query?.limit==='string'&&req.query.limit!==''){
        const limit=Number(req.query.limit);
        if(!Number.isInteger(limit))throw new m.ApiError(400,'invalid_limit');
        filters.limit=limit;
      }
      return m.reply(res,200,await daily.listSummaries(config,filters));
    }
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw new m.ApiError(415,'json_required');
    const raw=await m.readRaw(req,m.MAX_JSON_BYTES);
    let input;try{input=JSON.parse(raw.toString('utf8'))}catch{throw new m.ApiError(400,'invalid_json')}
    return m.reply(res,200,{summary:await daily.upsertSummary(config,input)});
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
