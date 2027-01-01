'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const handler=require('../api/crm-master.js');
const {normalizeEvent}=require('../api/zappy-inbound.js');
const html=fs.readFileSync(path.join(__dirname,'..','crm-master.html'),'utf8');
const BRUNO='4215da90-7c48-4c6b-bd96-af504c9557b5',FERNANDA='2846416e-03af-432d-b2d2-26431d5d069f';
const THIAGO='c6e732c0-30d8-4d70-85b1-573a853f71e8',MARKETING='b9354276-76f9-43f2-ae67-2af2a35e9a80';
const LEAD='11111111-1111-4111-8111-111111111111';
test('Master pausa o áudio e orienta abrir a mídia no WhatsApp se o vídeo falhar',()=>{
  const players=[];
  const thread={querySelectorAll:()=>players};
  const node=(tag,textContent,className)=>({
    tag,textContent,className,paused:true,isConnected:true,currentTime:0,listeners:{},children:[],
    append(...children){this.children.push(...children)},
    setAttribute(){},
    addEventListener(type,callback){this.listeners[type]=callback},
    play(){this.paused=false;this.listeners.play?.()},
    pause(){this.paused=true}
  });
  const playerSource=html.slice(html.indexOf('function masterMediaElement('),html.indexOf('async function openMasterMedia('));
  const pauseSource=html.slice(html.indexOf('function pauseMasterMedia('),html.indexOf('function disposeMasterMedia('));
  const createMedia=new Function('node','$',`
    ${playerSource}
    ${pauseSource}
    return masterMediaElement;
  `)((...args)=>{
    const element=node(...args);
    if(element.tag==='audio'||element.tag==='video')players.push(element);
    return element;
  },id=>{assert.equal(id,'messages');return thread});
  createMedia('audio','blob:audio','audio/ogg');
  const card=createMedia('video','blob:video','video/mp4');
  const [audio,video]=players;
  audio.play();audio.currentTime=1;
  video.play();
  assert.equal(audio.paused,true);
  assert.equal(audio.currentTime,1);
  assert.equal(video.paused,false);
  const warning=card.children.find(child=>child.className==='media-error');
  assert.equal(warning?.hidden,true);
  video.listeners.error();
  assert.equal(warning.hidden,false);
  assert.match(warning.textContent,/WhatsApp/);
  audio.play();
  assert.equal(video.paused,true);
  assert.equal(audio.paused,false);
});

test('Master pausa a mídia ao trocar de contato e a mantém ao selecionar o mesmo contato',async()=>{
  const source=html.slice(html.indexOf('let activeConversation=null;'),html.indexOf('async function refreshConversation(conversation)'));
  const mediaSource=html.slice(html.indexOf('async function openMasterMedia('),html.indexOf('function setView(next)'));
  const calls=[];
  const refreshed=[];
  const elements=new Map();
  const players=[{pause(){calls.push('pausa áudio')}},{pause(){calls.push('pausa vídeo')}}];
  const thread={
    querySelectorAll(selector){assert.equal(selector,'audio,video');return players},
    replaceChildren(){calls.push('substituição do histórico')}
  };
  const context={
    $:id=>{
      if(id==='messages')return thread;
      if(!elements.has(id))elements.set(id,{});
      return elements.get(id);
    },
    mediaUrls:new Map([['video','blob:video-ficticio']]),
    URL:{revokeObjectURL(url){assert.equal(url,'blob:video-ficticio');calls.push('liberação da mídia')}},
    refreshConversation(conversation){assert.equal(conversation.lead.id,LEAD);refreshed.push(conversation);calls.push('consulta ao histórico')}
  };
  let downloadSignal,finishDownload;
  context.fetch=(_url,{signal})=>{
    downloadSignal=signal;
    return new Promise((resolve,reject)=>{
      finishDownload=resolve;
      signal?.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
  };
  const {selectLead,openMasterMedia}=new Function('context',`
    const {$,mediaUrls,URL,refreshConversation,fetch}=context;
    const musePanel=null,labels={novo:'Novo'};
    let mediaDownloadController=new AbortController();
    let selectedLead='outro-contato',requestCounter=0;
    const sessionToken=async()=> 'sessao-ficticia';
    const clientName=lead=>lead.display_name;
    const consultantName=()=> 'Consultora fictícia';
    const setView=()=>{},renderConversations=()=>{},renderCrmReturnStatus=()=>{},node=()=>({});
    ${mediaSource}
    ${source}
    return {selectLead,openMasterMedia};
  `)(context);

  const oldButton={isConnected:true};
  const card={querySelector:()=>null,append(){assert.fail('A mídia antiga não deve ser exibida')}};
  const pendingMedia=openMasterMedia('video-anterior','video',oldButton,card,'outro-contato',0);
  await Promise.resolve();
  try{
    await selectLead({id:LEAD,display_name:'Próximo contato',stage:'novo'});
    assert.equal(downloadSignal?.aborted,true);
    await pendingMedia;
  }finally{finishDownload?.({ok:true,blob:async()=>({size:12})});}
  assert.deepEqual(calls,['pausa áudio','pausa vídeo','liberação da mídia','substituição do histórico','consulta ao histórico']);
  assert.equal(context.mediaUrls.size,0);

  calls.length=0;
  context.mediaUrls.set('video','blob:video-ficticio');
  await selectLead({id:LEAD,display_name:'Nome atualizado',stage:'novo'});
  assert.deepEqual(calls,['consulta ao histórico'],'Selecionar a conversa ativa preserva a mídia e o histórico.');
  assert.equal(context.mediaUrls.get('video'),'blob:video-ficticio');
  assert.equal(refreshed[1],refreshed[0]);
  assert.equal(refreshed[1].lead.display_name,'Nome atualizado');
});

test('Master limpa o aviso anterior quando a nova tentativa carrega o vídeo',async()=>{
  const source=html.slice(html.indexOf('async function openMasterMedia('),html.indexOf('function setView(next)'));
  const responses=[
    {ok:false,status:502,json:async()=>({error:'provider_download_unavailable'})},
    {ok:false,status:503,json:async()=>({error:'media_temporarily_unavailable'})},
    {ok:true,blob:async()=>({size:64,type:'video/mp4'})}
  ];
  const children=[];
  const confirmVideo={kind:'video'};
  const button={isConnected:true,hidden:false};
  const card={append:element=>children.push(element),querySelector(selector){
    assert.equal(selector,'.media-error');
    return children.find(element=>element.className==='media-error')??null;
  }};
  const context={
    fetch:async()=>responses.shift(),createVideo:()=>confirmVideo,leadId:LEAD,
    node:(tag,textContent,className)=>({tag,textContent,className,remove(){children.splice(children.indexOf(this),1);}})
  };
  const openMasterMedia=new Function('context',`
    const {fetch,createVideo,leadId,node}=context;
    const selectedLead=leadId,requestCounter=1,mediaUrls=new Map();
    const mediaDownloadController=new AbortController();
    const sessionToken=async()=> 'sessao-ficticia';
    const URL={createObjectURL:()=> 'blob:video-ficticio'};
    const masterMediaElement=createVideo;
    ${source}
    return openMasterMedia;
  `)(context);
  const attempt=()=>openMasterMedia('video','video',button,card,LEAD,1);
  await attempt();
  assert.match(children[0].textContent,/Zappy/);
  assert.equal(button.hidden,false);
  await attempt();
  assert.equal(children.length,1);
  assert.match(children[0].textContent,/503/);
  await attempt();
  assert.deepEqual(children,[confirmVideo]);
  assert.equal(button.hidden,true);
  assert.equal(responses.length,0);
});

test('Master preserva o vídeo atual quando termina o download de um cartão removido',async()=>{
  const source=html.slice(html.indexOf('async function openMasterMedia('),html.indexOf('function setView(next)'));
  let finishOldBlob,oldReading;
  const oldBlob=new Promise(resolve=>{finishOldBlob=resolve});
  const oldResponseStarted=new Promise(resolve=>{oldReading=resolve});
  const oldFile={size:64,type:'video/mp4',url:'blob:video-antigo'};
  const currentFile={size:64,type:'video/mp4',url:'blob:video-atual'};
  const responses=[
    {ok:true,blob(){oldReading();return oldBlob}},
    {ok:true,blob:async()=>currentFile}
  ];
  const mediaUrls=new Map(),revoked=[],discardedChildren=[],currentChildren=[];
  const oldButton={isConnected:true},currentButton={isConnected:true};
  const oldCard={querySelector:()=>null,append:media=>discardedChildren.push(media)};
  const currentCard={querySelector:()=>null,append:media=>currentChildren.push(media)};
  const openMasterMedia=new Function('responses','mediaUrls','revoked','leadId',`
    const selectedLead=leadId,requestCounter=1;
    const mediaDownloadController=new AbortController();
    const sessionToken=async()=> 'sessao-ficticia';
    const fetch=async()=>responses.shift();
    const masterMediaElement=(kind,url)=>({kind,url});
    const URL={createObjectURL:file=>file.url,revokeObjectURL:url=>revoked.push(url)};
    ${source}
    return openMasterMedia;
  `)(responses,mediaUrls,revoked,LEAD);

  const pending=openMasterMedia('video','video',oldButton,oldCard,LEAD,1);
  await oldResponseStarted;
  oldButton.isConnected=false;
  try{
    await openMasterMedia('video','video',currentButton,currentCard,LEAD,1);
  }finally{finishOldBlob(oldFile);}
  await pending;

  assert.deepEqual(currentChildren,[{kind:'video',url:currentFile.url}]);
  assert.deepEqual(revoked,[]);
  assert.deepEqual(discardedChildren,[]);
  assert.equal(mediaUrls.get('video'),currentFile.url);
});

test('Master pausa a conversa antes de abrir outra seção e mantém o histórico',()=>{
  const start=html.indexOf('function setView(next)');
  const source=html.slice(start,html.indexOf('let globalRequest=',start));
  const conversation={id:'conversations',hidden:false};
  const overview={id:'overview',hidden:true};
  const history={lead:{id:LEAD}};
  const mediaUrls=new Map([['video','blob:video-ficticio']]);
  const calls=[];
  const setView=new Function('conversation','overview','history','mediaUrls','calls',`
    const $=()=>({});
    const document={querySelectorAll:selector=>selector==='.section'?[conversation,overview]:[]};
    let view='conversations',listingRequest=0,globalRequest=0;
    const musePanel=null,accessPanel=null,copilotAdminPanel=null;
    const selectedLead=history.lead.id,activeConversation=history;
    const pauseMasterMedia=()=>{
      if(conversation.hidden)throw Error('A conversa já foi ocultada');
      calls.push(activeConversation);
    };
    const renderConversations=()=>{};
    ${source}
    return setView;
  `)(conversation,overview,history,mediaUrls,calls);

  setView('overview');
  assert.equal(conversation.hidden,true);
  assert.deepEqual(calls,[history]);
  assert.equal(mediaUrls.get('video'),'blob:video-ficticio');
  setView('conversations');
  assert.equal(conversation.hidden,false);
  assert.deepEqual(calls,[history]);
});

test('Master restaura a abertura de vídeo após voltar a uma página preservada pelo navegador',async()=>{
  const mediaSource=html.slice(html.indexOf('function masterMediaElement('),html.indexOf('function setView(next)'));
  const cleanupSource=html.slice(html.indexOf('function pauseMasterMedia('),html.indexOf('async function selectLead('));
  const eventsSource=html.slice(html.indexOf("window.addEventListener('pageshow'"),
    html.indexOf("$('global-more').addEventListener"));
  const handlers=new Map(),revoked=[],players=[];
  const makeNode=(tag,textContent,className)=>({
    tag,textContent,className,children:[],isConnected:true,hidden:false,disabled:false,paused:false,
    append(...children){for(const child of children){child.parentElement=this;this.children.push(child);}},
    querySelector(selector){return this.children.find(child=>'.'+child.className===selector);},
    remove(){const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);},
    pause(){this.paused=true;},addEventListener(){},setAttribute(){}
  });
  const button=makeNode('button','Abrir mídia','media-open');
  const pendingButton=makeNode('button','Abrir mídia','media-open');
  const card=makeNode('div'),pendingCard=makeNode('div'),text=makeNode('p','Mensagem preservada');
  card.append(text,button);
  pendingCard.append(pendingButton);
  const thread={
    querySelectorAll(selector){
      if(selector==='audio,video')return players;
      assert.equal(selector,'.media-open');
      return [button,pendingButton];
    }
  };
  const file=name=>({size:32,type:'video/mp4',url:'blob:'+name});
  const held=new Map();
  let downloads=0,loads=0;
  const fetch=async()=>{
    downloads++;
    if(downloads===2||downloads===4)return new Promise(resolve=>held.set(downloads,resolve));
    return {ok:true,blob:async()=>file('video-'+downloads)};
  };
  const open=new Function('h',`
    const {thread,makeNode,players,handlers,revoked,fetch,leadId}=h;
    const $=()=>thread,sessionToken=async()=> 'sessao-ficticia';
    const musePanel=null,accessPanel=null,requestCounter=1,selectedLead=leadId;
    const window={addEventListener:(name,listener)=>handlers.set(name,listener)};
    const node=(...args)=>{const element=makeNode(...args);if(element.tag==='video')players.push(element);return element;};
    const URL={createObjectURL:blob=>blob.url,revokeObjectURL:url=>revoked.push(url)};
    const load=h.load,mediaUrls=new Map();
    let mediaDownloadController=new AbortController();
    ${mediaSource}
    ${cleanupSource}
    ${eventsSource}
    return openMasterMedia;
  `)({thread,makeNode,players,handlers,revoked,fetch,leadId:LEAD,load:()=>loads++});

  await open('video-a','video',button,card,LEAD,1);
  const pending=open('video-b','video',pendingButton,pendingCard,LEAD,1);
  await Promise.resolve();
  let retry;
  try{
    assert.equal(button.hidden,true);
    assert.equal(pendingButton.disabled,true);
    handlers.get('pagehide')({persisted:true});
    handlers.get('pageshow')({persisted:true});
    assert.equal(loads,1);
    assert.equal(downloads,2);
    assert.equal(players[0].paused,true);
    assert.deepEqual(revoked,['blob:video-1']);
    assert.equal(card.children.length,2,'O cartão precisa retirar a prévia que apontava para o vídeo revogado.');
    assert.deepEqual(card.children,[text,button]);
    assert.equal(button.hidden,false);
    assert.equal(pendingButton.disabled,false);
    assert.equal(pendingButton.textContent,'Abrir mídia');
    await open('video-a','video',button,card,LEAD,1);
    assert.equal(players[1].src,'blob:video-3');
    retry=open('video-b','video',pendingButton,pendingCard,LEAD,1);
    await Promise.resolve();
    held.get(2)({ok:true,blob:async()=>file('antigo')});
    await pending;
    assert.deepEqual(pendingCard.children,[pendingButton]);
    assert.equal(pendingButton.disabled,true);
  }finally{
    held.get(2)?.({ok:true,blob:async()=>file('antigo')});
    held.get(4)?.({ok:true,blob:async()=>file('video-4')});
    await Promise.all([pending,retry]);
  }
  assert.equal(players[2].src,'blob:video-4');
  assert.equal(downloads,4);
});

test('Master pausa a mídia antes de liberar o arquivo ao encerrar a sessão',()=>{
  const source=html.slice(html.indexOf('let lastGlobalUser='),html.indexOf("$('calendar-owner').addEventListener"));
  const start=html.indexOf('function disposeMasterMedia()');
  const cleanup=start<0?'':html.slice(start,html.indexOf('async function selectLead(',start));
  const events=[];
  let authChange;
  const sb={auth:{onAuthStateChange(handler){authChange=handler;}}};
  const mediaUrls=new Map([['video','blob:video-ficticio']]);
  new Function('sb','mediaUrls','events',`
    const $=()=>({});
    const accessPanel=null,musePanel=null,view='conversations';
    const pauseMasterMedia=()=>events.push('pausa');
    let mediaDownloadController=new AbortController();
    const URL={revokeObjectURL:()=>events.push('libera')};
    const clearGlobalActivity=()=>{},resetListings=()=>{};
    let requestCounter=0,globalRequest=0,globalContact=null,globalLabel='';
    let selectedLead='contato-ficticio',activeConversation={};
    ${cleanup}
    ${source}
  `)(sb,mediaUrls,events);
  const session={user:{id:'diretoria-ficticia'}};
  authChange('INITIAL_SESSION',session);
  authChange('TOKEN_REFRESHED',session);
  assert.deepEqual(events,[]);
  assert.equal(mediaUrls.size,1);

  authChange('SIGNED_OUT',null);
  assert.deepEqual(events,['pausa','libera']);
  assert.equal(mediaUrls.size,0);
});

test('Master atualiza a legenda sem trocar o player e pausa somente a mídia removida',async()=>{
  const historyStart=html.indexOf('let activeConversation=null;');
  const historyEnd=html.indexOf("setInterval(()=>{\n  if(view!=='conversations'",historyStart);
  const source=html.slice(historyStart,historyEnd);
  const removed={id:'video-removido',direction:'entrada',kind:'video'};
  const kept={id:'video-mantido',direction:'entrada',kind:'video'};
  const events=[];
  const thread={children:[],scrollHeight:10,scrollTop:0,clientHeight:10,
    insertBefore(child,before){this.children.splice(before?this.children.indexOf(before):this.children.length,0,child)}};
  const caption={textContent:'',hidden:true};
  const makeCard=id=>({
    querySelector(selector){return id===kept.id&&selector==='.media-caption'?caption:null;},
    querySelectorAll(){return [{pause(){events.push('pausa '+id)}}];},
    remove(){events.push('remove '+id);thread.children.splice(thread.children.indexOf(this),1);}
  });
  const removedCard=makeCard(removed.id),keptCard=makeCard(kept.id);
  thread.children=[removedCard,keptCard];
  const messages=new Map([[JSON.stringify(removed),removedCard],[JSON.stringify(kept),keptCard]]);
  const refresh=new Function('thread','history','leadId',`
    const $=id=>id==='messages'?thread:{};
    const api=async()=>({messages:history});
    const musePanel=null,view='conversations',selectedLead=leadId,requestCounter=1,masterCopilotConfig=null;
    const hasClientName=()=>true,renderCrmChecklist=()=>{};
    const node=()=>({append(){}});
    ${source}
    return refreshConversation;
  `)(thread,[{...kept,body:'Legenda fictícia confirmada'}],LEAD);

  await refresh({lead:{id:LEAD},req:1,pending:false,historyKey:JSON.stringify([removed,kept]),nodes:messages});
  assert.deepEqual(events,['pausa video-removido','remove video-removido']);
  assert.deepEqual(thread.children,[keptCard]);
  assert.equal(caption.textContent,'Legenda fictícia confirmada');
  assert.equal(caption.hidden,false);
});

test('o eco recebido da Zappy libera o vídeo enviado no mesmo cartão do Master',async()=>{
  const start=html.indexOf('let activeConversation=null;');
  const end=html.indexOf("setInterval(()=>{\n  if(view!=='conversations'",start);
  const instance='instancia-ficticia';
  const event={event:'message.received',payload:{instance_id:instance,message:{
    id:'eco-ficticio',type:'unknown',is_from_me:true,to:'5500000000000',
    timestamp:'2026-12-24T15:20:00Z'
  }}};
  const initial=normalizeEvent(event,instance);
  const echo={id:initial.messageId,direction:initial.direction,kind:initial.kind,event_at:initial.eventAt,body:initial.body};
  const previous={id:'entrada',direction:'entrada',kind:'video',event_at:'2026-12-24T15:10:00Z',body:''};
  const photo={id:'foto',direction:'saida',kind:'image',event_at:'2026-12-24T15:30:00Z',body:''};
  const history=[previous,echo,photo];
  const thread={children:[],scrollHeight:10,scrollTop:0,clientHeight:10,
    insertBefore(card,before){this.children.splice(before?this.children.indexOf(before):this.children.length,0,card)}};
  const node=(tag,text,className)=>({tag,textContent:text??'',className,children:[],
    append(...children){this.children.push(...children);},
    querySelector(selector){return this.children.find(child=>'.'+child.className===selector)||null;},
    querySelectorAll(){return [];},
    remove(){thread.children.splice(thread.children.indexOf(this),1);}});
  const refresh=new Function('thread','history','leadId','node',`
    const $=id=>id==='messages'?thread:{};
    const api=async()=>({messages:history});
    const musePanel=null,view='conversations',selectedLead=leadId,requestCounter=1,masterCopilotConfig=null;
    const hasClientName=()=>true,renderCrmChecklist=()=>{},conversationClock=new Intl.DateTimeFormat('pt-BR');
    ${html.slice(start,end)}
    return refreshConversation;
  `)(thread,history,LEAD,node);
  const conversation={lead:{id:LEAD},req:1,pending:false,historyKey:null,nodes:new Map()};
  const labels=()=>thread.children.map(card=>card.querySelector('.media')?.textContent);
  await refresh(conversation);
  assert.match(labels()[0],/Vídeo recebido/);
  assert.match(labels()[2],/Foto enviada/);
  assert.equal(labels()[1],'Mensagem com formato não identificado');
  assert.equal(thread.children[1].querySelector('.media-open'),null);
  const unidentified=thread.children[1];
  assert.match(unidentified.querySelector('.media-caption').textContent,/Confira a conversa no WhatsApp/i);
  echo.body='Legenda fictícia que chegou depois';
  await refresh(conversation);
  assert.equal(thread.children[1],unidentified);
  assert.equal(unidentified.querySelector('.media-caption').textContent,echo.body);

  Object.assign(event.payload,{type:'video',filename:'arquivo-ficticio.mp4',caption:'Legenda confirmada'});
  Object.assign(event.payload.message,{direct_path:'/arquivo-ficticio',media_key:'chave-ficticia'});
  const confirmation=normalizeEvent(event,instance);
  assert.equal(confirmation.messageId,echo.id);
  Object.assign(echo,{kind:confirmation.kind,media_name:confirmation.mediaName,body:confirmation.body});
  await refresh(conversation);
  assert.equal(thread.children.length,3);
  assert.match(labels()[1],/Vídeo enviado · arquivo-ficticio.mp4/);
  assert.equal(thread.children[1].querySelector('.media-caption').textContent,'Legenda confirmada');
  assert.equal(thread.children[1].querySelector('.media-open').textContent,'Abrir mídia');
  assert.equal(confirmation.mediaDownload?.direct_path,'/arquivo-ficticio');
});

test('Master exibe a data e o selo de resposta com base na última mensagem comercial',async()=>{
  let now=Date.parse('2026-12-24T15:00:00Z');
  const FixedDate=class extends Date {static now(){return now;}};
  const recentRaw='2026-12-24T14:59:00Z';
  const zappy={source:'zapi',stage:'negociacao',owner_consultant_id:THIAGO,last_message_at:recentRaw};
  const row=(id,event_at,direction='saida')=>({...zappy,id,display_name:id,
    commercial_message:event_at?[{event_at,direction}]:[]});
  const rows=[
    row('antiga','2026-12-24T14:40:00Z'),
    row('recente','2026-12-24T14:55:00Z'),
    row('recebida','2026-12-24T14:58:00Z','entrada'),
    row('tecnica',null),
    {id:'muse',display_name:'muse',source:'muse',created_at:'2026-12-24T14:00:00Z'}
  ];
  const h=harness(BRUNO,'summary',undefined,[],rows),response=mockRes();
  try{
    await handler(h.request,response);
    assert.equal(response.statusCode,200);
  }finally{h.restore();}
  const contacts=response.data.leads;
  const legacy={...zappy,id:'legado',display_name:'legado',crm_last_message_direction:'saida'};
  const element={replaceChildren(...children){this.children=children;}};
  const node=(tag,text,cls)=>({tag,text,cls,children:[],setAttribute(){},
    append(...children){this.children.push(...children);}});
  const timing=html.slice(html.indexOf('const businessLeads='),html.indexOf('const node='));
  const conversation=html.slice(html.indexOf('const conversationClock='),html.indexOf('let activeConversation='));
  const render=new Function('contacts','element','node','Date',`
    const $=()=>element, filtered=()=>contacts, labels={}, selectedLead=null;
    const renderConversationTeam=()=>{}, isTestLead=()=>false, hasClientName=()=>true;
    const clientName=lead=>lead.display_name, consultantName=()=> 'Consultora fictícia';
    ${timing}
    ${conversation}
    return renderConversations;
  `)([...contacts,legacy],element,node,FixedDate);
  const descriptions=id=>element.children.find(card=>card.children[0].text===id).children.map(child=>child.text);
  render();
  assert.match(descriptions('antiga').at(-1),/Última mensagem.*11:40:00/);
  assert.match(descriptions('recente').at(-1),/Respondido há pouco.*11:55:00/);
  assert.match(descriptions('recebida').at(-1),/Última mensagem.*11:58:00/);
  assert.equal(descriptions('tecnica').length,2);
  assert.match(descriptions('muse').at(-1),/Entrada da qualificação.*11:00:00/);
  assert.match(descriptions('legado').at(-1),/Respondido há pouco.*11:59:00/);

  assert.deepEqual(element.children.map(card=>card.children[0].text),['legado','recebida','recente','antiga','muse','tecnica']);

  now+=1000;
  render();
  assert.match(descriptions('recente').at(-1),/Última mensagem.*11:55:00/);
});
function renderMasterSummary(leads,now){
  const FixedDate=class extends Date {static now(){return now;}};
  const elements=new Map();
  const node=(tag,text,cls)=>({tag,text,cls,style:{},children:[],
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;}});
  const element=id=>{
    if(!elements.has(id))elements.set(id,node('div'));
    return elements.get(id);
  };
  const leadDefinitions=html.slice(html.indexOf('const isTestLead='),html.indexOf('const node='));
  const summaryDefinitions=html.slice(html.indexOf('const number='),html.indexOf('function normalizeContactSearch'));
  const summary=html.slice(html.indexOf('function renderSummary'),html.indexOf('function renderConversationTeam'));
  const unread=new Function('leads','node','$','Date',`
    const consultants=[],labels={},partial=false,view='overview';
    const renderTeamReturns=()=>{},renderGoalsProgress=()=>{},fillTable=()=>{};
    const td=value=>node('td',value),groupTeamReturns=()=>({});
    const clientName=lead=>lead.id;
    ${leadDefinitions}
    ${summaryDefinitions}
    ${summary}
    renderSummary();
    return unread;
  `)(leads,node,element,FixedDate);
  return {element,unread};
}

test('Master alinha resumo e faixas de inatividade pela última conversa comercial',()=>{
  const now=Date.parse('2026-12-25T15:00:00Z');
  const hoursAgo=hours=>new Date(now-hours*3600000).toISOString();
  const zappy=(id,hours,technicalHours=hours,extra={})=>({
    id,source:'zapi',stage:'negociacao',last_message_at:hoursAgo(technicalHours),
    crm_last_commercial_message_at:hours===null?null:hoursAgo(hours),...extra
  });
  const leads=[
    zappy('Um dia',24),zappy('Três dias',72,1),zappy('Sete dias',168,1),
    zappy('Somente evento técnico',null,200),
    zappy('Histórico antigo',200,200,{crm_last_commercial_message_at:undefined}),
    zappy('Recente',23),zappy('Encerrado',200,200,{stage:'perdido'}),
    zappy('Fixture',200,200,{is_test:true}),
    {id:'Sem data',source:'zapi',stage:'novo'},
    {id:'Sem data de importação',source:'zapi',stage:'novo'},
    {id:'Qualificação Muse',source:'muse',stage:'novo',created_at:hoursAgo(73)}
  ];
  const {element}=renderMasterSummary(leads,now);
  const names=id=>element(id).children.map(button=>button.children[0].text);
  assert.match(element('overview-activity').textContent,/ · 4 contato\(s\) ativos sem movimentação/);
  assert.deepEqual(names('fu24'),['Um dia']);
  assert.deepEqual(names('fu72'),['Três dias','Qualificação Muse']);
  assert.deepEqual(names('fu168'),['Sete dias','Histórico antigo']);
  assert.match(element('fu72').children[0].children[1].text,/22\/12\/2026$/);
  assert.equal(element('fu72-count').textContent+element('fu168-count').textContent,4);
});

const conversationMessageDate=html.slice(html.indexOf('const conversationMessageAt='),html.indexOf('const conversationActivity='));
function loadMasterDayTasks(unread=()=>false){
  const source=html.slice(html.indexOf('function getTeamDayTasks'),html.indexOf('function summarizeDayExecution'));
  return new Function('unread',conversationMessageDate+source+';return getTeamDayTasks;')(unread);
}

test('Master conta somente entradas comerciais sem leitura e mantém respostas pendentes',async()=>{
  const time='2026-12-25T12:00:00Z';
  const now=Date.parse('2026-12-25T13:00:00Z');
  const base={source:'zapi',stage:'negociacao',owner_consultant_id:THIAGO,last_message_at:'2026-12-25T12:06:00Z'};
  const row=(id,direction,last_read_at)=>({...base,id,last_read_at,
    commercial_message:direction?[{direction,event_at:time}]:[]});
  const h=harness(BRUNO,'summary',undefined,[],[
    row('lida','entrada',time),
    row('entrada posterior à leitura','entrada','2026-12-25T11:59:00Z'),
    row('entrada sem leitura','entrada',null),
    row('última saída','saida',null),
    row('somente evento técnico',null,null),
    {...row('teste','entrada',null),is_test:true}
  ]);
  const res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.ok(h.calls.every(call=>call.method==='GET'));
  }finally{h.restore();}
  const {element,unread}=renderMasterSummary(res.data.leads,now);
  assert.equal(element('kpi-unread').textContent,2);
  assert.match(element('overview-activity').textContent,/^2 contato\(s\) com mensagem não lida/);

  const tasks=loadMasterDayTasks(unread);
  const active=res.data.leads.filter(lead=>!lead.is_test);
  const rows=tasks(active,'2026-12-25',THIAGO,now);
  const ids=folder=>rows.filter(row=>row.folders.includes(folder)).map(row=>row.lead.id);
  assert.deepEqual(ids('naoLida'),['entrada posterior à leitura','entrada sem leitura']);
  assert.deepEqual(ids('resposta'),['lida','entrada posterior à leitura','entrada sem leitura']);

  const legacy={...base,crm_last_message_direction:'entrada'};
  assert.equal(unread(legacy),true);
  assert.equal(unread({...legacy,crm_last_commercial_message_at:null}),false);
  assert.equal(unread({...legacy,last_message_at:'inválida'}),false);
});

test('carteira Global usa a tabela própria e uma página estável por contato',async()=>{
  const rows=Array.from({length:26},(_,i)=>({id:99-i,contact_id:LEAD,contact_label:'Contato de teste'}));
  const h=harness(BRUNO,'global',undefined,rows);
  try{
    h.request.query.contact=LEAD;h.request.query.before='100';
    const res=mockRes();await handler(h.request,res);
    assert.equal(res.statusCode,200);assert.equal(res.data.activity.length,25);assert.equal(res.data.next,'75');
    const url=new URL(h.calls.at(-1).url);
    assert.equal(url.pathname,'/rest/v1/gdv_contact_activity');assert.equal(url.searchParams.get('contact_id'),'eq.'+LEAD);
    assert.equal(url.searchParams.get('id'),'lt.100');assert.equal(url.searchParams.get('order'),'id.desc');
    assert.ok(h.calls.every(call=>!call.url.includes('crm_pilot_')));
  }finally{h.restore()}
});
test('Global limita o histórico ao diretor autorizado, inclusive quando outra diretora tem acesso Master',async()=>{
  for(const user of [THIAGO,FERNANDA,MARKETING]){
    const h=harness(user,'global');
    try{const res=mockRes();await handler(h.request,res);assert.equal(res.statusCode,403);assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')))}
    finally{h.restore()}
  }
});
test('Resumo Master anuncia a aba Global apenas ao diretor autorizado',async()=>{
  for(const [userId,expected] of [[BRUNO,true],[FERNANDA,false]]){
    const h=harness(userId),res=mockRes();
    try{
      await handler(h.request,res);
      assert.equal(res.statusCode,200);
      assert.equal(res.data.canViewGlobal,expected);
      assert.ok(h.calls.every(call=>!call.url.includes('gdv_contact_activity')));
    }finally{h.restore()}
  }
});
test('carteira Global vazia não gera exemplos e rejeita filtros inválidos',async()=>{
  for(const [args,status] of [[{},200],[{before:'abc'},400],[{contact:'invalido'},400]]){
    const h=harness(BRUNO,'global');
    try{Object.assign(h.request.query,args);const res=mockRes();await handler(h.request,res);assert.equal(res.statusCode,status);
      if(status===200)assert.deepEqual(res.data,{activity:[],next:null});
      else assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')));
    }finally{h.restore()}
  }
});
function mockRes(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(data){this.data=data;return this}}}
test('os filtros da Global percorrem toda a base antes de paginar',async()=>{
  for(const [group,expected] of [
    ['prospeccao',{direction:'eq.enviado',stage:'eq.contato'}],
    ['atendimentos',{or:'(direction.in.(recebido,reuniao),stage.in.(entrevista,amostra,interesse))'}],
    ['vendas',{stage:'eq.compra'}]
  ]){
    const h=harness(BRUNO,'global'),res=mockRes();
    try{
      Object.assign(h.request.query,{group,before:'38',contact:LEAD});
      await handler(h.request,res);
      assert.equal(res.statusCode,200);
      const filters=new URL(h.calls.at(-1).url).searchParams;
      for(const [name,value] of Object.entries(expected))assert.equal(filters.get(name),value);
      assert.equal(filters.get('id'),'lt.38');
      assert.equal(filters.get('contact_id'),'eq.'+LEAD);
    }finally{h.restore()}
  }
  const h=harness(BRUNO,'global'),res=mockRes();
  try{
    h.request.query.group='constructor';
    await handler(h.request,res);
    assert.equal(res.statusCode,400);
    assert.ok(h.calls.every(c=>!c.url.includes('gdv_contact_activity')));
  }finally{h.restore()}
});
function harness(userId,view='summary',leadId,globalRows=[],portfolioRows){
  const oldEnv={SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY:process.env.SUPABASE_SERVICE_ROLE_KEY};
  process.env.SUPABASE_URL='https://test.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='service-test';
  const oldFetch=global.fetch;const calls=[];
  global.fetch=async(url,opts)=>{
    calls.push({url:String(url),method:opts?.method||'GET'});
    const u=new URL(url);
    let data=[];
    if(u.pathname==='/auth/v1/user')data={id:userId};
    else if(u.pathname==='/rest/v1/profiles'&&u.searchParams.get('id')?.startsWith('eq.'))data=[{id:userId,role:userId===BRUNO||userId===FERNANDA?'admin':'consultant'}];
    else if(u.pathname==='/rest/v1/profiles'){
      assert.equal(u.searchParams.get('id'),'neq.e83b95a9-49be-4577-b56e-1a57232df7ec');
      assert.equal(u.searchParams.get('limit'),'4');
      data=[{id:THIAGO,full_name:'Thiago Gomes',store:'Sierra',role:'consultant'}];
    }
    else if(['/rest/v1/gdv_contact_activity','/rest/v1/gdv_listings'].includes(u.pathname))data=globalRows;
    else if(u.pathname==='/rest/v1/crm_pilot_leads'&&u.searchParams.get('id'))data=leadId===LEAD?[{id:LEAD,owner_consultant_id:THIAGO}]:[];
    else if(u.pathname==='/rest/v1/crm_pilot_leads'){
      const rows=portfolioRows??[{id:LEAD,owner_consultant_id:THIAGO,display_name:'Cliente real',stage:'novo'}];
      const columns=new Set(u.searchParams.get('select').split(',').map(column=>column.split(':',1)[0]));
      data=rows.map(row=>Object.fromEntries(Object.entries(row).filter(([column])=>columns.has(column))));
    }
    else if(u.pathname==='/rest/v1/rpc/crm_thiago_builder_prospecting')data=[{lead_id:LEAD,display_name:'Construtora exemplo'}];
    else if(u.pathname==='/rest/v1/crm_pilot_messages')data=[{id:'m1',lead_id:LEAD,kind:'text',body:'Teste'}];
    return {ok:true,json:async()=>data};
  };
  return {calls,restore(){global.fetch=oldFetch;for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}},
    request:{method:'GET',headers:{authorization:'Bearer token-valid-12345'},query:{view,...(leadId?{lead_id:leadId}:{})}}};
}
test('CRM Master mantém interface de quatro consultores e acesso separado',()=>{
  assert.match(html,/CRM MASTER · DIRETORIA/);
  for(const view of ['overview','consultants','conversations','followup','results'])assert.match(html,new RegExp('data-view="'+view+'"'));
  assert.match(html,/id="kpi-consultants"/);
  assert.match(html,/id="overview-consultants"/);
  assert.match(html,/id="conversation-list"/);
  assert.match(html,/id="followup"/);
  assert.match(html,/id="result-conversion"/);
  assert.match(html,/id="result-proposals-value-note">Sem valores registrados ainda/);
  assert.doesNotMatch(html,/SUPABASE_SERVICE_ROLE_KEY/);
});
test('Master lê a marca de teste da carteira e a aplica aos indicadores',async()=>{
  const definitions=html.split('\n').filter(line=>
    /^(const isMuseTest=|const isTestLead=|const businessLeads=)/.test(line)).join('\n');
  const portfolio=[
    {id:'regular',source:'zapi'},
    {id:'flagged',source:'muse',is_test:true,display_name:'Contato sem prefixo'},
    {id:'legacy-test',source:'muse',display_name:'[TESTE MUSE] Contato antigo'},
    {id:'simulation',source:'simulador',is_test:true}
  ];
  const h=harness(BRUNO,'summary',undefined,[],portfolio),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.equal(res.data.leads.length,portfolio.length);
    const filtered=new Function('leads',definitions+';return businessLeads();')(res.data.leads);
    assert.deepEqual(filtered.map(lead=>lead.id),['regular']);
  }finally{h.restore()}
});
test('Master exige sessão e não aceita POST',async()=>{
  const res=mockRes();
  await handler({method:'POST',headers:{},query:{}},res);
  assert.equal(res.statusCode,405);
});
test('Master rejeita usuários que não são Bruno ou Fernanda, inclusive administrador do marketing',async()=>{
  for(const id of [THIAGO,MARKETING]){
    const h=harness(id),res=mockRes();
    try{await handler(h.request,res);assert.equal(res.statusCode,403);assert.equal(h.calls.filter(x=>x.url.includes('crm_pilot_leads')).length,0)}
    finally{h.restore()}
  }
});
test('Master autoriza Bruno e Fernanda, limita a 4 consultores e nunca modifica dados',async()=>{
  for(const id of [BRUNO,FERNANDA]){
    const h=harness(id),res=mockRes();
    try{await handler(h.request,res);assert.equal(res.statusCode,200);assert.equal(res.data.consultants.length,1);assert.equal(res.data.slots,4);assert.equal(res.data.leads.length,1);assert.ok(h.calls.every(c=>c.method==='GET'));assert.equal(res.headers['Cache-Control'],'private, no-store, max-age=0')}
    finally{h.restore()}
  }
});
test('Master pede ordem estável antes de limitar o histórico da conversa',async()=>{
  for(const scoped of [false,true]){
    const h=harness(BRUNO,'messages',LEAD),res=mockRes();
    if(scoped)h.request.query.consultant_id=THIAGO;
    try{
      await handler(h.request,res);
      assert.equal(res.statusCode,200);
      const query=new URL(h.calls.find(call=>call.url.includes('/crm_pilot_messages?')).url).searchParams;
      assert.equal(query.get('order'),'event_at.desc,created_at.desc,id.desc');
      assert.equal(query.get('limit'),scoped?'200':'150');
    }finally{h.restore()}
  }
});

test('Mensagens gerenciais exigem lead pertencente a consultor autorizado',async()=>{
  const h=harness(BRUNO,'messages',LEAD),res=mockRes();
  try{await handler(h.request,res);assert.equal(res.statusCode,200);assert.equal(res.data.messages.length,1);assert.ok(h.calls.every(c=>c.method==='GET'))}
  finally{h.restore()}
  const x=harness(FERNANDA,'messages','22222222-2222-4222-8222-222222222222'),notFound=mockRes();
  try{await handler(x.request,notFound);assert.equal(notFound.statusCode,404);assert.equal(x.calls.filter(c=>c.url.includes('crm_pilot_messages')).length,0)}
  finally{x.restore()}
});

test('visão Master combina etapa do funil, consultor e busca normalizada',()=>{
  const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const filters=script.slice(script.indexOf('function normalizeContactSearch'),script.indexOf('async function sessionToken'));
  const leads=[
    {id:'1',display_name:'João',owner_consultant_id:'thiago',stage:'proposta'},
    {id:'2',display_name:'João',owner_consultant_id:'thiago',stage:'novo'},
    {id:'3',display_name:'João',owner_consultant_id:'outro',stage:'proposta'},
  ];
  const controls={'conversation-filter':'thiago','conversation-stage':'proposta',search:'joao'};
  const filtered=new Function('$','leads',filters+';return filtered;')(id=>({value:controls[id]}),leads);
  assert.deepEqual(filtered().map(lead=>lead.id),['1']);
  controls['conversation-stage']='';
  assert.deepEqual(filtered().map(lead=>lead.id),['1','2']);
});

test('agenda Master agrupa retornos e permite filtrar pela carteira',()=>{
  const source=html.slice(html.indexOf('function groupTeamReturns'),html.indexOf('function renderTeamReturns'));
  const group=new Function(source+';return groupTeamReturns;')();
  const contacts=[
    {id:'late',owner_consultant_id:'thiago',stage:'proposta',next_contact_on:'2026-11-24'},
    {id:'today',stage:'negociacao',next_contact_on:'2026-11-25'},
    {id:'undated',stage:'em_atendimento'},
    {id:'won',stage:'ganho',next_contact_on:'2026-11-24'},
    {id:'new',stage:'novo'},
    {id:'future',owner_consultant_id:'thiago',stage:'proposta',next_contact_on:'2026-11-26'},
  ];
  const ids=result=>Object.values(result).map(items=>items.map(lead=>lead.id));
  assert.deepEqual(ids(group(contacts,'2026-11-25')),[['late'],['today'],['future'],['undated']]);
  assert.deepEqual(ids(group(contacts,'2026-11-25','thiago')),[['late'],[],['future'],[]]);
});

test('somente o Master consulta a prospecção semanal pela API gerencial',async()=>{
  for(const [user,status] of [[BRUNO,200],[THIAGO,403]]){
    const h=harness(user,'builders');
    try{
      const res=mockRes();
      await handler(h.request,res);
      assert.equal(res.statusCode,status);
      if(status===200)assert.equal(res.data.contacts[0].lead_id,LEAD);
      else assert.ok(h.calls.every(call=>!call.url.includes('/rpc/')));
    }finally{h.restore()}
  }
});

test('Master conta contatos com pendência uma vez por consultor',()=>{
  const source=html.slice(html.indexOf('function countPendingContacts'),html.indexOf('function renderDayExecution(owner'));
  const count=new Function(source+';return countPendingContacts;')();
  const result=count([
    {lead:{owner_consultant_id:THIAGO},folders:['resposta','retorno','todos']},
    {lead:{owner_consultant_id:THIAGO},folders:['aguardando']},
    {lead:{owner_consultant_id:MARKETING},folders:['proposta','todos']},
    {lead:{owner_consultant_id:THIAGO},folders:['orcamento','todos']}
  ]);
  assert.equal(result.get(THIAGO),2);
  assert.equal(result.get(MARKETING),1);
});

test('Master destaca proposta sem resposta pelo mesmo critério da fila do consultor',()=>{
  const tasks=loadMasterDayTasks();
  const now=Date.parse('2026-12-04T15:00:00Z');
  const proposal={stage:'proposta',owner_consultant_id:THIAGO,crm_last_message_direction:'saida',last_message_at:'2026-12-02T15:00:00Z'};
  const rows=tasks([proposal,{...proposal,last_message_at:'2026-12-02T15:01:00Z'},
    {...proposal,crm_last_message_direction:'entrada'},{...proposal,next_contact_on:'2026-12-06'},
    {...proposal,stage:'negociacao'}],'2026-12-04',THIAGO,now);
  assert.deepEqual(rows.filter(row=>row.folders.includes('propostaSemResposta')).map(row=>row.lead),[proposal]);
});

test('Master mede respostas prioritárias pela última mensagem comercial e preserva a ordem de espera',async()=>{
  const base={stage:'negociacao',owner_consultant_id:THIAGO,last_message_at:'2026-12-19T14:58:00Z'};
  const row=(id,direction,event_at)=>({...base,id,crm_last_message_direction:direction,commercial_message:[{direction,event_at}]});
  const h=harness(BRUNO,'summary',undefined,[],[
    row('second','entrada','2026-12-19T14:40:00Z'),
    row('first','entrada','2026-12-19T14:30:00Z'),
    row('recent','entrada','2026-12-19T14:56:00Z'),
    {...base,id:'technical-only',crm_last_message_direction:'saida',commercial_message:[]}
  ]);
  try{
    const res=mockRes();
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    const tasks=loadMasterDayTasks();
    const rows=tasks(res.data.leads,'2026-12-19',THIAGO,Date.parse('2026-12-19T15:00:00Z'));
    assert.deepEqual(rows.filter(item=>item.priority).map(item=>item.lead.id),['first','second']);
    assert.ok(rows.some(item=>item.lead.id==='recent'&&item.folders.includes('resposta')&&!item.priority));
    assert.ok(!rows.some(item=>item.lead.id==='technical-only'));
    assert.equal(res.data.leads[0].last_message_at,base.last_message_at);

    const params=new URL(h.calls.at(-1).url).searchParams;
    assert.match(params.get('select'),/commercial_message:crm_pilot_messages\(direction,event_at\)/);
    assert.equal(params.get('commercial_message.source'),'eq.zapi');
    assert.equal(params.get('commercial_message.kind'),'not.in.(protocol,reaction,unknown)');
    assert.equal(params.get('commercial_message.order'),'event_at.desc,created_at.desc,id.desc');
    assert.equal(params.get('commercial_message.limit'),'1');
  }finally{h.restore()}
});


test('Master mantém o atendimento do dia mesmo quando a última mensagem é do cliente',()=>{
  const tasks=loadMasterDayTasks();
  const base={stage:'negociacao',owner_consultant_id:THIAGO,crm_last_message_direction:'entrada',last_message_at:'2026-12-05T15:00:00Z'};
  const rows=tasks([
    {...base,id:'replied',latest_outgoing:[{event_at:'2026-12-05T03:00:00Z'}]},
    {...base,id:'older',latest_outgoing:[{event_at:'2026-12-05T02:59:59Z'}]},
    {...base,id:'incoming',latest_outgoing:[]},
    {...base,id:'protocol-only',crm_last_message_direction:'saida',last_message_at:'2026-12-05T12:45:00Z',latest_outgoing:[]},
    {...base,id:'closed',stage:'ganho',latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
    {...base,id:'other',owner_consultant_id:MARKETING,latest_outgoing:[{event_at:'2026-12-05T12:00:00Z'}]},
  ],'2026-12-05',THIAGO,Date.parse('2026-12-05T16:00:00Z'));
  assert.deepEqual(rows.filter(row=>row.folders.includes('atendidos')).map(row=>row.lead.id),['replied','closed']);
  assert.ok(rows.find(row=>row.lead.id==='replied').folders.includes('resposta'));
});

test('Master mantém clientes e construtoras sem troca comercial nas filas de primeiro contato',async()=>{
  const stamp='2026-12-25T12:00:00Z';
  const base={source:'zapi',stage:'novo',owner_consultant_id:THIAGO,last_message_at:stamp};
  const commercial_message=[{direction:'entrada',event_at:stamp}];
  const h=harness(BRUNO,'summary',undefined,[],[
    {...base,id:'cliente',commercial_message:[]},
    {...base,id:'construtora',is_builder:true,commercial_message:[]},
    {...base,id:'em contato',commercial_message},
    {...base,id:'muse',source:'muse',last_message_at:null},
    {...base,id:'manual',source:'manual',last_message_at:null},
    {...base,id:'em atendimento',stage:'negociacao'},
    {...base,id:'outra carteira',owner_consultant_id:MARKETING}
  ]);
  const res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    assert.ok(h.calls.every(call=>call.method==='GET'));
  }finally{h.restore();}
  const legacy={...base,id:'histórico anterior à data comercial'};
  const tasks=loadMasterDayTasks();
  const rows=tasks([...res.data.leads,legacy],'2026-12-25',THIAGO,Date.parse('2026-12-25T13:00:00Z'));
  const ids=folder=>rows.filter(row=>row.folders.includes(folder)).map(row=>row.lead.id);
  assert.deepEqual(ids('prospeccao'),['cliente','manual']);
  assert.deepEqual(ids('construtoras'),['construtora']);
  assert.deepEqual(ids('resposta'),['em contato']);
});

test('Atendidos hoje no Master consulta a carteira ao abrir a pasta',()=>{
  const folders=html.slice(html.indexOf('const dayFolders='),html.indexOf('function summarizeDayExecution('));
  const render=html.slice(html.indexOf('function renderTeamDay('),html.indexOf('const calendarToday='));
  const elements=new Map();
  const $=id=>{
    if(!elements.has(id))elements.set(id,{
      value:'',replaceChildren(...children){this.children=children;},querySelector(){return null;},
      contains(){return false;}
    });
    return elements.get(id);
  };
  const node=(tag,text)=>({
    tag,textContent:text,children:[],setAttribute(){},
    append(...children){this.children.push(...children);}
  });
  const today='2026-12-22';
  const calls=[];
  new Function('$','node','today','calls',`
    const RealDate=globalThis.Date;
    class Date extends RealDate{
      constructor(...args){super(...(args.length?args:[today+'T18:00:00Z']));}
      static now(){return RealDate.parse(today+'T18:00:00Z');}
    }
    const partial=false,dayExecutionDay=null,dayExecutionRecords=null;
    const document={activeElement:null};
    const lead={id:'fixture',display_name:'Contato fictício',stage:'novo',
      crm_last_message_direction:'entrada',last_message_at:today+'T16:00:00Z',latest_outgoing:[]};
    let leads=[lead];
    const businessLeads=()=>leads,unread=()=>false,isTestLead=()=>false;
    const renderDayExecution=()=>{},renderDayWorkload=()=>{},countPendingContacts=()=>new Map();
    const clientName=contact=>contact.display_name,consultantName=()=> 'Consultora fictícia';
    const load=async()=>{
      calls.push('summary');
      leads=[{...lead,latest_outgoing:[{event_at:today+'T15:00:00Z'}]}];
      renderTeamDay();
    };
    ${conversationMessageDate}
    ${folders}
    ${render}
    renderTeamDay();
  `)($,node,today,calls);
  const select=name=>$('day-folders').children.find(button=>button.textContent.startsWith(name)).onclick();
  select('Pendências');
  assert.deepEqual(calls,[]);
  select('Atendidos hoje');
  assert.deepEqual(calls,['summary']);
  assert.match($('day-title').textContent,/1 contatos/);
  assert.equal($('day-tasks').children[0].children[0].textContent,'Contato fictício');
});

test('consulta Master limita os dados do atendimento à data do último envio por lead',async()=>{
  const h=harness(BRUNO),res=mockRes();
  try{
    await handler(h.request,res);
    assert.equal(res.statusCode,200);
    const query=new URL(h.calls.find(call=>call.url.includes('/crm_pilot_leads?')).url).searchParams;
    assert.match(query.get('select'),/latest_outgoing:crm_pilot_messages!crm_pilot_messages_lead_id_fkey\(event_at\)/);
    assert.equal(query.get('owner_consultant_id'),'in.('+THIAGO+')');
    assert.equal(query.get('latest_outgoing.source'),'eq.zapi');
    assert.equal(query.get('latest_outgoing.direction'),'eq.saida');
    assert.equal(query.get('latest_outgoing.kind'),'not.in.(protocol,reaction,unknown)');
    assert.equal(query.get('latest_outgoing.order'),'event_at.desc');
    assert.equal(query.get('latest_outgoing.limit'),'1');
  }finally{h.restore()}
});

test('Master filtra retornos vencidos por consultor e exclui os de hoje',()=>{
  const tasks=loadMasterDayTasks();
  const base={stage:'negociacao',owner_consultant_id:THIAGO};
  const rows=tasks([
    {...base,id:'atrasado',next_contact_on:'2026-12-04'},
    {...base,id:'hoje',next_contact_on:'2026-12-05'},
    {...base,id:'amanha',next_contact_on:'2026-12-06'},
    {...base,id:'fechado',stage:'ganho',next_contact_on:'2026-12-04'},
    {...base,id:'outro',owner_consultant_id:MARKETING,next_contact_on:'2026-12-04'}
  ],'2026-12-05',THIAGO,Date.parse('2026-12-05T15:00:00Z'));
  assert.deepEqual(rows.filter(row=>row.folders.includes('atrasado')).map(row=>row.lead.id),['atrasado']);
  assert.deepEqual(rows.filter(row=>row.folders.includes('retornoHoje')).map(row=>row.lead.id),['hoje']);
  const tomorrow=rows.filter(row=>row.folders.includes('amanha'));
  assert.deepEqual(tomorrow.map(row=>row.lead.id),['amanha']);
  assert.ok(tomorrow[0].reasons.includes('Retorno amanhã · 06/12/2026'));
});

test('Master mostra evento sem formato identificado sem anunciar um anexo',async()=>{
  const start=html.indexOf('async function refreshConversation');
  const source=html.slice(start,html.indexOf('setInterval(',start));
  const node=(tag,text,className)=>({
    tag,text,className,children:[],
    append(...children){this.children.push(...children)},
    insertBefore(child,before){this.children.splice(before?this.children.indexOf(before):this.children.length,0,child)}
  });
  const elements=new Map();
  const find=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id)};
  const event={id:'msg-unknown',direction:'entrada',kind:'unknown',body:'',event_at:'2026-12-18T15:30:00Z'};
  const refresh=require('node:vm').runInNewContext(source+';refreshConversation',{
    $:find,node,selectedLead:LEAD,requestCounter:1,view:'conversations',musePanel:null,
    api:async()=>({messages:[event]}),hasClientName:()=>true,renderCrmChecklist(){},
    masterCopilotConfig:null,conversationClock:{format:()=> '12:30'}
  });
  await refresh({lead:{id:LEAD},req:1,nodes:new Map(),historyKey:null});
  const message=find('messages').children[0];
  assert.match(message.children[0].text,/Cliente · 12:30/);
  assert.match(message.children[1].text,/Mensagem com formato não identificado/);
  assert.match(message.children[2].text,/Peça ao consultor que confira a conversa no WhatsApp/);
  assert.ok(message.children.every(child=>child.tag!=='button'));
});

test('detalhe de execução mostra ação vigente apenas no retorno pendente da mesma data',()=>{
  const source=html.slice(html.indexOf('function renderDayExecutionDetails'),html.indexOf('function countPendingContacts'));
  const today='2026-12-05';
  const leads=[
    {id:'current',next_contact_on:today,next_contact_action:'Confirmar tecido'},
    {id:'moved',next_contact_on:'2026-12-06',next_contact_action:'Ação de outro dia'},
    {id:'done',next_contact_on:today,next_contact_action:'Ação atual de retorno concluído'}
  ];
  const elements=new Map();
  const node=(tag,text)=>({tag,text,children:[],append(...children){this.children.push(...children)},replaceChildren(...children){this.children=children}});
  const select=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id)};
  const render=new Function('$','leads','node','consultantName','clientName',source+';return renderDayExecutionDetails;')(select,leads,node,id=>id,lead=>lead.id);
  render(THIAGO,{[THIAGO]:leads.map(lead=>({lead_id:lead.id,scheduled_on:today,completed_at:lead.id==='done'?'2026-12-05T15:00:00Z':null}))});
  assert.equal(select('day-execution-pending').children[0].children[2].text,'Confirmar tecido');
  assert.equal(select('day-execution-pending').children[1].children.length,2);
  assert.equal(select('day-execution-done').children[0].children.length,2);
});

test('anúncios da Global protegem o catálogo e paginam pela chave estável',async()=>{
  for(const user of [FERNANDA,THIAGO,MARKETING]){
    const h=harness(user,'global-listings');
    try{
      const res=mockRes();await handler(h.request,res);
      assert.equal(res.statusCode,403);
      assert.ok(h.calls.every(c=>!c.url.includes('gdv_listings')));
    }finally{h.restore()}
  }
  const rows=Array.from({length:101},(_,i)=>({listing_key:'ml:'+String(i+10).padStart(3,'0')}));
  const h=harness(BRUNO,'global-listings',undefined,rows);
  try{
    h.request.query.after='ml:009';
    const res=mockRes();await handler(h.request,res);
    assert.equal(res.statusCode,200);assert.equal(res.data.listings.length,100);assert.equal(res.data.next,'ml:109');
    const url=new URL(h.calls.at(-1).url);
    assert.equal(url.pathname,'/rest/v1/gdv_listings');
    assert.equal(url.searchParams.get('listing_key'),'gt.ml:009');
    assert.equal(url.searchParams.get('order'),'listing_key.asc');
    h.request.query.after='inválido';await handler(h.request,res);assert.equal(res.statusCode,400);
  }finally{h.restore()}
});
