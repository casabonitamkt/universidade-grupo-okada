'use strict';
// M1: anexo do PDF da proposta (Modelo 7) ao lead.
// Reaproveita o padrao de api/muse-upload.js + api/crm-media.js: bucket
// privado acessado so com service_role, linha reservada em tabela propria
// (crm_lead_proposals) antes do upload e bytes servidos pela API depois de
// verificar a dona do lead (ou Master). Nao reutiliza crm_muse_uploads
// porque aquela tabela/bucket so aceitam imagens (check de mime e limite
// de 3 MB) da ponte da Muse; PDF de orcamento precisa de trilha propria.
const {randomUUID,createHash}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUCKET='crm-lead-proposals';
const MAX_BYTES=10*1024*1024;
const MASTER_IDS=new Set(['4215da90-7c48-4c6b-bd96-af504c9557b5','2846416e-03af-432d-b2d2-26431d5d069f']);
function reply(res,status,data){res.setHeader('Cache-Control','private, no-store, max-age=0');res.setHeader('X-Content-Type-Options','nosniff');return res.status(status).json(data);}
function cfg(){const url=process.env.SUPABASE_URL?.replace(/\/$/,'');const service=process.env.SUPABASE_SERVICE_ROLE_KEY;if(!url||!service)return null;return{url,service};}
async function rest(c,path,options={}){const r=await fetch(c.url+'/rest/v1/'+path,{...options,headers:{apikey:c.service,Authorization:'Bearer '+c.service,'Content-Type':'application/json',...(options.headers||{})},signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error('db_'+r.status);const t=await r.text();return t?JSON.parse(t):null;}
async function authorizedUser(c,token){const r=await fetch(c.url+'/auth/v1/user',{headers:{apikey:c.service,Authorization:'Bearer '+token},signal:AbortSignal.timeout(7000)});if(!r.ok)return null;const u=await r.json();return UUID.test(u?.id||'')?u.id:null;}
async function canAccessLead(c,userId,leadId){
  const leads=await rest(c,'crm_pilot_leads?'+new URLSearchParams({select:'id,owner_consultant_id',id:'eq.'+leadId,limit:'1'}));
  if(!leads?.[0])return false;
  if(leads[0].owner_consultant_id===userId)return true;
  if(!MASTER_IDS.has(userId))return false;
  const profiles=await rest(c,'profiles?'+new URLSearchParams({select:'id,role',id:'eq.'+userId,limit:'1'}));
  return profiles?.[0]?.id===userId&&profiles[0].role==='admin';
}
function storageUrl(c,path){return c.url+'/storage/v1/object/'+BUCKET+'/'+path.split('/').map(encodeURIComponent).join('/');}
async function readRaw(req,limit){const chunks=[];let total=0;for await(const chunk of req){const b=Buffer.from(chunk);total+=b.length;if(total>limit){const e=new Error('too_large');e.code=413;throw e;}chunks.push(b);}return Buffer.concat(chunks,total);}
module.exports=async function handler(req,res){
  const c=cfg();if(!c)return reply(res,503,{error:'service_unavailable'});
  const authHeader=typeof req.headers.authorization==='string'?req.headers.authorization:'';
  const token=authHeader.startsWith('Bearer ')&&authHeader.length>17?authHeader.slice(7):null;
  if(!token)return reply(res,401,{error:'authentication_required'});
  let userId;try{userId=await authorizedUser(c,token);}catch{return reply(res,503,{error:'authentication_unavailable'});}
  if(!userId)return reply(res,401,{error:'authentication_required'});
  try{
    if(req.method==='GET'&&typeof req.query?.attachment_id==='string'){
      const id=req.query.attachment_id;if(!UUID.test(id))return reply(res,400,{error:'invalid_attachment_id'});
      const rows=await rest(c,'crm_lead_proposals?'+new URLSearchParams({select:'id,lead_id,object_path,filename,byte_size',id:'eq.'+id,status:'eq.ready',limit:'1'}));
      if(!rows?.[0])return reply(res,404,{error:'not_found'});
      if(!await canAccessLead(c,userId,rows[0].lead_id))return reply(res,404,{error:'not_found'});
      const file=await fetch(storageUrl(c,rows[0].object_path),{headers:{apikey:c.service,Authorization:'Bearer '+c.service},signal:AbortSignal.timeout(20000)});
      if(!file.ok)return reply(res,404,{error:'file_not_available'});
      const bytes=Buffer.from(await file.arrayBuffer());
      res.setHeader('Cache-Control','private, no-store, max-age=0');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Type','application/pdf');
      res.setHeader('Content-Disposition','attachment; filename="'+rows[0].filename.replace(/["\\]/g,'_')+'"');
      return res.status(200).send(bytes);
    }
    const leadId=typeof req.query?.lead_id==='string'?req.query.lead_id:'';
    if(!UUID.test(leadId))return reply(res,400,{error:'invalid_lead_id'});
    if(!await canAccessLead(c,userId,leadId))return reply(res,404,{error:'not_found'});
    if(req.method==='GET'){
      const rows=await rest(c,'crm_lead_proposals?'+new URLSearchParams({select:'id,filename,byte_size,created_at',lead_id:'eq.'+leadId,status:'eq.ready',order:'created_at.desc',limit:'20'}));
      return reply(res,200,{attachments:rows||[]});
    }
    if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
    const mime=typeof req.headers['content-type']==='string'?req.headers['content-type'].split(';',1)[0].trim().toLowerCase():'';
    if(mime!=='application/pdf')return reply(res,415,{error:'pdf_required'});
    let bytes;try{bytes=await readRaw(req,MAX_BYTES);}catch(e){return reply(res,e.code===413?413:400,{error:e.code===413?'file_too_large':'read_failed'});}
    if(!bytes.length||bytes.length>MAX_BYTES)return reply(res,422,{error:'invalid_file_size'});
    if(bytes.subarray(0,5).toString('ascii')!=='%PDF-')return reply(res,422,{error:'invalid_pdf_signature'});
    const requested=req.headers['x-file-name'];
    if(requested!==undefined&&(typeof requested!=='string'||requested.length>120||/[\x00-\x1f\x7f]/.test(requested)))return reply(res,422,{error:'invalid_filename'});
    const filename=((requested||'orcamento.pdf').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Za-z0-9._-]/g,'_').replace(/\.pdf$/i,'')||'orcamento')+'.pdf';
    const id=randomUUID();
    const objectPath=leadId+'/'+id+'.pdf';
    await rest(c,'crm_lead_proposals',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({id,lead_id:leadId,object_path:objectPath,filename,byte_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),status:'pending',uploaded_by:userId})});
    const uploaded=await fetch(storageUrl(c,objectPath),{method:'POST',headers:{apikey:c.service,Authorization:'Bearer '+c.service,'Content-Type':'application/pdf','x-upsert':'false','Cache-Control':'private, max-age=0'},body:bytes,signal:AbortSignal.timeout(30000)});
    if(!uploaded.ok)return reply(res,503,{error:'upload_not_confirmed',attachment_id:id});
    const confirmed=await rest(c,'crm_lead_proposals?'+new URLSearchParams({id:'eq.'+id,status:'eq.pending',select:'id,status'}),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({status:'ready'})});
    if(!Array.isArray(confirmed)||confirmed.length!==1)return reply(res,503,{error:'upload_not_confirmed',attachment_id:id});
    return reply(res,201,{attachment_id:id,filename,byte_size:bytes.length});
  }catch(error){console.error('crm_proposal_failed',String(error.message||'unknown').slice(0,80));return reply(res,503,{error:'temporarily_unavailable'});}
};
module.exports.config={api:{bodyParser:false}};
