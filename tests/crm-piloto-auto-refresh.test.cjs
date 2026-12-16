'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const html=fs.readFileSync(require('node:path').join(__dirname,'..','crm-piloto.html'),'utf8');
const inlineScripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
const js=inlineScripts.at(-1)?.[1];
assert.ok(js && js.includes('REFRESH_MS=15000'),'CRM deve conter script de atualização automática');

function harness({send,sendAvailability,generate,clipboard,userId='thiago-test',builders=[],beforeLeadsRead,beforeMessageRead,beforeMarkRead,supervision,search='',mediaDownload,beforeSessionRead,muse,returnTasks=[],signedOut=false}={}){
  const leads=[{id:'lead-1',display_name:'Cliente Um',phone:'5544999991111',stage:'novo'}];
  const messages={'lead-1':[{id:'msg-1',direction:'entrada',kind:'text',body:'Mensagem original',event_at:'2026-10-30T12:00:00Z'}]};
  const requests=[];
  const mediaCalls=[];
  const revokedMediaUrls=[];
  let mediaUrlCount=0;
  const aiCalls=[];
  const museCalls=[];
  const intervals=[];
  const authListeners=[];
  const documentListeners={};
  const windowListeners={};
  const workerListeners={};
  class Element {
    constructor(tag){this.isConnected=true;this.tagName=tag.toUpperCase();this.children=[];this.scrollTop=0;this.clientHeight=180;this.dataset={};this.attrs={};this.className='';this.onclick=null;this._text='';this.listeners={};this.hidden=false;this.value='';this.style={};this.classList={toggle(){},add(){},remove(){}}}
    set textContent(value){this._text=String(value);this.children=[]}
    get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
    removeAttribute(name){delete this.attrs[name]}
    setAttribute(name,value){this.attrs[name]=value}
    focus(){}
    pause(){}
    getAttribute(name){return this.attrs[name]??null}
    querySelector(tag){return this.querySelectorAll(tag)[0]??null}
    addEventListener(type,cb){this.listeners[type]=cb}
    replaceChildren(...children){this._text='';this.children=children}
    append(...children){this.children.push(...children)}
    prepend(...children){this.children.unshift(...children)}
    removeChild(child){
      this.children.splice(this.children.indexOf(child),1);
      child.isConnected=false;
    }
    insertBefore(child,before){
      if(this.children.includes(child))this.removeChild(child);
      this._text='';
      this.children.splice(before?this.children.indexOf(before):this.children.length,0,child);
      child.isConnected=true;
    }
    scrollTo({top}){this.scrollTop=top}
    get scrollHeight(){return this.children.length*20}
    querySelectorAll(selector){
      const tags=selector.toUpperCase().split(',');
      return this.children.flatMap(child=>[
        ...(tags.includes(child.tagName)?[child]:[]),...(child.querySelectorAll?.(selector)??[])
      ]);
    }
  }
  const elements=new Map(['status','sync','sync-light','search','filter-stage','empty-search','contact-tools','lead-stage','lead-notes','save-notes','action-status','reply-whatsapp','send-panel','send-content','send-button','send-status','leads','title','messages'].map(id=>[id,new Element('div')]));
  elements.set('media-image-dialog',new Element('dialog'));
  elements.get('media-image-dialog').append(new Element('img'));
  const prospectingNav=new Element('button');
  prospectingNav.dataset.crmView='prospeccao';
  elements.set('prospecting-nav',prospectingNav);
  const document={
    hidden:false,
    getElementById:id=>{if(!elements.has(id))elements.set(id,new Element('div'));return elements.get(id)},
    querySelectorAll:selector=>selector==='[data-crm-view]'?[prospectingNav]:[],
    querySelector:()=>new Element('div'),
    createElement:tag=>new Element(tag),
    addEventListener:(type,handler)=>{documentListeners[type]=handler}
  };
  const window={location:{search},addEventListener:(type,handler)=>{windowListeners[type]=handler}};
  const navigator={onLine:true,clipboard,signedOut,serviceWorker:{addEventListener:(type,handler)=>{workerListeners[type]=handler}}};
  const localStorage={getItem:()=>null,removeItem:()=>{}};
  const sessionStorage={getItem:()=>null,removeItem:()=>{}};
  const supabase={createClient:()=>({
    auth:{
      getUser:async()=>({data:{user:navigator.signedOut?null:{id:navigator.accountId??userId}},error:null}),
      getSession:async()=>{
        await beforeSessionRead?.();
        return {data:{session:{access_token:'unit-token'}},error:null};
      },
      onAuthStateChange:callback=>authListeners.push(callback)
    },
    functions:{invoke:async(name,options)=>{
      aiCalls.push({name,options});
      if(generate)return generate();
      return {data:{analysis:'Situação:\nCliente pediu uma referência.\nObjetivo comercial:\nIdentificar modelo.\nMensagem para WhatsApp:\nVocê consegue enviar a referência do sofá?\nCuidado:\nNão presumir modelo.'},error:null};
    }},
    rpc:async name=>{
      assert.equal(name,'crm_thiago_builder_prospecting');
      return {data:builders,error:null};
    },
    from:table=>{
      const q={filter:null,orders:[],
        updated:null,
        matches:new Map(),
        select(columns){this.columns=columns;return this},
        in(column,values){this.productLeadIds=values;return this},
        ilike(){return this},
        gte(column,value){this.fromDate=value;return this},
        lt(column,value){this.toDate=value;return this},
        eq(column,value){
          this.matches.set(column,value);
          if(column.includes('.'))this.embeddedFilters={...this.embeddedFilters,[column]:value};
          else this.filter={column,value};
          return this;
        },
        neq(column,value){this.embeddedExclusions={...this.embeddedExclusions,[column]:value};return this},
        not(column,operator,value){
          assert.equal(operator,'in');
          return this.neq(column,value.slice(1,-1).split(','));
        },
        is(column,value){this.matches.set(column,value);return this},
        async insert(data){requests.push({table,data});return {error:null}},
        update(data){this.updated=data;return this},
        async maybeSingle(){
          assert.equal(table,'crm_pilot_leads');
          const updated=this.updated;
          requests.push({table,updated});
          await beforeMarkRead?.();
          const lead=leads.find(row=>[...this.matches.entries()].every(([key,value])=>(row[key]??null)===value));
          if(!lead)return {data:null,error:null};
          Object.assign(lead,updated);
          const data=Object.fromEntries(this.columns.split(',').map(column=>[column,lead[column]]));
          return {data,error:null};
        },
        async single(){
          if(table!=='crm_pilot_leads'||!this.updated)throw Error('Unexpected single()');
          const lead=leads.find(l=>l.id===this.filter.value);
          if(!lead)return {data:null,error:{message:'Contato não encontrado'}};
          Object.assign(lead,this.updated);
          return {data:{...lead},error:null};
        },
        order(column,options){
          if(options?.referencedTable){
            if(options.referencedTable==='latest_outgoing')this.embeddedOrder={column,...options};
            return this;
          }
          this.orders.push([column,options?.ascending!==false]);return this;
        },
        or(expression){
          const match=/^event_at\.lt\.(.+),and\(event_at\.eq\.(.+),id\.lt\.(.+)\)$/.exec(expression);
          assert.ok(match && match[1]===match[2]);
          this.olderThan={eventAt:match[1],id:match[3]};
          return this;
        },
        limit(max,options){
          if(options?.referencedTable){
            if(options.referencedTable==='latest_outgoing')this.embeddedLimit={max,...options};
            if(options.referencedTable==='latest_activity')this.activityLimit=max;
            return this;
          }
          requests.push({table,filter:this.filter,embeddedFilters:this.embeddedFilters,embeddedExclusions:this.embeddedExclusions,embeddedOrder:this.embeddedOrder,embeddedLimit:this.embeddedLimit});
          if(table==='crm_return_tasks'){
            const tasks=returnTasks.filter(task=>[...this.matches].every(([key,value])=>task[key]===value));
            return Promise.resolve({data:tasks.slice(0,max),error:null});
          }
          if(table==='crm_pilot_leads'){
            const data=leads.map(l=>{
              const row={...l};
              if(l.latest_outgoing&&this.embeddedExclusions?.['latest_outgoing.kind']){
                row.latest_outgoing=l.latest_outgoing.filter(message=>![this.embeddedExclusions['latest_outgoing.kind']].flat().includes(message.kind)).slice(0,1);
              }
              if(this.columns?.includes('latest_activity:')&&l.source==='zapi'){
                row.latest_activity=(messages[l.id]||[])
                  .filter(message=>![this.embeddedExclusions?.['latest_activity.kind']].flat().includes(message.kind))
                  .sort((a,b)=>b.event_at.localeCompare(a.event_at)||b.id.localeCompare(a.id)).slice(0,this.activityLimit);
              }
              return row;
            });
            return Promise.resolve(beforeLeadsRead?.(this.filter?.value)).then(()=>({data,error:null}));
          }
          if(table==='crm_pilot_messages'){
            if(this.productLeadIds){
              const items=this.productLeadIds.flatMap(lead_id=>(messages[lead_id]||[])
                .filter(message=>message.direction==='entrada'&&message.kind==='text'&&message.event_at>=this.fromDate&&message.event_at<this.toDate)
                .map(message=>({...message,lead_id})));
              return Promise.resolve({data:items.slice(0,max),error:null});
            }
            const before=this.olderThan;
            const items=(messages[this.filter.value]||[]).filter(m=>m.kind!==this.embeddedExclusions?.kind&&
              (!before||m.event_at<before.eventAt||(m.event_at===before.eventAt&&m.id<before.id))).map(m=>({...m}));
            items.sort((a,b)=>{
              for(const [field,ascending] of this.orders){
                if(a[field]!==b[field])return (ascending?1:-1)*(a[field]<b[field]?-1:1);
              }
              return 0;
            });
            return Promise.resolve(beforeMessageRead?.({leadId:this.filter.value,olderThan:before})).then(()=>({data:items.slice(0,max),error:null}));
          }
          throw new Error('Tabela não esperada: '+table);
        }};
      return q;
    }
  })};
  const context={supabase,document,window,navigator,localStorage,sessionStorage,URLSearchParams,AbortController,
    URL:{createObjectURL:()=> 'blob:media-test-'+ ++mediaUrlCount,revokeObjectURL:url=>revokedMediaUrls.push(url)},
    crypto:{randomUUID:()=>require('node:crypto').randomUUID()},
    fetch:async(path,options)=>{
      if(supervision&&String(path).startsWith('/api/crm-master?'))return supervision(new URLSearchParams(path.split('?')[1]));
      if(String(path).startsWith('/api/crm-media?')){
      mediaCalls.push(String(path));
      return mediaDownload?mediaDownload(new URL(path,'https://crm.test').searchParams.get('message_id'),options.signal):{ok:true,blob:async()=>({size:64})};
    }
      if(String(path).startsWith('/api/muse-leads?')){
        museCalls.push({path,options});return {ok:true,json:async()=>muse?muse(new URL(path,'https://crm.test').searchParams.get('lead_id')):{}};
      }
      if(path==='/api/crm-send-text'&&options?.method==='POST')return send(JSON.parse(options.body));
      if(path==='/api/crm-send-text'&&sendAvailability)return sendAvailability(navigator.accountId??userId,options);
      return {ok:true,json:async()=>({enabled:Boolean(send)})};
    },
    setInterval:(cb,ms)=>{intervals.push({cb,ms});return 1},
    console,Date,setTimeout:(cb)=>{cb();return 1}};
  const checklist=fs.readFileSync(require('node:path').join(__dirname,'../assets/crm-checklist.js'),'utf8');
  const museScript=fs.readFileSync(require('node:path').join(__dirname,'../assets/crm-muse.js'),'utf8');
  vm.runInNewContext(checklist+'\n'+museScript+'\n'+js,context,{filename:'crm-piloto.html'});
  return {elements,leads,messages,requests,intervals,authListeners,document,documentListeners,windowListeners,workerListeners,mediaCalls,revokedMediaUrls,aiCalls,museCalls,navigator};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('abre caixa de entrada e registra atualização periódica de 15 segundos',async()=>{
  const h=harness();await settle();
  assert.equal(h.intervals.length,1);
  assert.equal(h.intervals[0].ms,15000);
  assert.match(h.elements.get('status').textContent,/1 contato/);
  assert.equal(h.elements.get('leads').children.length,1);
  assert.match(h.elements.get('sync').textContent,/Última checagem/);
});

test('CRM separa a última checagem da carteira da última mensagem comercial da Zappy',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{source:'zapi',last_message_at:'2026-12-10T20:00:00Z'});
  h.messages['lead-1']=[
    {id:'commercial',direction:'entrada',kind:'text',event_at:'2026-12-09T16:40:00Z'},
    {id:'reaction',direction:'entrada',kind:'reaction',event_at:'2026-12-10T20:00:00Z'},
    {id:'protocol',direction:'saida',kind:'protocol',event_at:'2026-12-10T21:00:00Z'}
  ];
  await settle();
  const sync=h.elements.get('sync');
  assert.match(sync.textContent,/Última checagem.*Mensagem comercial mais recente da Zappy na carteira.*09\/12\/2026.*13:40/);
  h.messages['lead-1'].push({id:'reply',direction:'saida',kind:'text',event_at:'2026-12-10T21:02:00Z'});
  h.intervals[0].cb();await settle();
  assert.match(sync.textContent,/10\/12\/2026.*18:02/);
  h.messages['lead-1']=h.messages['lead-1'].filter(message=>message.kind!=='text');
  h.intervals[0].cb();await settle();
  assert.match(sync.textContent,/Nenhuma mensagem comercial da Zappy registrada na carteira/);
  h.navigator.signedOut=true;
  h.authListeners.forEach(listener=>listener('SIGNED_OUT',null));
  assert.doesNotMatch(sync.textContent,/Zappy/);
});

test('evento sem tipo identificado permanece no histórico sem marcar resposta ou leitura pendente',async()=>{
  const h=harness();
  const outgoing={id:'confirmed',direction:'saida',kind:'text',body:'Enviei as opções.',event_at:'2026-12-09T16:40:00Z'};
  const unknown={id:'unknown',direction:'entrada',kind:'unknown',body:'',event_at:'2026-12-10T18:00:00Z'};
  Object.assign(h.leads[0],{source:'zapi',last_message_at:unknown.event_at,crm_last_message_direction:'entrada'});
  h.messages['lead-1']=[outgoing,unknown];
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.match(h.elements.get('sync').textContent,/09\/12\/2026.*13:40/);
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('messages').textContent,/Evento do WhatsApp sem tipo identificado/);
  assert.equal(h.elements.get('mark-conversation-read').hidden,true);
  assert.match(h.elements.get('leads').children[0].textContent,/Enviei as opções/);
});

test('o link de notificação abre Conversas e carrega o lead atribuído à conta',async()=>{
  const id='11111111-1111-4111-8111-111111111111';
  const h=harness({search:'?lead='+id});
  h.leads[0].id=id;
  h.messages[id]=h.messages['lead-1'];
  await settle();
  assert.equal(h.elements.get('page-title').textContent,'Conversas');
  assert.equal(h.elements.get('conversation-layout').dataset.mobileThread,'true');
  assert.equal(h.elements.get('title').textContent,'Cliente Um');
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);
});

test('o aviso sem sessão oferece acesso móvel com o destino da conversa preservado',async()=>{
  const id='11111111-1111-4111-8111-111111111111';
  const h=harness({search:'?lead='+id,signedOut:true});
  h.leads[0].id=id;
  h.messages[id]=h.messages['lead-1'];
  await settle();
  const signIn=h.elements.get('notification-sign-in');
  assert.equal(signIn?.hidden,false);
  assert.equal(signIn.href,'/crm-acesso.html?lead='+id);
  assert.equal(h.requests.some(request=>request.filter?.value===id),false);
  assert.match(h.elements.get('status').textContent,/atendimento do aviso/);

  h.navigator.signedOut=false;
  h.authListeners[0]('SIGNED_IN',{user:{id:'thiago-test'}});
  await settle();
  assert.equal(signIn.hidden,true);
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);
});

test('o link de um lead fora da carteira mantém o aviso e não consulta o histórico',async()=>{
  const id='22222222-2222-4222-8222-222222222222';
  const h=harness({search:'?lead='+id});
  await settle();
  assert.match(h.elements.get('sync').textContent,/não está mais nesta carteira/);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem original/);
  assert.equal(h.requests.some(request=>request.filter?.value===id),false);
});

test('um novo toque no mesmo aviso reabre a conversa do lead com a carteira da sessão atual',async()=>{
  const id='11111111-1111-4111-8111-111111111111';
  const h=harness({search:'?lead='+id});
  h.leads[0].id=id;
  h.leads.push({id:'another-lead',display_name:'Outra conversa fictícia',stage:'novo'});
  h.messages[id]=h.messages['lead-1'];
  h.messages['another-lead']=[];
  await settle();
  await h.elements.get('leads').children[1].onclick();
  assert.equal(h.elements.get('title').textContent,'Outra conversa fictícia');
  h.workerListeners.message({data:{type:'crm-notification-lead',leadId:id}});
  await settle();
  assert.equal(h.elements.get('title').textContent,'Cliente Um');
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);

  const other='22222222-2222-4222-8222-222222222222';
  h.workerListeners.message({data:{type:'crm-notification-lead',leadId:other}});
  await settle();
  assert.match(h.elements.get('sync').textContent,/não está mais nesta carteira/);
  assert.equal(h.requests.some(request=>request.filter?.value===other),false);
});

test('aviso de lead novo aguarda uma segunda leitura se a carteira ainda estava carregando',async()=>{
  const id='33333333-3333-4333-8333-333333333333';
  let releasePortfolio;
  const h=harness({beforeLeadsRead:()=>releasePortfolio?undefined:new Promise(resolve=>{releasePortfolio=resolve;})});
  await settle();
  assert.equal(typeof releasePortfolio,'function');

  h.leads.push({id,display_name:'Lead novo fictício',source:'muse',stage:'novo'});
  h.messages[id]=[{id:'msg-new',direction:'entrada',kind:'text',body:'Primeiro contato fictício',event_at:'2026-12-13T14:00:00Z'}];
  h.workerListeners.message({data:{type:'crm-notification-lead',leadId:id}});
  assert.equal(h.requests.some(request=>request.filter?.value===id),false);
  releasePortfolio();
  await settle();

  assert.equal(h.requests.filter(request=>request.table==='crm_pilot_leads').length,2);
  assert.equal(h.elements.get('title').textContent,'Lead novo fictício');
  assert.equal(h.elements.get('conversation-layout').dataset.mobileThread,'true');
  assert.match(h.elements.get('messages').textContent,/Primeiro contato fictício/);
});

test('CRM oculta carteira e conversa ao sair e descarta a consulta anterior',async()=>{
  let waitForLeads=false,resolveLeads;
  const h=harness({beforeLeadsRead:()=>waitForLeads?new Promise(resolve=>{resolveLeads=resolve}):undefined});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);
  waitForLeads=true;
  h.intervals[0].cb();await settle();
  assert.equal(typeof resolveLeads,'function');
  h.navigator.signedOut=true;
  h.authListeners.forEach(listener=>listener('SIGNED_OUT',null));
  assert.equal(h.elements.get('leads').children.length,0);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem original/);
  resolveLeads();await settle();
  assert.equal(h.elements.get('leads').children.length,0);
  assert.match(h.elements.get('status').textContent,/Entre na Universidade/);
  waitForLeads=false;
  h.leads[0].display_name='Carteira após voltar';
  h.navigator.signedOut=false;
  h.intervals[0].cb();await settle();
  assert.match(h.elements.get('leads').textContent,/Carteira após voltar/);
});

test('trocar a conta sem sair limpa carteira, histórico e rascunho enquanto a consulta anterior ainda está pendente',async()=>{
  let hold=false,release;
  const h=harness({send:()=>{throw Error('A troca de conta não envia mensagens');},
    beforeLeadsRead:owner=>hold&&owner==='thiago-test'?new Promise(resolve=>{release=resolve}):undefined});
  const session=id=>({user:{id}});
  await settle();
  h.authListeners[0]('INITIAL_SESSION',session('thiago-test'));
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);
  h.elements.get('send-content').value='Rascunho da conta original';
  hold=true;
  h.intervals[0].cb();await settle();
  assert.equal(typeof release,'function');
  try{
    h.authListeners[0]('TOKEN_REFRESHED',session('thiago-test'));
    assert.match(h.elements.get('messages').textContent,/Mensagem original/);
    h.navigator.accountId='segunda-conta';
    h.leads.splice(0,1,{id:'lead-novo',display_name:'Contato da segunda conta',stage:'novo'});
    h.authListeners[0]('SIGNED_IN',session('segunda-conta'));
    assert.equal(h.elements.get('leads').children.length,0);
    assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem original/);
    assert.equal(h.elements.get('send-content').value,'');
    await settle();
    assert.match(h.elements.get('leads').textContent,/Contato da segunda conta/);
  }finally{release();}
  await settle();
  assert.match(h.elements.get('leads').textContent,/Contato da segunda conta/);
  assert.doesNotMatch(h.elements.get('leads').textContent,/Cliente Um/);
});

test('troca de conta antes de obter a sessão cancela a intenção de envio antiga',async()=>{
  let releaseSession,delay=false;
  const sends=[];
  const h=harness({beforeSessionRead:()=>delay?new Promise(resolve=>{releaseSession=resolve}):undefined,
    send:async body=>{sends.push(body);return {ok:true,json:async()=>({status:'sent'})}}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.elements.get('send-content').value='Rascunho da conta original';
  delay=true;
  const pending=h.elements.get('send-button').listeners.click();
  await settle();
  delay=false;
  h.navigator.accountId='outra-conta';
  h.leads.length=0;
  h.authListeners[0]('SIGNED_IN',{user:{id:'outra-conta'}});
  releaseSession();
  await pending;
  assert.deepEqual(sends,[]);
  assert.equal(h.elements.get('send-content').value,'');
  assert.equal(h.elements.get('send-status').textContent,'');
});

test('compartilhamento do navegador não herda a disponibilidade de envio da conta anterior',async()=>{
  let finishPilot;
  const checked=[];
  const h=harness({send:()=>{throw Error('O teste consulta somente a disponibilidade');},
    sendAvailability:(account,options)=>{
      checked.push([account,options?.headers?.Authorization]);
      if(account==='thiago-test')return new Promise(resolve=>{finishPilot=()=>resolve({ok:true,json:async()=>({enabled:true})});});
      return {ok:true,json:async()=>({enabled:false})};
    }});
  await settle();
  assert.equal(typeof finishPilot,'function');
  h.navigator.accountId='consultora-test';
  h.authListeners[0]('SIGNED_IN',{user:{id:'consultora-test'}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.equal(h.elements.get('send-panel').hidden,true);
  finishPilot();
  await settle();
  assert.equal(h.elements.get('send-panel').hidden,true);
  assert.deepEqual(checked,[['thiago-test','Bearer unit-token'],['consultora-test','Bearer unit-token']]);
});

test('retirar o contato aberto da carteira limpa o Copiloto e mantém os outros contatos',async()=>{
  const h=harness({send:()=>{throw Error('Esta atualização não envia mensagens');}});
  h.leads.push({id:'outro',display_name:'Contato que continua na carteira',stage:'novo'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  h.elements.get('send-content').value='Rascunho particular do atendimento';
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  h.leads.shift();
  h.intervals[0].cb();await settle();
  assert.match(h.elements.get('leads').textContent,/Contato que continua na carteira/);
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.equal(h.elements.get('ai-analysis').textContent,'');
  assert.equal(h.elements.get('send-content').value,'');
  assert.equal(h.elements.get('thread-avatar').textContent,'CB');
  assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem original/);
});

const supervisionLead={id:'supervised-lead',owner_consultant_id:'fixture-consultant',display_name:'Contato em supervisão',stage:'novo'};
const supervisionContact={id:supervisionLead.owner_consultant_id,full_name:'Consultor fictício'};
const supervisionHistory=[{id:'supervised-message',direction:'entrada',kind:'text',body:'Mensagem de teste para supervisão',event_at:'2026-12-08T12:00:00Z'}];
function supervisionReply(view){
  return {ok:true,json:async()=>view==='summary'?{consultants:[supervisionContact],leads:[supervisionLead]}:
    view==='messages'?{messages:supervisionHistory}:{tasks:[]}};
}

test('supervisão fecha o histórico de um contato retirado e conserva o resumo autorizado',async()=>{
  let withdrawn=false;
  const h=harness({search:'?supervisao='+supervisionContact.id,supervision(params){
    if(withdrawn&&params.get('view')==='summary')return {ok:true,json:async()=>({consultants:[supervisionContact],leads:[]})};
    return supervisionReply(params.get('view'));
  }});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('messages').textContent,/Mensagem de teste para supervisão/);
  assert.equal(h.elements.get('crm-checklist-panel').hidden,false);
  withdrawn=true;
  h.intervals[0].cb();await settle();
  assert.equal(h.elements.get('crm-checklist-panel').hidden,true);
  assert.equal(h.elements.get('supervision-execution').hidden,false);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem de teste para supervisão/);
});

test('supervisão limpa carteira e histórico quando a sessão perde o acesso',async()=>{
  let summaryStatus=200;
  const h=harness({search:'?supervisao='+supervisionContact.id,supervision(params){
    const view=params.get('view');
    return view==='summary'&&summaryStatus!==200?{ok:false,status:summaryStatus}:supervisionReply(view);
  }});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('messages').textContent,/Mensagem de teste para supervisão/);
  assert.equal(h.elements.get('supervision-execution').hidden,false);
  summaryStatus=403;
  h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('leads').children.length,0);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Mensagem de teste para supervisão/);
  assert.equal(h.elements.get('supervision-execution').hidden,true);
  assert.match(h.elements.get('status').textContent,/conta Master autorizada/);
});

test('resumo atrasado da supervisão não reaparece depois de uma recusa de acesso',async()=>{
  let delayedSummary;
  let denyHistory=false;
  const h=harness({search:'?supervisao='+supervisionContact.id,supervision(params){
    const view=params.get('view');
    if(view==='summary'&&delayedSummary)return delayedSummary;
    if(view==='messages'&&denyHistory)return {ok:false,status:401};
    return supervisionReply(view);
  }});
  await settle();
  let finishSummary;
  delayedSummary=new Promise(resolve=>{finishSummary=resolve});
  h.intervals[0].cb();
  await settle();
  denyHistory=true;
  await h.elements.get('leads').children[0].onclick();
  finishSummary(supervisionReply('summary'));
  await settle();
  assert.equal(h.elements.get('leads').children.length,0);
  assert.equal(h.elements.get('supervision-execution').hidden,true);
  assert.match(h.elements.get('status').textContent,/conta Master autorizada/);
});

test('adiciona novas mensagens automaticamente mantendo o contato selecionado e as mensagens anteriores',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const messagesEl=h.elements.get('messages');
  assert.equal(messagesEl.children.length,1);
  const existing=messagesEl.children[0];
  h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Nova mensagem sem clicar',event_at:'2026-10-30T12:01:00Z'});
  h.intervals[0].cb();await settle();
  assert.equal(messagesEl.children.length,2);
  assert.equal(messagesEl.children[0],existing,'Mensagem anterior deve preservar seu nó sem piscar');
  assert.match(messagesEl.children[1].textContent,/Nova mensagem sem clicar/);
  assert.equal(h.elements.get('leads').children[0].attrs['aria-pressed'],'true');
});

function fixtureConversation(count){
  const event_at='2026-10-30T12:00:00Z';
  return Array.from({length:count},(_,i)=>{
    const number=String(i+1).padStart(4,'0');
    return {id:'00000000-0000-4000-8000-00000000'+number,direction:'entrada',kind:'text',body:'Histórico '+number,event_at};
  });
}

test('pausa e libera a mídia que sai da janela das 200 mensagens e preserva o vídeo aberto',async()=>{
  const h=harness();
  const history=fixtureConversation(202);
  Object.assign(history[0],{kind:'image',media_name:'Foto do histórico.png'});
  Object.assign(history[1],{kind:'audio',media_name:'Áudio antigo.ogg'});
  const latest=history[199];
  Object.assign(latest,{kind:'video',media_name:'Demonstração.mp4'});
  h.messages['lead-1']=history.slice(0,200);
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const messages=h.elements.get('messages');
  const oldImage=messages.children[0].children.at(-1).querySelector('button').querySelector('img');
  const oldAudio=messages.children[1].querySelector('audio');
  oldAudio.paused=false;
  oldAudio.pause=()=>{oldAudio.paused=true;};
  const opened=messages.children[199];
  const player=opened.children.at(-1).querySelector('video');
  player.currentTime=3;
  player.paused=false;
  player.pause=()=>{player.paused=true;};
  const unchangedCalls=h.mediaCalls.length;
  assert.equal(unchangedCalls,3);

  h.messages['lead-1'].push(...history.slice(200));
  h.intervals[0].cb();await settle();

  assert.equal(messages.children.length,200);
  assert.equal(messages.children[0].dataset.messageId,history[2].id);
  assert.equal(messages.children.at(-1).dataset.messageId,history[201].id);
  assert.ok(messages.children[197]===opened,'A mensagem com o vídeo deve preservar o mesmo elemento');
  const retainedPlayer=messages.children[197].children.at(-1).querySelector('video');
  assert.equal(retainedPlayer,player);
  assert.equal(retainedPlayer.currentTime,3);
  assert.equal(retainedPlayer.paused,false);
  assert.equal(oldAudio.paused,true);
  assert.equal(h.mediaCalls.length,unchangedCalls);
  assert.deepEqual(h.revokedMediaUrls,[oldImage.src,oldAudio.src]);

  await h.elements.get('load-previous-messages').listeners.click();
  await settle();
  const restoredImage=messages.children[0].children.at(-1).querySelector('button').querySelector('img');
  assert.notEqual(restoredImage.src,oldImage.src);
  assert.equal(h.mediaCalls.length,unchangedCalls+2);

  h.messages['lead-1']=[];
  await h.intervals[0].cb();
  await settle();
  assert.equal(retainedPlayer.paused,true);
  assert.match(messages.textContent,/Nenhuma mensagem registrada/);
});

test('pausa o áudio e o vídeo da conversa anterior antes de trocar de contato',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'audio-old',direction:'entrada',kind:'audio',event_at:'2026-10-30T12:00:00Z'},
    {id:'video-old',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'}
  ];
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',stage:'novo'});
  h.messages['lead-2']=[{id:'new',direction:'entrada',kind:'text',body:'Nova conversa',event_at:'2026-10-30T12:02:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const messages=h.elements.get('messages');
  const players=messages.querySelectorAll('audio,video');
  assert.equal(players.length,2);
  const paused=[];
  for(const player of players){
    player.pause=()=>{
      assert.ok(messages.querySelectorAll('audio,video').includes(player));
      paused.push(player.tagName);
    };
  }

  await h.elements.get('leads').children[1].onclick();
  assert.deepEqual(paused,['AUDIO','VIDEO']);
  assert.match(messages.textContent,/Nova conversa/);
  assert.equal(messages.querySelectorAll('audio,video').length,0);
});

test('ao voltar pelo histórico, recria o player sem perder as mensagens anteriores já abertas',async()=>{
  const h=harness({mediaDownload:async()=>({ok:true,blob:async()=>({size:64,type:'video/mp4'})})});
  const history=fixtureConversation(201);
  history.at(-1).kind='video';
  h.messages['lead-1']=history;
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('load-previous-messages').listeners.click();
  await settle();
  const messages=h.elements.get('messages');
  assert.equal(messages.children.length,201);
  const initialPlayer=messages.children.at(-1).children.at(-1).querySelector('video');
  assert.equal(h.mediaCalls.length,1);

  h.windowListeners.pagehide({persisted:true});
  assert.equal(messages.children.length,0);
  assert.deepEqual(h.revokedMediaUrls,[initialPlayer.src]);
  h.windowListeners.pageshow({persisted:true});
  await settle();

  assert.equal(h.mediaCalls.length,2);
  assert.equal(messages.children.length,201);
  assert.equal(messages.children[0].dataset.messageId,history[0].id);
  const restored=messages.children.at(-1).children.at(-1).querySelector('video');
  assert.notEqual(restored.src,initialPlayer.src);
});

test('supervisão pagina o histórico pela API Master sem perda ou duplicação em horários iguais',async()=>{
  const history=fixtureConversation(405);
  const cursors=[];
  const h=harness({search:'?supervisao='+supervisionContact.id,supervision(params){
    const view=params.get('view');
    if(view!=='messages')return supervisionReply(view);
    assert.equal(params.get('consultant_id'),supervisionContact.id);
    assert.equal(params.get('lead_id'),supervisionLead.id);
    const before=params.get('before_id');
    if(before){
      assert.equal(params.get('before_at'),history[0].event_at);
      cursors.push(before);
    }
    const matched=before?history.filter(row=>row.id<before):history;
    const messages=matched.slice(-200);
    const olderCursor=matched.length>200?{id:messages[0].id,eventAt:messages[0].event_at}:null;
    return {ok:true,json:async()=>({messages,olderCursor})};
  }});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const messages=h.elements.get('messages');
  const controls=h.elements.get('previous-messages-controls');
  const button=h.elements.get('load-previous-messages');
  assert.equal(messages.children.length,200);
  assert.equal(controls.hidden,false);
  const firstVisible=messages.children[0];
  await button.listeners.click();
  assert.equal(messages.children.length,400);
  assert.equal(messages.children[200],firstVisible);
  history.push(fixtureConversation(406).at(-1));
  h.intervals[0].cb();await settle();
  assert.equal(messages.children.length,401);
  await button.listeners.click();
  assert.deepEqual(cursors,[history[205].id,history[5].id]);
  assert.deepEqual(messages.children.map(row=>row.dataset.messageId),history.map(row=>row.id));
  assert.match(h.elements.get('previous-messages-status').textContent,/Início do histórico/);
  assert.equal(button.hidden,true);
  assert.equal(h.elements.get('mark-conversation-read').hidden,true);
  assert.equal(h.requests.filter(row=>row.table==='crm_pilot_messages'||row.updated).length,0);
});

test('supervisão retira o histórico quando a sessão é recusada ao pedir a página anterior',async()=>{
  const history=fixtureConversation(200);
  const h=harness({search:'?supervisao='+supervisionContact.id,supervision(params){
    if(params.has('before_id'))return {ok:false,status:403};
    const view=params.get('view');
    if(view!=='messages')return supervisionReply(view);
    const olderCursor={id:history[0].id,eventAt:history[0].event_at};
    return {ok:true,json:async()=>({messages:history,olderCursor})};
  }});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('load-previous-messages');
  await button.listeners.click();
  assert.equal(h.elements.get('leads').children.length,0);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Histórico 0200/);
  assert.equal(h.elements.get('previous-messages-controls').hidden,true);
  assert.match(h.elements.get('status').textContent,/conta Master autorizada/);
});

test('carrega páginas anteriores com o mesmo horário e preserva o histórico ao registrar leitura e atualizar',async()=>{
  const h=harness();
  h.messages['lead-1']=fixtureConversation(405);
  const lastShown=h.messages['lead-1'].at(-1);
  Object.assign(h.leads[0],{crm_last_message_direction:'entrada',last_message_at:lastShown.event_at});
  await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const messages=h.elements.get('messages');
  const controls=h.elements.get('previous-messages-controls');
  const button=h.elements.get('load-previous-messages');
  assert.equal(messages.children.length,200);
  assert.equal(controls?.hidden,false,'Deve oferecer acesso ao histórico anterior');
  const firstVisible=messages.children[0];
  messages.scrollTop=100;
  await button.listeners.click();
  assert.equal(messages.children.length,400);
  assert.equal(messages.scrollTop,4100,'A posição de leitura deve ser preservada ao carregar as anteriores');
  assert.equal(messages.children[200],firstVisible);
  assert.match(messages.children[0].textContent,/Histórico 0006/);
  await h.elements.get('mark-conversation-read').listeners.click();
  assert.equal(h.leads[0].last_read_at,lastShown.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(messages.children.length,400);
  const newMessage=fixtureConversation(406).at(-1);
  newMessage.event_at=new Date(Date.parse(lastShown.event_at)+1000).toISOString();
  h.messages['lead-1'].push(newMessage);
  h.leads[0].last_message_at=newMessage.event_at;
  h.intervals[0].cb();await settle();
  assert.equal(messages.children.length,401);
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.equal(messages.children[200],firstVisible);
  await button.listeners.click();
  assert.equal(messages.children.length,406);
  assert.match(messages.children[0].textContent,/Histórico 0001/);
  assert.match(messages.children.at(-1).textContent,/Histórico 0406/);
  assert.equal(button.hidden,true);
});

test('reabrir a conversa permite recarregar mensagens antigas recebidas com atraso',async()=>{
  const h=harness();
  const history=fixtureConversation(405);
  h.messages['lead-1']=history;
  await settle();
  const open=()=>h.elements.get('leads').children[0].onclick();
  open();await settle();
  const messages=h.elements.get('messages');
  const older=h.elements.get('load-previous-messages');
  const latestElement=messages.children.at(-1);
  await older.listeners.click();
  await older.listeners.click();
  assert.equal(messages.children.length,405);
  assert.equal(older.hidden,true);

  const delayed={...history[108],id:'00000000-0000-4000-8000-00000000010a',body:'Histórico recebido com atraso'};
  history.push(delayed);
  h.intervals[0].cb();await settle();
  assert.equal(messages.children.length,405,'A atualização automática preserva as mensagens que já estão em leitura');
  assert.equal(messages.children.at(-1),latestElement);

  open();await settle();
  assert.equal(messages.children.length,200);
  assert.equal(older.hidden,false);
  assert.equal(messages.children.at(-1),latestElement);
  await older.listeners.click();
  await older.listeners.click();
  const ids=messages.children.map(row=>row.dataset.messageId);
  assert.equal(new Set(ids).size,406);
  assert.equal(ids.indexOf(delayed.id),109);
  assert.match(messages.children[109].textContent,/Histórico recebido com atraso/);
  assert.equal(older.hidden,true);
});

test('ignora página anterior que chega depois da troca de conversa',async()=>{
  let resolveOlder;
  const h=harness({beforeMessageRead:({olderThan})=>olderThan&&new Promise(resolve=>{resolveOlder=resolve})});
  h.messages['lead-1']=fixtureConversation(205);
  h.leads.push({id:'lead-2',display_name:'Outro contato',stage:'novo'});
  h.messages['lead-2']=[{id:'msg-other',direction:'entrada',kind:'text',body:'Conversa separada',event_at:'2026-10-30T12:00:00Z'}];
  await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  assert.equal(h.elements.get('previous-messages-controls')?.hidden,false);
  const pending=h.elements.get('load-previous-messages').listeners.click();
  assert.equal(typeof resolveOlder,'function');
  h.elements.get('leads').children[1].onclick();await settle();
  resolveOlder();await pending;
  assert.equal(h.elements.get('previous-messages-controls').hidden,true);
  assert.equal(h.elements.get('messages').children.length,1);
  assert.match(h.elements.get('messages').textContent,/Conversa separada/);
  assert.doesNotMatch(h.elements.get('messages').textContent,/Histórico/);
});

test('consulta novos contatos periodicamente sem redefinir conversa existente',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const existing=h.elements.get('messages').children[0];
  h.leads.unshift({id:'lead-2',display_name:'Cliente Dois',phone:'5544999992222',stage:'novo'});
  h.intervals[0].cb();await settle();
  assert.match(h.elements.get('status').textContent,/2 contato/);
  assert.equal(h.elements.get('leads').children.length,2);
  assert.equal(h.elements.get('leads').children[1].attrs['aria-pressed'],'true');
  assert.equal(h.elements.get('messages').children[0],existing);
});

test('pausa atualização com aba oculta e retoma quando ela volta ao primeiro plano',async()=>{
  const h=harness();await settle();
  const before=h.requests.length;
  h.document.hidden=true;h.intervals[0].cb();await settle();
  assert.equal(h.requests.length,before);
  h.document.hidden=false;h.documentListeners.visibilitychange();await settle();
  assert.ok(h.requests.length>before);
});

test('atualiza automaticamente sem exibir botão manual',async()=>{
  const h=harness();await settle();
  assert.ok(!html.includes('id="reload"'));
  const before=h.requests.length;
  h.intervals[0].cb();await settle();
  assert.ok(h.requests.length>before);
});

test('busca contatos por nome sem alterar a conversa aberta',async()=>{
  const h=harness();await settle();
  h.leads.push({id:'lead-2',display_name:'Outra Pessoa',phone:'5544999992222',stage:'novo'});
  h.intervals[0].cb();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const selected=h.elements.get('messages').children[0];
  const search=h.elements.get('search');
  search.value='outra';search.listeners.input();
  assert.equal(h.elements.get('leads').children[0].hidden,true);
  assert.equal(h.elements.get('leads').children[1].hidden,false);
  assert.equal(h.elements.get('empty-search').hidden,true);
  search.value='inexistente';search.listeners.input();
  assert.equal(h.elements.get('empty-search').hidden,false);
  search.value='';search.listeners.input();
  assert.equal(h.elements.get('leads').children[0].hidden,false);
  assert.equal(h.elements.get('messages').children[0],selected);
});

test('layout desktop em três colunas e adaptação ao celular',()=>{
  assert.match(html,/grid-template-columns:minmax\(230px,25%\) minmax\(350px,1fr\) minmax\(240px,24%\)/);
  assert.match(html,/@media\(max-width:740px\)/);
  assert.match(html,/\.layout\{display:flex;flex-direction:column/);
  assert.match(html,/class="box contacts-box"/);
  assert.match(html,/class="box conversation-box"/);
  assert.match(html,/class="box details-box"/);
  assert.ok(!html.includes('id="reload"'));
});
test('bolhas à esquerda para cliente e à direita para consultor',async()=>{
  const h=harness();await settle();
  h.messages['lead-1'].push({id:'msg-out',direction:'saida',kind:'text',body:'Retorno ao cliente',event_at:'2026-10-30T12:01:00Z'});
  h.elements.get('leads').children[0].onclick();await settle();
  const bubbles=h.elements.get('messages').children;
  assert.match(bubbles[0].className,/from-client/);
  assert.match(bubbles[1].className,/from-consultant/);
  assert.match(bubbles[1].textContent,/Retorno ao cliente/);
});
test('tecla Enter envia e Shift+Enter preserva quebra de linha',async()=>{
  const h=harness();await settle();
  const cb=h.elements.get('send-content').listeners.keydown;
  assert.equal(typeof cb,'function');
  let prevented=false;
  cb({key:'Enter',shiftKey:true,isComposing:false,preventDefault(){prevented=true}});
  assert.equal(prevented,false);
  cb({key:'Enter',shiftKey:false,isComposing:false,preventDefault(){prevented=true}});
  assert.equal(prevented,true);
});


test('etapa e observações são gravadas somente no contato selecionado',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const stage=h.elements.get('lead-stage');
  stage.value='proposta';
  await stage.listeners.change();await settle();
  assert.equal(h.leads[0].stage,'proposta');
  const notes=h.elements.get('lead-notes');
  notes.value='Retornar ao cliente sobre o orçamento';
  await h.elements.get('save-notes').listeners.click();await settle();
  assert.equal(h.leads[0].notes,'Retornar ao cliente sobre o orçamento');
  assert.match(h.elements.get('action-status').textContent,/salva/);
  assert.equal(h.elements.get('contact-tools').hidden,false);
});

test('abrir contato pela caixa preservada usa as observações e o retorno da última consulta',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{notes:'Observação antiga',next_contact_on:'2026-01-10',next_contact_action:'Retorno anterior'});
  await settle();
  const card=h.elements.get('leads').children[0];
  Object.assign(h.leads[0],{notes:'Observação atualizada',next_contact_on:'2099-12-14',next_contact_action:'Confirmar proposta fictícia'});
  h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('leads').children[0],card);

  const requestStart=h.requests.length;
  await card.onclick();
  assert.equal(h.elements.get('lead-notes').value,'Observação atualizada');
  assert.equal(h.elements.get('next-contact-on').value,'2099-12-14');
  assert.equal(h.elements.get('next-contact-action').value,'Confirmar proposta fictícia');
  assert.match(h.elements.get('contact-return-status').textContent,/Retorno agendado/);
  assert.ok(h.requests.slice(requestStart).every(request=>request.table!=='crm_return_tasks'&&!request.updated));
});

test('filtra por etapa sem perder a conversa selecionada',async()=>{
  const h=harness();await settle();
  h.leads.push({id:'lead-2',display_name:'Cliente Proposta',phone:'5544999992222',stage:'proposta'});
  h.intervals[0].cb();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const filter=h.elements.get('filter-stage');
  filter.value='proposta';filter.listeners.change();
  assert.equal(h.elements.get('leads').children[0].hidden,true);
  assert.equal(h.elements.get('leads').children[1].hidden,false);
  assert.equal(h.elements.get('contact-tools').hidden,false);
});

test('as nove etapas do funil podem ser registradas e filtradas no CRM do consultor',async()=>{
  const expected=['novo','em_atendimento','levantamento','orcamento_a_elaborar','proposta',
    'followup','negociacao','ganho','perdido'];
  for(const id of ['lead-stage','filter-stage']){
    const options=html.match(new RegExp('<select id="'+id+'"[^>]*>([\\s\\S]*?)</select>'))?.[1]||'';
    const values=[...options.matchAll(/<option value="([^"]+)"/g)].map(match=>match[1]);
    assert.deepEqual(values,expected,id);
  }

  const h=harness();await settle();
  h.leads.push({id:'lead-2',display_name:'Outro contato',stage:'novo'});
  await h.intervals[0].cb();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  const stage=h.elements.get('lead-stage');
  const filter=h.elements.get('filter-stage');
  const queueFilter=h.elements.get('today-queue-filter');
  queueFilter.value='orcamento';queueFilter.listeners.change();
  for(const next of ['levantamento','orcamento_a_elaborar','followup']){
    stage.value=next;
    await stage.listeners.change();await settle();
    assert.equal(h.leads[0].stage,next);
    assert.equal(h.leads[1].stage,'novo');
    assert.equal(h.elements.get('result-quotes-pending').textContent,next==='orcamento_a_elaborar'?'1':'0');
    assert.equal(h.elements.get('today-queue').textContent.includes('Cliente Um'),next==='orcamento_a_elaborar');
    filter.value=next;filter.listeners.change();
    const [first,second]=h.elements.get('leads').children;
    assert.equal(first.hidden,false);
    assert.equal(second.hidden,true);
  }
});

test('legendas de mídia são apresentadas sem chaves de mídia no navegador',async()=>{
  const h=harness();await settle();
  h.messages['lead-1']=[{id:'media-1',direction:'entrada',kind:'image',body:'Foto do sofá',media_name:'sofa.jpg',event_at:'2026-10-30T13:00:00Z'}];
  h.elements.get('leads').children[0].onclick();await settle();
  const item=h.elements.get('messages').children[0].textContent;
  assert.match(item,/Imagem recebida/);
  assert.match(item,/Foto do sofá/);
  assert.match(item,/sofa.jpg/);
});

test('imagem e áudio aparecem automaticamente ao chegar, sem clicar em abrir',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  h.messages['lead-1'].push(
    {id:'media-img',direction:'entrada',kind:'image',body:'',event_at:'2026-10-30T12:02:00Z'},
    {id:'media-audio',direction:'entrada',kind:'audio',body:'',event_at:'2026-10-30T12:03:00Z'}
  );
  h.intervals[0].cb();
  for(let i=0;i<5;i++)await settle();
  const items=h.elements.get('messages').children;
  assert.equal(items.length,3);
  const preview=items[1].children.find(n=>n.querySelector('button')?.attrs['aria-label']==='Ampliar foto');
  const imageButton=preview?.querySelector('button');
  const image=imageButton?.querySelector('img');
  assert.ok(image,'Foto deve ficar visível na conversa e permitir ampliação');
  const audio=items[2].children.map(n=>n.querySelector('audio')).find(Boolean);
  assert.ok(audio,'Áudio deve aparecer sem clique');
  assert.equal(audio.controls,true,'Áudio precisa ter controle de reprodução');
  assert.equal(h.mediaCalls.length,2,'Cada mídia deve ser baixada uma vez');
  h.intervals[0].cb();await settle();
  assert.equal(h.mediaCalls.length,2,'Atualização não deve baixar a mesma mídia novamente');
  assert.ok(h.elements.get('messages').children[1].children.includes(preview));
  assert.equal(imageButton.querySelector('img'),image);
});

test('trocar de conversa cancela os dois downloads que bloqueiam a mídia do próximo contato',async()=>{
  const pending=[];
  const success={ok:true,blob:async()=>({size:64,type:'video/mp4'})};
  const h=harness({mediaDownload(id,signal){
    if(id==='novo-video')return success;
    return new Promise((resolve,reject)=>{
      pending.push({resolve,signal});
      signal?.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
  }});
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',stage:'novo'});
  const video={direction:'entrada',kind:'video',event_at:'2026-10-30T12:02:00Z'};
  h.messages['lead-1']=[{...video,id:'anterior-video-a'},{...video,id:'anterior-video-b'}];
  h.messages['lead-2']=[{...video,id:'novo-video'}];
  await settle();
  try{
    await h.elements.get('leads').children[0].onclick();
    await settle();
    assert.equal(pending.length,2);
    await h.elements.get('leads').children[1].onclick();
    await settle();
    assert.ok(pending.every(item=>item.signal?.aborted),'Os downloads anteriores devem ser cancelados.');
    assert.match(h.mediaCalls.at(-1),/novo-video$/);
    const message=h.elements.get('messages').children[0];
    assert.ok(message.children.some(node=>node.querySelector('video')));
    assert.equal(message.children.find(node=>node.className==='media-open').hidden,true);
    assert.doesNotMatch(message.textContent,/AbortError/);
  }finally{for(const item of pending)item.resolve(success);}
});

test('CRM ocupa largura do notebook e mantém painéis sem largura mínima excessiva',()=>{
  assert.match(html,/\.header-inner,main\{width:100%;max-width:100%;margin:0\}/);
  assert.match(html,/\.layout\{width:100%;grid-template-columns:minmax\(205px,23%\) minmax\(0,1fr\) minmax\(220px,23%\)/);
  assert.match(html,/@media\(max-width:1100px\)/);
  assert.match(html,/@media\(max-width:740px\)/);
});
test('botão de tela cheia acessível e reversível, sem acionamento automático',()=>{
  assert.match(html,/id="fullscreen-toggle"[^>]+aria-label="Expandir CRM em tela cheia"/);
  assert.match(html,/fullscreenToggle\.addEventListener\('click',async\(\)=>/);
  assert.match(html,/document\.documentElement\.requestFullscreen\(\)/);
  assert.match(html,/document\.exitFullscreen\(\)/);
  assert.match(html,/document\.addEventListener\('fullscreenchange'/);
});


test('Universidade apresenta CRM em ambos os modos, preservando Master e consultor',()=>{
  const university=fs.readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
  assert.ok(university.includes("items.splice(1,0,{id:'crm',icon:'▣',label:'CRM · Atendimentos'})"));
  assert.ok(university.includes("{id:'crm',icon:'▣',label:isCrmMaster()?'CRM · Master':'CRM · Atendimentos'}"));
  assert.ok(university.includes("isCrmMaster()&&$('modeSwitch')?.dataset.mode!=='consult'?'/crm-master.html':'/crm-piloto.html'"));
  assert.match(university,/id="nav" class="nav"/);
  assert.match(university,/id="mobileNav" class="mobileNav"/);
  assert.match(university,/id="crmHomeShortcut"/);
  assert.ok(university.includes('id="openCrmFromHome" onclick="showSec(\'crm\')"'));
  assert.match(university,/ABRIR MEU CRM/);
});

test('CRM premium oferece menu, visão geral, follow-up e resultados sem dados fictícios',()=>{
  for(const view of ['inicio','conversas','leads','clientes','propostas','followup','resultados']){
    assert.match(html,new RegExp('data-crm-view="'+view+'"'));
  }
  assert.match(html,/id="overview"/);
  assert.match(html,/id="followup-panel"/);
  assert.match(html,/id="results-panel"/);
  assert.match(html,/id="suggestion-copy"/);
  assert.match(html,/CRM de Vendas/);
  assert.match(html,/CASA BONITA \| SIERRA/);
  assert.match(html,/Conversão por valor/);
  assert.match(html,/Aguardando integração de propostas e vendas/);
  assert.match(html,/\.crm-sidebar\{position:fixed/);
});
test('indicadores premium derivam de contatos reais, não números de exemplo',async()=>{
  const h=harness();await settle();
  assert.equal(h.elements.get('result-total').textContent,'1');
  assert.equal(h.elements.get('kpi-active').textContent,'1');
  assert.equal(h.elements.get('kpi-won').textContent,'0');
  assert.equal(h.elements.get('result-conversion').textContent,'0%');
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',phone:'5544999992222',stage:'ganho'});
  h.intervals[0].cb();await settle();
  assert.equal(h.elements.get('result-total').textContent,'2');
  assert.equal(h.elements.get('kpi-won').textContent,'1');
  assert.equal(h.elements.get('result-conversion').textContent,'50%');
});
test('seleção de contato prepara contexto para IA sem enviar nem copiar mensagem automaticamente',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  assert.match(h.elements.get('ai-briefing').value,/Novo lead/);
  assert.match(h.elements.get('ai-briefing').value,/Mensagem original/);
  assert.match(h.elements.get('suggestion-text').textContent,/Gerar com IA/);
  assert.equal(h.elements.get('ai-generate').disabled,false);
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
});
test('objetivo automático acompanha o atendimento, preserva a escolha manual e só consulta IA por clique',async()=>{
  const h=harness();
  const lead=h.leads[0];
  Object.assign(lead,{stage:'proposta',next_contact_on:'2099-12-01',next_contact_action:'Confirmar tecido'});
  h.leads.push({id:'other',display_name:'Outro cliente',stage:'novo'});
  h.messages['lead-1'][0].direction='saida';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const choice=h.elements.get('ai-purpose');
  const automatic=h.elements.get('ai-purpose-automatic');
  assert.equal(choice.value,'automatico');
  assert.match(automatic.textContent,/Preparar retorno/);
  await h.elements.get('ai-generate').listeners.click();
  assert.match(h.aiCalls.at(-1).options.body.briefing,/Retome com um detalhe real.*Confirmar tecido/s);
  h.messages['lead-1'].push({id:'customer-reply',direction:'entrada',kind:'text',body:'Tem esse tecido em bege?',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();await settle();
  assert.match(automatic.textContent,/Responder à conversa/);
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.equal(h.aiCalls.length,1);

  choice.value='objecao';choice.listeners.change();
  h.messages['lead-1'].push({id:'consultant-reply',direction:'saida',kind:'text',body:'Vou confirmar o acabamento.',event_at:'2026-10-30T12:04:00Z'});
  h.messages['lead-1'].push({id:'customer-reaction',direction:'entrada',kind:'reaction',body:'👍',event_at:'2026-10-30T12:05:00Z'});
  h.intervals[0].cb();await settle();
  assert.equal(choice.value,'objecao');
  assert.match(automatic.textContent,/Preparar retorno/);
  assert.equal(h.aiCalls.length,1);
  await h.elements.get('ai-generate').listeners.click();
  assert.match(h.aiCalls.at(-1).options.body.briefing,/Identifique a objeção real/);
  choice.value='automatico';choice.listeners.change();
  await h.elements.get('ai-generate').listeners.click();
  assert.match(h.aiCalls.at(-1).options.body.briefing,/Retome com um detalhe real/);
  choice.value='objecao';choice.listeners.change();
  await h.elements.get('leads').children[1].onclick();
  assert.equal(choice.value,'automatico');
  assert.match(automatic.textContent,/Preparar abertura/);
  assert.equal(h.aiCalls.length,3);
  assert.equal(h.elements.get('send-content').value,'');
});
test('clique explícito chama IA uma vez e separa mensagem do diagnóstico para revisão',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  assert.equal(h.aiCalls.length,0);
  const briefing=h.elements.get('ai-briefing');
  briefing.value+=' Meu e-mail é teste@example.com.';
  briefing.listeners.input();
  h.elements.get('ai-purpose').value='followup';
  await h.elements.get('ai-generate').listeners.click();await settle();
  assert.equal(h.aiCalls.length,1);
  assert.equal(h.aiCalls[0].name,'crm-copiloto-homologacao');
  assert.match(h.aiCalls[0].options.body.briefing,/Mensagem original/);
  assert.match(h.aiCalls[0].options.body.briefing,/Retome com um detalhe real da conversa/);
  assert.doesNotMatch(h.aiCalls[0].options.body.briefing,/teste@example\.com/);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.match(h.elements.get('ai-analysis').textContent,/Objetivo comercial/);
});

test('follow-ups aparecem em destaque na primeira tela com cores e navegação',()=>{
  assert.match(html,/id="followup-alerts"/);
  assert.match(html,/id="followup-home-24"/);
  assert.match(html,/id="followup-home-72"/);
  assert.match(html,/id="followup-home-168"/);
  assert.match(html,/class="followup-alert-card warning"/);
  assert.match(html,/class="followup-alert-card urgent"/);
  assert.match(html,/class="followup-alert-card critical"/);
  assert.match(html,/id="open-followup-alerts"/);
  assert.ok(html.indexOf('id="followup-alerts"')<html.indexOf('class="overview-actions"'),'Alertas devem ficar acima da central de conversas');
});
test('alertas classificam contatos por inatividade sem inventar pendências',async()=>{
  const h=harness();await settle();
  const ago=days=>new Date(Date.now()-days*86400000).toISOString();
  h.leads[0].last_message_at=ago(2);
  h.leads.push(
    {id:'lead-2',display_name:'Cliente 4 dias',phone:'5544999992222',stage:'proposta',last_message_at:ago(4)},
    {id:'lead-3',display_name:'Cliente 9 dias',phone:'5544999993333',stage:'negociacao',last_message_at:ago(9)},
    {id:'lead-4',display_name:'Venda encerrada',phone:'5544999994444',stage:'ganho',last_message_at:ago(15)},
    {id:'lead-5',display_name:'Sem mensagem',phone:'5544999995555',stage:'novo'}
  );
  h.intervals[0].cb();await settle();
  assert.equal(h.elements.get('followup-home-24').textContent,'1');
  assert.equal(h.elements.get('followup-home-72').textContent,'1');
  assert.equal(h.elements.get('followup-home-168').textContent,'1');
  assert.equal(h.elements.get('followup-total').textContent,'3');
  assert.equal(h.elements.get('fu-24-count').textContent,'1');
  assert.equal(h.elements.get('fu-3-count').textContent,'1');
  assert.equal(h.elements.get('fu-7-count').textContent,'1');
  assert.equal(h.elements.get('followup-alert-quicklist').children.length,3);
  assert.match(h.elements.get('followup-alert-quicklist').children[0].textContent,/Cliente 9 dias/);
});
test('contatos sem mensagem ou encerrados não geram falsos alertas de follow-up',async()=>{
  const h=harness();await settle();
  assert.equal(h.elements.get('followup-total').textContent,'0');
  assert.equal(h.elements.get('followup-home-168').textContent,'0');
  assert.match(h.elements.get('followup-alert-summary').textContent,/Nenhum contato/);
});

test('nova tentativa explícita após falha de rede conserva a identidade do envio',async()=>{
  const requests=[];
  const h=harness({send:async request=>{
    requests.push(request);
    if(requests.length===1)throw Error('Conexão perdida');
    return {ok:true,json:async()=>({status:'already_sent'})};
  }});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const field=h.elements.get('send-content');
  field.value='Teste interno';
  await h.elements.get('send-button').listeners.click();
  assert.equal(field.value,'Teste interno');
  await h.elements.get('send-button').listeners.click();
  assert.equal(requests.length,2);
  assert.equal(requests[0].request_id,requests[1].request_id);
  assert.equal(field.value,'');
});

test('aviso de envio pendente acompanha a conversa original durante a troca de contato',async()=>{
  const requests=[];
  let delaySession=false,releaseSession;
  const h=harness({
    beforeSessionRead:()=>delaySession?new Promise(resolve=>{releaseSession=resolve;}):undefined,
    send:async request=>{
      requests.push(request);
      if(requests.length===1)throw Error('Conexão perdida');
      return {ok:true,json:async()=>({status:'already_sent'})};
    }
  });
  h.leads.push({id:'lead-2',display_name:'Contato fictício dois',stage:'novo'});
  await settle();
  const [first,second]=h.elements.get('leads').children;
  const field=h.elements.get('send-content');
  const status=h.elements.get('send-status');
  const send=h.elements.get('send-button').listeners.click;
  await first.onclick();
  field.value='Resposta fictícia original';
  await send();
  field.value='Outro texto fictício';
  delaySession=true;
  const pending=send();
  await settle();
  await second.onclick();
  field.value='Rascunho fictício da segunda conversa';
  const secondStatus=status.textContent;
  releaseSession();
  await pending;
  assert.equal(status.textContent,secondStatus);
  assert.equal(field.value,'Rascunho fictício da segunda conversa');
  assert.equal(requests.length,1);

  delaySession=false;
  await first.onclick();
  field.value='Outro texto fictício';
  await send();
  assert.match(status.textContent,/envio sem confirmação/);
  assert.equal(requests.length,1);
  field.value='Resposta fictícia original';
  await send();
  assert.equal(requests.length,2);
  assert.equal(requests[0].request_id,requests[1].request_id);
  assert.match(status.textContent,/Mensagem enviada com sucesso/);
});

test('Copiloto não consulta a IA para a conversa anterior se a sessão ainda estava carregando',async()=>{
  let holdSession=false,releaseSession;
  const h=harness({beforeSessionRead:()=>holdSession?new Promise(resolve=>{releaseSession=resolve;}):undefined});
  h.leads.push({id:'lead-2',display_name:'Outro contato fictício',stage:'novo'});
  h.messages['lead-2']=[{id:'msg-2',direction:'entrada',kind:'text',body:'Quero comparar tecidos.',event_at:'2026-10-30T12:03:00Z'}];
  await settle();
  const open=id=>h.elements.get('leads').children.find(row=>row.dataset.leadId===id).onclick();
  await open('lead-1');
  const generate=h.elements.get('ai-generate');
  holdSession=true;
  const pending=generate.listeners.click();
  assert.equal(typeof releaseSession,'function');
  holdSession=false;
  await open('lead-2');
  releaseSession();
  await pending;

  assert.equal(h.aiCalls.length,0);
  assert.equal(generate.disabled,false);
  await generate.listeners.click();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Quero comparar tecidos/);
  assert.doesNotMatch(h.aiCalls[0].options.body.briefing,/Mensagem original/);
});

test('Copiloto invalida o pedido se chega uma nova mensagem antes de a sessão carregar',async()=>{
  let holdSession=false,releaseSession;
  const h=harness({beforeSessionRead:()=>holdSession?new Promise(resolve=>{releaseSession=resolve;}):undefined});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const generate=h.elements.get('ai-generate');
  holdSession=true;
  const pending=generate.listeners.click();
  assert.equal(typeof releaseSession,'function');
  holdSession=false;
  h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Prefiro outra medida.',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();
  await settle();
  releaseSession();
  await pending;

  assert.equal(h.aiCalls.length,0);
  assert.equal(generate.disabled,false);
  assert.match(h.elements.get('ai-status').textContent,/contexto mudou/);
  await generate.listeners.click();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Prefiro outra medida/);
});

test('descarta resposta da IA quando chega mensagem durante a geração',async()=>{
  let finish;
  const h=harness({generate:()=>new Promise(resolve=>{finish=resolve})});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const generation=h.elements.get('ai-generate').listeners.click();
  await settle();
  h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Agora prefiro outra medida',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();
  await settle();
  finish({data:{analysis:'Mensagem para WhatsApp: Segue a medida anterior.'}});
  await generation;
  assert.match(h.elements.get('ai-status').textContent,/contexto mudou/);
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.equal(h.elements.get('suggestion-use').disabled,true);
  assert.doesNotMatch(h.elements.get('suggestion-text').textContent,/medida anterior/);
});

test('reação aparece no histórico sem substituir a objeção nem invalidar resposta do Copiloto',async()=>{
  let finish;
  const h=harness({generate:()=>new Promise(resolve=>{finish=resolve})});
  h.messages['lead-1'][0].body='Encontrei mais barato.';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const briefing=h.elements.get('ai-briefing').value;
  const generation=h.elements.get('ai-generate').listeners.click();
  await settle();

  h.messages['lead-1'].push({id:'new-reaction',direction:'entrada',kind:'reaction',body:'👍',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();await settle();
  assert.match(h.elements.get('messages').textContent,/👍/);
  const contactRow=()=>h.elements.get('leads').children.find(row=>row.dataset.leadId==='lead-1');
  assert.match(contactRow().textContent,/Encontrei mais barato/);
  assert.doesNotMatch(contactRow().textContent,/👍/);
  assert.equal(h.elements.get('ai-briefing').value,briefing);
  assert.match(h.elements.get('ai-live-tip').textContent,/objeção de preço/);
  assert.equal(h.elements.get('ai-view-evidence').hidden,false);
  finish({data:{analysis:'Mensagem para WhatsApp: Posso conferir as diferenças entre as opções.'}});
  await generation;
  assert.match(h.elements.get('suggestion-text').textContent,/conferir as diferenças/);
  assert.equal(h.elements.get('suggestion-copy').disabled,false);

  h.messages['lead-1'].push({id:'new-text',direction:'entrada',kind:'text',body:'Prefiro outro acabamento.',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();await settle();
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.match(h.elements.get('ai-briefing').value,/outro acabamento/);
  assert.match(contactRow().textContent,/Prefiro outro acabamento/);
  assert.equal(h.aiCalls.length,1);
});

test('fila de follow-up sugere ação por etapa e abre o objetivo correspondente no Copiloto',async()=>{
  const h=harness();
  h.leads[0].stage='proposta';
  h.leads[0].last_message_at=new Date(Date.now()-30*3600000).toISOString();
  h.messages['lead-1'][0].direction='saida';
  await settle();
  const item=h.elements.get('fu-24').children[0];
  assert.match(item.textContent,/avaliar o orçamento/);
  item.listeners.click();
  await settle();
  assert.match(h.elements.get('ai-purpose-automatic').textContent,/Preparar retorno/);
  assert.equal(h.aiCalls.length,0);
});

test('busca nome sem acento e telefone formatado sem misturar texto com dígitos',async()=>{
  const h=harness();
  h.leads[0].display_name='João da Silva';
  await settle();
  const search=h.elements.get('search');
  const contact=h.elements.get('leads').children[0];
  for(const [query,hidden] of [['joao da silva',false],['(44) 99999-1111',false],['outro 1111',true]]){
    search.value=query;
    search.listeners.input();
    assert.equal(contact.hidden,hidden);
  }
});

test('checklist registra menções do consultor e mantém fala do cliente fora da evidência',async()=>{
  const h=harness();
  h.messages['lead-1'].push(
    {id:'msg-3',direction:'entrada',kind:'text',body:'Quero saber o prazo',event_at:'2026-10-30T12:01:00Z'},
    {id:'msg-4',direction:'saida',kind:'text',body:'Pode enviar as medidas?',event_at:'2026-10-30T12:02:00Z'}
  );
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const checklist=h.elements.get('crm-checklist').textContent;
  assert.match(checklist,/Medidas · mencionadoPode enviar as medidas/);
  assert.match(checklist,/Prazo · sem menção/);
  assert.doesNotMatch(checklist,/Quero saber o prazo/);
  assert.match(h.elements.get('crm-review-summary').textContent,/1 de 10 temas mencionados/);
  assert.match(h.elements.get('crm-review-summary').textContent,/data de retorno/);
});

test('pergunta avulsa usa o contexto sem preencher o campo de envio',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.elements.get('ai-question').value='Como respondo a objeção? Meu e-mail é teste@exemplo.com';
  await h.elements.get('ai-question-form').listeners.submit({preventDefault(){}});
  const briefing=h.aiCalls[0].options.body.briefing;
  assert.match(briefing,/Como respondo a objeção/);
  assert.match(briefing,/Mensagem original/);
  assert.doesNotMatch(briefing,/teste@exemplo.com/);
  assert.equal(h.elements.get('ai-answer').hidden,false);
  assert.equal(h.elements.get('send-content').value,'');
});

test('orientação avulsa pertence ao texto atual da pergunta, inclusive durante a consulta',async()=>{
  const requests=[];
  const h=harness({generate:()=>new Promise(resolve=>requests.push(resolve))});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const field=h.elements.get('ai-question');
  const answer=h.elements.get('ai-answer');
  const send=()=>h.elements.get('ai-question-form').listeners.submit({preventDefault(){}});
  const change=value=>{field.value=value;field.listeners.input?.();};
  change('Como responder à objeção de preço?');
  const first=send();
  await settle();
  change('Como confirmar a medida da sala?');
  requests[0]({data:{analysis:'Orientação antiga de preço.'}});
  await first;
  assert.equal(answer.hidden,true);
  assert.equal(answer.textContent,'');
  assert.equal(field.value,'Como confirmar a medida da sala?');
  assert.match(h.elements.get('ai-question-status').textContent,/Reenvie a pergunta/);
  assert.equal(h.elements.get('ai-ask').disabled,false);

  const second=send();
  await settle();
  assert.match(h.aiCalls[1].options.body.briefing,/Como confirmar a medida da sala/);
  requests[1]({data:{analysis:'Peça as dimensões do ambiente.'}});
  await second;
  assert.equal(answer.hidden,false);
  assert.equal(answer.textContent,'Peça as dimensões do ambiente.');
  change('Como confirmar o acabamento?');
  assert.equal(answer.hidden,true);
  assert.equal(answer.textContent,'');
  assert.equal(h.aiCalls.length,2);
});

test('dica ao vivo muda quando chega objeção no histórico sem consultar a IA',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.messages['lead-1'].push({id:'price-1',direction:'entrada',kind:'text',body:'Encontrei mais barato.',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('ai-live-tip').textContent,/objeção de preço/);
  assert.match(h.elements.get('ai-live-tip').textContent,/Última mensagem sincronizada do cliente: “Encontrei mais barato\.”/);
  assert.equal(h.aiCalls.length,0);
});

test('roteiro rápido copia o modelo escolhido e preserva o rascunho do consultor',async()=>{
  const copied=[];
  const h=harness({clipboard:{writeText:async text=>{copied.push(text)}}});
  await settle();
  const picker=h.elements.get('quick-script');
  picker.value='proposta';
  picker.listeners.change();
  h.elements.get('send-content').value='Rascunho em edição';
  await h.elements.get('quick-script-copy').listeners.click();
  assert.match(copied[0],/Conseguiu olhar a proposta/);
  assert.match(h.elements.get('quick-script-status').textContent,/Copiado/);
  assert.equal(h.elements.get('send-content').value,'Rascunho em edição');
  assert.equal(h.aiCalls.length,0);
});

test('Copiloto lembra de combinar retorno e sinaliza possível data sem declarar confirmação',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const reminder=h.elements.get('ai-return-tip');
  assert.match(reminder.textContent,/próximo passo/);
  h.messages['lead-1'].push({id:'return-1',direction:'saida',kind:'text',body:'Te ligo na sexta-feira para revisar a proposta.',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(reminder.textContent,/Possível retorno/);
  assert.match(reminder.textContent,/Confira com o cliente/);
  assert.match(reminder.textContent,/Trecho do consultor: “Te ligo na sexta-feira para revisar a proposta.”/);
  assert.equal(h.elements.get('ai-review-return').hidden,false);
  h.messages['lead-1'].push({id:'return-2',direction:'entrada',kind:'text',body:'Pode me ligar amanhã?',event_at:'2026-10-30T12:04:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(reminder.textContent,/Pedido de retorno do cliente.*Trecho do cliente: “Pode me ligar amanhã\?”/);
  assert.match(reminder.textContent,/Mensagem de 30\/10\/2026.*09:04.*Umuarama/);
  h.messages['lead-1'].push({id:'return-3',direction:'entrada',kind:'text',body:'Pode me ligar terça à tarde?',event_at:'2026-10-30T12:05:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(reminder.textContent,/Pedido de retorno do cliente.*terça à tarde/);
  assert.equal(h.elements.get('ai-review-return').hidden,false);
  assert.equal(h.aiCalls.length,0);
});

test('objetivos comerciais orientam a IA usando o histórico da conversa',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const purpose=h.elements.get('ai-purpose');
  for(const [value,expected] of [
    ['rascunho_proposta',/Separe os dados a confirmar.*Nunca invente preço, estoque, desconto, frete ou prazo/],
    ['followup',/Se houve proposta/],
    ['retomada',/último interesse registrado/],
    ['prospeccao',/primeiro contato individual/],
    ['arquiteto',/relacionamento com arquiteto/],
  ]){
    purpose.value=value;
    purpose.listeners.change();
    await h.elements.get('ai-generate').listeners.click();
    const briefing=h.aiCalls.at(-1).options.body.briefing;
    assert.match(briefing,expected);
    assert.match(briefing,/Mensagem original/);
  }
  assert.equal(h.elements.get('send-content').value,'');
});

test('salva data e ação do retorno no contato e mostra o compromisso na agenda',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.elements.get('next-contact-on').value='2099-12-01';
  await h.elements.get('save-next-contact').listeners.click();
  assert.match(h.elements.get('return-editor-status').textContent,/Preencha a data/);
  h.elements.get('next-contact-action').value='Revisar a proposta';
  await h.elements.get('save-next-contact').listeners.click();
  assert.equal(h.leads[0].next_contact_on,'2099-12-01');
  assert.match(h.elements.get('returns-upcoming').textContent,/Revisar a proposta/);
  assert.match(h.elements.get('contact-return-status').textContent,/Retorno agendado · 01\/12\/2099 · Revisar a proposta/);
});

test('editor de retorno usa a data e ação atuais após mudança em outra sessão',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'proposta',next_contact_on:'2099-12-01',next_contact_action:'Revisar proposta'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const date=h.elements.get('next-contact-on');
  const action=h.elements.get('next-contact-action');
  Object.assign(h.leads[0],{next_contact_on:'2099-12-02',next_contact_action:'Confirmar tecido'});
  await h.intervals[0].cb();await settle();
  h.elements.get('edit-conversation-return').listeners.click();

  assert.equal(date.value,'2099-12-02');
  assert.equal(action.value,'Confirmar tecido');
  assert.match(h.elements.get('conversation-return-summary').textContent,/02\/12\/2099 · Confirmar tecido/);
  assert.ok(h.requests.every(request=>!request.updated));
});

test('retorno alterado em outra sessão preserva o rascunho e exige revisar o compromisso antes de salvar',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'proposta',next_contact_on:'2099-12-01',next_contact_action:'Revisar proposta'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const date=h.elements.get('next-contact-on');
  const action=h.elements.get('next-contact-action');
  const status=h.elements.get('return-editor-status');
  const save=h.elements.get('save-next-contact');
  action.value='Rascunho da consultora';
  Object.assign(h.leads[0],{next_contact_on:'2099-12-02',next_contact_action:'Confirmar tecido'});
  await save.listeners.click();await settle();

  assert.equal(h.leads[0].next_contact_on,'2099-12-02');
  assert.equal(h.leads[0].next_contact_action,'Confirmar tecido');
  assert.equal(date.value,'2099-12-01');
  assert.equal(action.value,'Rascunho da consultora');
  assert.match(status.textContent,/alterado em outra sessão/);
  h.elements.get('cancel-return-editor').listeners.click();
  h.elements.get('edit-conversation-return').listeners.click();
  assert.equal(date.value,'2099-12-02');
  assert.equal(action.value,'Confirmar tecido');

  action.value='Confirmar tecido e medidas';
  await save.listeners.click();
  assert.equal(h.leads[0].next_contact_on,'2099-12-02');
  assert.equal(h.leads[0].next_contact_action,'Confirmar tecido e medidas');
  assert.match(status.textContent,/Retorno atualizado/);
});

test('a conversa exibe conclusão apenas para a data ativa e retira o botão quando a agenda muda',async()=>{
  const h=harness({returnTasks:[
    {id:'old',lead_id:'lead-1',scheduled_on:'2026-01-01',action:'Ação antiga',completed_at:null},
    {id:'current',lead_id:'lead-1',scheduled_on:'2026-01-02',action:'Ação atual',completed_at:null}
  ]});
  Object.assign(h.leads[0],{stage:'proposta',next_contact_on:'2026-01-02',next_contact_action:'Ação atual'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const controls=h.elements.get('return-task-controls');
  const buttons=h.elements.get('return-task-buttons');
  assert.equal(controls.hidden,false);
  assert.deepEqual(buttons.children.map(button=>button.textContent),['Concluir retorno de 02/01/2026 · Ação atual']);

  h.leads[0].next_contact_on='2099-01-01';
  await h.intervals[0].cb();await settle();
  assert.equal(controls.hidden,true);
  assert.equal(buttons.children.length,0);

  Object.assign(h.leads[0],{next_contact_on:'2026-01-02',next_contact_action:'Ação editada'});
  await h.intervals[0].cb();await settle();
  assert.equal(controls.hidden,false);
  assert.match(buttons.textContent,/Ação editada/);

  h.leads[0].stage='perdido';
  await h.intervals[0].cb();await settle();
  assert.equal(controls.hidden,true);
  assert.equal(buttons.children.length,0);
});

test('início alerta sobre atrasos, hoje e oportunidades sem data e exclui vendas encerradas',async()=>{
  const h=harness();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  h.leads.push(
    {id:'late',display_name:'Retorno atrasado',stage:'proposta',next_contact_on:'2020-01-01',next_contact_action:'Revisar proposta'},
    {id:'today',display_name:'Retorno de hoje',stage:'negociacao',next_contact_on:today,next_contact_action:'Confirmar tecido'},
    {id:'undated',display_name:'Retorno sem data',stage:'em_atendimento'},
    {id:'closed',display_name:'Venda encerrada',stage:'ganho',next_contact_on:'2020-01-01'}
  );
  await settle();
  assert.match(h.elements.get('return-alert-summary').textContent,/1 atrasado.*1 hoje.*1 sem data/);
  assert.match(h.elements.get('returns-unscheduled').textContent,/Retorno sem data/);
  assert.doesNotMatch(h.elements.get('returns-overdue').textContent,/Venda encerrada/);
});

test('agenda abre o follow-up e usa a data e ação salvas na consulta à IA',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'em_atendimento',next_contact_on:'2099-12-01',next_contact_action:'Confirmar tecido escolhido'});
  h.messages['lead-1'][0].direction='saida';
  await settle();
  h.elements.get('returns-upcoming').children[0].listeners.click();
  await settle();
  assert.match(h.elements.get('ai-purpose-automatic').textContent,/Preparar retorno/);
  await h.elements.get('ai-generate').listeners.click();
  assert.match(h.aiCalls[0].options.body.briefing,/2099-12-01.*Confirmar tecido escolhido/);
});

test('conversa informa o retorno atrasado, de hoje e fechado',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'proposta',next_contact_on:'2020-01-01',next_contact_action:'Ligar'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const status=h.elements.get('contact-return-status');
  assert.match(status.textContent,/Retorno atrasado/);
  h.leads[0].next_contact_on=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  h.intervals[0].cb();await settle();
  assert.match(status.textContent,/Retorno hoje/);
  h.leads[0].stage='ganho';
  h.intervals[0].cb();await settle();
  assert.equal(status.hidden,true);
});

test('Thiago abre Construtoras no menu e vê a meta de cinco',async()=>{
  const h=harness({userId:'c6e732c0-30d8-4d70-85b1-573a853f71e8',builders:[{lead_id:'lead-1',display_name:'Construtora exemplo'}]});
  await settle();
  assert.equal(h.elements.get('prospecting-nav').textContent,'Construtoras');
  h.elements.get('prospecting-nav').listeners.click();
  await settle();
  assert.equal(h.elements.get('prospecting-panel').hidden,false);
  assert.equal(h.elements.get('builder-prospecting').hidden,false);
  assert.match(h.elements.get('builder-progress').textContent,/1 de 5 construtoras distintas/);
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('toggle-builder').listeners.click();
  assert.equal(h.leads[0].is_builder,true);
  assert.equal(h.elements.get('toggle-builder').attrs['aria-pressed'],'true');
});

test('fila de hoje combina motivos sem repetir contatos ou incluir vendas encerradas',async()=>{
  const h=harness();
  h.leads.push(
    {id:'quote',display_name:'Orçamento de teste',stage:'orcamento_a_elaborar',next_contact_on:'2020-01-01',next_contact_action:'Confirmar medidas',last_message_at:'2026-10-30T12:00:00Z',crm_last_message_direction:'entrada'},
    {id:'closed',display_name:'Venda encerrada na fila',stage:'ganho',next_contact_on:'2020-01-01'},
    {id:'future',display_name:'Retorno distante',stage:'negociacao',next_contact_on:'2099-01-01'},
  );
  await settle();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,1);
  assert.match(queue.textContent,/Orçamento de teste.*Retorno atrasado.*Orçamento a elaborar.*Conversa não lida.*Confirmar medidas/);
  assert.doesNotMatch(queue.textContent,/Venda encerrada na fila|Retorno distante/);
  assert.equal(h.elements.get('today-queue-status').textContent,'1 contato');
  const filter=h.elements.get('today-queue-filter');
  filter.value='orcamento';
  filter.listeners.change();
  assert.equal(queue.children.length,1);
  assert.equal(h.elements.get('today-queue-status').textContent,'1 de 1 contatos');
  filter.value='nao-lida';
  filter.listeners.change();
  assert.match(queue.textContent,/Orçamento de teste/);

});

test('a conversa mostra o retorno salvo e abre o campo de data pelo atalho',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{next_contact_on:'2026-12-01',next_contact_action:'Revisar a proposta'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.equal(h.elements.get('conversation-return').hidden,false);
  assert.equal(h.elements.get('conversation-return-summary').textContent,'01/12/2026 · Revisar a proposta');
  assert.equal(h.elements.get('edit-conversation-return').textContent,'Editar retorno');
  let focused=false;
  h.elements.get('next-contact-on').focus=()=>{focused=true};
  h.elements.get('conversation-tools-panel').hidden=true;
  h.elements.get('edit-conversation-return').listeners.click();
  assert.equal(focused,true);
  assert.equal(h.elements.get('return-editor').hidden,false);
  assert.equal(h.elements.get('conversation-tools-panel').hidden,true);
});

test('a proposta de retorno preenche o rascunho no formato reconhecido sem enviar',async()=>{
  let sends=0;
  const h=harness({send:async()=>{sends++;return {ok:true,json:async()=>({status:'sent'})};}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const date=h.elements.get('return-template-date');
  date.value='2020-01-01';
  h.elements.get('use-return-template').listeners.click();
  assert.match(h.elements.get('return-template-status').textContent,/Escolha uma data/);
  date.value=today;
  h.elements.get('return-template-action').value='orcamento';
  h.elements.get('send-content').focus=()=>{};
  h.elements.get('use-return-template').listeners.click();
  assert.equal(h.elements.get('send-content').value,'Posso te enviar o orçamento dia '+today.split('-').reverse().join('/')+'?');
  assert.equal(sends,0);
});


test('dica ao vivo e roteiro rápido apoiam objeção de confiança por distância',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.messages['lead-1'].push({id:'distance',direction:'entrada',kind:'text',body:'Tenho receio de comprar de outra cidade.',event_at:'2026-10-30T12:04:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('ai-live-tip').textContent,/receio de comprar à distância/);
  const picker=h.elements.get('quick-script');
  picker.value='confianca_distancia';
  picker.listeners.change();
  assert.match(h.elements.get('quick-script-text').value,/70 anos.*2.000 m².*vídeo/);
  assert.equal(h.aiCalls.length,0);
});

test('uma resposta pendente de outra conversa não bloqueia nem sobrescreve o Copiloto atual',async()=>{
  const pending=[];
  const h=harness({generate:()=>new Promise(resolve=>pending.push(resolve))});
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',phone:'5544999992222',stage:'novo'});
  h.messages['lead-2']=[{id:'msg-2',direction:'entrada',kind:'text',body:'Quero uma mesa.',event_at:'2026-10-30T12:01:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('ai-generate');
  const first=button.listeners.click();
  await settle();
  assert.equal(button.disabled,true);
  await h.elements.get('leads').children[1].onclick();
  assert.equal(button.disabled,false);
  const second=button.listeners.click();
  await settle();
  assert.equal(pending.length,2);
  pending[0]({data:{analysis:'Mensagem para WhatsApp: Resposta antiga.'}});
  await first;
  assert.equal(button.disabled,true);
  assert.doesNotMatch(h.elements.get('suggestion-text').textContent,/Resposta antiga/);
  pending[1]({data:{analysis:'Mensagem para WhatsApp: Vamos conversar sobre a mesa.'}});
  await second;
  assert.equal(button.disabled,false);
  assert.match(h.elements.get('suggestion-text').textContent,/conversar sobre a mesa/);
});

test('retira orientação já exibida quando a conversa muda e preserva a pergunta',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const field=h.elements.get('ai-question');
  field.value='Como responder sobre o sofá?';
  await h.elements.get('ai-question-form').listeners.submit({preventDefault(){}});
  const answer=h.elements.get('ai-answer');
  assert.equal(answer.hidden,false);
  h.intervals[0].cb();
  await settle();
  assert.equal(answer.hidden,false);
  h.messages['lead-1'].push({id:'changed',direction:'entrada',kind:'text',body:'Agora procuro uma mesa.',event_at:'2026-10-30T12:05:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.equal(answer.hidden,true);
  assert.equal(answer.textContent,'');
  assert.equal(field.value,'Como responder sobre o sofá?');
  assert.match(h.elements.get('ai-question-status').textContent,/Reenvie a pergunta/);
  assert.equal(h.aiCalls.length,1);
});

test('dica de qualificação considera a peça e as medidas informadas pelo cliente',async()=>{
  const h=harness();
  h.messages['lead-1']=[{id:'piece',direction:'entrada',kind:'text',body:'Estou procurando um sofá.',event_at:'2026-10-30T12:01:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('ai-live-tip').textContent,/quanto espaço/);
  h.messages['lead-1'].push({id:'dimensions',direction:'entrada',kind:'text',body:'Tenho 2,70 m disponíveis.',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.doesNotMatch(h.elements.get('ai-live-tip').textContent,/quanto espaço/);
  assert.equal(h.aiCalls.length,0);
});


test('fila de resposta inclui conversa lida com última mensagem do cliente',async()=>{
  const h=harness();
  h.leads.push(
    {id:'lida',display_name:'Lida ainda pendente',stage:'negociacao',last_message_at:'2026-10-30T12:00:00Z',last_read_at:'2026-10-30T12:10:00Z',crm_last_message_direction:'entrada'},
    {id:'respondida',display_name:'Consultor já respondeu',stage:'negociacao',last_message_at:'2026-10-30T12:15:00Z',last_read_at:'2026-10-30T12:10:00Z',crm_last_message_direction:'saida'},
  );
  await settle();
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,1);
  assert.match(queue.textContent,/Lida ainda pendente.*Possível resposta pendente/);
  assert.doesNotMatch(queue.textContent,/Consultor já respondeu|Conversa não lida/);
});

test('atendidos hoje mantém o envio mesmo após o cliente responder e usa a data de Umuarama',async()=>{
  const h=harness();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const beforeMidnight=new Date(Date.parse(today+'T00:00:00-03:00')-60000).toISOString();
  h.leads.push(
    {id:'replied',display_name:'Cliente que respondeu',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[{event_at:today+'T11:00:00-03:00'}]},
    {id:'closed',display_name:'Cliente venda concluída',stage:'ganho',crm_last_message_direction:'saida',last_message_at:today+'T10:00:00-03:00',latest_outgoing:[{event_at:today+'T10:00:00-03:00'}]},
    {id:'yesterday',display_name:'Cliente enviado ontem',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[{event_at:beforeMidnight}]},
    {id:'only-incoming',display_name:'Cliente só enviou',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[]},
    {id:'protocol',display_name:'Contato só com evento de controle',stage:'negociacao',crm_last_message_direction:'saida',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[{kind:'protocol',event_at:today+'T12:00:00-03:00'}]},
    {id:'reaction',display_name:'Contato só com reação',stage:'negociacao',latest_outgoing:[{kind:'reaction',event_at:today+'T12:00:00-03:00'}]},
    {id:'unknown',display_name:'Contato só com evento sem tipo',stage:'negociacao',latest_outgoing:[{kind:'unknown',event_at:today+'T12:00:00-03:00'}]},
  );
  await settle();
  const filter=h.elements.get('today-queue-filter');
  filter.value='atendidos';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,2);
  assert.match(queue.textContent,/Cliente que respondeu/);
  assert.match(queue.textContent,/Cliente venda concluída/);
  assert.doesNotMatch(queue.textContent,/Cliente enviado ontem|Cliente só enviou|Contato só com evento de controle|Contato só com reação|Contato só com evento sem tipo/);
  const query=h.requests.find(request=>request.table==='crm_pilot_leads');
  assert.deepEqual(query.filter,{column:'owner_consultant_id',value:'thiago-test'});
  assert.equal(query.embeddedFilters['latest_outgoing.source'],'zapi');
  assert.equal(query.embeddedFilters['latest_outgoing.direction'],'saida');
  assert.deepEqual(query.embeddedExclusions['latest_outgoing.kind'],['protocol','reaction','unknown']);
  assert.equal(query.embeddedOrder.column,'event_at');
  assert.equal(query.embeddedOrder.ascending,false);
  assert.equal(query.embeddedOrder.referencedTable,'latest_outgoing');
  assert.equal(query.embeddedLimit.max,1);
  assert.equal(query.embeddedLimit.referencedTable,'latest_outgoing');
});

test('registra a leitura da mensagem exibida sem retirar a conversa da fila de resposta',async()=>{
  const h=harness();
  const incoming=h.messages['lead-1'][0];
  Object.assign(h.leads[0],{last_message_at:incoming.event_at,crm_last_message_direction:'entrada'});
  h.leads.push({id:'out',display_name:'Contato já respondido',stage:'novo',last_message_at:incoming.event_at,crm_last_message_direction:'saida'});
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.match(h.elements.get('leads').children[0].textContent,/Não lida/);
  assert.doesNotMatch(h.elements.get('leads').children[1].textContent,/Não lida/);
  await h.elements.get('leads').children[0].onclick();
  assert.equal(h.elements.get('title').textContent,'Cliente Um');
  assert.equal(h.elements.get('thread-avatar').textContent,'CU');
  assert.match(h.elements.get('thread-context').textContent,/Novo lead/);
  assert.equal(h.requests.filter(row=>row.updated).length,0);
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  assert.equal(h.leads[0].last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(button.hidden,true);
  assert.equal(h.elements.get('thread-avatar').textContent,'CU');
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(h.elements.get('today-queue').textContent,/Cliente Um.*Possível resposta pendente/);
});

test('uma consulta atrasada preserva a leitura já confirmada e mantém novas mensagens como não lidas',async()=>{
  let holdPortfolio=false, releasePortfolio;
  const h=harness({beforeLeadsRead:()=>holdPortfolio?new Promise(resolve=>{releasePortfolio=resolve;}):undefined});
  const lead=h.leads[0];
  const incoming=h.messages[lead.id][0];
  Object.assign(lead,{source:'zapi',last_message_at:incoming.event_at,crm_last_message_direction:'entrada'});
  await settle();
  await h.elements.get('leads').children[0].onclick();

  holdPortfolio=true;
  h.intervals[0].cb();
  await settle();
  assert.equal(typeof releasePortfolio,'function');
  const button=h.elements.get('mark-conversation-read');
  await button.listeners.click();
  assert.equal(lead.last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');

  holdPortfolio=false;
  releasePortfolio();
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(button.hidden,true);
  assert.doesNotMatch(h.elements.get('leads').children[0].textContent,/Não lida/);

  lead.last_message_at='2026-10-30T12:05:00Z';
  h.messages[lead.id].push({...incoming,id:'new-message',body:'Nova mensagem fictícia',event_at:lead.last_message_at});
  h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.equal(button.hidden,false);
  assert.match(h.elements.get('messages').textContent,/Nova mensagem fictícia/);
  assert.equal(h.requests.filter(row=>row.updated).length,1);
});

test('confirmações de leitura pendentes ficam restritas à conversa correspondente',async()=>{
  const finishes=[];
  const h=harness({beforeMarkRead:()=>new Promise(resolve=>finishes.push(resolve))});
  const first=h.leads[0];
  const incoming=h.messages[first.id][0];
  const second={id:'lead-2',display_name:'Segundo contato fictício',stage:'novo'};
  for(const lead of [first,second])Object.assign(lead,{last_message_at:incoming.event_at,crm_last_message_direction:'entrada'});
  h.messages[second.id]=[{...incoming,id:'msg-2',body:'Outra mensagem fictícia'}];
  h.leads.push(second);
  await settle();
  const open=id=>h.elements.get('leads').children.find(row=>row.dataset.leadId===id).onclick();
  const button=h.elements.get('mark-conversation-read');

  await open(first.id);
  const firstPending=button.listeners.click();
  assert.equal(button.disabled,true);
  await open(second.id);
  assert.equal(button.hidden,false);
  assert.equal(button.disabled,false);
  const secondPending=button.listeners.click();
  assert.equal(finishes.length,2);

  finishes[0]();
  await firstPending;
  assert.equal(first.last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.equal(button.disabled,true);
  assert.match(h.elements.get('conversation-read-status').textContent,/Registrando leitura/);

  finishes[1]();
  await secondPending;
  assert.equal(second.last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(button.hidden,true);
  assert.equal(button.disabled,false);
});

test('eventos de controle não criam nem ocultam respostas pendentes',async()=>{
  const h=harness();
  const incoming=h.messages['lead-1'][0];
  const protocol={id:'msg-2',direction:'saida',kind:'protocol',body:null,event_at:'2026-10-30T12:05:00Z'};
  Object.assign(h.leads[0],{source:'zapi',last_message_at:protocol.event_at,crm_last_message_direction:'saida'});
  h.messages['lead-1'].push(protocol);
  h.leads.push({id:'answered',source:'zapi',display_name:'Cliente já respondido',stage:'novo',
    last_message_at:protocol.event_at,crm_last_message_direction:'entrada'},
  {id:'protocol-only',source:'zapi',display_name:'Cadastro sem atendimento',stage:'novo',
    last_message_at:protocol.event_at,crm_last_message_direction:'saida'});
  h.messages.answered=[{...incoming,direction:'saida'},{...protocol,direction:'entrada'}];
  h.messages['protocol-only']=[protocol];
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(h.elements.get('today-queue').textContent,/Cliente Um.*Possível resposta pendente/);
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Cliente já respondido|Cadastro sem atendimento/);
  await h.elements.get('leads').children.find(row=>row.dataset.leadId==='lead-1').onclick();
  assert.deepEqual(h.elements.get('messages').children.map(row=>row.dataset.messageId),['msg-1']);
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  assert.equal(h.leads[0].last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
});

test('histórico do consultor identifica a direção de cartões de contato e vídeos',async()=>{
  const h=harness();
  const event_at='2026-10-30T12:05:00Z';
  h.messages['lead-1']=[
    {id:'card-in',direction:'entrada',kind:'contact',body:null,event_at},
    {id:'card-out',direction:'saida',kind:'contact',body:null,event_at},
    {id:'video-out',direction:'saida',kind:'video',media_name:'video-ficticio.mp4',event_at}
  ];
  await settle();
  await h.elements.get('leads').children.find(row=>row.dataset.leadId==='lead-1').onclick();
  const messages=h.elements.get('messages').children;
  const card=id=>messages.find(row=>row.dataset.messageId===id);
  assert.match(card('card-in').textContent,/Cartão de contato recebido/);
  assert.match(card('card-out').textContent,/Cartão de contato enviado/);
  assert.equal(card('card-out').querySelectorAll('button').length,0);
  assert.match(card('video-out').textContent,/Vídeo enviado.*video-ficticio\.mp4/);
});

test('reações ficam no histórico sem criar ou ocultar uma resposta pendente',async()=>{
  const h=harness();
  const incoming=h.messages['lead-1'][0];
  const reaction={id:'msg-2',direction:'saida',kind:'reaction',body:null,event_at:'2026-10-30T12:05:00Z'};
  Object.assign(h.leads[0],{source:'zapi',last_message_at:reaction.event_at,crm_last_message_direction:'saida'});
  h.messages['lead-1'].push(reaction);
  h.leads.push({id:'answered',source:'zapi',display_name:'Cliente já respondido',stage:'novo',
    last_message_at:reaction.event_at,crm_last_message_direction:'entrada'});
  h.messages.answered=[{...incoming,direction:'saida'},{...reaction,direction:'entrada'}];
  await settle();
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(h.elements.get('today-queue').textContent,/Cliente Um.*Possível resposta pendente/);
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Cliente já respondido/);
  await h.elements.get('leads').children.find(row=>row.dataset.leadId==='lead-1').onclick();
  assert.deepEqual(h.elements.get('messages').children.map(row=>row.dataset.messageId),['msg-1','msg-2']);
  assert.match(h.elements.get('messages').children[1].textContent,/Reação no WhatsApp/);
  assert.match(h.elements.get('leads').children.find(row=>row.dataset.leadId==='lead-1').textContent,/Mensagem original/);
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  assert.equal(h.leads[0].last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  await h.elements.get('leads').children.find(row=>row.dataset.leadId==='answered').onclick();
  assert.match(h.elements.get('leads').children.find(row=>row.dataset.leadId==='answered').textContent,/Você: Mensagem original/);
});

test('uma nova mensagem durante a confirmação não é marcada como lida',async()=>{
  const h=harness({beforeMarkRead(){
    h.leads[0].last_message_at='2026-10-30T12:05:00Z';
    h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Ainda há dúvida',event_at:h.leads[0].last_message_at});
  }});
  Object.assign(h.leads[0],{last_message_at:h.messages['lead-1'][0].event_at,crm_last_message_direction:'entrada'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('mark-conversation-read').listeners.click();
  await settle();
  assert.equal(h.leads[0].last_read_at,undefined);
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.match(h.elements.get('messages').textContent,/Ainda há dúvida/);
});

test('fila de amanhã mostra somente os retornos do próximo dia em Umuarama',async()=>{
  const h=harness();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const date=new Date(today+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+1);
  const tomorrow=date.toISOString().slice(0,10);
  date.setUTCDate(date.getUTCDate()+1);
  h.leads.push(
    {id:'tomorrow',display_name:'Compromisso de amanhã',stage:'proposta',next_contact_on:tomorrow,next_contact_action:'Passar o orçamento'},
    {id:'today',display_name:'Compromisso de hoje',stage:'proposta',next_contact_on:today},
    {id:'later',display_name:'Compromisso posterior',stage:'proposta',next_contact_on:date.toISOString().slice(0,10)},
    {id:'closed-tomorrow',display_name:'Venda encerrada',stage:'ganho',next_contact_on:tomorrow},
  );
  await settle();
  const card=h.elements.get('today-priorities').children.find(item=>item.dataset.folder==='amanha');
  assert.equal(card.children[1].textContent,'1');
  card.onclick();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,1);
  assert.match(queue.textContent,/Compromisso de amanhã.*Retorno amanhã.*Passar o orçamento/);
  assert.doesNotMatch(queue.textContent,/Compromisso de hoje|Compromisso posterior|Venda encerrada/);
});

test('registra a decisão da dica sem gravar conteúdo de mensagens',async()=>{
  const h=harness();
  h.messages['lead-1'][0].body='Estou procurando um sofá.';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.equal(h.elements.get('live-tip-feedback').hidden,false);
  await h.elements.get('live-tip-followed').listeners.click();
  const event=h.requests.find(request=>request.table==='crm_copilot_tip_feedback');
  assert.equal(JSON.stringify(event.data),JSON.stringify({lead_id:'lead-1',message_id:'msg-1',tip_kind:'medidas',decision:'seguida'}));
  assert.match(h.elements.get('live-tip-feedback-status').textContent,/registrado/);
  assert.equal(h.aiCalls.length,0);
});

test('alerta prioriza a última mensagem do cliente após 15 minutos e sai após resposta',async()=>{
  const h=harness();
  const pending={id:'priority',display_name:'Espera longa',stage:'em_atendimento',crm_last_message_direction:'entrada',last_message_at:new Date(Date.now()-16*60000).toISOString()};
  h.leads.push(
    {id:'fresh',display_name:'Espera recente',stage:'em_atendimento',crm_last_message_direction:'entrada',last_message_at:new Date(Date.now()-9*60000).toISOString()},
    pending,
    {id:'answered',display_name:'Respondido',stage:'em_atendimento',crm_last_message_direction:'saida',last_message_at:new Date(Date.now()-30*60000).toISOString()},
  );
  await settle();
  const queue=h.elements.get('today-queue');
  assert.match(queue.children[0].textContent,/Espera longa.*Prioridade/);
  const filter=h.elements.get('today-queue-filter');
  filter.value='prioridade-resposta';
  filter.listeners.change();
  assert.equal(queue.children.length,1);
  assert.doesNotMatch(queue.textContent,/Espera recente|Respondido/);
  pending.crm_last_message_direction='saida';
  h.intervals[0].cb();
  await settle();
  assert.match(queue.textContent,/Nenhuma pendência neste filtro/);
});

test('nova mensagem do cliente mantém a posição da primeira pendência e preserva a leitura mais recente',async()=>{
  const h=harness();
  const at=minutes=>new Date(Date.now()-minutes*60000).toISOString();
  const message=(id,direction,minutes)=>({id,direction,kind:'text',body:'Mensagem de teste',event_at:at(minutes)});
  const recent=message('recent','entrada',2);
  Object.assign(h.leads[0],{source:'zapi',last_message_at:recent.event_at,last_read_at:at(5),crm_last_message_direction:'entrada'});
  h.messages['lead-1']=[message('old','entrada',180),message('reply','saida',100),message('first','entrada',65),recent];
  h.leads.push({id:'other',source:'zapi',display_name:'Cliente dois',stage:'novo'});
  h.messages.other=[message('other','entrada',45)];
  await settle();

  const filter=h.elements.get('today-queue-filter');
  filter.value='prioridade-resposta';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,2);
  assert.match(queue.children[0].textContent,/Cliente Um.*há 1 h/);
  assert.match(queue.children[1].textContent,/Cliente dois.*há 45 min/);
  assert.match(h.elements.get('sync').textContent,/Mensagem comercial mais recente da Zappy/);
  await h.elements.get('leads').children.find(button=>button.dataset.leadId==='lead-1').onclick();
  const markRead=h.elements.get('mark-conversation-read');
  assert.equal(markRead.hidden,false);
  await markRead.listeners.click();
  assert.equal(h.leads[0].last_read_at,recent.event_at);

  h.messages['lead-1'].push(message('answered','saida',0));
  h.intervals[0].cb();await settle();
  assert.equal(queue.children.length,1);
  assert.match(queue.children[0].textContent,/Cliente dois/);
});

test('fila de prioridades da consultora reúne resposta atrasada e retorno vencido uma vez por contato',async()=>{
  const h=harness();
  const yesterday=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date(Date.now()-86400000));
  const late=new Date(Date.now()-16*60000).toISOString();
  const overdue={id:'priority',display_name:'Resposta e retorno',stage:'em_atendimento',crm_last_message_direction:'entrada',last_message_at:late,next_contact_on:yesterday};
  h.leads.push(overdue,
    {id:'overdue',display_name:'Só retorno vencido',stage:'proposta',next_contact_on:yesterday},
    {id:'fresh',display_name:'Mensagem recente',stage:'novo',crm_last_message_direction:'entrada',last_message_at:new Date(Date.now()-60000).toISOString()},
    {id:'closed',display_name:'Venda encerrada',stage:'ganho',crm_last_message_direction:'entrada',last_message_at:late,next_contact_on:yesterday});
  await settle();
  const shortcut=h.elements.get('today-priorities').children.find(button=>button.dataset.folder==='prioridades');
  assert.equal(shortcut.children[1].textContent,'2');
  shortcut.onclick();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,2);
  assert.match(queue.children[0].textContent,/Resposta e retorno.*Retorno atrasado.*15 min/);
  assert.match(queue.children[1].textContent,/Só retorno vencido/);
  assert.doesNotMatch(queue.textContent,/Mensagem recente|Venda encerrada/);
  overdue.crm_last_message_direction='saida';
  overdue.next_contact_on=null;
  h.intervals[0].cb();await settle();
  assert.equal(shortcut.children[1].textContent,'1');
  assert.equal(queue.children.length,1);
  assert.doesNotMatch(queue.textContent,/Resposta e retorno/);
});

test('busca digitada por produto respeita período e exclui venda concluída',async()=>{
  let copied='';
  const h=harness({clipboard:{writeText:async text=>{copied=text;}}});
  h.leads.push({id:'notes',display_name:'Contato com anotação',stage:'perdido',notes:'Interesse em sofá'});
  h.leads.push({id:'won',display_name:'Venda concluída de sofá',stage:'ganho',notes:'Sofá'});
  h.leads.push({id:'other',display_name:'Só recebeu anúncio',stage:'novo'});
  h.leads.push({id:'recent-interest',display_name:'Interesse mais recente',stage:'novo'});
  h.messages['recent-interest']=[{direction:'entrada',kind:'text',body:'Gostei do sofá retrátil.',event_at:'2026-10-30T13:00:00Z'}];
  h.messages['lead-1'][0].body='Gostei do sofá retrátil.';
  h.messages.notes=[{direction:'entrada',kind:'text',body:'Quero sofá retrátil.',event_at:'2020-10-30T12:00:00Z'}];
  h.messages.won=[{direction:'entrada',kind:'text',body:'Quero sofá retrátil.',event_at:'2026-10-30T12:00:00Z'}];
  h.messages.other=[{direction:'saida',kind:'text',body:'Temos sofás.'}];
  await settle();
  h.elements.get('product-query').value='sofa retratil';
  h.elements.get('product-from').value='2026-10-01';
  h.elements.get('product-to').value='2026-10-30';
  await h.elements.get('search-product').listeners.click();
  const result=h.elements.get('product-results');
  assert.match(result.textContent,/Interesse mais recente.*Cliente Um.*30\/10\/2026.*Gostei do sofá retrátil/);
  assert.doesNotMatch(result.textContent,/Contato com anotação/);
  assert.doesNotMatch(result.textContent,/Venda concluída|Só recebeu anúncio/);
  await result.children.at(-1).listeners.click();
  assert.match(copied,/conversa sobre “sofa retratil”/);
  h.elements.get('product-query').listeners.input();
  assert.equal(result.children.length,0);
});

test('dados e Copiloto abrem sob demanda e fecham com Escape',async()=>{
  const h=harness();
  await settle();
  const panel=h.elements.get('conversation-tools-panel');
  const trigger=h.elements.get('open-conversation-tools');
  const close=h.elements.get('close-conversation-tools');
  trigger.focus=()=>{};
  close.focus=()=>{};
  close.listeners.click();
  assert.equal(panel.hidden,true);
  trigger.listeners.click();
  assert.equal(panel.hidden,false);
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  panel.listeners.keydown({key:'Escape',preventDefault(){}});
  assert.equal(panel.hidden,true);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
});

test('lista de conversas mostra a data e hora de Umuarama perto da meia-noite UTC',async()=>{
  const h=harness();
  h.leads[0].last_message_at='2026-12-04T01:30:00Z';
  await settle();
  const row=h.elements.get('leads').children[0];
  const clock=row.children[1].children[0].children[1];
  assert.equal(clock.textContent,'03/12, 22:30');
});

test('abrir Construtoras durante a atualização carrega a carteira ao concluir',async()=>{
  let pendingRead;
  const h=harness({
    userId:'c6e732c0-30d8-4d70-85b1-573a853f71e8',
    builders:[{lead_id:'lead-1',display_name:'Construtora exemplo'}],
    beforeMessageRead:()=>pendingRead
  });
  await settle();
  await h.elements.get('leads').children[0].onclick();
  let release;
  pendingRead=new Promise(resolve=>{release=resolve;});
  h.intervals[0].cb();
  await settle();
  h.elements.get('prospecting-nav').listeners.click();
  pendingRead=null;
  release();
  await settle();
  assert.match(h.elements.get('builder-progress')?.textContent||'',/1 de 5 construtoras distintas/);
});

test('cards abrem propostas e prospecção sem classificar envio como conversa não lida',async()=>{
  const h=harness();
  h.leads.push(
    {id:'quote-card',display_name:'Cliente da proposta',stage:'proposta'},
    {id:'builder-card',display_name:'Construtora da fila',stage:'novo',is_builder:true},
    {id:'outbound-card',display_name:'Mensagem enviada',stage:'em_atendimento',last_message_at:new Date().toISOString(),crm_last_message_direction:'saida'}
  );
  await settle();
  const queue=h.elements.get('today-queue');
  const cards=h.elements.get('today-priorities').children;
  assert.doesNotMatch(queue.textContent,/Mensagem enviada/);
  const proposal=cards.find(card=>card.dataset.folder==='proposta');
  assert.equal(proposal.children[1].textContent,'1');
  proposal.onclick();
  assert.match(queue.textContent,/Cliente da proposta/);
  const builder=cards.find(card=>card.dataset.folder==='construtoras');
  assert.equal(builder.children[1].textContent,'1');
  builder.onclick();
  assert.match(queue.textContent,/Construtora da fila/);
  const filter=h.elements.get('today-queue-filter');
  filter.value='nao-lida';
  filter.listeners.change();
  assert.match(queue.textContent,/Nenhuma pendência neste filtro/);
});

test('filtro e contador de não lidas exigem entrada, mantendo o histórico antigo na lista geral',async()=>{
  const h=harness();
  h.leads.push(
    {id:'unread-inbound',display_name:'Cliente escreveu',stage:'em_atendimento',last_message_at:'2026-10-30T12:00:00Z',last_read_at:'2026-10-30T11:00:00Z',crm_last_message_direction:'entrada'},
    {id:'unread-outbound',display_name:'Consultor enviou',stage:'em_atendimento',last_message_at:'2026-10-30T12:00:00Z',last_read_at:'2026-10-30T11:00:00Z',crm_last_message_direction:'saida'},
    {id:'unread-legacy',display_name:'Histórico antigo',stage:'em_atendimento',last_message_at:'2026-10-30T12:00:00Z'},
    {id:'already-read',display_name:'Entrada já lida',stage:'em_atendimento',last_message_at:'2026-10-30T12:00:00Z',last_read_at:'2026-10-30T13:00:00Z',crm_last_message_direction:'entrada'}
  );
  await settle();
  const filter=h.elements.get('today-queue-filter');
  filter.value='nao-lida';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.match(queue.textContent,/Cliente escreveu/);
  assert.doesNotMatch(queue.textContent,/Consultor enviou|Entrada já lida|Histórico antigo/);
  assert.equal(queue.children.length,1);
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.match(h.elements.get('leads').textContent,/Histórico antigo/);
});

test('contexto revisável do Copiloto indica autor e horário local da última troca',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'request',direction:'entrada',kind:'text',body:'Prefiro tecido bege',event_at:'2026-12-04T01:25:00Z'},
    {id:'answer',direction:'saida',kind:'text',body:'Confirmo as opções amanhã',event_at:'2026-12-04T01:30:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const briefing=h.elements.get('ai-briefing').value;
  assert.match(briefing,/Cliente \[03\/12\/2026, 22:25:00\]: Prefiro tecido bege/);
  assert.match(briefing,/Consultor \[03\/12\/2026, 22:30:00\]: Confirmo as opções amanhã/);
});

test('atalho de retornos vencidos mostra apenas compromissos anteriores a hoje',async()=>{
  const h=harness();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  h.leads.push(
    {id:'late',display_name:'Cliente atrasado',stage:'followup',next_contact_on:'2020-01-01'},
    {id:'due',display_name:'Cliente de hoje',stage:'followup',next_contact_on:today}
  );
  await settle();
  const card=h.elements.get('today-priorities').children.find(item=>item.dataset.folder==='atrasado');
  assert.equal(card.children[1].textContent,'1');
  card.onclick();
  const queue=h.elements.get('today-queue').textContent;
  assert.match(queue,/Cliente atrasado.*Retorno atrasado/);
  assert.doesNotMatch(queue,/Cliente de hoje/);
  const todayCard=h.elements.get('today-priorities').children.find(item=>item.dataset.folder==='retorno-hoje');
  assert.equal(todayCard.children[1].textContent,'1');
  todayCard.onclick();
  assert.match(h.elements.get('today-queue').textContent,/Cliente de hoje.*Retorno hoje/);
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Cliente atrasado/);
});

test('proposta sem resposta sai do aviso ao receber mensagem ou agendar retorno',async()=>{
  const h=harness();
  const aged=new Date(Date.now()-49*3600000).toISOString();
  const recent=new Date(Date.now()-47*3600000).toISOString();
  const first={id:'quote-first',display_name:'Proposta Ana',stage:'proposta',last_message_at:aged,crm_last_message_direction:'saida'};
  const second={...first,id:'quote-second',display_name:'Proposta Bia'};
  h.leads.push(first,second,{...first,id:'quote-recent',last_message_at:recent});
  await settle();
  const card=h.elements.get('today-priorities').children.find(item=>item.dataset.folder==='proposta-sem-resposta');
  assert.equal(card.children[1].textContent,'2');
  card.onclick();
  assert.match(h.elements.get('today-queue').textContent,/Proposta Ana/);
  first.crm_last_message_direction='entrada';
  second.next_contact_on='2099-01-01';
  h.intervals[0].cb();
  await settle();
  assert.equal(card.children[1].textContent,'0');
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Proposta Ana|Proposta Bia/);
});

test('fila de compromissos mostra o nome confirmado pela conversa',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{display_name:'Cliente',stage:'orcamento_a_elaborar'});
  h.messages['lead-1'][0].body='Meu nome é Ana.';
  await settle();
  assert.match(h.elements.get('today-queue').textContent,/Cliente/);
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.match(h.elements.get('today-queue').textContent,/Ana.*Orçamento a elaborar/);
});

test('nome inferido no histórico não é reutilizado após perder a sessão',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{display_name:'Cliente',stage:'orcamento_a_elaborar'});
  h.messages['lead-1'][0].body='Meu nome é Ana.';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  assert.match(h.elements.get('today-queue').textContent,/Ana/);
  h.navigator.signedOut=true;
  h.intervals[0].cb();
  await settle();
  h.navigator.signedOut=false;
  h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('today-queue').textContent,/Cliente/);
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Ana/);
});

test('fila principal inclui follow-up sugerido sem repetir a conversa',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{
    stage:'negociacao',
    crm_last_message_direction:'saida',
    last_message_at:new Date(Date.now()-49*3600000).toISOString()
  });
  await settle();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,1);
  assert.match(queue.textContent,/Cliente Um.*Sem resposta registrada há pelo menos 48 horas/);
});

test('abrir proposta com resposta pendente prepara o Copiloto para responder',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'proposta',crm_last_message_direction:'entrada'});
  await settle();
  h.elements.get('today-queue').children[0].listeners.click();
  await settle();
  assert.match(h.elements.get('ai-purpose-automatic').textContent,/Responder à conversa/);
  assert.equal(h.aiCalls.length,0);
  await h.elements.get('ai-generate').listeners.click();
  assert.match(h.aiCalls[0].options.body.briefing,/Responda primeiro à última pergunta ou solicitação pendente/);
});

test('a fila abre o objetivo compatível com o compromisso ou a etapa do atendimento',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{display_name:'Retorno combinado',stage:'em_atendimento',crm_last_message_direction:'saida',next_contact_on:'2020-01-01',next_contact_action:'Confirmar o tecido escolhido'});
  h.messages['lead-1'][0].direction='saida';
  h.leads.push(
    {id:'first',display_name:'Primeiro atendimento',stage:'novo'},
    {id:'quote',display_name:'Preparar orçamento',stage:'orcamento_a_elaborar',crm_last_message_direction:'saida'}
  );
  await settle();
  const filter=h.elements.get('today-queue-filter');
  for(const [folder,purpose] of [['atrasado','Preparar retorno'],['prospeccao','Preparar abertura'],['orcamento','Preparar rascunho de proposta']]){
    filter.value=folder;
    filter.listeners.change();
    h.elements.get('today-queue').children[0].listeners.click();
    await settle();
    assert.equal(h.elements.get('ai-purpose-automatic').textContent,'Automático · '+purpose,folder);
  }
  assert.equal(h.aiCalls.length,0);
});

test('Copiloto preserva a pergunta no fim do texto e evita repetir pedido de imagem',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'photo',direction:'entrada',kind:'image',event_at:'2026-10-30T12:00:00Z'},
    {id:'long',direction:'entrada',kind:'text',body:'Quero um sofá bege. '+('Tenho referências de decoração para o ambiente. '.repeat(22))+'Pode confirmar quais tecidos são laváveis?',event_at:'2026-10-30T12:01:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const briefing=h.elements.get('ai-briefing').value;
  assert.match(briefing,/Quero um sofá bege/);
  assert.match(briefing,/Pode confirmar quais tecidos são laváveis/);
  assert.match(briefing,/O cliente já enviou uma imagem/);
  assert.match(h.elements.get('ai-live-tip').textContent,/imagem que o cliente já enviou/);
  assert.doesNotMatch(h.elements.get('ai-live-tip').textContent,/sugira uma foto/);
});

test('follow-ups sugeridos mostram primeiro quem espera há mais tempo',async()=>{
  const h=harness();
  const hoursAgo=hours=>new Date(Date.now()-hours*3600000).toISOString();
  Object.assign(h.leads[0],{display_name:'Esperando há três dias',stage:'em_atendimento',crm_last_message_direction:'saida',last_message_at:hoursAgo(72)});
  h.leads.push({id:'oldest',display_name:'Esperando há seis dias',stage:'negociacao',crm_last_message_direction:'saida',last_message_at:hoursAgo(144)});
  await settle();
  const filter=h.elements.get('today-queue-filter');
  filter.value='sugerido';
  filter.listeners.change();
  const rows=h.elements.get('today-queue').children;
  assert.match(rows[0].textContent,/Esperando há seis dias/);
  assert.match(rows[1].textContent,/Esperando há três dias/);
});

test('lead Muse sem telefone e sem mensagens mostra qualificação, ordena pela entrada e bloqueia envios',async()=>{
  let sent=0;
  const h=harness({send:async()=>{sent++;return {ok:true,json:async()=>({})};},muse:lead_id=>({
    lead_id,channel:'instagram',city:'Cidade de teste',state:'PR',product_interest:'Sofá de teste',room:'Sala fictícia',
    qualification_summary:'Lead fictício para homologação da Muse.',is_test:true,attachments:[]
  })});
  Object.assign(h.leads[0],{source:'zapi',last_message_at:'2026-12-10T12:00:00Z'});
  h.leads.push({id:'muse-ficticio',display_name:'[TESTE MUSE] Exemplo',phone:null,source:'muse',stage:'novo',created_at:'2026-12-12T12:00:00Z'});
  h.messages['muse-ficticio']=[];
  await settle();
  const buttons=h.elements.get('leads').children;
  assert.equal(buttons[0].dataset.leadId,'muse-ficticio');
  assert.match(buttons[0].textContent,/TESTE FICTÍCIO/);
  assert.equal(h.elements.get('result-total').textContent,'1','Teste permanece na carteira, fora dos resultados comerciais');
  assert.match(h.elements.get('status').textContent,/1 contato comercial · 1 teste da Muse/);
  await buttons[0].onclick();await settle();
  const qualification=h.elements.get('muse-qualification');
  assert.equal(qualification.hidden,false);
  assert.match(qualification.textContent,/Cidade de teste.*Sofá de teste.*Sala fictícia/);
  assert.match(h.elements.get('messages').textContent,/histórico do canal ainda não está conectado/);
  assert.doesNotMatch(h.elements.get('contact-summary').textContent,/null|WhatsApp:/);
  assert.equal(h.elements.get('contact-summary').querySelectorAll('a').length,0);
  assert.equal(h.elements.get('send-panel').hidden,true);
  assert.equal(h.elements.get('ai-assist-panel').hidden,true);
  h.elements.get('send-content').value='Texto fictício que não deve ser enviado';
  await h.elements.get('send-button').listeners.click();
  await h.elements.get('ai-generate').listeners.click();
  assert.equal(sent,0);assert.equal(h.aiCalls.length,0);
  const previousReads=h.museCalls.length;
  h.intervals[0].cb();await settle();
  assert.equal(h.museCalls.length,previousReads+1,'Qualificação acompanha o refresh existente mesmo sem crm_messages');
  assert.equal(h.museCalls.at(-1).options.headers.Authorization,'Bearer unit-token');
  await h.elements.get('leads').children[1].onclick();await settle();
  assert.equal(qualification.hidden,true);
  assert.equal(h.elements.get('send-panel').hidden,false,'Envio legado conserva o comportamento');
});

test('fila da consultora mostra o novo atendimento da Muse até a mudança de etapa',async()=>{
  const h=harness({send:()=>{throw Error('A fila não envia mensagens');}});
  const lead={id:'muse-novo',source:'muse',stage:'novo',display_name:'Qualificação pendente',created_at:'2026-12-12T14:30:00Z'};
  h.leads.push(lead,
    {...lead,id:'muse-teste',display_name:'Qualificação de ensaio',is_test:true},
    {...lead,id:'muse-atendido',display_name:'Qualificação em andamento',stage:'em_atendimento'});
  await settle();
  const queue=h.elements.get('today-queue');
  assert.match(queue.textContent,/Qualificação pendente.*Novo lead da Muse/);
  const card=h.elements.get('today-priorities').children.find(button=>button.dataset.folder==='novos-muse');
  assert.equal(card.children[1].textContent,'1');
  card.onclick();
  assert.equal(queue.children.length,1);
  assert.match(queue.textContent,/Confira a qualificação/);
  assert.doesNotMatch(queue.textContent,/Qualificação de ensaio|Qualificação em andamento/);
  lead.stage='em_atendimento';
  h.intervals[0].cb();await settle();
  assert.equal(card.children[1].textContent,'0');
  assert.doesNotMatch(queue.textContent,/Qualificação pendente/);
});
