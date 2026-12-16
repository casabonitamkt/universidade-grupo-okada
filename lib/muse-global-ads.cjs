'use strict';
// Escrita da Muse SOMENTE sobre o inventário da Global (public.gdv_listings),
// a mesma tabela que o CRM Master lê em /api/crm-master?view=global-listings.
// Autenticação e acesso ao banco reutilizam lib/muse-integration.cjs
// (Bearer com hash SHA-256 em MUSE_API_TOKEN_SHA256 + service role).
const m=require('./muse-integration.cjs');

const KEY=/^[a-z0-9][a-z0-9:_-]{0,159}$/;
const KINDS=Object.freeze(['proprio','afiliado','editorial']);
const STATUSES=Object.freeze(['ativo','adicional','sob_consulta','guia','pausado','encerrado']);
const SELECT='listing_key,title,kind,channel,market,status,destination_url,source_url,commission_note,note,checked_at';
const URL_RE=/^https:\/\/[^\s/][^\s]*$/;

function object(value,field){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new m.ApiError(422,'invalid_payload',field);
  return value;
}
function onlyKeys(value,keys,field){
  object(value,field);
  if(Object.keys(value).some(k=>!keys.includes(k)))throw new m.ApiError(422,'unknown_field',field);
}
function text(value,max,field,required=false){
  if(value===null||value===undefined){if(required)throw new m.ApiError(422,'required_field',field);return null;}
  if(typeof value!=='string'||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new m.ApiError(422,'invalid_field',field);
  const normalized=value.normalize('NFC').trim();
  if(normalized.length>max||(!normalized&&required))throw new m.ApiError(422,'invalid_field',field);
  return normalized||null;
}
function listingKey(value){
  if(typeof value!=='string'||!KEY.test(value))throw new m.ApiError(422,'invalid_field','listing_key');
  return value;
}
function status(value,required=false){
  if(value===null||value===undefined){if(required)throw new m.ApiError(422,'required_field','status');return null;}
  if(!STATUSES.includes(value))throw new m.ApiError(422,'invalid_field','status');
  return value;
}
function url(value,field){
  const v=text(value,2000,field,true);
  if(!URL_RE.test(v)||!v.startsWith('https://')||v.length<10)throw new m.ApiError(422,'invalid_field',field);
  return v;
}
function now(){return new Date().toISOString();}

async function findListing(config,key){
  const rows=await m.rest(config,m.query('gdv_listings',{select:SELECT,listing_key:'eq.'+key,limit:'1'}));
  return rows?.[0]||null;
}
async function listListings(config,after){
  const params={select:SELECT,order:'listing_key.asc',limit:'101'};
  if(after)params.listing_key='gt.'+after;
  const rows=await m.rest(config,m.query('gdv_listings',params));
  const listings=(rows||[]).slice(0,100);
  return {listings,next:rows&&rows.length>100?listings[99].listing_key:null};
}
async function getListing(config,key){
  listingKey(key);
  const row=await findListing(config,key);
  if(!row)throw new m.ApiError(404,'listing_not_found');
  return row;
}
async function createListing(config,input){
  onlyKeys(input,['listing_key','title','kind','channel','market','status','destination_url','source_url','commission_note','note'],'body');
  const row={
    listing_key:listingKey(input.listing_key),
    title:text(input.title,300,'title',true),
    kind:(()=>{if(!KINDS.includes(input.kind))throw new m.ApiError(422,'invalid_field','kind');return input.kind;})(),
    channel:text(input.channel,120,'channel',true),
    market:text(input.market,120,'market',true),
    status:status(input.status)||'ativo',
    destination_url:url(input.destination_url,'destination_url'),
    // Sem origem separada, a origem é a própria oferta (a UI só mostra
    // "Ver origem" quando ela difere do destino).
    source_url:input.source_url===undefined?undefined:url(input.source_url,'source_url'),
    commission_note:text(input.commission_note,2000,'commission_note'),
    note:text(input.note,2000,'note'),
    checked_at:now()
  };
  if(row.source_url===undefined)row.source_url=row.destination_url;
  if(await findListing(config,row.listing_key))throw new m.ApiError(409,'listing_already_exists');
  const created=await m.rest(config,'gdv_listings',{
    method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(row)
  });
  const listing=Array.isArray(created)?created[0]:created;
  if(!listing||listing.listing_key!==row.listing_key)throw new Error('invalid_insert_response');
  return listing;
}
async function updateListing(config,input){
  onlyKeys(input,['listing_key','status','note','commission_note'],'body');
  const key=listingKey(input.listing_key);
  const patch={checked_at:now()};
  let touched=false;
  if(Object.hasOwn(input,'status')){patch.status=status(input.status,true);touched=true;}
  if(Object.hasOwn(input,'note')){patch.note=text(input.note,2000,'note');touched=true;}
  if(Object.hasOwn(input,'commission_note')){patch.commission_note=text(input.commission_note,2000,'commission_note');touched=true;}
  if(!touched)throw new m.ApiError(422,'no_updatable_field');
  if(!await findListing(config,key))throw new m.ApiError(404,'listing_not_found');
  const updated=await m.rest(config,m.query('gdv_listings',{listing_key:'eq.'+key}),{
    method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)
  });
  const listing=Array.isArray(updated)?updated[0]:updated;
  if(!listing||listing.listing_key!==key)throw new Error('invalid_update_response');
  return listing;
}

module.exports={KEY,KINDS,STATUSES,SELECT,listListings,getListing,createListing,updateListing};
