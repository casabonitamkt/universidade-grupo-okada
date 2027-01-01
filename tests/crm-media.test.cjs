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
 let downloads=0,missingMetadataReads=options.missingMetadataReads??0;
 const messageCreatedAt=options.messageAgeMs===undefined?undefined:new Date(Date.now()-options.messageAgeMs).toISOString();
 globalThis.fetch=async(url,args={})=>{
  const u=String(url);
  if(u.endsWith('/auth/v1/user'))return json(200,{id:options.user||owner});
  if(u.includes('/rest/v1/profiles?')){
   if(u.includes('role=eq.consultant'))return json(200,(options.consultants||[owner]).map(id=>({id})));
   const id=options.user||owner;
   const role=options.profileRole||([master].includes(id)?'admin':'consultant');
   return json(200,[{id,role}]);
  }
  if(u.includes('crm_pilot_messages?'))return json(200,[{id:mid,lead_id:lead,kind:options.kind||'image',instance_id:options.messageInstance||inst,created_at:messageCreatedAt}]);
  if(u.includes('crm_pilot_leads?'))return json(200,[{id:lead,owner_consultant_id:options.leadOwner||owner}]);
  if(u.includes('crm_pilot_media?')){
   if(missingMetadataReads>0){missingMetadataReads--;return json(200,[]);}
   return json(200,[{
    media_type:options.kind||'image',mime_type:options.mime||'image/png',file_length:options.fileLength||9,
    download_metadata:{direct_path:'/v/abc',media_key:'private-unit-key',file_sha256:'hash',file_enc_sha256:'hash2'}
   }]);
  }
  if(u.includes('/media/download')){
   downloads++;
   if(options.downloadError && (!options.recoverDownload || downloads===1))throw options.downloadError;
   assert.equal(args.headers.Authorization,'Bearer unit-api-key');
   const request=JSON.parse(args.body);
   assert.equal(request.media_key,'private-unit-key');
   assert.equal(options.failFirst && downloads===2 ? request.media_type : request.type,options.kind||'image');
   assert.equal(request.file_length,options.fileLength||9);
   assert.equal(request.file_sha256,'hash');
   if(options.failFirst&&downloads===1){assert.equal(request.mimetype,options.mime||'image/png');return json(400,{error:'invalid_mimetype'})}
   if(options.failFirst){assert.equal(request.mime_type,(options.mime||'image/png').split(';')[0]);assert.equal(Object.hasOwn(request,'mimetype'),false)}
   else {assert.equal(request.mimetype,options.mime||'image/png');assert.equal(Object.hasOwn(request,'mime_type'),false)}
   if(options.downloadResponse)return typeof options.downloadResponse==='function'
    ?options.downloadResponse():options.downloadResponse;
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
test('abre PNG enviado como documento para o responsável pela conversa e para o Master',async()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgSDnxHwADwAIsn7GFYgAAAABJRU5ErkJggg==','base64');
 for(const user of [owner,master]){
  const h=setup({user,kind:'document',mime:'image/png',bytes:png,fileLength:png.length});
  try{
   const x=res();await handler(req(),x);
   assert.equal(x.code,200);
   assert.equal(x.headers['Content-Type'],'image/png');
   assert.equal(x.headers['X-Content-Type-Options'],'nosniff');
   assert.deepEqual(x.body,png);
   assert.equal(h.downloads,1);
  }finally{h.restore()}
 }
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

function oversizedBinaryDownload(){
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
 return {downloadResponse,get reads(){return reads},get cancellations(){return cancellations}};
}

test('vídeo binário sem tamanho anunciado é recusado assim que ultrapassa o limite',async()=>{
 const fixture=oversizedBinaryDownload();
 const h=setup({kind:'video',mime:'video/mp4',fileLength:8*1024*1024,downloadResponse:fixture.downloadResponse});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(fixture.reads,3);
  assert.equal(fixture.cancellations,1);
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

const mediaViewers=[
 {file:'crm-piloto.html',name:'viewMedia',end:'function createMediaElement',user:owner,scope:[1,lead],help:/Abra o arquivo na conversa do WhatsApp/,missingConfig:/Prévia de mídia indisponível neste ambiente. Abra o arquivo no WhatsApp/,
  missingMedia:/Não foi possível abrir esta mídia no CRM. Confira o arquivo na conversa do WhatsApp/,
  missingDownload:/Os dados de download deste arquivo estão indisponíveis. Abra o arquivo na conversa do WhatsApp/},
 {file:'crm-master.html',name:'openMasterMedia',end:'function setView',user:master,scope:[lead,1],help:/consultor.*abra o arquivo na conversa do WhatsApp/,missingConfig:/Prévia de mídia indisponível neste ambiente. Peça ao consultor que abra o arquivo no WhatsApp/,
  missingMedia:/Não foi possível abrir esta mídia no CRM. Peça ao consultor que confira o arquivo na conversa do WhatsApp/,
  missingDownload:/Os dados de download deste arquivo estão indisponíveis. Peça ao consultor que abra o arquivo na conversa do WhatsApp/}
];

for(const viewer of [
 {file:'crm-piloto.html',start:'createMediaElement',end:'function renderMessage',help:/Abra o arquivo na conversa do WhatsApp/},
 {file:'crm-master.html',start:'masterMediaElement',end:'async function openMasterMedia',help:/Peça ao consultor que abra o arquivo na conversa do WhatsApp/}
]){
 const html=fs.readFileSync(path.join(__dirname,'..',viewer.file),'utf8');
 const source=html.slice(html.indexOf('function '+viewer.start),html.indexOf(viewer.end));
 const node=(tag,textContent='',className='')=>({tag,textContent,className,children:[],attributes:{},listeners:{},
  append(...children){this.children.push(...children)},setAttribute(name,value){this.attributes[name]=value},
  addEventListener(name,callback){this.listeners[name]=callback}});
 const create=vm.runInNewContext(source+';'+viewer.start,{node,document:{createElement:node}});
 test(`${viewer.file} oferece o PNG recebido como documento pelo link do arquivo`,()=>{
  const element=create('document','blob:arquivo-ficticio','image/png');
  const link=element.tag==='a'?element:element.children.find(child=>child.tag==='a');
  assert.equal(link.href,'blob:arquivo-ficticio');
  assert.match(link.textContent,/^Abrir (documento|arquivo em nova aba)$/);
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener noreferrer');
  assert.equal(element.children.some(child=>child.tag==='iframe'),false);
 });
 test(`${viewer.file} orienta pelo WhatsApp quando o navegador não reproduz a mídia baixada`,()=>{
  for(const kind of ['audio','video']){
   const element=create(kind,'blob:arquivo-ficticio',kind+'/mp4');
   const media=element.children.find(child=>child.tag===kind);
   const link=element.children.find(child=>child.tag==='a');
   const visibleNotices=()=>element.children.filter(child=>child.className==='media-error'&&!child.hidden);
   assert.ok(media.controls);
   assert.equal(link.href,'blob:arquivo-ficticio');
   assert.equal(visibleNotices().length,0);
   media.listeners.error?.();
   assert.equal(visibleNotices().length,1);
   assert.match(visibleNotices()[0].textContent,viewer.help);
   assert.equal(visibleNotices()[0].attributes.role,'status');
   assert.equal(link.textContent,'Abrir arquivo em nova aba');
  }
 });
 test(`${viewer.file} orienta pelo WhatsApp quando a prévia da foto ou figurinha falha após o download`,()=>{
  for(const kind of ['image','sticker']){
   const card=create(kind,'blob:imagem-ficticia','image/webp');
   const descendants=element=>[element,...element.children.flatMap(descendants)];
   const elements=descendants(card);
   const img=elements.find(element=>element.tag==='img');
   const controls=elements.filter(element=>element.tag==='a'||element.tag==='button');
   const visibleNotice=()=>elements.find(element=>element.className==='media-error'&&!element.hidden);
   assert.equal(img.src,'blob:imagem-ficticia');
   assert.equal(visibleNotice(),undefined);
   assert.ok(controls.every(control=>!control.hidden));
   img.listeners.error?.();
   assert.ok(visibleNotice(),'A imagem baixada mas inválida deve exibir a orientação.');
   assert.match(visibleNotice().textContent,viewer.help);
   assert.equal(visibleNotice().attributes.role,'status');
   assert.ok(img.hidden||controls.some(control=>control.hidden&&control.children.includes(img)));
   assert.ok(controls.every(control=>control.hidden));
  }
 });
}

const mediaScenarios=[
 {name:'recusa vídeo anunciado sem bytes na resposta binária',kind:'video',mime:'video/mp4',
  status:502,error:'provider_response_unrecognized',downloads:1,hideRetry:false,
  downloadResponse:()=>new Response(new Uint8Array(0),{headers:{'content-type':'video/mp4'}})},
 {name:'recusa vídeo quando a Zappy responde sem conteúdo',kind:'video',mime:'video/mp4',
  status:502,error:'provider_response_unrecognized',downloads:1,hideRetry:false,
  downloadResponse:()=>new Response(null,{status:204})},
 {name:'aguarda metadados de um vídeo recente e permite abrir após a sincronização',kind:'video',mime:'video/mp4',
  messageAgeMs:1000,missingMetadataReads:1,status:409,error:'media_sync_pending',downloads:0,hideRetry:false,retryStatus:200},
 {name:'orienta a abertura de uma foto antiga sem dados de download',kind:'image',mime:'image/jpeg',
  messageAgeMs:60000,missingMetadataReads:1,status:404,error:'media_not_available',downloads:0,hideRetry:true},
 {name:'remove a nova tentativa após o fim da janela de sincronização',kind:'image',mime:'image/jpeg',
  messageAgeMs:1000,missingMetadataReads:2,status:409,error:'media_sync_pending',downloads:0,hideRetry:false,
  retryAfterMs:15000,retryStatus:404,retryError:'media_not_available'},
 {name:'orienta ao abrir ZIP incompatível',mime:'application/zip',status:415,error:'media_format_not_supported',downloads:0,hideRetry:true},
 {name:'orienta ao abrir vídeo acima do limite anunciado',kind:'video',mime:'video/mp4',status:413,error:'media_too_large',
  downloads:1,hideRetry:true,downloadResponse:{
   ok:true,status:200,headers:new Headers({'content-type':'video/mp4','content-length':String(12*1024*1024+1)}),
   async arrayBuffer(){assert.fail('O corpo do vídeo acima do limite não deve ser lido');}
  }},
 {name:'orienta ao abrir vídeo JSON acima do limite',kind:'video',mime:'video/mp4',status:413,error:'media_too_large',
  downloads:1,hideRetry:true,bytes:Buffer.alloc(12*1024*1024+1)},
 {name:'distingue mídia sem configuração',status:503,error:'media_not_configured',downloads:0,hideRetry:true},
 {name:'orienta o acesso a vídeo fora da instância de download',kind:'video',mime:'video/mp4',
  messageInstance:'instancia-ficticia-separada',status:404,error:'media_not_found',downloads:0,hideRetry:true},
 {name:'orienta o acesso a foto JPEG da rota adicional',kind:'image',mime:'image/jpeg',
  messageInstance:'instancia-adicional-ficticia',status:404,error:'media_not_found',downloads:0,hideRetry:true},
 {name:'orienta o acesso a áudio Opus da rota adicional',kind:'audio',mime:'audio/ogg; codecs=opus',
  messageInstance:'instancia-adicional-ficticia',status:404,error:'media_not_found',downloads:0,hideRetry:true},
 {name:'remove o aviso ao reabrir a mídia após falha temporária',status:503,error:'media_temporarily_unavailable',downloads:1,hideRetry:false,retryStatus:200},
 {name:'encerra a tentativa quando o vídeo sem tamanho anunciado ultrapassa o limite',kind:'video',mime:'video/mp4',
  status:503,error:'media_temporarily_unavailable',downloads:1,hideRetry:false,retryStatus:413,oversizedBinary:true},
 {name:'orienta o WhatsApp quando a segunda tentativa recebe HTTP 413 da Zappy',kind:'video',mime:'video/mp4',
  status:503,error:'media_temporarily_unavailable',downloads:1,hideRetry:false,retryStatus:413,downloadResponse:json(413,{})}
];
for(const viewer of mediaViewers){
 for(const scenario of mediaScenarios){
  test(`${viewer.file} ${scenario.name}`,async t=>{
   if(scenario.retryAfterMs)t.mock.timers.enable({apis:['Date']});
   const kind=scenario.kind||'document';
   const binary=scenario.oversizedBinary?oversizedBinaryDownload():null;
   const h=setup({user:viewer.user,kind,mime:scenario.mime||'application/pdf',messageInstance:scenario.messageInstance,
    messageAgeMs:scenario.messageAgeMs,missingMetadataReads:scenario.missingMetadataReads,
    downloadError:scenario.retryStatus&&!scenario.missingMetadataReads?new Error('falha simulada'):undefined,recoverDownload:scenario.retryStatus!==undefined,
    downloadResponse:binary?.downloadResponse??scenario.downloadResponse,bytes:scenario.bytes});
   const token='unit-user-token-very-long';
   const button={isConnected:true,hidden:false};
   const notices=[];
   const container={
    append(content){notices.push(content);},
    querySelector(selector){
     assert.equal(selector,'.media-error');
     return notices.find(content=>content.className==='media-error');
    }
   };
   let requests=0;
   const mediaDownloadController=new AbortController();
   const preview={type:'preview'};
   const context={
    selected:lead,mediaGeneration:1,isSupervision:false,mediaUrls:new Map(),
    selectedLead:lead,requestCounter:1,sessionToken:async()=>token,mediaDownloadController,
    sb:{auth:{getSession:async()=>({data:{session:{access_token:token}}})}},
    node:(_tag,message,className)=>({
     message,className,
     remove(){notices.splice(notices.indexOf(this),1);}
    }),
    URL:{createObjectURL:()=> 'blob:media-test'},
    createMediaElement:()=>preview,masterMediaElement:()=>preview,
    fetch:async(url,options)=>{
     assert.equal(url,'/api/crm-media?message_id='+mid);
     assert.equal(options.headers.Authorization,'Bearer '+token);
     assert.equal(options.signal,mediaDownloadController.signal);
     const result=res();await handler(req(),result);
     requests++;
     const retryStatus=requests===2?scenario.retryStatus:undefined;
     if(retryStatus===200){
      assert.equal(result.code,retryStatus);
      return {ok:true,blob:async()=>new Blob([result.body],{type:result.headers['Content-Type']})};
     }
     assert.equal(result.code,retryStatus??scenario.status);
     assert.deepEqual(result.body,{error:retryStatus===413?'media_too_large':retryStatus?scenario.retryError:scenario.error});
     return {ok:false,status:result.code,json:async()=>result.body};
    }
   };
   try{
    if(scenario.error==='media_not_configured')delete process.env.ZAPPY_API_KEY;
    const html=fs.readFileSync(path.join(__dirname,'..',viewer.file),'utf8');
    const source=html.slice(html.indexOf('async function '+viewer.name),html.indexOf(viewer.end));
    const open=vm.runInNewContext(source+';'+viewer.name,context);
    await open(mid,kind,button,container,...viewer.scope);
    assert.equal(h.downloads,scenario.downloads);
    assert.equal(notices.length,1);
    const expected={
     media_not_configured:viewer.missingConfig,
     media_not_found:viewer.missingMedia,
     media_not_available:viewer.missingDownload,
     media_sync_pending:/ainda está sendo sincronizada.*tente novamente/i,
     media_format_not_supported:viewer.help,
     media_too_large:/grande demais para a prévia.*WhatsApp/,
     provider_response_unrecognized:/formato inesperado/,
     media_temporarily_unavailable:/código 503/
    }[scenario.error];
    assert.match(notices[0].message,expected,viewer.file);
    assert.equal(button.hidden,scenario.hideRetry,viewer.file);
    assert.equal(button.disabled,false);
    if(scenario.retryStatus){
     if(scenario.retryAfterMs)t.mock.timers.tick(scenario.retryAfterMs);
     await open(mid,kind,button,container,...viewer.scope);
     assert.equal(h.downloads,scenario.downloads+(scenario.retryError?0:1));
     if(scenario.retryStatus===413){
      assert.equal(notices.length,1);
      assert.match(notices[0].message,/grande demais para a prévia.*WhatsApp/);
      if(binary)assert.equal(binary.cancellations,1);
     }else if(scenario.retryError){
      assert.equal(notices.length,1);
      assert.match(notices[0].message,viewer.missingDownload);
     }else assert.deepEqual(notices,[preview]);
     assert.equal(button.hidden,true);
     assert.equal(button.disabled,false);
    }
   }finally{h.restore()}
  });
 }
}

test('Master aplica estado oculto ao botão de mídia apesar do estilo de exibição',()=>{
 const html=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
 assert.match(html,/\.media-open\[hidden\]\s*\{\s*display\s*:\s*none\b/);
});
