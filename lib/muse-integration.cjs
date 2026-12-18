'use strict';

const {createHash,timingSafeEqual}=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_ID=/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/;
const BUCKET='crm-muse-photos';
const MAX_PHOTO_BYTES=3*1024*1024;
const MAX_JSON_BYTES=32*1024;
const PROJECT_URL='https://mjtphztvjnfjlhtxtwjz.supabase.co';
const MIME_EXT={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
const CONSULTANTS=Object.freeze({
  aline:'b3ccd23e-905b-49fa-b9f2-a8679f031a58',
  juliana:'26a3b44c-39ad-44c7-a053-4a22043f9ece',
  grasiele:'af95dee3-e9fe-44d3-b599-ce6a771992fe',
  thiago:'c6e732c0-30d8-4d70-85b1-573a853f71e8'
});
const MASTER_IDS=new Set(['4215da90-7c48-4c6b-bd96-af504c9557b5','2846416e-03af-432d-b2d2-26431d5d069f']);

class ApiError extends Error {
  constructor(status,code,field){super(code);this.status=status;this.code=code;this.field=field;}
}
function reply(res,status,payload){
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Vary','Authorization');
  return res.status(status).json(payload);
}
function fail(res,error){
  if(error instanceof ApiError)return reply(res,error.status,{error:error.code,...(error.field?{field:error.field}:{})});
  // Never log body, Authorization, customer data, storage paths, or upstream errors.
  console.error('muse_integration_failed',{type:error?.name==='TimeoutError'?'timeout':'upstream'});
  return reply(res,503,{error:'temporarily_unavailable'});
}
function cfg(){
  const url=process.env.SUPABASE_URL?.replace(/\/$/,'');
  const service=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(url!==PROJECT_URL||!service)throw new ApiError(503,'integration_not_configured');
  return {url,service};
}
function bearer(req){
  const value=req.headers?.authorization;
  return typeof value==='string'?/^Bearer[ \t]+([A-Za-z0-9_.-]{10,6000})$/i.exec(value.trim())?.[1]:null;
}
function authenticateMuse(req){
  const expected=process.env.MUSE_API_TOKEN_SHA256;
  if(!/^[a-f0-9]{64}$/.test(expected||''))throw new ApiError(503,'integration_not_configured');
  const token=bearer(req);
  const actual=createHash('sha256').update(token||'').digest();
  if(!token||!timingSafeEqual(actual,Buffer.from(expected,'hex')))throw new ApiError(401,'authentication_required');
}
async function rest(config,path,options={}){
  const response=await fetch(config.url+'/rest/v1/'+path,{
    ...options,
    headers:{apikey:config.service,Authorization:'Bearer '+config.service,'Content-Type':'application/json',...options.headers},
    signal:AbortSignal.timeout(15000)
  });
  if(!response.ok){
    let data;try{data=await response.json()}catch{}
    const conflicts=new Set(['idempotency_conflict','assignment_conflict','contact_phone_conflict','upload_already_assigned','lead_archived','outbound_in_progress']);
    const invalid=new Set(['invalid_payload','invalid_contact','invalid_qualification','invalid_test_contact','invalid_attachments','invalid_routing','consultant_unavailable','upload_unavailable','store_unavailable']);
    if(data?.message==='forbidden')throw new ApiError(403,'forbidden');
    if(data?.message==='access_link_rate_limited')throw new ApiError(429,'access_link_rate_limited');
    if(conflicts.has(data?.message))throw new ApiError(409,data.message);
    if(invalid.has(data?.message))throw new ApiError(422,data.message);
    throw new Error('database_unavailable');
  }
  if(response.status===204)return null;
  const text=await response.text();
  return text?JSON.parse(text):null;
}
function query(table,filters){return table+'?'+new URLSearchParams(filters);}
// Busca por produto/interesse na qualificação da ponte (crm_muse_lead_details).
// A tabela é service-role only; esta função roda no servidor, restrita aos
// leads source='muse' da própria consultora autenticada. O casamento de texto
// espelha o da tela (normalizeContactSearch + frase com plural opcional), com
// a melhora de aceitar a palavra digitada no plural ("mesas" acha "mesa").
function normalizeSearchText(value){
  return String(value||'').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR').trim().replace(/\s+/g,' ');
}
function searchWords(term){
  const words=normalizeSearchText(term).match(/[a-z0-9]+/g)||[];
  return words.map(word=>word.length>3&&word.endsWith('s')?word.slice(0,-1):word);
}
function searchTokenCovers(queryWord,token){
  if(token===queryWord||token===queryWord+'s'||token===queryWord+'es')return true;
  // Plurais que trocam a terminação -l: retrátil→retráteis, canal→canais,
  // papel→papéis, reclinável→reclináveis.
  if(queryWord.length>=4&&queryWord.endsWith('l')){
    const stem=queryWord.endsWith('il')?queryWord.slice(0,-2):queryWord.slice(0,-1);
    if(token.startsWith(stem)&&/^[ei]/.test(token.slice(stem.length)))return true;
  }
  return false;
}
function matchSearchPhrase(text,words){
  if(!words.length)return null;
  const normalized=normalizeSearchText(text);
  const tokens=[];
  for(const match of normalized.matchAll(/[a-z0-9]+/g))
    tokens.push({token:match[0],index:match.index});
  for(let start=0;start+words.length<=tokens.length;start++){
    let covered=true;
    for(let offset=0;offset<words.length;offset++)
      if(!searchTokenCovers(words[offset],tokens[start+offset].token)){covered=false;break;}
    if(!covered)continue;
    const original=String(text||'').replace(/\s+/g,' ').trim();
    const from=Math.max(0,tokens[start].index-48);
    return {excerpt:(from?'…':'')+original.slice(from,from+180)+(original.length>from+180?'…':'')};
  }
  return null;
}
function matchLeadDetail(detail,words){
  for(const field of ['product_interest','room','qualification_summary']){
    const hit=matchSearchPhrase(detail?.[field],words);
    if(hit)return {field,excerpt:hit.excerpt};
  }
  return null;
}
async function searchOwnLeadDetails(config,userId,term){
  const words=searchWords(term);
  if(String(term||'').length>80||!words.some(word=>word.length>=3))
    throw new ApiError(422,'invalid_search');
  const leads=await rest(config,query('crm_pilot_leads',{
    select:'id',owner_consultant_id:'eq.'+userId,source:'eq.muse',limit:'1000'
  }));
  const ids=(leads||[]).map(lead=>lead.id).filter(id=>UUID.test(id||''));
  const results=[];
  for(let offset=0;offset<ids.length;offset+=100){
    const chunk=ids.slice(offset,offset+100);
    const details=await rest(config,query('crm_muse_lead_details',{
      select:'lead_id,product_interest,room,qualification_summary,city,created_at,is_test',
      lead_id:'in.('+chunk.join(',')+')',limit:'1000'
    }));
    for(const detail of details||[]){
      if(detail.is_test)continue;
      const hit=matchLeadDetail(detail,words);
      if(!hit)continue;
      results.push({
        lead_id:detail.lead_id,
        product_interest:detail.product_interest||null,
        room:detail.room||null,
        city:detail.city||null,
        field:hit.field,
        excerpt:hit.excerpt,
        created_at:detail.created_at||null
      });
    }
  }
  results.sort((a,b)=>Date.parse(b.created_at||'')-Date.parse(a.created_at||''));
  return results.slice(0,200);
}
async function authenticateHuman(req,config){
  const token=bearer(req);
  if(!token||token.startsWith('muse_'))throw new ApiError(401,'authentication_required');
  const response=await fetch(config.url+'/auth/v1/user',{
    headers:{apikey:config.service,Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)
  });
  if(!response.ok)throw new ApiError(401,'authentication_required');
  const user=await response.json();
  if(!UUID.test(user?.id||''))throw new ApiError(401,'authentication_required');
  return user.id;
}
async function authorizeLead(config,userId,leadId){
  if(!UUID.test(leadId||''))throw new ApiError(400,'invalid_lead_id');
  const leads=await rest(config,query('crm_pilot_leads',{select:'id,source,owner_consultant_id',id:'eq.'+leadId,limit:'1'}));
  const lead=leads?.[0];
  if(!lead||lead.source!=='muse')throw new ApiError(404,'lead_not_found');
  if(lead.owner_consultant_id===userId)return lead;
  if(MASTER_IDS.has(userId)){
    const profiles=await rest(config,query('profiles',{select:'id,role',id:'eq.'+userId,limit:'1'}));
    if(profiles?.[0]?.id===userId&&profiles[0].role==='admin')return lead;
  }
  throw new ApiError(404,'lead_not_found');
}
async function readRaw(req,limit){
  const declared=req.headers?.['content-length'];
  if(declared!==undefined&&(!/^\d+$/.test(String(declared))||Number(declared)>limit))throw new ApiError(413,'payload_too_large');
  const encoding=req.headers?.['content-encoding'];
  if(encoding&&encoding!=='identity')throw new ApiError(415,'content_encoding_not_supported');
  if(Buffer.isBuffer(req.body)){
    if(req.body.length>limit)throw new ApiError(413,'payload_too_large');
    return req.body;
  }
  if(typeof req.body==='string'){
    const b=Buffer.from(req.body);if(b.length>limit)throw new ApiError(413,'payload_too_large');return b;
  }
  // Supports Vercel's parsed JSON body as well as raw Node streams.
  if(req.body&&typeof req.body==='object'){
    const b=Buffer.from(JSON.stringify(req.body));if(b.length>limit)throw new ApiError(413,'payload_too_large');return b;
  }
  const chunks=[];let total=0;
  for await(const chunk of req){const bytes=Buffer.from(chunk);total+=bytes.length;if(total>limit)throw new ApiError(413,'payload_too_large');chunks.push(bytes);}
  return Buffer.concat(chunks,total);
}
function object(value,field){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ApiError(422,'invalid_payload',field);
  return value;
}
function onlyKeys(value,keys,field){
  object(value,field);
  if(Object.keys(value).some(k=>!keys.includes(k)))throw new ApiError(422,'unknown_field',field);
}
function text(value,max,field,required=false){
  if(value===null||value===undefined){if(required)throw new ApiError(422,'required_field',field);return null;}
  if(typeof value!=='string'||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new ApiError(422,'invalid_field',field);
  const normalized=value.normalize('NFC').trim();
  if(normalized.length>max||(!normalized&&required))throw new ApiError(422,'invalid_field',field);
  return normalized||null;
}
function identity(value,max,field,required=true){
  const v=text(value,max,field,required);
  if(v&&!/^[A-Za-z0-9][A-Za-z0-9_:@./-]*$/.test(v))throw new ApiError(422,'invalid_field',field);
  return v;
}
function normalizePayload(input,key){
  onlyKeys(input,['schema_version','external_event_id','channel','channel_account_id','external_contact_id','external_conversation_id','contact','qualification','attachments','routing','handoff','is_test'],'body');
  if(input.schema_version!=='1.0')throw new ApiError(422,'invalid_schema_version');
  if(typeof key!=='string'||!EVENT_ID.test(key))throw new ApiError(422,'invalid_idempotency_key');
  if(input.external_event_id!==key)throw new ApiError(422,'event_id_mismatch');
  if(!['instagram','whatsapp'].includes(input.channel))throw new ApiError(422,'invalid_channel');
  if(input.is_test!==undefined&&typeof input.is_test!=='boolean')throw new ApiError(422,'invalid_field','is_test');
  const isTest=input.is_test===true;
  const contact=object(input.contact,'contact');
  const q=object(input.qualification,'qualification');
  const routing=object(input.routing,'routing');
  onlyKeys(contact,['name','phone','city','state'],'contact');
  onlyKeys(q,['product_interest','room','summary','budget_range','purchase_timing','architect_involved'],'qualification');
  onlyKeys(routing,['store_id','requested_consultant_id','consultant'],'routing');
  const handoff=input.handoff??{status:'ready_for_human'};
  onlyKeys(handoff,['status'],'handoff');
  if(handoff.status!=='ready_for_human')throw new ApiError(422,'invalid_handoff');
  let phone=text(contact.phone,40,'contact.phone');
  if(phone){if(!/^[+()\d .-]+$/.test(phone))throw new ApiError(422,'invalid_phone');phone=phone.replace(/\D/g,'');if(!/^\d{10,15}$/.test(phone))throw new ApiError(422,'invalid_phone');}
  let state=text(contact.state,2,'contact.state');if(state){state=state.toUpperCase();if(!/^[A-Z]{2}$/.test(state))throw new ApiError(422,'invalid_field','contact.state');}
  if(routing.store_id!=='casa_bonita')throw new ApiError(422,'invalid_routing','routing.store_id');
  const consultant=text(routing.consultant,20,'routing.consultant');
  const requested=text(routing.requested_consultant_id,36,'routing.requested_consultant_id');
  const requestedId=requested?.toLowerCase()||null;
  if(consultant&&!Object.hasOwn(CONSULTANTS,consultant))throw new ApiError(422,'invalid_routing');
  if(requestedId&&(!UUID.test(requestedId)||!Object.values(CONSULTANTS).includes(requestedId)))throw new ApiError(422,'invalid_routing');
  if(consultant&&requestedId&&CONSULTANTS[consultant]!==requestedId)throw new ApiError(422,'invalid_routing');
  if(q.architect_involved!=null&&typeof q.architect_involved!=='boolean')throw new ApiError(422,'invalid_field','qualification.architect_involved');
  const attachments=input.attachments??[];
  if(!Array.isArray(attachments)||attachments.length>5)throw new ApiError(422,'invalid_attachments');
  const uploadIds=attachments.map(a=>{onlyKeys(a,['upload_id'],'attachments');if(typeof a.upload_id!=='string'||!UUID.test(a.upload_id))throw new ApiError(422,'invalid_attachments');return a.upload_id.toLowerCase();});
  if(new Set(uploadIds).size!==uploadIds.length)throw new ApiError(422,'invalid_attachments');
  const result={
    schema_version:'1.0',external_event_id:key,channel:input.channel,
    channel_account_id:identity(input.channel_account_id,160,'channel_account_id'),
    external_contact_id:identity(input.external_contact_id,200,'external_contact_id'),
    external_conversation_id:identity(input.external_conversation_id,200,'external_conversation_id',false),
    contact:{name:text(contact.name,160,'contact.name',true),phone,city:text(contact.city,160,'contact.city'),state},
    qualification:{product_interest:text(q.product_interest,500,'qualification.product_interest'),room:text(q.room,160,'qualification.room'),summary:text(q.summary,5000,'qualification.summary',true),budget_range:text(q.budget_range,160,'qualification.budget_range'),purchase_timing:text(q.purchase_timing,160,'qualification.purchase_timing'),architect_involved:q.architect_involved??null},
    attachments:uploadIds.sort().map(upload_id=>({upload_id})),
    routing:{store_id:'casa_bonita',requested_consultant_id:requestedId,consultant:consultant||null},
    handoff:{status:'ready_for_human'},is_test:isTest
  };
  if(isTest&&(phone!==null||[key,result.channel_account_id,result.external_contact_id,result.external_conversation_id].filter(Boolean).some(v=>!v.startsWith('test-'))))throw new ApiError(422,'invalid_test_contact');
  return result;
}
function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
function sha256(value){return createHash('sha256').update(value).digest('hex');}
function payloadHash(value){return sha256(canonical(value));}
function validateImage(bytes,mime){
  if(!Object.hasOwn(MIME_EXT,mime))throw new ApiError(415,'unsupported_image_type');
  if(!bytes.length||bytes.length>MAX_PHOTO_BYTES)throw new ApiError(bytes.length?413:422,'invalid_photo_size');
  let valid=false;
  if(mime==='image/png')valid=bytes.length>=45&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.toString('ascii',12,16)==='IHDR'&&bytes.subarray(-8,-4).toString('ascii')==='IEND';
  if(mime==='image/jpeg')valid=bytes.length>=16&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217;
  if(mime==='image/webp')valid=bytes.length>=20&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length;
  if(!valid)throw new ApiError(422,'invalid_image_signature');
}
function storageUrl(config,path){return config.url+'/storage/v1/object/'+BUCKET+'/'+path.split('/').map(encodeURIComponent).join('/');}
async function storageFetch(config,path,options={}){
  return fetch(storageUrl(config,path),{...options,headers:{apikey:config.service,Authorization:'Bearer '+config.service,...options.headers},signal:AbortSignal.timeout(20000)});
}

module.exports={ApiError,UUID,BUCKET,MAX_PHOTO_BYTES,MAX_JSON_BYTES,MIME_EXT,CONSULTANTS,reply,fail,cfg,bearer,authenticateMuse,authenticateHuman,authorizeLead,rest,query,readRaw,normalizePayload,canonical,sha256,payloadHash,validateImage,storageFetch,normalizeSearchText,searchWords,matchSearchPhrase,matchLeadDetail,searchOwnLeadDetails};
