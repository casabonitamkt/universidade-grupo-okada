'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const handler=require('../api/gdv-hotmart-webhook.js');

const token='fixture-hotmart-token';
const approved=Date.parse('2026-11-15T01:30:00Z');
const event={version:'2.0.0',event:'PURCHASE_APPROVED',creation_date:approved,data:{
  product:{id:9179041},buyer:{email:'ficcao@example.test'},
  commissions:[{source:'AFFILIATE',value:4,currency_value:'USD'}],
  purchase:{transaction:'HP123456',status:'APPROVED',approved_date:approved,
    price:{value:25.75,currency_value:'USD'},full_price:{value:30,currency_value:'USD'}}
}};

function fixture(write){
  const config={GDV_HOTMART_HOTTOK:token,SUPABASE_URL:'https://fixture.test',SUPABASE_SERVICE_ROLE_KEY:'fixture-service'};
  const previous=Object.fromEntries(Object.keys(config).map(key=>[key,process.env[key]]));
  Object.assign(process.env,config);
  const fetch=global.fetch;
  const writes=[];
  global.fetch=async(url,options)=>{
    assert.equal(url,'https://fixture.test/rest/v1/rpc/gdv_record_hotmart_purchase');
    assert.equal(options.headers.Authorization,'Bearer fixture-service');
    assert.equal(options.method,'POST');
    writes.push(JSON.parse(options.body).purchase_event);
    return write?write():{ok:true,json:async()=>true};
  };
  return {writes,restore(){
    global.fetch=fetch;
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }};
}

async function deliver(body=event,received=token,method='POST'){
  const request={method,headers:{'x-hotmart-hottok':received},body};
  const result={headers:{},setHeader(key,value){this.headers[key]=value},status(code){this.code=code;return this},
    json(payload){this.payload=payload;return this},end(){return this}};
  await handler(request,result);
  return result;
}

test('Hotmart só processa eventos enviados com o Hottok configurado',async()=>{
  const h=fixture();
  try{
    assert.equal((await deliver(event,'incorreto')).code,401);
    assert.equal((await deliver(event,token,'GET')).code,405);
    delete process.env.GDV_HOTMART_HOTTOK;
    assert.equal((await deliver()).code,503);
    assert.deepEqual(h.writes,[]);
  }finally{h.restore()}
});

test('registra o valor da oferta aprovada sem dados do comprador ou comissão estimada',async()=>{
  const h=fixture();
  try{
    assert.equal((await deliver(JSON.stringify(event))).code,200);
    assert.deepEqual(h.writes,[{product_id:9179041,reference:'HP123456',entry_status:'confirmed',
      amount_cents:2575,currency:'USD',occurred_on:'2026-11-14'}]);
  }finally{h.restore()}
});

test('ignora eventos sem confirmação e adicionais sem mapeamento',async()=>{
  const h=fixture();
  try{
    const addon=structuredClone(event);
    addon.data.purchase.order_bump={is_order_bump:true,parent_purchase_transaction:'HP123455'};
    assert.equal((await deliver(addon)).code,204);
    assert.equal((await deliver({...event,event:'PURCHASE_BILLET_PRINTED'})).code,204);
    assert.deepEqual(h.writes,[]);
    // No evento da compra principal, Hotmart pode identificar a presença de um adicional sem indicar um pai.
    addon.data.purchase.order_bump.parent_purchase_transaction='';
    assert.equal((await deliver(addon)).code,200);
  }finally{h.restore()}
});

test('separa estorno integral e reembolso parcial de venda confirmada',async()=>{
  const h=fixture();
  try{
    for(const [eventStatus,purchaseStatus,expected] of [
      ['PURCHASE_REFUNDED','REFUNDED','reversed'],['PURCHASE_CHARGEBACK','CHARGEBACK','reversed'],
      ['PURCHASE_CANCELED','CANCELLED','reversed'],['PURCHASE_REFUNDED','PARTIALLY_REFUNDED','review']
    ]){
      const input=structuredClone(event);
      input.event=eventStatus;
      input.data.purchase.status=purchaseStatus;
      delete input.data.purchase.price;
      assert.equal((await deliver(input)).code,200);
      assert.equal(h.writes.at(-1).entry_status,expected);
      assert.equal(h.writes.at(-1).amount_cents,0);
    }
  }finally{h.restore()}
});

test('rejeita valor sem centavos exatos e preserva a retentativa quando o banco falha',async()=>{
  const h=fixture(()=>({ok:false}));
  try{
    const invalid=structuredClone(event);
    invalid.data.purchase.price.value=2.123;
    assert.equal((await deliver(invalid)).code,422);
    assert.equal(h.writes.length,0);
    const failed=await deliver();
    assert.equal(failed.code,503);
    assert.deepEqual(failed.payload,{error:'storage_unavailable'});
  }finally{h.restore()}
});
