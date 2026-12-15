'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const handler=require('../api/crm-media.js');
const owner='ff819b24-a03e-4e24-a37b-8369db465fd9';
const other='8f819b24-a03e-4e24-a37b-8369db465fd9';
const master='4215da90-7c48-4c6b-bd96-af504c9557b5';
const testConsultant='e83b95a9-49be-4577-b56e-1a57232df7ec';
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
 if(options.mediaConfigured===false)delete process.env.ZAPPY_API_KEY;
 const oldFetch=globalThis.fetch;
 const fileLength=options.missingFileLength?null:options.fileLength||9;
 let downloads=0;
 globalThis.fetch=async(url,args={})=>{
  const u=String(url);
  if(u.endsWith('/auth/v1/user'))return json(options.authStatus||200,{id:options.user||owner});
  if(u.includes('/rest/v1/profiles?')){
   const query=new URL(u).searchParams;
   if(query.get('role')==='eq.consultant'){
    const profiles=(options.consultants||[owner]).filter(id=>query.get('id')!=='neq.'+id);
    return json(200,profiles.slice(0,Number(query.get('limit'))).map(id=>({id,role:'consultant'})));
   }
   const id=options.user||owner;
   const role=options.profileRole||([master].includes(id)?'admin':'consultant');
   return json(200,[{id,role}]);
  }
  if(u.includes('crm_pilot_messages?'))return json(200,[{id:mid,lead_id:lead,kind:options.kind||'image',instance_id:inst}]);
  if(u.includes('crm_pilot_leads?'))return json(200,[{id:lead,owner_consultant_id:options.leadOwner||owner}]);
  if(u.includes('crm_pilot_media?'))return json(200,options.missingMetadata?[]:[{
   media_type:options.kind||'image',mime_type:options.mime||'image/png',file_length:fileLength,
   download_metadata:{direct_path:'/v/abc',media_key:'private-unit-key',file_sha256:'hash',file_enc_sha256:'hash2'}
  }]);
  if(u.includes('/media/download')){
   downloads++;
   if(options.downloadError)throw options.downloadError;
   assert.equal(args.headers.Authorization,'Bearer unit-api-key');
   const request=JSON.parse(args.body);
   assert.equal(request.media_key,'private-unit-key');
   const fallback=options.failFirst||options.providerStatus===400;
   assert.equal(fallback && downloads===2 ? request.media_type : request.type,options.kind||'image');
   assert.equal(request.file_length,fileLength??undefined);
   assert.equal(request.file_sha256,'hash');
   if(fallback&&downloads===1){assert.equal(request.mimetype,options.mime||'image/png');return json(400,{error:'invalid_mimetype'})}
   if(fallback){assert.equal(request.mime_type,(options.mime||'image/png').split(';')[0]);assert.equal(Object.hasOwn(request,'mimetype'),false)}
   else {assert.equal(request.mimetype,options.mime||'image/png');assert.equal(Object.hasOwn(request,'mime_type'),false)}
   if(options.providerStatus)return json(options.providerStatus,{error:'fixture_provider_error'});
   if(options.providerResponse)return options.providerResponse;
   const bytes=options.bytes||Buffer.from('image-binary');
   return Response.json({data:bytes.toString('base64')});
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
test('separa sessão expirada de indisponibilidade temporária antes de consultar mídia',async()=>{
 for(const [authStatus,status,error] of [
  [429,503,'authentication_unavailable'],[503,503,'authentication_unavailable'],[401,401,'authentication_required']
 ]){
  const h=setup({authStatus});
  try{
   const result=res();await handler(req(),result);
   assert.equal(result.code,status);
   assert.deepEqual(result.body,{error});
   assert.equal(h.downloads,0);
  }finally{h.restore()}
 }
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
test('Master abre mídia da quarta carteira comercial mesmo com perfil de teste na lista',async()=>{
 const consultants=[other,'11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222',testConsultant,owner];
 const h=setup({user:master,consultants});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,200);
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});
test('Master rejeita mídia da carteira de homologação antes de acionar a Zappy',async()=>{
 const h=setup({user:master,consultants:[testConsultant,owner],leadOwner:testConsultant});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,404);
  assert.equal(h.downloads,0);
 }finally{h.restore()}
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
test('aceita base64 exatamente no limite de 12 MiB',()=>{
 const bytes=Buffer.alloc(12*1024*1024);
 assert.deepEqual(handler.decodeMediaAnswer({data:bytes.toString('base64')}),bytes);
 assert.equal(handler.decodeMediaAnswer({data:'inválido!'}),null);
});
test('PNG recebido como documento mantém a origem e retorna imagem para a prévia',async()=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10]);
 for(const user of [owner,master]){
  const h=setup({kind:'document',mime:'image/png',bytes:png,user});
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
test('devolve ZIP como anexo apenas para quem tem acesso à conversa',async()=>{
 const zip=Buffer.alloc(22);
 zip.writeUInt32LE(0x06054b50);
 for(const [user,status] of [[owner,200],[master,200],[other,404]]){
  const h=setup({kind:'document',mime:'application/zip',bytes:zip,user});
  try{
   const x=res();await handler(req(),x);
   assert.equal(x.code,status);
   assert.equal(h.downloads,status===200?1:0);
   if(status===200){
    assert.equal(x.headers['Content-Type'],'application/zip');
    assert.match(x.headers['Content-Disposition'],/^attachment\b/);
    assert.equal(x.headers['X-Content-Type-Options'],'nosniff');
    assert.deepEqual(x.body,zip);
   }
  }finally{h.restore()}
 }
});
test('aceita somente os formatos de mídia previstos',()=>{
 assert.equal(handler.safeType('image','image/svg+xml'),null);
 assert.equal(handler.safeType('image','image/jpeg'),'image/jpeg');
 assert.equal(handler.safeType('audio','audio/ogg; codecs=opus'),'audio/ogg');
 assert.equal(handler.safeType('document','text/html'),null);
 assert.equal(handler.safeType('document','image/svg+xml'),null);
});

test('quando provedor rejeita mimetype, tenta uma vez com mime_type normalizado',async()=>{
 const h=setup({failFirst:true,mime:'audio/ogg; codecs=opus',kind:'audio'});
 try{const x=res();await handler(req(),x);assert.equal(x.code,200);assert.equal(x.headers['Content-Type'],'audio/ogg');assert.equal(h.downloads,2)}
 finally{h.restore()}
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


test('recusa vídeo vazio retornado com sucesso pela Zappy',async t=>{
 const responses=[
  ['HTTP 204 sem corpo',new Response(null,{status:204})],
  ['stream binário vazio',new Response(new Uint8Array(),{headers:{'content-type':'video/mp4'}})],
  ['JSON sem corpo',new Response(null,{headers:{'content-type':'application/json'}})]
 ];
 for(const [name,providerResponse] of responses){
  await t.test(name,async()=>{
   const h=setup({kind:'video',mime:'video/mp4',providerResponse});
   try{
    const result=res();
    await handler(req(),result);
    assert.equal(result.code,502);
    assert.deepEqual(result.body,{error:'provider_media_empty'});
    assert.equal(result.chunks.length,0);
    assert.equal(h.downloads,1);
   }finally{h.restore()}
  });
 }
});

test('devolve uma falha de prévia quando a Zappy responde 200 com erro em vez de vídeo',async t=>{
 const fixtures=[
  ['página HTML', 'text/html; charset=UTF-8', '<html>Retorno fictício do provedor</html>'],
  ['página XHTML', 'application/xhtml+xml', '<html>Retorno fictício do provedor</html>'],
  ['JSON incompleto', 'application/json', '{"data":'],
  ['erro em JSON', 'application/problem+json', '{"title":"Falha fictícia"}']
 ];
 for(const [name,contentType,body] of fixtures){
  await t.test(name,async()=>{
   const providerResponse=new Response(body,{headers:{'content-type':contentType}});
   const h=setup({kind:'video',mime:'video/mp4',providerResponse});
   try{
    const result=res();
    await handler(req(),result);
    assert.equal(result.code,502);
    assert.deepEqual(result.body,{error:'provider_response_unrecognized'});
    assert.equal(result.headers['Content-Type'],undefined);
    assert.equal(result.chunks.length,0);
    assert.equal(h.downloads,1);
   }finally{h.restore()}
  });
 }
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


const mediaViewers=[
 {file:'crm-piloto.html',name:'viewMedia',end:'function createMediaElement',user:owner,scope:[1,lead],help:/Abra o arquivo na conversa do WhatsApp/},
 {file:'crm-master.html',name:'openMasterMedia',end:'function setView',user:master,scope:[lead,1],help:/consultor.*abra o arquivo na conversa do WhatsApp/}
];
const unavailablePreviews=[
 {name:'ambiente sem acesso à integração de mídia',kind:'video',mediaConfigured:false,status:503,hint:/A integração de mídia está indisponível neste ambiente/},
 {name:'documento de formato genérico',kind:'document',mime:'application/octet-stream',status:415},
 {name:'imagem aguardando dados de download',kind:'image',mime:'image/png',missingMetadata:true,status:404,retry:true,whatsAppFallback:true},
 {name:'imagem aguardando dados de download e telefone inválido',kind:'image',mime:'image/png',missingMetadata:true,status:404,retry:true,whatsAppFallback:true,phone:'123?text=fixture'},
 {name:'MP4 recusado pela Zappy',kind:'video',mime:'video/mp4',providerStatus:400,status:502,downloads:2,retry:true,whatsAppFallback:true,hint:/A Zappy recusou a prévia/},
 {name:'vídeo vazio devolvido pela Zappy',kind:'video',mime:'video/mp4',status:502,downloads:1,retry:true,
  providerResponse:new Response(null,{status:204}),hint:/A Zappy devolveu um arquivo vazio/},
 {name:'falha temporária da Zappy',kind:'video',mime:'video/mp4',providerStatus:503,status:502,downloads:1,retry:true,hint:/A Zappy não disponibilizou/},
 {name:'validação temporariamente indisponível',kind:'video',mime:'video/mp4',authStatus:503,status:503,retry:true,hint:/Não foi possível validar a sessão agora/}
];

const previewRenderers=[
  {file:'crm-piloto.html',name:'createMediaElement',end:'function renderMessage',help:/Abra a mídia na conversa do WhatsApp/},
  {file:'crm-master.html',name:'masterMediaElement',end:'async function openMasterMedia',help:/Peça ao consultor que abra a mídia na conversa do WhatsApp/}
];
test('sair da conversa pausa a mídia no consultor e no Master sem descartar o player',()=>{
 for(const [file,nav,start,away,sourceStart,sourceEnd] of [
  ['crm-piloto.html','navigateCRM','conversas','resultados','function pauseConversationMedia(','function inactivityHours('],
  ['crm-master.html','setView','conversations','overview','function pauseMasterMedia(','let globalRequest=']
 ]){
  const html=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const players=[1,2].map(currentTime=>({currentTime,paused:false,pause(){this.paused=true}}));
  const element={dataset:{},querySelectorAll:()=>[]};
  const messages={querySelectorAll:selector=>{assert.equal(selector,'audio,video');return players}};
  const get=id=>id==='messages'?messages:element;
  const noop=()=>{};
  const document={querySelectorAll:()=>[],querySelector:()=>element};
  const source=html.slice(html.indexOf(sourceStart),html.indexOf(sourceEnd));
  const navigate=vm.runInNewContext(source+';'+nav,{
   $:get,el:get,document,view:start,crmView:start,
   window:{matchMedia:()=>({matches:true})},
   viewTitles:{[start]:['Conversas',''],[away]:['Resultados','']},
   setConversationTools:noop,applyContactFilter:noop,renderBusinessPanels:noop,renderConversations:noop,
   musePanel:null,assignmentPanel:null,routingPanel:null,activeConversation:null,selectedLead:null,
   listingRequest:0,globalRequest:0
  });
  navigate(start);
  assert.deepEqual(players.map(player=>player.paused),[false,false],file);
  navigate(away);
  assert.deepEqual(players.map(player=>player.paused),[true,true],file);
  navigate(start);
  assert.deepEqual(players.map(player=>[player.currentTime,player.paused]),[[1,true],[2,true]],file);
  if(file==='crm-piloto.html'){
   players.forEach(player=>{player.paused=false;});
   element.dataset.mobileThread='true';
   navigate(start);
   assert.deepEqual(players.map(player=>player.paused),[true,true],'O menu de conversas recolhe a conversa aberta no celular');
  }
 }
});
function previewRenderer({file,name,end}){
 function node(tag,textContent='',className=''){
  return {tag,textContent,className,children:[],events:{},append(...children){this.children.push(...children)},
   setAttribute(){},addEventListener(type,callback){this.events[type]=callback}};
 }
 const html=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 const start=name==='createMediaElement'?'function whatsAppConversationLink':'function '+name;
 return vm.runInNewContext(html.slice(html.indexOf(start),html.indexOf(end))+';'+name,
   {document:{createElement:node},node});
}
test('CRM e Master mostram o ZIP apenas como link de download',()=>{
 for(const renderer of previewRenderers){
  const render=previewRenderer(renderer);
  const url='blob:zip-ficticio';
  const media=render('document',url,'application/zip','Referências.zip');
  const link=media.tag==='a'?media:media.children[0];
  assert.equal(link.tag,'a',renderer.file);
  assert.equal(link.href,url,renderer.file);
  assert.equal(link.download,'Referências.zip',renderer.file);
  assert.equal(link.textContent,'Baixar arquivo ZIP',renderer.file);
  if(media!==link)assert.equal(media.children.length,1,renderer.file);
 }
});
test('falha de reprodução orienta a abrir a mídia na conversa do WhatsApp',()=>{
 for(const renderer of previewRenderers){
  const {file,help}=renderer;
  const render=previewRenderer(renderer);
  for(const [kind,mime] of [['video','video/mp4'],['audio','audio/ogg']]){
   const url='blob:midia-teste';
   const {children}=render(kind,url,mime,undefined,'5500000000000');
   const player=children.find(el=>el.tag===kind),notice=children.find(el=>el.className==='media-error');
   const link=children.find(el=>el.tag==='a');
   assert.equal(player.controls,true,file);
   assert.equal(link.href,url,file);
   assert.equal(notice?.hidden,true,`${file} ${kind} deve começar com o aviso oculto`);
   player.events.error();
   assert.equal(notice.hidden,false,file);
   assert.match(notice.textContent,help,file);
   assert.equal(link.textContent,'Abrir arquivo em nova aba',file);
   const recovery=notice.children.find(child=>child?.tag==='a');
   assert.equal(recovery?.href,file==='crm-piloto.html'?'https://wa.me/5500000000000':undefined,file);
  }
 }
});

function mediaAfterDownload(viewer,type,readBlob=async()=>({size:64,type})){
 const children=[],revoked=[],created=[],mediaUrls=new Map();
 let downloads=0;
 function node(tag,textContent='',className=''){
  return {tag,textContent,className,children:[],events:{},dataset:{},append(...items){this.children.push(...items)},
   get classList(){return {contains:name=>this.className===name}},
   setAttribute(){},addEventListener(type,callback){this.events[type]=callback},
   remove(){const index=children.indexOf(this);if(index!==-1)children.splice(index,1)}};
 }
 const button={isConnected:true,hidden:false,get nextElementSibling(){return children[0]}};
 const container={append:item=>children.push(item)};
 const context={node,document:{createElement:node},mediaUrls,mediaDownloadController:new AbortController(),
  selected:lead,selectedLead:lead,mediaGeneration:1,requestCounter:1,isSupervision:false,leads:[{id:lead,phone:'5500000000000'}],
  sessionToken:async()=> 'fixture-token',sb:{auth:{getSession:async()=>({data:{session:{access_token:'fixture-token'}}})}},
  URL:{createObjectURL(){const url='blob:midia-'+downloads;created.push(url);return url},revokeObjectURL:url=>revoked.push(url)},
  fetch:async()=>{downloads++;return {ok:true,blob:readBlob}}
 };
 const html=fs.readFileSync(path.join(__dirname,'..',viewer.file),'utf8');
 const consultant=viewer.name==='viewMedia';
 const start=html.indexOf(consultant?'function whatsAppConversationLink':'function masterMediaElement');
 const end=html.indexOf(consultant?'function renderMessage':'function setView',start);
 const open=vm.runInNewContext(html.slice(start,end)+';'+viewer.name,context);
 return {button,children,revoked,created,downloads:()=>downloads,download:kind=>open(mid,kind,button,container,...viewer.scope)};
}

test('Master ignora um vídeo cujo cartão foi removido antes do download terminar',async()=>{
 const masterViewer=mediaViewers.find(viewer=>viewer.name==='openMasterMedia');
 let finishDownload;
 const media=mediaAfterDownload(masterViewer,'video/mp4',()=>new Promise(resolve=>{finishDownload=resolve;}));
 const pending=media.download('video');
 await new Promise(setImmediate);
 assert.equal(typeof finishDownload,'function');
 media.button.isConnected=false;
 finishDownload({size:64,type:'video/mp4'});
 await pending;
 assert.deepEqual(media.created,[]);
 assert.deepEqual(media.children,[]);
});

for(const viewer of mediaViewers)test(`${viewer.file} baixa novamente o vídeo que o player rejeitou`,async()=>{
 const {button,children,revoked,downloads,download}=mediaAfterDownload(viewer,'video/mp4');
 const reopen=()=>download('video');
 await reopen();
 const player=children[0].children.find(item=>item.tag==='video');
 assert.equal(button.hidden,true);
 player.events.error();
 assert.equal(button.hidden,false);
 assert.equal(button.textContent,'Tentar abrir novamente');
 const notice=children[0].children.find(item=>item.className==='media-error');
 assert.equal(notice.hidden,false);
 assert.match(notice.textContent,/WhatsApp/);
 assert.ok(children[0].children.some(item=>item.href==='blob:midia-1'));
 await reopen();
 assert.equal(downloads(),2);
 assert.deepEqual(revoked,['blob:midia-1']);
 assert.equal(children.length,1);
 assert.equal(children[0].children.find(item=>item.tag==='video').src,'blob:midia-2');
 assert.equal(button.hidden,true);
});

for(const viewer of mediaViewers)for(const [kind,type] of [['image','image/jpeg'],['document','image/png'],['sticker','image/webp']]){
 test(`${viewer.file} permite baixar novamente ${type} após falha da prévia`,async()=>{
  const {button,children,revoked,downloads,download}=mediaAfterDownload(viewer,type);
  const image=()=>{
   const thumbnail=children[0].children.find(item=>item.tag==='img'||item.tag==='button');
   return thumbnail.tag==='img'?thumbnail:thumbnail.children[0];
  };
  await download(kind);
  assert.equal(button.hidden,true);
  image().events.error();
  assert.equal(button.hidden,false);
  assert.equal(button.textContent,'Tentar abrir novamente');
  assert.equal(children[0].children.find(item=>item.className==='media-error').hidden,false);
  await download(kind);
  assert.equal(downloads(),2);
  assert.deepEqual(revoked,['blob:midia-1']);
  assert.equal(children.length,1);
  assert.equal(image().src,'blob:midia-2');
  assert.equal(button.hidden,true);
 });
}

test('se o navegador rejeitar a imagem, o CRM informa como abrir o arquivo e oculta o controle de ampliação',()=>{
 for(const renderer of previewRenderers){
  const {file,help}=renderer;
  const render=previewRenderer(renderer);
  for(const [kind,type] of [['image','image/jpeg'],['document','image/png'],['sticker','image/webp']]){
   const media=render(kind,'blob:foto-ficticia',type,undefined,'5500000000000');
   const thumb=media.children.find(el=>el.tag==='button'||el.tag==='img');
   const img=thumb?.tag==='button'?thumb.children[0]:thumb;
   const link=media.children.find(el=>el.tag==='a');
   const notice=media.children.find(el=>el.className==='media-error');
   assert.equal(notice?.hidden,true,file+' '+kind);
   assert.equal(Boolean(thumb.hidden),false);
   img.events.error();
   assert.equal(thumb.hidden,true);
   assert.equal(notice.hidden,false);
   assert.match(notice.textContent,help);
   const recovery=notice.children.find(child=>child?.tag==='a');
   assert.equal(recovery?.href,file==='crm-piloto.html'?'https://wa.me/5500000000000':undefined,file);
   if(link)assert.equal(link.hidden,true);
  }
 }
});

for(const viewer of mediaViewers){
 for(const scenario of unavailablePreviews)test(`${viewer.file} apresenta a orientação para ${scenario.name}`,async()=>{
  const h=setup({user:viewer.user,...scenario});
  const token='unit-user-token-very-long';
  const button={isConnected:true,hidden:false};
  const notices=[];
  const container={append:notice=>notices.push(notice)};
  const phone=scenario.phone??'5500000000000';
  const context={
   selected:lead,mediaGeneration:1,isSupervision:false,mediaUrls:new Map(),mediaDownloadController:new AbortController(),
   leads:[{id:lead,phone}],
   selectedLead:lead,requestCounter:1,sessionToken:async()=>token,
   sb:{auth:{getSession:async()=>({data:{session:{access_token:token}}})}},
   node:(tag,message)=>({tag,message,children:[],append(...items){this.children.push(...items)}}),
   fetch:async(url,options)=>{
    assert.equal(url,'/api/crm-media?message_id='+mid);
    assert.equal(options.headers.Authorization,'Bearer '+token);
    const result=res();await handler(req(),result);
    assert.equal(result.code,scenario.status);
    return {ok:false,status:result.code,json:async()=>result.body};
   }
  };
  try{
   const html=fs.readFileSync(path.join(__dirname,'..',viewer.file),'utf8');
   const viewerStart=html.indexOf('async function '+viewer.name);
   const helperStart=html.indexOf('function whatsAppConversationLink');
   const start=viewer.name==='viewMedia'&&helperStart!==-1?helperStart:viewerStart;
   const source=html.slice(start,html.indexOf(viewer.end));
   const open=vm.runInNewContext(source+';'+viewer.name,context);
   await open(mid,scenario.kind,button,container,...viewer.scope);
   assert.equal(h.downloads,scenario.downloads??0);
   assert.equal(notices.length,1);
   assert.match(notices[0].message,scenario.hint??viewer.help,viewer.file);
   assert.equal(button.hidden,!scenario.retry,viewer.file);
   const links=notices[0].children.filter(child=>child?.tag==='a');
   if(viewer.name==='viewMedia'&&(!scenario.retry||scenario.whatsAppFallback)&&!scenario.phone){
    assert.equal(links.length,1);
    assert.equal(links[0].href,'https://wa.me/'+phone);
    assert.equal(links[0].target,'_blank');
   }else assert.equal(links.length,0);
   if(scenario.retry)assert.equal(button.textContent,'Tentar abrir novamente');
  }finally{h.restore()}
 });
}
test('vídeo JSON acima do limite com tamanho subestimado recebe erro de tamanho',async()=>{
 const h=setup({kind:'video',mime:'video/mp4',bytes:Buffer.alloc(12*1024*1024+1)});
 try{
  const x=res();await handler(req(),x);
  assert.equal(x.code,413);
  assert.deepEqual(x.body,{error:'media_too_large'});
  assert.equal(h.downloads,1);
 }finally{h.restore()}
});

test('cancela a resposta da Zappy que ultrapassa o limite sem declarar o tamanho',async t=>{
 for(const [contentType,limit] of [['application/pdf',12*1024*1024],['application/json',16*1024*1024+2048]]){
  await t.test(contentType,async()=>{
   let reads=0,cancelled=false;
   const body=new ReadableStream({
    pull(controller){
     reads++;
     if(reads>2){controller.error(new Error('Leitura continuou após o limite'));return;}
     controller.enqueue(new Uint8Array(reads===1?limit:1));
    },
    cancel(){cancelled=true}
   },{highWaterMark:0});
   const h=setup({kind:'document',mime:'application/pdf',missingFileLength:true,
    providerResponse:new Response(body,{headers:{'content-type':contentType}})});
   try{
    const result=res();await handler(req(),result);
    assert.equal(result.code,413);
    assert.deepEqual(result.body,{error:'media_too_large'});
    assert.equal(reads,2);
    assert.equal(cancelled,true);
   }finally{h.restore()}
  });
 }
});

test('mantém a resposta binária em partes para um vídeo dentro do limite',async()=>{
 const bytes=Buffer.alloc(5*1024*1024,42);
 const h=setup({kind:'video',mime:'video/mp4',missingFileLength:true,
  providerResponse:new Response(bytes,{headers:{'content-type':'video/mp4'}})});
 try{
  const result=res();await handler(req(),result);
  assert.equal(result.code,200);
  assert.equal(result.headers['Content-Type'],'video/mp4');
  assert.ok(result.chunks.length>1);
  assert.deepEqual(result.body,bytes);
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
    const helper=fn==='viewMedia'?html.indexOf('function whatsAppConversationLink'):start;
    const render=vm.runInNewContext(html.slice(helper<0?start:helper,end)+'\n'+fn,{
     ...variables,leads:[{id:lead,phone:'5500000000000'}],mediaUrls:new Map(),mediaDownloadController:new AbortController(),
     node:(tag,text)=>({tag,text,children:[],append(...items){this.children.push(...items)}}),
     fetch:async(url,{headers})=>{
      assert.equal(url,'/api/crm-media?message_id='+mid);
      const x=res();
      await handler({...req(),headers:{authorization:headers.Authorization}},x);
      return json(x.code,x.body);
     }
    },{filename:file});
    await render(mid,'video',button,container,...args);
    assert.deepEqual(children.map(item=>item.text),[message]);
    const links=children[0].children.filter(child=>child?.tag==='a');
    assert.deepEqual(links.map(link=>link.href),fn==='viewMedia'?['https://wa.me/5500000000000']:[]);
    assert.equal(button.hidden,true);
    assert.equal(button.disabled,false);
    assert.equal(h.downloads,1);
   }finally{h.restore()}
  });
 }
});
