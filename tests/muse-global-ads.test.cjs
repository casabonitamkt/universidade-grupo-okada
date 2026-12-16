'use strict';
// Testes do endpoint /api/muse-global-ads: escrita da Muse restrita a
// public.gdv_listings, com credenciais falsas e fetch mockado.
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');

const handler=require('../api/muse-global-ads.js');
const TOKEN=['muse','unit','test','token','0123456789abcdef'].join('-');
const sha256=value=>createHash('sha256').update(value).digest('hex');

const ROW={
  listing_key:'ml:produto-teste',title:'Produto de teste',kind:'afiliado',
  channel:'Mercado Livre',market:'Brasil',status:'ativo',
  destination_url:'https://meli.la/teste',source_url:'https://www.mercadolivre.com.br/teste',
  commission_note:'10% de comissão',note:null,checked_at:'2026-12-11T12:00:19Z'
};

function mockRes(){
  return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(data){this.data=data;return this}};
}
function req(method,body,query={}){
  return {method,query,headers:{authorization:'Bearer '+TOKEN,'content-type':'application/json'},body};
}
function runtime(rows=[ROW]){
  const previous={};
  const vars={
    SUPABASE_URL:'https://mjtphztvjnfjlhtxtwjz.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY:'unit-service-key-never-real',
    MUSE_API_TOKEN_SHA256:sha256(TOKEN)
  };
  for(const [k,v] of Object.entries(vars)){previous[k]=process.env[k];process.env[k]=v;}
  const store=new Map(rows.map(r=>[r.listing_key,{...r}]));
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,args={})=>{
    const u=new URL(String(url));
    assert.equal(u.origin,'https://mjtphztvjnfjlhtxtwjz.supabase.co');
    assert.equal(u.pathname,'/rest/v1/gdv_listings','endpoint só pode tocar gdv_listings');
    const method=args.method||'GET';
    const keyFilter=u.searchParams.get('listing_key');
    const eq=keyFilter&&keyFilter.startsWith('eq.')?keyFilter.slice(3):null;
    const reply=(status,value)=>new Response(status===204?null:JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
    if(method==='GET'){
      if(eq)return reply(200,store.has(eq)?[store.get(eq)]:[]);
      return reply(200,[...store.values()].sort((a,b)=>a.listing_key<b.listing_key?-1:1));
    }
    if(method==='POST'){
      const row=JSON.parse(args.body);
      store.set(row.listing_key,row);
      return reply(201,[row]);
    }
    if(method==='PATCH'){
      const patch=JSON.parse(args.body);
      const current=store.get(eq);
      if(!current)return reply(200,[]);
      Object.assign(current,patch);
      return reply(200,[current]);
    }
    throw new Error('unexpected_method_'+method);
  };
  return {store,restore(){globalThis.fetch=originalFetch;for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}};
}

test('sem o token da Muse, nada é lido nem escrito',async()=>{
  const h=runtime();
  try{
    const res=mockRes();
    await handler({method:'GET',query:{},headers:{}},res);
    assert.equal(res.statusCode,401);
  }finally{h.restore()}
});

test('PATCH altera status e observação, renova checked_at e não toca outras tabelas',async()=>{
  const h=runtime();
  try{
    const res=mockRes();
    await handler(req('PATCH',{listing_key:'ml:produto-teste',status:'pausado',note:'Fora da lista em teste.'}),res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.listing.status,'pausado');
    assert.equal(res.data.listing.note,'Fora da lista em teste.');
    assert.ok(Date.parse(res.data.listing.checked_at)>Date.parse(ROW.checked_at));
    assert.equal(h.store.get('ml:produto-teste').commission_note,'10% de comissão');
  }finally{h.restore()}
});

test('PATCH rejeita status fora do conjunto do sistema e registro inexistente',async()=>{
  const h=runtime();
  try{
    let res=mockRes();
    await handler(req('PATCH',{listing_key:'ml:produto-teste',status:'fora_da_lista'}),res);
    assert.equal(res.statusCode,422);
    res=mockRes();
    await handler(req('PATCH',{listing_key:'ml:inexistente',status:'pausado'}),res);
    assert.equal(res.statusCode,404);
    res=mockRes();
    await handler(req('PATCH',{listing_key:'ml:produto-teste'}),res);
    assert.equal(res.statusCode,422);
  }finally{h.restore()}
});

test('POST cria registro novo e rejeita chave duplicada e campo desconhecido',async()=>{
  const h=runtime();
  try{
    const body={listing_key:'shopee:novo-produto',title:'Novo produto',kind:'afiliado',channel:'Shopee',market:'Brasil',destination_url:'https://s.shopee.com.br/abc',commission_note:'13% de comissão'};
    let res=mockRes();
    await handler(req('POST',body),res);
    assert.equal(res.statusCode,201);
    assert.equal(res.data.listing.status,'ativo');
    assert.equal(res.data.listing.source_url,body.destination_url);
    res=mockRes();
    await handler(req('POST',body),res);
    assert.equal(res.statusCode,409);
    res=mockRes();
    await handler(req('POST',{...body,listing_key:'shopee:outro',owner_consultant_id:'x'}),res);
    assert.equal(res.statusCode,422);
  }finally{h.restore()}
});

test('GET lista e busca por chave',async()=>{
  const h=runtime();
  try{
    let res=mockRes();
    await handler(req('GET',undefined,{key:'ml:produto-teste'}),res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.listing.title,'Produto de teste');
    res=mockRes();
    await handler(req('GET',undefined,{}),res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.listings.length,1);
    assert.equal(res.data.next,null);
  }finally{h.restore()}
});
