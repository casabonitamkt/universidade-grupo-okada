'use strict';

const {createHash,timingSafeEqual}=require('node:crypto');
const CURRENCIES=new Set(['BRL','USD','EUR','GBP','MXN']);
const APPROVALS=new Set(['PURCHASE_APPROVED','PURCHASE_COMPLETE']);
const REVERSALS=new Set(['PURCHASE_CANCELED','PURCHASE_REFUNDED','PURCHASE_CHARGEBACK']);
const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'});

function matchesToken(expected,received){
  if(typeof received!=='string'||!received||received.length>512)return false;
  const digest=value=>createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(expected),digest(received));
}
function eventDate(value){
  if(!Number.isSafeInteger(value)||value<946684800000||value>Date.now()+300000)return null;
  return localDate.format(value);
}
function purchaseRecord(event){
  const name=event.event;
  if(!APPROVALS.has(name)&&!REVERSALS.has(name))return null;
  const {product,purchase}=event.data||{};
  const productId=product?.id;
  const reference=purchase?.transaction;
  if(!Number.isSafeInteger(productId)||productId<1||typeof reference!=='string'||!/^HP[A-Za-z0-9-]{1,118}$/.test(reference))throw Error('invalid_purchase');
  // O evento do item adicional tem uma transação própria e exige mapeamento da oferta.
  if(purchase.order_bump?.parent_purchase_transaction)return null;
  const amount=purchase.price?.value;
  const currency=purchase.price?.currency_value;
  const partial=name==='PURCHASE_REFUNDED'&&purchase.status==='PARTIALLY_REFUNDED';
  const status=partial?'review':REVERSALS.has(name)?'reversed':'confirmed';
  if(status==='confirmed'&&!['APPROVED','COMPLETE'].includes(purchase.status))throw Error('invalid_purchase');
  const occurredOn=eventDate(status==='confirmed'?purchase.approved_date:event.creation_date);
  if(!occurredOn)throw Error('invalid_purchase');
  let cents=0;
  if(status==='confirmed'){
    cents=Math.round(amount*100);
    if(typeof amount!=='number'||!Number.isFinite(amount)||Math.abs(amount*100-cents)>0.000001||
      cents<1||cents>2147483647||!CURRENCIES.has(currency))throw Error('invalid_purchase');
  }
  return {product_id:productId,reference,entry_status:status,amount_cents:cents,
    currency:status==='confirmed'?currency:null,occurred_on:occurredOn};
}

module.exports=async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).json({error:'method_not_allowed'});}
  const {GDV_HOTMART_HOTTOK:secret,SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:key}=process.env;
  if(!secret||!url||!key)return res.status(503).json({error:'integration_not_configured'});
  if(!matchesToken(secret,req.headers['x-hotmart-hottok']))return res.status(401).json({error:'invalid_provider_token'});
  let record;
  try{
    const event=typeof req.body==='string'?JSON.parse(req.body):req.body;
    if(!event||event.version!=='2.0.0'||typeof event.event!=='string')throw Error('invalid_purchase');
    record=purchaseRecord(event);
  }catch{return res.status(422).json({error:'invalid_purchase'});}
  if(!record)return res.status(204).end();
  try{
    const result=await fetch(url.replace(/\/$/,'')+'/rest/v1/rpc/gdv_record_hotmart_purchase',{
      method:'POST',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+key,apikey:key,'Content-Type':'application/json'},
      body:JSON.stringify({purchase_event:record})
    });
    if(!result.ok)throw Error('write_failed');
    if(await result.json()!==true)return res.status(204).end();
    return res.status(200).json({received:true});
  }catch{
    console.warn('gdv_hotmart_storage_unavailable');
    return res.status(503).json({error:'storage_unavailable'});
  }
};
