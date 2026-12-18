'use strict';
const {randomUUID}=require('node:crypto');
const m=require('../lib/muse-integration.cjs');

module.exports=async function handler(req,res){
  if(req.method!=='POST')return m.reply(res,405,{error:'method_not_allowed'});
  let uploadId;
  try{
    m.authenticateMuse(req);
    const config=m.cfg();
    const mime=typeof req.headers['content-type']==='string'?req.headers['content-type'].split(';',1)[0].trim().toLowerCase():'';
    if(!Object.hasOwn(m.MIME_EXT,mime))throw new m.ApiError(415,'unsupported_image_type');
    const bytes=await m.readRaw(req,m.MAX_PHOTO_BYTES);
    m.validateImage(bytes,mime);
    const requested=req.headers['x-file-name'];
    if(requested!==undefined&&(typeof requested!=='string'||requested.length>120||/[\x00-\x1f\x7f]/.test(requested)))throw new m.ApiError(422,'invalid_filename');
    const filename=(requested||'foto-ambiente.'+m.MIME_EXT[mime]).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Za-z0-9._-]/g,'_');
    uploadId=randomUUID();
    const objectPath=uploadId+'.'+m.MIME_EXT[mime];
    const expiresAt=new Date(Date.now()+24*60*60*1000).toISOString();
    // Reserve a pending row BEFORE Storage. An ambiguous timeout keeps a traceable
    // pending object; it never claims success or deletes a potentially committed file.
    await m.rest(config,'crm_muse_uploads',{
      method:'POST',headers:{Prefer:'return=minimal'},
      body:JSON.stringify({id:uploadId,object_path:objectPath,mime_type:mime,filename,byte_size:bytes.length,sha256:m.sha256(bytes),integration_id:'muse',status:'pending',expires_at:expiresAt})
    });
    const uploaded=await m.storageFetch(config,objectPath,{
      method:'POST',headers:{'Content-Type':mime,'x-upsert':'false','Cache-Control':'private, max-age=0'},body:bytes
    });
    if(!uploaded.ok)throw new Error('photo_upload_failed');
    const confirmed=await m.rest(config,m.query('crm_muse_uploads',{id:'eq.'+uploadId,status:'eq.pending',select:'id,status'}),{
      method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({status:'ready'})
    });
    if(!Array.isArray(confirmed)||confirmed.length!==1||confirmed[0].id!==uploadId||confirmed[0].status!=='ready')throw new Error('photo_upload_not_confirmed');
    return m.reply(res,201,{upload_id:uploadId,filename,mime_type:mime,byte_size:bytes.length,expires_at:expiresAt});
  }catch(error){
    if(uploadId&&!(error instanceof m.ApiError)){
      // This UUID is a support correlation id, not a public file URL or a credential.
      return m.reply(res,503,{error:'upload_not_confirmed',upload_id:uploadId,retry:'upload_again'});
    }
    return m.fail(res,error);
  }
};
module.exports.config={api:{bodyParser:false}};
