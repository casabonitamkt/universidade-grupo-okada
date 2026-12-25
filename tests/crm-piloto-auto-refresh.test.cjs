'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const html=fs.readFileSync(require('node:path').join(__dirname,'..','crm-piloto.html'),'utf8');
const inlineScripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
const js=inlineScripts.at(-1)?.[1];
assert.ok(js && js.includes('REFRESH_MS=15000'),'CRM deve conter script de atualização automática');

function harness({send,generate,clipboard,userId='consultora-fixture',userRole='consultant',builders=[],beforeMessageRead,muse,supervision,architects={},beforeArchitectRead,beforeCopilotLog,beforeMarkRead}={}){
  const leads=[{id:'lead-1',display_name:'Cliente Um',phone:'5544999991111',stage:'novo'}];
  const messages={'lead-1':[{id:'msg-1',direction:'entrada',kind:'text',body:'Mensagem original',event_at:'2026-10-30T12:00:00Z'}]};
  const requests=[];
  const redirects=[];
  const mediaCalls=[];
  const aiCalls=[];
  const copilotOutcomes=[];
  const museCalls=[];
  const intervals=[];
  const documentListeners={};
  const windowListeners={};
  class Element {
    constructor(tag){this.isConnected=true;this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attrs={};this.className='';this.onclick=null;this._text='';this.listeners={};this.hidden=false;this.value='';this.style={};this.classList={toggle(){},add(){},remove(){}}}
    set textContent(value){this._text=String(value);this.children=[]}
    get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
    removeAttribute(name){delete this.attrs[name]}
    setAttribute(name,value){this.attrs[name]=value}
    getAttribute(name){return this.attrs[name]??null}
    querySelector(tag){return this.querySelectorAll(tag)[0]??null}
    addEventListener(type,cb){this.listeners[type]=cb}
    replaceChildren(...children){this._text='';this.children=children}
    append(...children){this.children.push(...children)}
    querySelectorAll(tag){return this.children.filter(c=>c.tagName===tag.toUpperCase())}
  }
  const elements=new Map(['status','sync','sync-light','search','filter-stage','empty-search','contact-tools','lead-stage','lead-notes','save-notes','action-status','reply-whatsapp','send-panel','send-content','send-button','send-status','leads','title','messages'].map(id=>[id,new Element('div')]));
  elements.set('media-image-dialog',new Element('dialog'));
  elements.get('media-image-dialog').append(new Element('img'));
  const prospectingNav=new Element('button');
  prospectingNav.dataset.crmView='prospeccao';
  prospectingNav.hidden=true;
  elements.set('prospecting-nav',prospectingNav);
  const architectPortfolio=new Element('section');
  architectPortfolio.hidden=true;
  elements.set('architect-portfolio',architectPortfolio);
  const document={
    hidden:false,
    getElementById:id=>{if(!elements.has(id))elements.set(id,new Element('div'));return elements.get(id)},
    querySelectorAll:selector=>selector==='[data-crm-view]'?[prospectingNav]:[],
    querySelector:()=>new Element('div'),
    createElement:tag=>new Element(tag),
    addEventListener:(type,handler)=>{documentListeners[type]=handler}
  };
  const window={location:{search:supervision?'?supervisao='+supervision.id:'',replace:target=>redirects.push(target)},
    addEventListener:(type,handler)=>{windowListeners[type]=handler}};
  const navigator={onLine:true,clipboard};
  const localStorage={getItem:()=>null,removeItem:()=>{}};
  const sessionStorage={getItem:()=>null,removeItem:()=>{}};
  let onAuthChange;
  const supabase={createClient:()=>({
    auth:{getUser:async()=>({data:{user:navigator.signedOut?null:{id:userId}},error:null}),
      getSession:async()=>({data:{session:navigator.signedOut?null:{access_token:'unit-token'}},error:null}),
      onAuthStateChange(callback){onAuthChange=callback;}},
    functions:{invoke:async(name,options)=>{
      aiCalls.push({name,options});
      if(generate)return generate();
      return {data:{analysis:'Situação:\nCliente pediu uma referência.\nObjetivo comercial:\nIdentificar modelo.\nMensagem para WhatsApp:\nVocê consegue enviar a referência do sofá?\nCuidado:\nNão presumir modelo.'},error:null};
    }},
    rpc:async name=>{
      assert.equal(name,'crm_thiago_builder_prospecting');
      requests.push({rpc:name});
      return {data:builders,error:null};
    },
    from:table=>{
      if(table==='profiles')return {
        select(fields){assert.equal(fields,'role,pilot_test_until');return this;},
        eq(column,id){assert.equal(column,'id');assert.equal(id,userId);return this;},
        async single(){return {data:{role:userRole,pilot_test_until:null},error:null};},
      };
      if(table==='architect_portfolio')return {
        select(fields){this.fields=fields.split(',');return this;},
        eq(column,owner){assert.equal(column,'consultant_id');this.owner=owner;return this;},
        order(column){
          assert.equal(column,'architect_name');
          const {owner,fields}=this;
          let maximum=Infinity;
          async function read(){
            requests.push({table,owner});
            await beforeArchitectRead?.();
            const data=(architects[owner]||[]).slice(0,maximum).map(row=>
              Object.fromEntries(fields.map(field=>[field,row[field]])));
            return {data,error:null};
          }
          return {
            limit(value){maximum=value;return this;},
            then(resolve,reject){return read().then(resolve,reject);},
          };
        },
        update(){assert.fail('A supervisão só pode consultar arquitetos');},
      };
      if(table==='crm_copilot_generations')return {
        insert(data){
          return {
            select(){return this},
            async single(){
              await beforeCopilotLog?.(data);
              return {data:{id:data.lead_id+':'+data.purpose},error:null};
            }
          };
        },
        update({outcome}){
          return {async eq(column,id){
            assert.equal(column,'id');
            copilotOutcomes.push({id,outcome});
            return {error:null};
          }};
        }
      };
      const q={filter:null,embeddedFilters:{},embeddedOrders:{},embeddedLimits:{},
        updated:null,
        matches:new Map(),
        select(columns){this.columns=columns;return this},
        in(column,values){this.productLeadIds=values;return this},
        ilike(){return this},
        gte(column,value){this.fromDate=value;return this},
        lt(column,value){this.toDate=value;return this},
        eq(column,value){
          if(column.includes('.'))this.embeddedFilters[column]='eq.'+value;
          else{this.filter={column,value};this.matches.set(column,value);}
          return this;
        },
        is(column,value){this.matches.set(column,value);return this},
        not(column,operator,value){
          this.embeddedFilters[column]='not.'+operator+'.'+value;
          return this;
        },
        async insert(data){requests.push({table,data});return {error:null}},
        update(data){this.updated=data;return this},
        async maybeSingle(){
          assert.equal(table,'crm_pilot_leads');
          requests.push({table,updated:this.updated,filters:Object.fromEntries(this.matches)});
          await beforeMarkRead?.(this.matches.get('id'));
          const lead=leads.find(row=>[...this.matches].every(([key,value])=>(row[key]??null)===value));
          if(!lead)return {data:null,error:null};
          Object.assign(lead,this.updated);
          return {data:{last_read_at:lead.last_read_at},error:null};
        },
        async single(){
          if(table!=='crm_pilot_leads'||!this.updated)throw Error('Unexpected single()');
          const lead=leads.find(l=>l.id===this.filter.value);
          if(!lead)return {data:null,error:{message:'Contato não encontrado'}};
          Object.assign(lead,this.updated);
          return {data:{...lead},error:null};
        },
        order(column,options){
          if(options?.referencedTable)(this.embeddedOrders[options.referencedTable]??=[]).push([column,options.ascending]);
          else{this.orderColumn=column;this.ascending=options?.ascending!==false;}
          return this;
        },
        limit(max,options){
          if(options?.referencedTable){this.embeddedLimits[options.referencedTable]=max;return this;}
          requests.push({table,filter:this.filter,columns:this.columns,embeddedFilters:this.embeddedFilters,
            embeddedOrders:this.embeddedOrders,embeddedLimits:this.embeddedLimits});
          if(table==='crm_pilot_leads'){
            const data=leads.map(lead=>{
              const row={...lead};
              if(!this.columns?.includes('is_test'))delete row.is_test;
              if(this.columns?.includes('commercial_message:'))row.commercial_message=lead.commercial_message??
                (lead.crm_last_message_direction?[{direction:lead.crm_last_message_direction,event_at:lead.last_message_at}]:[]);
              return row;
            });
            return Promise.resolve({data,error:null});
          }
          if(table==='crm_pilot_messages'){
            if(this.productLeadIds){
              const items=this.productLeadIds.flatMap(lead_id=>(messages[lead_id]||[])
                .filter(message=>message.direction==='entrada'&&message.kind==='text'&&message.event_at>=this.fromDate&&message.event_at<this.toDate)
                .map(message=>({...message,lead_id})));
              return Promise.resolve({data:items.slice(0,max),error:null});
            }
            const items=(messages[this.filter.value]||[]).map(m=>({...m}));
            items.sort((a,b)=>(this.ascending?1:-1)*(new Date(a.event_at)-new Date(b.event_at)));
            return Promise.resolve(beforeMessageRead?.()).then(()=>({data:items.slice(0,max),error:null}));
          }
          throw new Error('Tabela não esperada: '+table);
        }};
      return q;
    }
  })};
  const context={supabase,document,window,navigator,localStorage,sessionStorage,AbortController,
    URL:{createObjectURL:()=> 'blob:media-test',revokeObjectURL:()=>{}},
    crypto:{randomUUID:()=>require('node:crypto').randomUUID()},
    fetch:async(path,options)=>{if(String(path).startsWith('/api/crm-media?')){
      mediaCalls.push(String(path));return {ok:true,blob:async()=>({size:64})};
    }
      if(String(path).startsWith('/api/muse-leads?')){
        museCalls.push({path,options});return {ok:true,json:async()=>muse?muse(new URL(path,'https://crm.test').searchParams.get('lead_id')):{}};
      }
      if(String(path).startsWith('/api/crm-master?')){
        assert.ok(supervision);
        assert.equal(options.headers.Authorization,'Bearer unit-token');
        const params=new URL(path,'https://crm.test').searchParams;
        assert.equal(params.get('consultant_id'),supervision.id);
        if(supervision.denied)return {ok:false,status:403};
        if(params.get('view')==='summary')return {ok:true,json:async()=>({consultants:[{id:supervision.id,full_name:'Consultora fictícia'}],leads:[]})};
        return {ok:true,json:async()=>({tasks:[]})};
      }
      if(path==='/api/crm-send-text'&&options?.method==='POST')return send(JSON.parse(options.body));
      return {json:async()=>({enabled:Boolean(send)})};
    },
    setInterval:(cb,ms)=>{intervals.push({cb,ms});return 1},
    console,Date,setTimeout:(cb)=>{cb();return 1}};
  const checklist=fs.readFileSync(require('node:path').join(__dirname,'../assets/crm-checklist.js'),'utf8');
  const museScript=fs.readFileSync(require('node:path').join(__dirname,'../assets/crm-muse.js'),'utf8');
  vm.runInNewContext(checklist+'\n'+museScript+'\n'+js,context,{filename:'crm-piloto.html'});
  return {elements,leads,messages,requests,redirects,intervals,document,documentListeners,windowListeners,mediaCalls,aiCalls,museCalls,navigator,copilotOutcomes,
    authChange:(event,session)=>{navigator.signedOut=!session;onAuthChange?.(event,session);}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('um registro atrasado do Copiloto não toma o lugar da sugestão de outra conversa',async()=>{
  let releaseFirst;
  const pendingFirst=new Promise(resolve=>{releaseFirst=resolve});
  const h=harness({clipboard:{writeText:async()=>{}},beforeCopilotLog:data=>data.lead_id==='lead-1'?pendingFirst:undefined});
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',stage:'novo'});
  h.messages['lead-2']=[{...h.messages['lead-1'][0],id:'other-message'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  await h.elements.get('leads').children[1].onclick();
  await h.elements.get('ai-generate').listeners.click();
  releaseFirst();
  await settle();
  await h.elements.get('suggestion-copy').listeners.click();
  await settle();
  assert.deepEqual(h.copilotOutcomes,[{id:'lead-2:resposta',outcome:'usada'}]);
});

test('a pergunta ao Copiloto não recebe a confirmação de uso da sugestão',async()=>{
  const h=harness({clipboard:{writeText:async()=>{}}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  h.elements.get('ai-question').value='Como lidar com a objeção?';
  await h.elements.get('ai-question-form').listeners.submit({preventDefault(){}});
  await settle();
  await h.elements.get('suggestion-copy').listeners.click();
  await settle();
  assert.deepEqual(h.copilotOutcomes,[{id:'lead-1:resposta',outcome:'usada'}]);
});

test('copiar antes de gravar a geração confirma o uso uma vez, após gravar',async()=>{
  let release;
  const pendingLog=new Promise(resolve=>{release=resolve});
  const h=harness({clipboard:{writeText:async()=>{}},beforeCopilotLog:()=>pendingLog});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  const copy=h.elements.get('suggestion-copy').listeners.click;
  await copy();
  await copy();
  assert.equal(h.copilotOutcomes.length,0);
  release();
  await settle();
  assert.deepEqual(h.copilotOutcomes,[{id:'lead-1:resposta',outcome:'usada'}]);
});

test('uma falha ao copiar mantém o registro da sugestão sem confirmação de uso',async()=>{
  const h=harness({clipboard:{writeText:async()=>{throw Error('Clipboard indisponível')}}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  await settle();
  await h.elements.get('suggestion-copy').listeners.click();
  await settle();
  assert.deepEqual(h.copilotOutcomes,[]);
});

test('uma cópia iniciada antes da troca mantém o uso associado à sugestão original',async()=>{
  let release;
  const pendingCopy=new Promise(resolve=>{release=resolve});
  const h=harness({clipboard:{writeText:()=>pendingCopy}});
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',stage:'novo'});
  h.messages['lead-2']=[{...h.messages['lead-1'][0],id:'other-message'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await h.elements.get('ai-generate').listeners.click();
  const copy=h.elements.get('suggestion-copy').listeners.click();
  await h.elements.get('leads').children[1].onclick();
  await h.elements.get('ai-generate').listeners.click();
  release();
  await copy;
  await settle();
  assert.deepEqual(h.copilotOutcomes,[{id:'lead-1:resposta',outcome:'usada'}]);
});

test('o Copiloto aguarda a cópia antes de registrar o resultado de uma sugestão que ficou desatualizada',async()=>{
  for(const copied of [true,false]){
    let finishCopy,rejectCopy;
    const pendingCopy=new Promise((resolve,reject)=>{finishCopy=resolve;rejectCopy=reject});
    const h=harness({clipboard:{writeText:()=>pendingCopy}});
    await settle();
    await h.elements.get('leads').children[0].onclick();
    await h.elements.get('ai-generate').listeners.click();

    const copy=h.elements.get('suggestion-copy').listeners.click();
    h.messages['lead-1'].push({id:'fixture-new-message',direction:'entrada',kind:'text',
      body:'A necessidade mudou.',event_at:'2026-10-30T12:05:00Z'});
    await h.intervals[0].cb();
    await settle();
    const beforeCopy=h.copilotOutcomes.slice();
    assert.equal(h.elements.get('suggestion-copy').disabled,true);

    if(copied)finishCopy();else rejectCopy(new Error('Clipboard indisponível'));
    await copy;
    await settle();
    assert.deepEqual(beforeCopy,[]);
    assert.deepEqual(h.copilotOutcomes,[{id:'lead-1:resposta',outcome:copied?'usada':'descartada'}]);
  }
});

test('abre caixa de entrada e registra atualização periódica de 15 segundos',async()=>{
  const h=harness();await settle();
  assert.equal(h.intervals.length,1);
  assert.equal(h.intervals[0].ms,15000);
  assert.match(h.elements.get('status').textContent,/1 contato/);
  assert.equal(h.elements.get('leads').children.length,1);
  assert.match(h.elements.get('sync').textContent,/Última checagem/);
});

test('Master consulta todos os arquitetos da carteira supervisionada sem oferecer edição',async()=>{
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const supervision={id:'carteira-a'};
  const h=harness({supervision,architects:{
    'carteira-a':[
      {id:'a',architect_name:'Arquiteta pendente',city:'Cidade da carteira A',phone:'00000000000',is_prospect:true},
      {id:'b',architect_name:'Arquiteta contatada',last_contact_at:today},
    ],
    'carteira-b':[
      {id:'c',architect_name:'Arquiteta da outra carteira',city:'Cidade da carteira B',phone:'11111111111'},
    ],
  }});
  await settle();
  const nav=h.elements.get('prospecting-nav');
  const portfolioReads=()=>h.requests.filter(request=>request.table==='architect_portfolio');
  assert.equal(nav.hidden,false);
  assert.match(nav.innerHTML,/Meus arquitetos/);
  assert.ok(portfolioReads().length);
  assert.ok(portfolioReads().every(request=>request.owner==='carteira-a'));
  nav.listeners.click();
  await settle();
  const list=h.elements.get('architect-list');
  assert.equal(list.children.length,2);
  assert.match(list.textContent,/Arquiteta pendente/);
  assert.match(list.textContent,/Arquiteta contatada/);
  assert.match(list.textContent,/Cidade da carteira A.*00000000000/);
  assert.match(list.textContent,/NOVO · PROSPECTAR/);
  assert.doesNotMatch(list.textContent,/Arquiteta da outra carteira|Cidade da carteira B|11111111111|Registrar contato/);
  const readsBeforeDenial=portfolioReads().length;
  assert.ok(portfolioReads().every(request=>request.owner==='carteira-a'));

  supervision.denied=true;
  await h.intervals[0].cb();
  await settle();
  assert.equal(nav.hidden,true);
  assert.equal(list.textContent,'');
  assert.equal(portfolioReads().length,readsBeforeDenial);
});

test('consulta de arquitetos em andamento é descartada ao encerrar a sessão Master',async()=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const h=harness({supervision:{id:'carteira-a'},
    beforeArchitectRead:()=>wait,architects:{'carteira-a':[{id:'a',architect_name:'Resposta da sessão anterior'}]}});
  h.authChange('INITIAL_SESSION',{user:{id:'master-fixture'}});
  await settle();
  h.elements.get('prospecting-nav').listeners.click();
  await settle();
  assert.ok(h.requests.some(request=>request.table==='architect_portfolio'));
  h.authChange('SIGNED_OUT',null);
  release();
  await settle();
  assert.equal(h.elements.get('prospecting-nav').hidden,true);
  assert.equal(h.elements.get('architect-list').textContent,'');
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
  const imageButton=items[1].children.find(n=>n.attrs['aria-label']==='Ampliar foto');
  const image=imageButton?.querySelector('img');
  assert.ok(image,'Foto deve ficar visível na conversa e permitir ampliação');
  const audio=items[2].children.map(n=>n.querySelector('audio')).find(Boolean);
  assert.ok(audio,'Áudio deve aparecer sem clique');
  assert.equal(audio.controls,true,'Áudio precisa ter controle de reprodução');
  assert.equal(h.mediaCalls.length,2,'Cada mídia deve ser baixada uma vez');
  h.intervals[0].cb();await settle();
  assert.equal(h.mediaCalls.length,2,'Atualização não deve baixar a mesma mídia novamente');
  assert.ok(h.elements.get('messages').children[1].children.includes(imageButton));
  assert.equal(imageButton.querySelector('img'),image);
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

test('Universidade oferece CRM · Marketing na home de quem é marketing, sem mexer nos demais papéis',()=>{
  const university=fs.readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
  assert.ok(university.includes("if(profile.role==='marketing')items.splice(2,0,{id:'crmmkt',icon:'▦',label:'CRM · Marketing'})"));
  assert.ok(university.includes("if(id==='crmmkt'){window.location.assign('/marketing-tarefas.html');return}"));
  assert.ok(university.includes("items.splice(1,0,{id:'crm',icon:'▣',label:'CRM · Atendimentos'})"));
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
  assert.match(html,/id="result-value-conversion-note">Sem valores registrados ainda/);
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
test('testes marcados ficam visíveis e fora dos indicadores comerciais da consultora',async()=>{
  const h=harness();
  h.leads.push(
    {id:'test-muse-no-prefix',source:'muse',display_name:'Contato marcado para teste',is_test:true,stage:'novo'},
    {id:'test-simulator',source:'simulador',display_name:'Contato do simulador',is_test:true,stage:'novo'},
    {id:'legacy-test',source:'muse',display_name:'[TESTE MUSE] Contato de teste antigo',stage:'novo'}
  );
  await settle();
  assert.equal(h.elements.get('result-total').textContent,'1');
  const conversations=h.elements.get('leads').textContent;
  assert.match(conversations,/Contato marcado para teste.*TESTE FICTÍCIO/);
  assert.match(conversations,/Contato do simulador.*TESTE FICTÍCIO/);
  assert.match(conversations,/Contato de teste antigo.*TESTE FICTÍCIO/);
});
test('meta do mês da consultora ignora testes marcados e o prefixo legado',()=>{
  const definitions=js.split('\n').filter(line=>
    /^(const isMuseTest=|const isTestLead=|const businessLeads=)/.test(line)).join('\n');
  const goal=js.slice(js.indexOf('function myGoalCount('),js.indexOf('async function loadMyGoals('));
  const now=new Date().toISOString();
  const leads=[
    {source:'zapi',created_at:now},
    {source:'muse',is_test:true,created_at:now},
    {source:'muse',display_name:'[TESTE MUSE] Contato de teste antigo',created_at:now}
  ];
  const count=new Function('leads',definitions+';'+goal+";return myGoalCount('leads_atendidos',false);")(leads);
  assert.equal(count,1);
});
test('seleção de contato varre a conversa e gera a sugestão uma vez, sem enviar nem copiar automaticamente',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  assert.match(h.elements.get('ai-briefing').value,/Novo lead/);
  assert.match(h.elements.get('ai-briefing').value,/Mensagem original/);
  // Varredura automática (decisão do Bruno, 18/12/2026): a abertura gera a
  // sugestão uma única vez e monta contexto + onde a conversa parou.
  assert.equal(h.aiCalls.length,1);
  assert.equal(h.aiCalls[0].name,'crm-copiloto');
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  assert.match(h.elements.get('ai-status').textContent,/gerada automaticamente/);
  assert.equal(h.elements.get('copilot-scan').hidden,false);
  assert.match(h.elements.get('copilot-scan-context').textContent,/WhatsApp: 5544999991111/);
  assert.match(h.elements.get('copilot-scan-state').textContent,/Última mensagem: do cliente/);
  assert.match(h.elements.get('copilot-scan-state').textContent,/Ainda falta/);
  // Nada é enviado nem copiado: a sugestão não vai ao campo de envio e o
  // botão de copiar só destrava para o clique manual da consultora.
  assert.equal(h.elements.get('send-content').value,'');
  assert.equal(h.elements.get('ai-generate').disabled,false);
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  // Reabrir a mesma conversa reaproveita a sugestão em cache, sem novo custo.
  h.elements.get('leads').children[0].onclick();await settle();
  assert.equal(h.aiCalls.length,1);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
});
test('clique explícito gera nova sugestão e separa mensagem do diagnóstico para revisão',async()=>{
  const h=harness();await settle();
  h.elements.get('leads').children[0].onclick();await settle();
  // A abertura já fez a varredura automática: uma chamada, sem clique.
  assert.equal(h.aiCalls.length,1);
  assert.match(h.elements.get('ai-status').textContent,/gerada automaticamente/);
  const briefing=h.elements.get('ai-briefing');
  briefing.value+=' Meu e-mail é teste@example.com.';
  briefing.listeners.input();
  h.elements.get('ai-purpose').value='followup';
  await h.elements.get('ai-generate').listeners.click();await settle();
  assert.equal(h.aiCalls.length,2);
  assert.equal(h.aiCalls[1].name,'crm-copiloto');
  assert.match(h.aiCalls[1].options.body.briefing,/Mensagem original/);
  assert.match(h.aiCalls[1].options.body.briefing,/Retome com um detalhe real da conversa/);
  assert.doesNotMatch(h.aiCalls[1].options.body.briefing,/teste@example\.com/);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.match(h.elements.get('ai-analysis').textContent,/Objetivo comercial/);
  assert.equal(h.elements.get('ai-generate').textContent,'✧ Gerar nova sugestão');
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

test('Piloto separa prospecção de Follow-up usando a última mensagem comercial',async()=>{
  const h=harness();
  const ago=days=>new Date(Date.now()-days*86400000).toISOString();
  const technical={id:'technical-prospect',display_name:'Cliente só com evento técnico',source:'zapi',
    stage:'novo',last_message_at:ago(8),commercial_message:[]};
  const builder={...technical,id:'builder-prospect',display_name:'Construtora só com evento técnico',is_builder:true};
  const commercial={id:'commercial-followup',display_name:'Conversa iniciada',source:'zapi',stage:'novo',
    last_message_at:ago(0),commercial_message:[{direction:'entrada',event_at:ago(4)}]};
  const muse={id:'qualified-followup',display_name:'Qualificação fictícia',source:'muse',stage:'novo',created_at:ago(2)};
  h.leads.splice(0,h.leads.length,technical,builder,commercial,muse);
  await settle();

  const cards=h.elements.get('today-priorities').children;
  const prospecting=cards.find(card=>card.dataset.folder==='prospeccao');
  const builders=cards.find(card=>card.dataset.folder==='construtoras');
  assert.equal(prospecting.children[1].textContent,'1');
  assert.equal(builders.children[1].textContent,'1');
  builders.onclick();
  assert.match(h.elements.get('today-queue').textContent,/Construtora só com evento técnico/);
  prospecting.onclick();
  assert.match(h.elements.get('today-queue').textContent,/Cliente só com evento técnico/);
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Conversa iniciada|Qualificação fictícia/);
  assert.equal(h.elements.get('followup-total').textContent,'2');
  assert.match(h.elements.get('fu-3').textContent,/Conversa iniciada.*Última mensagem comercial/);
  assert.match(h.elements.get('fu-24').textContent,/Qualificação fictícia.*Qualificação recebida/);
  assert.doesNotMatch(h.elements.get('followup-alert-quicklist').textContent,/evento técnico/);
  assert.match(h.elements.get('day-col-today').textContent,/Cliente só com evento técnico.*Primeiro contato pendente/);
  assert.doesNotMatch(h.elements.get('day-col-late').textContent,/evento técnico/);

  technical.commercial_message=[{direction:'saida',event_at:technical.last_message_at}];
  await h.intervals[0].cb();
  await settle();
  assert.equal(prospecting.children[1].textContent,'0');
  assert.doesNotMatch(h.elements.get('today-queue').textContent,/Cliente só com evento técnico/);
  assert.match(h.elements.get('fu-7').textContent,/Cliente só com evento técnico.*Última mensagem comercial/);
  assert.doesNotMatch(h.elements.get('day-col-today').textContent,/Cliente só com evento técnico/);
  assert.match(h.elements.get('day-col-late').textContent,/Cliente só com evento técnico.*Sem movimentação há/);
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

test('descarta resposta da IA quando chega mensagem durante a geração',async()=>{
  let finish;
  const h=harness({generate:()=>new Promise(resolve=>{finish=resolve})});
  await settle();
  // A geração em voo é a da varredura automática da abertura da conversa.
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.equal(h.elements.get('ai-generate').disabled,true);
  h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Agora prefiro outra medida',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();
  await settle();
  finish({data:{analysis:'Mensagem para WhatsApp: Segue a medida anterior.'}});
  await settle();
  assert.match(h.elements.get('ai-status').textContent,/contexto mudou/);
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.equal(h.elements.get('suggestion-use').disabled,true);
  assert.doesNotMatch(h.elements.get('suggestion-text').textContent,/medida anterior/);
});

test('fila de follow-up sugere ação por etapa e abre o objetivo correspondente no Copiloto',async()=>{
  const h=harness();
  h.leads[0].stage='proposta';
  h.leads[0].last_message_at=new Date(Date.now()-30*3600000).toISOString();
  await settle();
  const item=h.elements.get('fu-24').children[0];
  assert.match(item.textContent,/avaliar o orçamento/);
  item.listeners.click();
  await settle();
  assert.equal(h.elements.get('ai-purpose').value,'followup');
  // A varredura automática da abertura já usa o objetivo da fila.
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Retome com um detalhe real da conversa/);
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
  const briefing=h.aiCalls.at(-1).options.body.briefing;
  assert.match(briefing,/Como respondo a objeção/);
  assert.match(briefing,/Mensagem original/);
  assert.doesNotMatch(briefing,/teste@exemplo.com/);
  assert.equal(h.elements.get('ai-answer').hidden,false);
  assert.equal(h.elements.get('send-content').value,'');
});

test('dica ao vivo muda quando chega objeção no histórico sem nova consulta à IA',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  h.messages['lead-1'].push({id:'price-1',direction:'entrada',kind:'text',body:'Encontrei mais barato.',event_at:'2026-10-30T12:03:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('ai-live-tip').textContent,/objeção de preço/);
  assert.match(h.elements.get('ai-live-tip').textContent,/Última mensagem sincronizada do cliente: “Encontrei mais barato\.”/);
  // Só a varredura automática da abertura consultou a IA; a dica é local.
  assert.equal(h.aiCalls.length,1);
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
  // Os refreshes não regeram a sugestão: só a abertura consultou a IA.
  assert.equal(h.aiCalls.length,1);
});

test('objetivos comerciais orientam a IA usando o histórico da conversa',async()=>{
  const h=harness();
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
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

test('agenda abre a retomada e usa a data e ação salvas na consulta à IA',async()=>{
  const h=harness();
  Object.assign(h.leads[0],{stage:'em_atendimento',next_contact_on:'2099-12-01',next_contact_action:'Confirmar tecido escolhido'});
  await settle();
  h.elements.get('returns-upcoming').children[0].listeners.click();
  await settle();
  assert.equal(h.elements.get('ai-purpose').value,'retomada');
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

test('perfil arquiteto abre Minhas frentes sem consultar a carteira comercial',async()=>{
  const h=harness({userRole:'arquiteto'});
  await settle();
  assert.deepEqual(h.redirects,['/arquiteto-tarefas.html']);
  assert.ok(!h.requests.some(request=>request.table?.startsWith('crm_pilot_')||request.table==='architect_portfolio'||request.rpc));
  assert.equal(h.elements.get('leads').children.length,0);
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
  // Só a varredura automática da abertura consultou a IA; dica e roteiro são locais.
  assert.equal(h.aiCalls.length,1);
});

test('uma resposta pendente de outra conversa não bloqueia nem sobrescreve o Copiloto atual',async()=>{
  const pending=[];
  const h=harness({generate:()=>new Promise(resolve=>pending.push(resolve))});
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',phone:'5544999992222',stage:'novo'});
  h.messages['lead-2']=[{id:'msg-2',direction:'entrada',kind:'text',body:'Quero uma mesa.',event_at:'2026-10-30T12:01:00Z'}];
  await settle();
  // As gerações em voo são as varreduras automáticas de cada abertura.
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('ai-generate');
  await settle();
  assert.equal(button.disabled,true);
  await h.elements.get('leads').children[1].onclick();
  await settle();
  assert.equal(pending.length,2);
  // A varredura da nova conversa está em andamento: botão ocupado com ela.
  assert.equal(button.disabled,true);
  pending[0]({data:{analysis:'Mensagem para WhatsApp: Resposta antiga.'}});
  await settle();
  assert.equal(button.disabled,true);
  assert.doesNotMatch(h.elements.get('suggestion-text').textContent,/Resposta antiga/);
  pending[1]({data:{analysis:'Mensagem para WhatsApp: Vamos conversar sobre a mesa.'}});
  await settle();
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
  // Uma chamada da varredura automática da abertura + uma da pergunta.
  assert.equal(h.aiCalls.length,2);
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
  // Só a varredura automática da abertura consultou a IA; a dica é local.
  assert.equal(h.aiCalls.length,1);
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
  assert.equal(h.requests.filter(row=>row.updated).length,0);
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  assert.equal(h.leads[0].last_read_at,incoming.event_at);
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(button.hidden,true);
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(h.elements.get('today-queue').textContent,/Cliente Um.*Possível resposta pendente/);
});

test('registra a entrada comercial exibida mesmo após um evento técnico do Zappy',async()=>{
  const h=harness();
  const incoming=h.messages['lead-1'][0];
  const eventAt='2026-10-30T12:05:00Z';
  h.messages['lead-1'].push({id:'protocol-1',direction:'saida',kind:'protocol',event_at:eventAt});
  Object.assign(h.leads[0],{source:'zapi',last_message_at:eventAt,
    commercial_message:[{direction:'entrada',event_at:incoming.event_at}]});
  await settle();
  const contact=h.elements.get('leads').children[0];
  assert.match(contact.textContent,/Não lida/);
  await contact.onclick();
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  assert.equal(h.leads[0].last_read_at,incoming.event_at);
  assert.deepEqual(h.requests.find(row=>row.updated).filters,
    {id:'lead-1',last_message_at:eventAt,last_read_at:null});
  assert.equal(h.elements.get('kpi-unread').textContent,'0');
  assert.equal(button.hidden,true);
  const filter=h.elements.get('today-queue-filter');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(h.elements.get('today-queue').textContent,/Cliente Um.*Possível resposta pendente/);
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

test('leituras pendentes de conversas diferentes mantêm o botão e o status independentes',async()=>{
  const release=new Map();
  const h=harness({beforeMarkRead:id=>new Promise(resolve=>release.set(id,resolve))});
  const opening=h.messages['lead-1'][0];
  Object.assign(h.leads[0],{last_message_at:opening.event_at,crm_last_message_direction:'entrada'});
  const next={...opening,id:'msg-2',event_at:'2026-10-30T12:02:00Z',body:'Mensagem do segundo contato'};
  h.leads.push({id:'lead-2',display_name:'Segundo contato',stage:'novo',last_message_at:next.event_at,crm_last_message_direction:'entrada'});
  h.messages['lead-2']=[next];
  await settle();
  const open=id=>h.elements.get('leads').children.find(button=>button.dataset.leadId===id).onclick();
  const button=h.elements.get('mark-conversation-read');
  await open('lead-1');
  const status=h.elements.get('conversation-read-status');
  const first=button.listeners.click();
  try{
    assert.equal(button.disabled,true);
    await open('lead-2');
    assert.equal(button.hidden,false);
    assert.equal(button.disabled,false);
    const second=button.listeners.click();
    await button.listeners.click();
    assert.equal(h.requests.filter(row=>row.updated).length,2);
    release.get('lead-1')();
    await first;
    assert.equal(status.textContent,'Registrando leitura…');
    assert.equal(button.disabled,true);
    assert.equal(h.leads[0].last_read_at,opening.event_at);
    assert.equal(h.leads[1].last_read_at,undefined);
    release.get('lead-2')();
    await second;
    assert.equal(h.leads[1].last_read_at,next.event_at);
    assert.equal(button.hidden,true);
    assert.equal(status.textContent,'Leitura registrada no CRM.');
  }finally{for(const finish of release.values())finish();}
});

test('leitura simultânea em outra aba mantém o marcador mais recente',async()=>{
  const readBefore='2026-10-30T11:40:00Z';
  const readAfter='2026-10-30T12:05:00Z';
  const h=harness({beforeMarkRead(){h.leads[0].last_read_at=readAfter;}});
  const incoming=h.messages['lead-1'][0];
  Object.assign(h.leads[0],{last_message_at:incoming.event_at,last_read_at:readBefore,crm_last_message_direction:'entrada'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('mark-conversation-read');
  assert.equal(button.hidden,false);
  await button.listeners.click();
  await settle();
  const write=h.requests.find(request=>request.updated?.last_read_at);
  assert.deepEqual(write.filters,{id:'lead-1',last_message_at:incoming.event_at,last_read_at:readBefore});
  assert.equal(h.leads[0].last_read_at,readAfter);
  assert.equal(button.hidden,true);
});

test('atendidos hoje mantém o envio mesmo após o cliente responder e usa a data de Umuarama',async()=>{
  const h=harness();
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'}).format(new Date());
  const beforeMidnight=new Date(Date.parse(today+'T00:00:00-03:00')-60000).toISOString();
  h.leads.push(
    {id:'replied',display_name:'Cliente que respondeu',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[{event_at:today+'T11:00:00-03:00'}]},
    {id:'closed',display_name:'Cliente venda concluída',stage:'ganho',crm_last_message_direction:'saida',last_message_at:today+'T10:00:00-03:00',latest_outgoing:[{event_at:today+'T10:00:00-03:00'}]},
    {id:'yesterday',display_name:'Cliente enviado ontem',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[{event_at:beforeMidnight}]},
    {id:'late-confirmation',display_name:'Cliente com confirmação tardia',stage:'negociacao',crm_last_message_direction:'entrada',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[]},
    {id:'test-muse',display_name:'[TESTE MUSE] Atendimento fictício',source:'muse',stage:'negociacao',latest_outgoing:[{event_at:today+'T11:30:00-03:00'}]},
  );
  await settle();
  const filter=h.elements.get('today-queue-filter');
  filter.value='atendidos';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,2);
  assert.match(queue.textContent,/Cliente que respondeu/);
  assert.match(queue.textContent,/Cliente venda concluída/);
  assert.doesNotMatch(queue.textContent,/Cliente enviado ontem|Cliente com confirmação tardia|Atendimento fictício/);
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 2 de/);
  h.leads.push({
    id:'outgoing-without-confirmation',display_name:'Cliente com evento sem envio confirmado',
    stage:'negociacao',crm_last_message_direction:'saida',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[]
  });
  await h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 2 de/);
  assert.doesNotMatch(queue.textContent,/Cliente com evento sem envio confirmado/);
  const delayed=h.leads.find(lead=>lead.id==='late-confirmation');
  delayed.latest_outgoing=[{event_at:today+'T11:45:00-03:00'}];
  await h.intervals[0].cb();
  await settle();
  assert.match(queue.textContent,/Cliente com confirmação tardia/);
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 3 de/);
  filter.value='resposta';
  filter.listeners.change();
  assert.match(queue.textContent,/Cliente que respondeu.*Possível resposta pendente/);
  const query=h.requests.find(request=>request.table==='crm_pilot_leads');
  assert.deepEqual(query.filter,{column:'owner_consultant_id',value:'consultora-fixture'});
  assert.equal(query.embeddedFilters['latest_outgoing.source'],'eq.zapi');
  assert.equal(query.embeddedFilters['latest_outgoing.direction'],'eq.saida');
  assert.equal(query.embeddedFilters['latest_outgoing.kind'],'not.in.(protocol,reaction,unknown)');
  assert.deepEqual(query.embeddedOrders.latest_outgoing,[['event_at',false]]);
  assert.equal(query.embeddedLimits.latest_outgoing,1);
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
  // Só a varredura automática da abertura consultou a IA.
  assert.equal(h.aiCalls.length,1);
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

test('fila da consultora mede a espera pela mensagem comercial e ignora o eco técnico posterior',async()=>{
  const h=harness();
  const before=minutes=>new Date(Date.now()-minutes*60000).toISOString();
  const lead=(id,name,minutes)=>({id,display_name:name,stage:'em_atendimento',last_message_at:before(2),
    crm_last_message_direction:'entrada',commercial_message:[{direction:'entrada',event_at:before(minutes)}]});
  h.leads.push(lead('second','Segundo contato',22),lead('first','Primeiro contato',28),lead('recent','Contato recente',5),
    {...lead('technical','Somente evento técnico',40),commercial_message:[]},
    {...lead('quote','Proposta sem resposta',49*60),stage:'proposta',crm_last_message_direction:'saida',
      commercial_message:[{direction:'saida',event_at:before(49*60)}]});
  await settle();

  const filter=h.elements.get('today-queue-filter');
  filter.value='prioridade-resposta';
  filter.listeners.change();
  const queue=h.elements.get('today-queue');
  assert.equal(queue.children.length,2);
  assert.match(queue.children[0].textContent,/Primeiro contato.*28 min/);
  assert.match(queue.children[1].textContent,/Segundo contato.*22 min/);
  assert.doesNotMatch(queue.textContent,/Contato recente|Somente evento técnico/);
  filter.value='resposta';
  filter.listeners.change();
  assert.match(queue.textContent,/Contato recente.*5 min/);
  assert.doesNotMatch(queue.textContent,/Somente evento técnico/);
  filter.value='proposta-sem-resposta';
  filter.listeners.change();
  assert.match(queue.textContent,/Proposta sem resposta.*48 horas/);

  const query=h.requests.find(request=>request.table==='crm_pilot_leads');
  assert.match(query?.columns||'',/commercial_message:crm_pilot_messages\(direction,event_at\)/);
  assert.equal(query.embeddedFilters['commercial_message.source'],'eq.zapi');
  assert.equal(query.embeddedFilters['commercial_message.kind'],'not.in.(protocol,reaction,unknown)');
  assert.deepEqual(query.embeddedOrders.commercial_message,[['event_at',false],['created_at',false],['id',false]]);
  assert.equal(query.embeddedLimits.commercial_message,1);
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
  // Controle único do painel: o botão "✧ Copiloto" do topo (o antigo botão
  // fantasma no cabeçalho da conversa foi removido).
  const trigger=h.elements.get('copilot-top');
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

test('não lidas usa a entrada comercial e não confunde atividade técnica com nova leitura',async()=>{
  const h=harness();
  const base={stage:'em_atendimento',source:'zapi',last_message_at:'2026-12-19T12:06:00Z',last_read_at:'2026-12-19T11:50:00Z'};
  const commercial=(id,display_name,direction)=>({...base,id,display_name,
    commercial_message:[{direction,event_at:'2026-12-19T12:00:00Z'}]});
  const outbound=commercial('outbound','Consultor enviou','saida');
  h.leads.push(commercial('incoming','Cliente escreveu','entrada'),outbound,
    {...commercial('read','Entrada já lida','entrada'),last_read_at:'2026-12-19T12:01:00Z'},
    {...base,id:'technical',display_name:'Só evento técnico',commercial_message:[]},
    {...base,id:'legacy',display_name:'Histórico antigo',source:'simulador'});
  await settle();
  const filter=h.elements.get('today-queue-filter');
  const queue=h.elements.get('today-queue');
  filter.value='nao-lida';
  filter.listeners.change();
  assert.equal(queue.children.length,2);
  assert.match(queue.textContent,/Cliente escreveu/);
  assert.match(queue.textContent,/Histórico antigo/);
  assert.doesNotMatch(queue.textContent,/Consultor enviou|Entrada já lida|Só evento técnico/);
  assert.equal(h.elements.get('kpi-unread').textContent,'2');

  outbound.commercial_message=[{direction:'entrada',event_at:'2026-12-19T12:02:00Z'}];
  await h.intervals[0].cb();
  await settle();
  assert.equal(queue.children.length,3);
  assert.match(queue.textContent,/Consultor enviou/);
  assert.equal(h.elements.get('kpi-unread').textContent,'3');
  outbound.commercial_message[0].direction='saida';
  await h.intervals[0].cb();
  await settle();
  assert.equal(queue.children.length,2);
  assert.doesNotMatch(queue.textContent,/Consultor enviou/);
  assert.equal(h.elements.get('kpi-unread').textContent,'2');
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
  assert.equal(h.elements.get('ai-purpose').value,'resposta');
  // A varredura automática da abertura já gerou com o objetivo de responder.
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Responda primeiro à última pergunta ou solicitação pendente/);
});

test('lead Muse sem telefone e sem mensagens mostra qualificação, ordena pela entrada, bloqueia envios e o Copiloto sugere para copiar',async()=>{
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
  await buttons[0].onclick();await settle();
  const qualification=h.elements.get('muse-qualification');
  assert.equal(qualification.hidden,false);
  assert.match(qualification.textContent,/Cidade de teste.*Sofá de teste.*Sala fictícia/);
  assert.match(h.elements.get('messages').textContent,/histórico do canal ainda não está conectado/);
  assert.doesNotMatch(h.elements.get('contact-summary').textContent,/null|WhatsApp:/);
  assert.equal(h.elements.get('contact-summary').querySelectorAll('a').length,0);
  assert.equal(h.elements.get('send-panel').hidden,true);
  // O painel do Copiloto NÃO some mais nos leads da ponte (decisão do
  // Bruno, 18/12/2026): a varredura mostra a qualificação coletada e a
  // sugestão já vem gerada na abertura, pronta para copiar e enviar pelo
  // WhatsApp da consultora. O envio pelo CRM segue bloqueado.
  assert.equal(h.elements.get('copilot-scan').hidden,false);
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Pré-atendimento recebido da Muse.*Sofá de teste/);
  assert.match(h.elements.get('copilot-scan-context').textContent,/Cidade de teste.*Sofá de teste.*Sala fictícia/);
  assert.match(h.elements.get('copilot-scan-state').textContent,/histórico deste canal ainda não está conectado/);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  assert.match(h.elements.get('ai-status').textContent,/copie a mensagem/);
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.equal(h.elements.get('suggestion-use').disabled,true);
  h.elements.get('send-content').value='Texto fictício que não deve ser enviado';
  await h.elements.get('send-button').listeners.click();
  await h.elements.get('ai-generate').listeners.click();
  assert.equal(sent,0);
  assert.equal(h.aiCalls.length,2,'o botão de nova sugestão também funciona no lead da ponte');
  const previousReads=h.museCalls.length;
  h.intervals[0].cb();await settle();
  assert.equal(h.museCalls.length,previousReads+1,'Qualificação acompanha o refresh existente mesmo sem crm_messages');
  assert.equal(h.museCalls.at(-1).options.headers.Authorization,'Bearer unit-token');
  await h.elements.get('leads').children[1].onclick();await settle();
  assert.equal(qualification.hidden,true);
  assert.equal(h.elements.get('send-panel').hidden,false,'Envio legado conserva o comportamento');
});

test('supervisão exibe selo AO VIVO com o horário da última atualização a cada ciclo de 15s',async()=>{
  const h=harness({supervision:{id:'carteira-a'}});
  await settle();
  assert.equal(h.intervals.length,1);
  assert.equal(h.intervals[0].ms,15000);
  assert.match(h.elements.get('status').textContent,/Supervisão de Consultora fictícia · somente leitura/);
  assert.match(h.elements.get('sync').textContent,/● AO VIVO · Supervisão · última atualização às \d{2}:\d{2}:\d{2}/);
  await h.intervals[0].cb();await settle();
  assert.match(h.elements.get('sync').textContent,/● AO VIVO · Supervisão · última atualização às \d{2}:\d{2}:\d{2}/,'selo se renova a cada ciclo, sem recarregar a página');
});
