'use strict';
const m=require('../lib/muse-integration.cjs');
const notifications=require('../lib/crm-notifications.cjs');

module.exports=async function handler(req,res){
  if(!['POST','GET'].includes(req.method))return m.reply(res,405,{error:'method_not_allowed'});
  try{
    if(req.method==='GET'){
      const config=m.cfg();
      const userId=await m.authenticateHuman(req,config);
      const search=typeof req.query?.search==='string'?req.query.search:'';
      if(search){
        // Busca por produto/interesse só na qualificação dos leads da ponte
        // que pertencem à própria consultora autenticada.
        const results=await m.searchOwnLeadDetails(config,userId,search);
        return m.reply(res,200,{results});
      }
      const leadId=typeof req.query?.lead_id==='string'?req.query.lead_id:'';
      await m.authorizeLead(config,userId,leadId);
      const details=await m.rest(config,m.query('crm_muse_lead_details',{
        select:'lead_id,channel,channel_account_id,external_contact_id,external_conversation_id,city,state,product_interest,room,qualification_summary,is_test,store_id',lead_id:'eq.'+leadId,limit:'1'
      }));
      if(!details?.[0])throw new m.ApiError(404,'lead_not_found');
      const photos=await m.rest(config,m.query('crm_muse_uploads',{
        select:'id,filename,mime_type,byte_size',lead_id:'eq.'+leadId,status:'eq.ready',order:'created_at.asc',limit:'20'
      }));
      return m.reply(res,200,{...details[0],attachments:(photos||[]).map(p=>({upload_id:p.id,filename:p.filename,mime_type:p.mime_type,byte_size:p.byte_size}))});
    }
    m.authenticateMuse(req);
    const config=m.cfg();
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw new m.ApiError(415,'json_required');
    const raw=await m.readRaw(req,m.MAX_JSON_BYTES);
    let input;try{input=JSON.parse(raw.toString('utf8'))}catch{throw new m.ApiError(400,'invalid_json')}
    const payload=m.normalizePayload(input,req.headers['idempotency-key']);
    const result=await m.rest(config,'rpc/crm_muse_ingest',{
      method:'POST',body:JSON.stringify({p_payload:payload,p_event_id:payload.external_event_id,p_request_hash:m.payloadHash(payload)})
    });
    if(!result||!m.UUID.test(result.lead_id||'')||!m.UUID.test(result.owner_consultant_id||''))throw new Error('invalid_rpc_response');
    // Intake is committed before delivery. Push failures must not duplicate or
    // roll back the lead; the transactional outbox is retried by maintenance.
    if(!result.is_test&&result.owner_consultant_id){
      try{await notifications.dispatch(config,{leadId:result.lead_id,limit:4});}
      catch{console.warn('crm_push_deferred');}
    }
    return m.reply(res,result.duplicate||!result.created?200:201,result);
  }catch(error){return m.fail(res,error);}
};
module.exports.config={api:{bodyParser:false}};
