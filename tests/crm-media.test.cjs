'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const handler=require('../api/crm-media.js');
const owner='ff819b24-a03e-4e24-a37b-8369db465fd9';
const other='8f819b24-a03e-4e24-a37b-8369db465fd9';
const master='4215da90-7c48-4c6b-bd96-af504c9557b5';
const lead='b2a03fa1-aac1-45a1-9d9d-03f096c47efa';
const mid='c2a03fa1-aac1-45a1-9d9d-03f096c47efa';
const inst='7f611f42-990f-4c6c-9493-e182de3c759a';
const json=(status,data)=>({ok:status>=200&&status<300,status,
 headers:{get:k=>k==='content-type'?'application/json':null},
 json:async()=>data});
const res=()=>({code:200,headers:{},body:null,chunks:[],setHeader(k,v){this.headers[k]=v;return this},
 status(n){this.code=n;return this},json(v){this.body=v;return this},write(v){this.chunks.push(Buffer.from(v));return true},end(v){this.body=v||Buffer.concat(this.chunks);return this}});
function setup(options={}){
 const vars={SUPABASE_URL:'https://unit.invalid',SUPABASE_SERVICE_ROLE_KEY:'unit-service',
 ZAPPY_INSTANCE_ID:inst,ZAPPY_API_KEY:'unit-api-key'};
 const previous={};
 for(const [k,v] of Object.entries(vars)){previous[k]=process.env[k];process.env[k]=v}
 const oldFetch=globalThis.fetch;
 let downloads=0;
 globalThis.fetch=async(url,args={})=>{
  const u=String(url);
  if(u.endsWith('/auth/v1/user'))return json(200,{id:options.user||owner});
  if(u.includes('/rest/v1/profiles?')){
   if(u.includes('role=eq.consultant'))return json(200,(options.consultants||[owner]).map(id=>({id})));
   const id=options.user||owner;
   const role=options.profileRole||([master].includes(id)?'admin':'consultant');
   return json(200,[{id,role}]);
  }
  if(u.includes('crm_pilot_messages?'))return json(200,[{id:mid,lead_id:lead,kind:options.kind||'image',instance_id:inst}]);
  if(u.includes('crm_pilot_leads?'))return json(200,[{id:lead,owner_consultant_id:options.leadOwner||owner}]);
  if(u.includes('crm_pilot_media?'))return json(200,[{
   media_type:options.kind||'image',mime_type:options.mime||'image/png',file_length:options.fileLength||9,
   download_metadata:{direct_path:'/v/abc',media_key:'private-unit-key',file_sha256:'hash',file_enc_sha256:'hash2'}
  }]);
  if(u.includes('/media/download')){
   downloads++;
   if(options.downloadError)throw options.downloadError;
   assert.equal(args.headers.Authorization,'Bearer unit-api-key');
   const request=JSON.parse(args.body);
   assert.equal(request.media_key,'private-unit-key');
   assert.equal(options.failFirst && downloads===2 ? request.media_type : request.type,options.kind||'image');
   assert.equal(request.file_length,options.fileLength||9);
   assert.equal(request.file_sha256,'hash');
   if(options.failFirst&&downloads===1){assert.equal(request.mimetype,options.mime||'image/png');return json(400,{error:'invalid_mimetype'})}
   if(options.failFirst){assert.equal(request.mime_type,(options.mime||'image/png').split(';')[0]);assert.equal(Object.hasOwn(request,'mimetype'),false)}
   else {assert.equal(request.mimetype,options.mime||'image/png');assert.equal(Object.hasOwn(request,'mime_type'),false)}
   if(options.downloadResponse)return options.downloadResponse;
   const bytes=options.bytes||Buffer.from('image-binary');
   const data=bytes.toString('base64');
   return json(200,options.dataUrl?{media:{base64:'data:'+options.mime+';base64,'+data}}:{data});
  }
  throw Error('unexpected endpoint '+u);
 };
 return {get downloads(){return downloads},restore(){
  globalThis.fetch=oldFetch;for(const [k,v] of Object.entries(previous)){
   if(v===undefined)delete process.env[k];else process.env[k]=v
  }
 }};
}
function req(id=mid){return {method:'GET',query:{message_id:id},headers:{authorization:'Bearer unit-user-token-very-long'}}}
test('exige sessão autenticada para acessar mídia',async()=>{
 const h=setup();try{const x=res();await handler({...req(),headers:{}},x);assert.equal(x.code,401);assert.equal(h.downloads,0)}finally{h.restore()}
});
test('impede mídia de contato de outro consultor',async()=>{
 const h=setup({leadOwner:other});try{const x=res();await handler(req(),x);assert.equal(x.code,404);assert.equal(h.downloads,0)}finally{h.restore()}
});
test('permite que a diretoria autorizada veja mídia de consultores cadastrados',async()=>{
 const h=setup({user:master});try{const x=res();await handler(req(),x);assert.equal(x.code,200);assert.equal(h.downloads,1)}
 finally{h.restore()}
});
test('limita o acesso Master aos quatro consultores registrados',async()=>{
 const h=setup({user:master,consultants:[other]});try{const x=res();await handler(req(),x);assert.equal(x.code,404);assert.equal(h.downloads,0)}
 finally{h.restore()}
});
test('não concede acesso de mídia a usuário fora da lista Master',async()=>{
 const h=setup({user:other,profileRole:'admin'});try{const x=res();await handler(req(),x);assert.equal(x.code,404);assert.equal(h.downloads,0)}
 finally{h.restore()}
});
test('valida identificador e não chama Zappy',async()=>{
 const h=setup();try{const x=res();await handler(req('invalid'),x);assert.equal(x.code,400);assert.equal(h.downloads,0)}finally{h.restore()}
});
test('devolve imagem sem expor chave de mídia ao navegador',async()=>{
 const h=setup();try{const x=res();await handler(req(),x);assert.equal(x.code,200);
 assert.equal(x.headers['Content-Type'],'image/png');assert.equal(x.headers['Cache-Control'],'private, no-store, max-age=0');
 assert.equal(x.body.toString(),'image-binary');assert.equal(h.downloads,1);
 assert.equal(JSON.stringify(x.headers).includes('private-unit-key'),false);
 }finally{h.restore()}
});
test('resposta JSON com base64 inválido mantém o erro de formato do provedor',()=>{
 assert.equal(handler.decodeMediaAnswer({data:'inválido!'}),null);
});
test('vídeo no limite de 12 MiB é transmitido em partes a partir de um data URL',async()=>{
 const bytes=Buffer.alloc(12*1024*1024,0x5a);
 const h=setup({kind:'video',mime:'video/mp4',fileLength:bytes.length,bytes,dataUrl:true});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,200);
  assert.equal(x.headers['Content-Type'],'video/mp4');
  assert.equal(x.headers['Content-Length'],undefined);
  assert.ok(x.chunks.length>1);
  assert.deepEqual(x.body,bytes);
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});
test('aceita somente formatos seguros para pré-visualização',()=>{
 assert.equal(handler.safeType('image','image/svg+xml'),null);
 assert.equal(handler.safeType('image','image/jpeg'),'image/jpeg');
 assert.equal(handler.safeType('audio','audio/ogg; codecs=opus'),'audio/ogg');
 assert.equal(handler.safeType('document','text/html'),null);
});

test('quando provedor rejeita mimetype, tenta uma vez com mime_type normalizado',async()=>{
 const h=setup({failFirst:true,mime:'audio/ogg; codecs=opus',kind:'audio'});
 try{const x=res();await handler(req(),x);assert.equal(x.code,200);assert.equal(x.headers['Content-Type'],'audio/ogg');assert.equal(h.downloads,2)}
 finally{h.restore()}
});
test('recusa de tamanho pela Zappy orienta o WhatsApp também após a tentativa de compatibilidade',async()=>{
 for(const failFirst of [false,true]){
  const downloadResponse=new Response('Detalhes fictícios do erro do provedor',{status:413});
  const h=setup({kind:'video',mime:'video/mp4',fileLength:1024,failFirst,downloadResponse});
  try{
   const x=res();await handler(req(),x);
   assert.equal(x.code,413);
   assert.deepEqual(x.body,{error:'media_too_large'});
   assert.equal(h.downloads,failFirst?2:1);
  }finally{h.restore()}
 }
});
test('vídeo maior que 4MB é transmitido em partes sem limite de resposta convencional',async()=>{
 const bytes=Buffer.alloc(5*1024*1024,0x5a);
 const h=setup({kind:'video',mime:'video/mp4',fileLength:bytes.length,bytes});
 try{const x=res();await handler(req(),x);assert.equal(x.code,200);assert.equal(x.headers['Content-Type'],'video/mp4');
 assert.equal(x.headers['Content-Length'],undefined);
 assert.ok(x.chunks.length>20);
 assert.deepEqual(x.body,bytes);
 assert.equal(h.downloads,1);
 }finally{h.restore()}
});


test('falha no download registra categoria fixa sem expor detalhes da exceção',async()=>{
 const failure=new Error('dado interno simulado');
 failure.name='TimeoutError';
 const h=setup({downloadError:failure});
 const original=console.error, logs=[];
 console.error=(...args)=>logs.push(args);
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,503);
  assert.equal(h.downloads,1);
  assert.deepEqual(logs,[['crm_media_proxy_failure',{reason:'timeout'}]]);
 }finally{console.error=original;h.restore()}
});

test('tamanho registrado acima de 12 MiB é verificado depois da autorização e antes do download',async()=>{
 const options={kind:'video',mime:'video/mp4',fileLength:12*1024*1024+1};
 const authorized=setup(options);
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(authorized.downloads,0);
 }finally{authorized.restore()}
 const otherConsultant=setup({...options,user:other});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,404);
  assert.deepEqual(x.body,{error:'media_not_found'});
  assert.equal(otherConsultant.downloads,0);
 }finally{otherConsultant.restore()}
});

test('vídeo JSON acima do limite com tamanho subestimado recebe erro de tamanho',async()=>{
 const h=setup({kind:'video',mime:'video/mp4',bytes:Buffer.alloc(12*1024*1024+1),dataUrl:true});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});

test('vídeo binário acima do limite anunciado é recusado antes de ler o corpo',async()=>{
 let reads=0,cancellations=0;
 const downloadResponse={
  ok:true,status:200,headers:new Headers({
   'content-type':'video/mp4','content-length':String(12*1024*1024+1)
  }),
  body:{async cancel(){cancellations++}},
  async arrayBuffer(){reads++;throw new Error('Demora simulada na leitura')}
 };
 const h=setup({kind:'video',mime:'video/mp4',fileLength:8*1024*1024,downloadResponse});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(reads,0);
  assert.equal(cancellations,1);
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});

test('vídeo binário sem tamanho anunciado é recusado assim que ultrapassa o limite',async()=>{
 let reads=0,cancellations=0;
 const chunk=Buffer.alloc(6*1024*1024);
 const stream=new ReadableStream({
  pull(controller){
   reads++;
   if(reads<=2)controller.enqueue(chunk);
   else if(reads===3)controller.enqueue(Uint8Array.of(0));
   else controller.error(new Error('Falha simulada depois de entregar o limite'));
  },
  cancel(){cancellations++}
 },{highWaterMark:0});
 const downloadResponse=new Response(stream,{headers:{'content-type':'video/mp4'}});
 const h=setup({kind:'video',mime:'video/mp4',fileLength:8*1024*1024,downloadResponse});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(reads,3);
  assert.equal(cancellations,1);
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});

test('vídeo binário sem tamanho anunciado preserva o conteúdo no limite exato',async()=>{
 const bytes=Buffer.alloc(12*1024*1024,0x5a);
 const stream=new ReadableStream({start(controller){
  controller.enqueue(bytes.subarray(0,bytes.length/2));
  controller.enqueue(bytes.subarray(bytes.length/2));
  controller.close();
 }});
 const downloadResponse=new Response(stream,{headers:{'content-type':'video/mp4'}});
 const h=setup({kind:'video',mime:'video/mp4',fileLength:bytes.length,downloadResponse});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,200);
  assert.equal(x.headers['Content-Type'],'video/mp4');
  assert.deepEqual(x.body,bytes);
  assert.ok(x.chunks.length>1);
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});

test('vídeo maior que a prévia exibe orientação no CRM do consultor e no Master',async t=>{
 const scenarios=[
  {
   file:'crm-piloto.html',fn:'viewMedia',user:owner,
   variables:{selected:lead,mediaGeneration:1,isSupervision:false,
    sb:{auth:{getSession:async()=>({data:{session:{access_token:'unit-user-token-very-long'}}})}}},
   args:[1,lead],message:'Este arquivo é grande demais para a prévia do CRM. Abra a mídia na conversa do WhatsApp.'
  },
  {
   file:'crm-master.html',fn:'openMasterMedia',user:master,
   variables:{selectedLead:lead,requestCounter:1,sessionToken:async()=> 'unit-user-token-very-long'},
   args:[lead,1],message:'Este arquivo é grande demais para a prévia do CRM. O consultor pode abrir a mídia no WhatsApp.'
  }
 ];
 const bytes=Buffer.alloc(12*1024*1024+1);
 for(const {file,fn,user,variables,args,message} of scenarios){
  await t.test(file,async()=>{
   const h=setup({user,kind:'video',mime:'video/mp4',bytes});
   try{
    const html=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
    const start=html.indexOf('async function '+fn+'(');
    assert.notEqual(start,-1);
    const end=html.indexOf('\nfunction ',start);
    assert.notEqual(end,-1);
    const button={isConnected:true,hidden:false};
    const children=[];
    const container={append:element=>children.push(element)};
    const render=vm.runInNewContext(html.slice(start,end)+'\n'+fn,{
     ...variables,mediaUrls:new Map(),node:(tag,text)=>({tag,text}),
     fetch:async(url,{headers})=>{
      assert.equal(url,'/api/crm-media?message_id='+mid);
      const x=res();
      await handler({...req(),headers:{authorization:headers.Authorization}},x);
      return json(x.code,x.body);
     }
    },{filename:file});
    await render(mid,'video',button,container,...args);
    assert.deepEqual(children.map(item=>item.text),[message]);
    assert.equal(button.hidden,true);
    assert.equal(button.disabled,false);
    assert.equal(h.downloads,1);
   }finally{h.restore()}
  });
 }
});
