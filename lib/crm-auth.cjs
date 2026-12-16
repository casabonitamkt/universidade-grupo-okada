'use strict';
const m=require('./muse-integration.cjs');
const DIRECTORS=new Set(['4215da90-7c48-4c6b-bd96-af504c9557b5','2846416e-03af-432d-b2d2-26431d5d069f']);
const ORIGINS=new Set(['https://universidade-grupo-okada.vercel.app','https://universidade.lojacasabonitamoveis.com.br']);
async function actor(req,{directorOnly=false,allowDeploymentPreview=false}={}){
  const {origin,host}=req.headers;
  const {VERCEL_ENV,VERCEL_URL}=process.env;
  const deploymentPreview=allowDeploymentPreview&&VERCEL_ENV==='preview'&&
    /^[a-z0-9-]+\.vercel\.app$/.test(VERCEL_URL||'')&&host===VERCEL_URL&&origin==='https://'+VERCEL_URL;
  if(origin&&!ORIGINS.has(origin)&&!deploymentPreview)throw new m.ApiError(403,'origin_not_allowed');
  const config=m.cfg(),id=await m.authenticateHuman(req,config);
  const records=await m.rest(config,m.query('profiles',{select:'id,full_name,role,store',id:'eq.'+id,limit:'1'}));
  const profile=records?.[0],director=DIRECTORS.has(id)&&profile?.role==='admin';
  if(!profile||(!director&&profile.role!=='consultant')||(directorOnly&&!director))throw new m.ApiError(403,'forbidden');
  return {config,id,profile,director};
}
async function body(req,limit=32768){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw new m.ApiError(415,'json_required');
  let value;try{value=JSON.parse((await m.readRaw(req,limit)).toString('utf8'));}catch(e){if(e instanceof m.ApiError)throw e;throw new m.ApiError(400,'invalid_json');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw new m.ApiError(422,'invalid_payload');
  return value;
}
module.exports={actor,body,DIRECTORS,ORIGINS};
