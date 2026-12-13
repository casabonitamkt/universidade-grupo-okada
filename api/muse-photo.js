'use strict';
const m=require('../lib/muse-integration.cjs');

module.exports=async function handler(req,res){
  if(req.method!=='GET')return m.reply(res,405,{error:'method_not_allowed'});
  try{
    const config=m.cfg();
    const userId=await m.authenticateHuman(req,config);
    const uploadId=typeof req.query?.upload_id==='string'?req.query.upload_id:'';
    if(!m.UUID.test(uploadId))throw new m.ApiError(400,'invalid_upload_id');
    const rows=await m.rest(config,m.query('crm_muse_uploads',{
      select:'id,lead_id,object_path,mime_type,byte_size,sha256,status',id:'eq.'+uploadId,status:'eq.ready',limit:'1'
    }));
    const photo=rows?.[0];
    if(!photo||!photo.lead_id)throw new m.ApiError(404,'photo_not_found');
    await m.authorizeLead(config,userId,photo.lead_id);
    if(!Object.hasOwn(m.MIME_EXT,photo.mime_type)||photo.byte_size>m.MAX_PHOTO_BYTES||!/^[-a-f0-9]{36}\.(jpg|png|webp)$/.test(photo.object_path))throw new m.ApiError(404,'photo_not_found');
    const response=await m.storageFetch(config,photo.object_path);
    if(!response.ok)throw new m.ApiError(503,'photo_temporarily_unavailable');
    if(Number(response.headers.get('content-length')||0)>m.MAX_PHOTO_BYTES)throw new m.ApiError(413,'photo_too_large');
    const bytes=Buffer.from(await response.arrayBuffer());
    if(bytes.length!==photo.byte_size||m.sha256(bytes)!==photo.sha256)throw new m.ApiError(503,'photo_integrity_error');
    m.validateImage(bytes,photo.mime_type);
    // The lead can change hands while Storage returns the image.
    await m.authorizeLead(config,userId,photo.lead_id);
    res.setHeader('Cache-Control','private, no-store, max-age=0');
    res.setHeader('Vary','Authorization');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
    res.setHeader('Content-Type',photo.mime_type);
    res.setHeader('Content-Disposition','inline; filename="foto-muse.'+m.MIME_EXT[photo.mime_type]+'"');
    res.setHeader('Content-Length',String(bytes.length));
    return res.status(200).end(bytes);
  }catch(error){return m.fail(res,error);}
};
