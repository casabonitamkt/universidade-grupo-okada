'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const html=fs.readFileSync(require('node:path').join(__dirname,'..','crm-piloto.html'),'utf8');
const inlineScripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
const js=inlineScripts.at(-1)?.[1];
assert.ok(js && js.includes('REFRESH_MS=15000'),'CRM deve conter script de atualização automática');

function harness({send,generate,clipboard,userId='consultora-fixture',userRole='consultant',builders=[],beforeMessageRead,muse,supervision,architects={},beforeArchitectRead,beforeCopilotLog,beforeSessionRead,mediaDownload,mobile=false}={}){
  const leads=[{id:'lead-1',display_name:'Cliente Um',phone:'5544999991111',stage:'novo'}];
  const messages={'lead-1':[{id:'msg-1',direction:'entrada',kind:'text',body:'Mensagem original',event_at:'2026-10-30T12:00:00Z'}]};
  const requests=[];
  const redirects=[];
  const mediaCalls=[];
  const revokedMedia=[];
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
    set src(value){this.setAttribute('src',value);}
    get src(){return this.getAttribute('src')||'';}
    removeAttribute(name){delete this.attrs[name]}
    setAttribute(name,value){this.attrs[name]=value}
    getAttribute(name){return this.attrs[name]??null}
    querySelector(tag){return this.querySelectorAll(tag)[0]??null}
    addEventListener(type,cb){this.listeners[type]=cb}
    replaceChildren(...children){
      this._text='';
      for(const child of this.children)child.parentNode=null;
      this.children=[];
      this.append(...children);
    }
    append(...children){
      this.children.push(...children);
      for(const child of children)if(child instanceof Element)child.parentNode=this;
    }
    insertBefore(child,reference){
      if(!reference){this.append(child);return;}
      const index=this.children.indexOf(reference);
      assert.ok(index>=0);
      this.children.splice(index,0,child);
      child.parentNode=this;
    }
    remove(){
      if(!this.parentNode)return;
      this.parentNode.children=this.parentNode.children.filter(child=>child!==this);
      this.parentNode=null;
    }
    replaceWith(replacement){
      const parent=this.parentNode;
      if(!parent)return;
      parent.children[parent.children.indexOf(this)]=replacement;
      replacement.parentNode=parent;
      this.parentNode=null;
    }
    pause(){}
    focus(){}
    querySelectorAll(selector){
      const parts=selector.split(',');
      return this.children.flatMap(child=>[
        ...(parts.some(part=>part.startsWith('.')
          ?child.className?.split(' ').includes(part.slice(1))
          :child.tagName===part.toUpperCase())?[child]:[]),...(child.querySelectorAll?.(selector)??[])
      ]);
    }
  }
  const elements=new Map(['status','sync','sync-light','search','filter-stage','empty-search','contact-tools','lead-stage','lead-notes','save-notes','action-status','reply-whatsapp','send-panel','send-content','send-button','send-status','leads','title','messages'].map(id=>[id,new Element('div')]));
  const imageDialog=new Element('dialog');
  imageDialog.open=false;
  imageDialog.showModal=()=>{imageDialog.open=true;};
  imageDialog.close=()=>{imageDialog.open=false;queueMicrotask(()=>imageDialog.listeners.close?.());};
  imageDialog.append(new Element('img'));
  elements.set('media-image-dialog',imageDialog);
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
    matchMedia:()=>({matches:mobile}),
    addEventListener:(type,handler)=>{windowListeners[type]=handler}};
  const navigator={onLine:true,clipboard};
  const localStorage={getItem:()=>null,removeItem:()=>{}};
  const sessionStorage={getItem:()=>null,removeItem:()=>{}};
  let onAuthChange;
  const supabase={createClient:()=>({
    auth:{getUser:async()=>({data:{user:navigator.signedOut?null:{id:userId}},error:null}),
      async getSession(){
        if(beforeSessionRead)await beforeSessionRead();
        return {data:{session:navigator.signedOut?null:{access_token:'unit-token'}},error:null};
      },
      onAuthStateChange(callback){onAuthChange=callback;}},
    functions:{invoke:async(name,options)=>{
      aiCalls.push({name,options});
      if(generate)return generate(options);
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
      const q={filter:null,orders:[],embeddedFilters:{},embeddedOrders:{},embeddedLimits:{},
        updated:null,
        select(columns){this.columns=columns;return this},
        in(column,values){this.productLeadIds=values;return this},
        ilike(){return this},
        gte(column,value){this.fromDate=value;return this},
        lt(column,value){this.toDate=value;return this},
        eq(column,value){
          if(column.includes('.'))this.embeddedFilters[column]='eq.'+value;
          else this.filter={column,value};
          return this;
        },
        not(column,operator,value){
          this.embeddedFilters[column]='not.'+operator+'.'+value;
          return this;
        },
        async insert(data){requests.push({table,data});return {error:null}},
        update(data){this.updated=data;return this},
        async single(){
          if(table!=='crm_pilot_leads'||!this.updated)throw Error('Unexpected single()');
          const lead=leads.find(l=>l.id===this.filter.value);
          if(!lead)return {data:null,error:{message:'Contato não encontrado'}};
          Object.assign(lead,this.updated);
          return {data:{...lead},error:null};
        },
        order(column,options){
          if(options?.referencedTable)(this.embeddedOrders[options.referencedTable]??=[]).push([column,options.ascending]);
          else this.orders.push([column,options?.ascending!==false]);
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
            items.sort((a,b)=>{
              for(const [column,ascending] of this.orders){
                const left=a[column],right=b[column];
                if(left===right||left==null||right==null)continue;
                const comparison=column==='id'?left.localeCompare(right):Date.parse(left)-Date.parse(right);
                if(comparison)return ascending?comparison:-comparison;
              }
              return 0;
            });
            return Promise.resolve(beforeMessageRead?.()).then(()=>({data:items.slice(0,max),error:null}));
          }
          throw new Error('Tabela não esperada: '+table);
        }};
      return q;
    }
  })};
  const context={supabase,document,window,navigator,localStorage,sessionStorage,AbortController,
    URL:{createObjectURL:blob=>blob.fixtureUrl??'blob:media-test',revokeObjectURL:url=>revokedMedia.push(url)},
    crypto:{randomUUID:()=>require('node:crypto').randomUUID()},
    fetch:async(path,options)=>{if(String(path).startsWith('/api/crm-media?')){
      mediaCalls.push(String(path));
      return mediaDownload?mediaDownload(new URL(path,'https://crm.test').searchParams.get('message_id'),options.signal):{ok:true,blob:async()=>({size:64})};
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
  return {elements,leads,messages,requests,redirects,intervals,document,documentListeners,windowListeners,mediaCalls,revokedMedia,aiCalls,museCalls,navigator,copilotOutcomes,
    authChange:(event,session)=>{navigator.signedOut=!session;onAuthChange?.(event,session);}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('trocar de conversa enquanto a sessão carrega cancela a análise do Copiloto antes da requisição',async()=>{
  let releaseSession;
  let holdNextSession=false;
  const waitingSession=new Promise(resolve=>{releaseSession=resolve});
  const h=harness({beforeSessionRead:()=>{
    if(!holdNextSession)return;
    holdNextSession=false;
    return waitingSession;
  }});
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',stage:'novo'});
  h.messages['lead-2']=[{...h.messages['lead-1'][0],id:'other-message',body:'Histórico exclusivo do segundo contato'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('copilot-closing-run');
  holdNextSession=true;
  const pending=button.listeners.click();
  await h.elements.get('leads').children[1].onclick();
  releaseSession();
  await pending;
  assert.deepEqual(h.aiCalls.filter(call=>call.options.body.action==='fechamento'),[]);
  assert.equal(h.elements.get('copilot-closing-status').textContent,'');
});

test('análise atrasada de outro contato não ocupa o painel nem libera a análise atual',async()=>{
  const finish=new Map();
  const h=harness({generate:({body})=>body.action==='fechamento'
    ? new Promise(resolve=>finish.set(body.lead_id,resolve))
    : {data:{analysis:'Orientação fictícia'},error:null}});
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',stage:'novo'});
  h.messages['lead-2']=[{...h.messages['lead-1'][0],id:'other-message',body:'Histórico exclusivo do segundo contato'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('copilot-closing-run');
  const first=button.listeners.click();
  await settle();
  await h.elements.get('leads').children[1].onclick();
  const second=button.listeners.click();
  await settle();
  const calls=h.aiCalls.filter(call=>call.options.body.action==='fechamento');
  assert.deepEqual(calls.map(call=>call.options.body.lead_id),['lead-1','lead-2']);
  assert.doesNotMatch(calls[0].options.body.briefing,/Histórico exclusivo do segundo contato/);
  assert.match(calls[1].options.body.briefing,/Histórico exclusivo do segundo contato/);

  const reply=(summary,preserved_changes=false)=>({data:{summary,score:90,obtained_points:90,applicable_points:100,saved:true,preserved_changes},error:null});
  finish.get('lead-1')(reply('Conclusão do primeiro contato'));
  await first;
  const result=h.elements.get('copilot-closing-result');
  assert.equal(result.hidden,true);
  assert.equal(button.disabled,true);
  assert.equal(h.elements.get('copilot-closing-status').textContent,'Analisando o atendimento…');
  finish.get('lead-2')(reply('Conclusão do segundo contato',true));
  await second;
  assert.equal(result.hidden,false);
  assert.match(result.textContent,/Conclusão do segundo contato/);
  assert.match(result.textContent,/preservou as alterações/);
  assert.doesNotMatch(result.textContent,/Conclusão do primeiro contato/);
  assert.equal(button.disabled,false);
});

test('fechamento aguarda o histórico comercial e habilita após sincronizar um vídeo',async()=>{
  let releaseHistory;
  const waitingHistory=new Promise(resolve=>{releaseHistory=resolve});
  const h=harness({
    beforeMessageRead:()=>waitingHistory,
    generate:()=>({data:{summary:'Análise fictícia',score:85,obtained_points:85,applicable_points:100,saved:true},error:null}),
  });
  h.leads[0].source='zapi';
  h.messages['lead-1']=[{id:'protocol',direction:'saida',kind:'protocol',event_at:'2026-10-30T12:00:00Z'}];
  await settle();
  const opening=h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('copilot-closing-run');
  const status=h.elements.get('copilot-closing-status');
  assert.equal(button.disabled,true);
  await button.listeners.click();
  assert.equal(h.aiCalls.length,0);
  releaseHistory();
  await opening;
  assert.equal(button.disabled,true);
  assert.match(status.textContent,/histórico comercial/);
  await button.listeners.click();
  assert.equal(h.aiCalls.length,0);

  h.messages['lead-1'].push({
    id:'video',direction:'entrada',kind:'video',body:'Vídeo fictício do ambiente',event_at:'2026-10-30T12:05:00Z',
  });
  await h.intervals[0].cb();
  await settle();
  assert.equal(button.disabled,false);
  assert.equal(status.textContent,'');
  assert.equal(h.aiCalls.length,0);
  await button.listeners.click();
  assert.equal(h.aiCalls.length,1);
  const request=h.aiCalls[0].options.body;
  assert.equal(request.action,'fechamento');
  assert.equal(request.lead_id,'lead-1');
  assert.match(request.briefing,/Vídeo fictício do ambiente/);
});

test('atualizar o histórico não libera novo fechamento enquanto a análise está pendente',async()=>{
  let releaseClosing;
  const waitingClosing=new Promise(resolve=>{releaseClosing=resolve});
  const h=harness({generate:({body})=>body.action==='fechamento'
    ? waitingClosing
    : {data:{analysis:'Orientação fictícia'},error:null}});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const button=h.elements.get('copilot-closing-run');
  const pending=button.listeners.click();
  await settle();
  h.messages['lead-1'].push({id:'new-message',kind:'text',direction:'entrada',body:'Nova mensagem fictícia',event_at:'2026-10-30T12:01:00Z'});
  await h.intervals[0].cb();
  await settle();
  assert.equal(button.disabled,true);
  await button.listeners.click();
  assert.equal(h.aiCalls.filter(call=>call.options.body.action==='fechamento').length,1);
  releaseClosing({data:{summary:'Análise fictícia',score:90,obtained_points:90,applicable_points:100,saved:true},error:null});
  await pending;
  assert.equal(button.disabled,false);
});

for(const [name,hasReply] of [['mede até a resposta comercial',true],['deixa o tempo em aberto sem resposta comercial',false]]){
  test(`fechamento ${name} ao ignorar reações, protocolo e formato desconhecido`,async()=>{
    const h=harness({generate:({body})=>({data:body.action==='fechamento'
      ? {score:90,obtained_points:90,applicable_points:100,saved:true}
      : {analysis:'Orientação fictícia'},error:null})});
    h.messages['lead-1']=[
      {id:'reaction',kind:'reaction',direction:'entrada',body:'',event_at:'2026-10-30T11:45:00Z'},
      {id:'question',kind:'text',direction:'entrada',body:'Pergunta fictícia',event_at:'2026-10-30T12:00:00Z'},
      {id:'receipt',kind:'protocol',direction:'saida',body:'',event_at:'2026-10-30T12:02:00Z'},
      {id:'unknown',kind:'unknown',direction:'saida',body:'',event_at:'2026-10-30T12:04:00Z'},
    ];
    if(hasReply)h.messages['lead-1'].push({id:'reply',kind:'audio',direction:'saida',body:'',event_at:'2026-10-30T12:35:00Z'});
    await settle();
    await h.elements.get('leads').children[0].onclick();
    await h.elements.get('copilot-closing-run').listeners.click();
    const request=h.aiCalls.find(call=>call.options.body.action==='fechamento');
    assert.ok(request);
    const timing=request.options.body.timing;
    if(hasReply)assert.deepEqual({...timing},{count:1,avg_minutes:35,max_minutes:35});
    else assert.equal(timing,null);
  });
}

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

test('evento sem formato identificado orienta a conferir a conversa, sem anunciar um arquivo',async()=>{
  const h=harness();
  const event={id:'msg-unknown',direction:'saida',kind:'unknown',body:'',event_at:'2026-10-30T12:01:00Z'};
  h.messages['lead-1'].push(event);
  await settle();
  await h.elements.get('leads').children[0].onclick();
  const messages=h.elements.get('messages');
  assert.match(messages.children[0].textContent,/Mensagem original/);
  assert.match(messages.children[1].textContent,/Mensagem com formato não identificado/);
  assert.doesNotMatch(messages.children[1].textContent,/Arquivo disponível|Abrir mídia/);
  assert.match(messages.children[1].textContent,/Confira a conversa no WhatsApp/);
  assert.deepEqual(h.mediaCalls,[]);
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

test('o histórico e o contexto do Copiloto mostram a direção da mídia',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'video-saida',direction:'saida',kind:'video',body:'Vídeo fictício da peça',
      event_at:'2026-10-30T13:00:00Z'},
    {id:'video-entrada',direction:'entrada',kind:'video',body:'Vídeo fictício do ambiente',
      event_at:'2026-10-30T13:01:00Z'},
    {id:'foto-saida',direction:'saida',kind:'image',body:'Foto fictícia da opção',
      event_at:'2026-10-30T13:02:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();

  const [sentVideo,receivedVideo,sentPhoto]=h.elements.get('messages').children;
  assert.match(sentVideo.textContent,/Consultor.*Vídeo enviado/s);
  assert.match(receivedVideo.textContent,/Cliente.*Vídeo recebido/s);
  assert.match(sentPhoto.textContent,/Consultor.*Imagem enviada/s);
  assert.equal(h.aiCalls.length,1);
  const briefing=h.aiCalls[0].options.body.briefing;
  assert.match(briefing,/Consultor \[[^\n]+\]: 🎬 Vídeo enviado/);
  assert.match(briefing,/Cliente \[[^\n]+\]: 🎬 Vídeo recebido/);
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
    assert.ok(message.querySelector('video'));
    assert.equal(message.children.find(node=>node.className==='media-open').hidden,true);
    assert.doesNotMatch(message.textContent,/AbortError/);
  }finally{for(const item of pending)item.resolve(success);}
});

test('Piloto permite reabrir vídeos ao voltar à conversa preservada pelo navegador',async()=>{
  const pending=[];
  let downloads=0;
  const success=fixtureUrl=>({ok:true,blob:async()=>({size:64,type:'video/mp4',fixtureUrl})});
  const h=harness({mediaDownload(id,signal){
    downloads++;
    if(id==='video-pendente'&&downloads<=2)return new Promise(resolve=>pending.push({resolve,signal}));
    return success('blob:video-'+downloads);
  }});
  h.messages['lead-1']=[
    {id:'msg-texto',direction:'entrada',kind:'text',body:'Mensagem preservada',event_at:'2026-10-30T12:00:00Z'},
    {id:'video-aberto',direction:'entrada',kind:'video',body:'Legenda do vídeo',event_at:'2026-10-30T12:01:00Z'},
    {id:'video-pendente',direction:'entrada',kind:'video',event_at:'2026-10-30T12:02:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const [text,oldCard]=thread.children;
  const player=oldCard.querySelector('video');
  let pauses=0;
  player.pause=()=>pauses++;
  const draft=h.elements.get('send-content');
  draft.value='Rascunho preservado';

  try{
    assert.equal(downloads,2);
    assert.equal(pending.length,1);
    h.windowListeners.pagehide({persisted:true});
    assert.equal(pauses,1);
    assert.equal(pending[0].signal.aborted,true);
    assert.equal(h.revokedMedia.length,1);
    h.windowListeners.focus();
    await settle();
    assert.equal(downloads,2);
    const [restoredText,restoredVideo,restoredPending]=thread.children;
    assert.equal(restoredText,text);
    assert.equal(draft.value,'Rascunho preservado');
    assert.equal(restoredVideo.querySelector('video'),null,'O vídeo anterior apontava para um arquivo já revogado.');
    assert.match(restoredVideo.textContent,/Legenda do vídeo/);
    for(const card of [restoredVideo,restoredPending]){
      const button=card.querySelector('.media-open');
      assert.equal(button.hidden,false);
      assert.ok(!button.disabled);
      assert.equal(button.textContent,'Abrir vídeo');
      await button.onclick();
      assert.ok(card.querySelector('video'));
    }
    pending[0].resolve(success('blob:video-obsoleto'));
    await settle();
    assert.equal(restoredPending.querySelector('video').src,'blob:video-4');
    assert.equal(downloads,4);
  }finally{for(const item of pending)item.resolve(success('blob:limpeza'));}
});

test('resposta comercial atrasada atualiza os indicadores sem substituir o vídeo aberto',async()=>{
  const h=harness();
  const now=Date.now(),ago=hours=>new Date(now-hours*3600000).toISOString();
  const previous=ago(8*24),technical=ago(0.25),reply=ago(1);
  const lead=h.leads[0];
  Object.assign(lead,{source:'zapi',stage:'proposta',last_message_at:technical,last_read_at:previous,
    commercial_message:[{direction:'saida',event_at:previous}]});
  h.messages[lead.id]=[
    {id:'video',direction:'saida',kind:'video',body:'Vídeo fictício',event_at:previous},
    {id:'technical',direction:'entrada',kind:'protocol',body:'',event_at:technical}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const player=thread.querySelector('video');
  let pauses=0;
  player.pause=()=>pauses++;
  assert.equal(h.elements.get('followup-home-168').textContent,'1');
  assert.equal(h.elements.get('kpi-unread').textContent,'0');

  lead.commercial_message=[{direction:'entrada',event_at:reply}];
  h.messages[lead.id].push({id:'late-reply',direction:'entrada',kind:'text',body:'Resposta fictícia',event_at:reply});
  h.intervals[0].cb();
  await settle();

  assert.equal(h.elements.get('followup-home-168').textContent,'0');
  assert.equal(h.elements.get('kpi-unread').textContent,'1');
  assert.deepEqual(thread.children.map(card=>card.dataset.messageId),['video','late-reply','technical']);
  assert.equal(thread.querySelector('video'),player);
  assert.equal(pauses,0);
  assert.equal(h.mediaCalls.length,1);
});

test('nova tentativa de abrir vídeo substitui a falha anterior e limpa o aviso quando carrega',async()=>{
  const responses=[
    {ok:false,status:502,json:async()=>({error:'provider_download_unavailable'})},
    {ok:false,status:503,json:async()=>({error:'media_temporarily_unavailable'})},
    {ok:true,blob:async()=>({size:64,type:'video/mp4'})}
  ];
  const h=harness({mediaDownload(){return responses.shift();}});
  h.messages['lead-1']=[{id:'video-ficticio',direction:'entrada',kind:'video',event_at:'2026-10-30T12:00:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const message=h.elements.get('messages').children[0];
  const button=message.querySelector('.media-open');
  assert.match(message.querySelector('.media-error').textContent,/Zappy/);
  assert.equal(button.hidden,false);
  button.onclick();
  await settle();
  assert.equal(message.querySelectorAll('.media-error').length,1);
  assert.match(message.querySelector('.media-error').textContent,/503/);
  button.onclick();
  await settle();
  assert.equal(message.querySelectorAll('.media-error').filter(notice=>!notice.hidden).length,0);
  assert.ok(message.querySelector('video'));
  assert.equal(button.hidden,true);
  assert.equal(h.mediaCalls.length,3);
});

test('resposta de um cartão de vídeo removido não toma o lugar do arquivo atual',async()=>{
  let finishOldDownload;
  const oldDownload=new Promise(resolve=>{finishOldDownload=resolve});
  const videoResponse=fixtureUrl=>({ok:true,blob:async()=>({size:64,type:'video/mp4',fixtureUrl})});
  const responses=[oldDownload,videoResponse('blob:video-atual')];
  const h=harness({mediaDownload(){return responses.shift();}});
  const video={id:'video-ficticio',direction:'saida',kind:'video',event_at:'2026-10-30T12:00:00Z'};
  h.messages['lead-1']=[video];
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',stage:'novo'});
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.equal(h.mediaCalls.length,1);
  const thread=h.elements.get('messages');
  const previousButton=thread.querySelector('.media-open');
  try{
    video.event_at='2026-10-30T11:59:00Z';
    await h.intervals[0].cb();
    previousButton.isConnected=false;
    await settle();
    assert.equal(h.mediaCalls.length,2);
    assert.equal(thread.querySelector('video').src,'blob:video-atual');
  }finally{
    finishOldDownload(videoResponse('blob:video-antigo'));
  }
  await settle();

  video.body='Legenda confirmada';
  await h.intervals[0].cb();
  await settle();
  assert.equal(h.mediaCalls.length,2);
  assert.equal(thread.querySelector('video').src,'blob:video-atual');
  await h.elements.get('leads').children[1].onclick();
  assert.deepEqual(h.revokedMedia,['blob:video-atual']);
});

test('foto ampliada fecha e libera a mídia quando o contato deixa a carteira',async()=>{
  const h=harness();
  h.messages['lead-1']=[{id:'photo-fixture',direction:'entrada',kind:'image',event_at:'2026-10-30T12:00:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const dialog=h.elements.get('media-image-dialog');
  const image=dialog.querySelector('img');
  const expand=h.elements.get('messages').querySelectorAll('button').find(element=>element.className==='media-image-button');
  assert.ok(expand);
  expand.listeners.click();
  assert.equal(dialog.open,true);
  assert.equal(image.getAttribute('src'),'blob:media-test');

  dialog.close();
  await settle();
  assert.equal(image.getAttribute('src'),null);
  assert.deepEqual(h.revokedMedia,[]);
  expand.listeners.click();
  h.leads.length=0;
  await h.intervals[0].cb();
  await settle();
  assert.equal(dialog.open,false);
  assert.equal(image.getAttribute('src'),null);
  assert.deepEqual(h.revokedMedia,['blob:media-test']);
});

test('pausa o áudio e o vídeo antes de substituir a conversa do consultor',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'audio-old',direction:'entrada',kind:'audio',event_at:'2026-10-30T12:00:00Z'},
    {id:'video-old',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'}
  ];
  h.leads.push({id:'lead-2',display_name:'Cliente Dois',stage:'novo'});
  h.messages['lead-2']=[{id:'message-new',direction:'entrada',kind:'text',body:'Nova conversa',event_at:'2026-10-30T12:02:00Z'}];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();

  const thread=h.elements.get('messages');
  const players=thread.querySelectorAll('audio,video');
  assert.deepEqual(players.map(player=>player.tagName),['AUDIO','VIDEO']);
  const paused=[];
  for(const player of players){
    player.pause=()=>{
      assert.ok(thread.querySelectorAll('audio,video').includes(player));
      paused.push(player.tagName);
    };
  }

  await h.elements.get('leads').children[1].onclick();
  assert.deepEqual(paused,['AUDIO','VIDEO']);
  assert.match(thread.textContent,/Nova conversa/);
  assert.equal(thread.querySelectorAll('audio,video').length,0);
});

test('consultor ouve uma mídia por vez na mesma conversa',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'audio-atual',direction:'entrada',kind:'audio',event_at:'2026-10-30T12:00:00Z'},
    {id:'video-atual',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();

  const [audio,video]=h.elements.get('messages').querySelectorAll('audio,video');
  const play=player=>{player.paused=false;player.listeners.play?.()};
  for(const player of [audio,video]){
    player.paused=true;
    player.pause=()=>{player.paused=true};
  }
  play(audio);
  audio.currentTime=1;
  play(video);
  assert.equal(audio.paused,true);
  assert.equal(audio.currentTime,1);
  assert.equal(video.paused,false);
  play(audio);
  assert.equal(video.paused,true);
  assert.equal(audio.paused,false);
  video.listeners.play?.();
  assert.equal(audio.paused,false,'Um evento atrasado de um player pausado não interrompe o atual');
  assert.equal(h.mediaCalls.length,2);
});

test('consultor pausa o vídeo ao voltar à lista ou sair para outra tela',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'video-atual',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'}
  ];
  await settle();
  const contact=h.elements.get('leads').children[0];
  await contact.onclick();
  await settle();
  const thread=h.elements.get('messages');
  const player=thread.querySelector('video');
  assert.ok(player);
  let pauses=0;
  player.pause=()=>{pauses++};

  h.elements.get('back-to-contact-list').listeners.click();
  assert.equal(h.elements.get('conversation-layout').dataset.mobileThread,'false');
  assert.equal(pauses,1,'Voltar à lista pausa a conversa antes de ocultá-la');
  assert.equal(thread.querySelector('video'),player);
  await contact.onclick();
  h.elements.get('prospecting-nav').listeners.click();
  assert.equal(h.elements.get('conversation-layout').hidden,true);
  assert.equal(pauses,2,'Navegar para a carteira pausa o mesmo vídeo');
  assert.equal(thread.querySelector('video'),player);
});

test('consultor pausa a mídia removida quando o histórico muda e mantém o player ao acrescentar uma mensagem',async()=>{
  const h=harness();
  const video={id:'video-antigo',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'};
  const next={id:'mensagem-nova',direction:'entrada',kind:'text',body:'Mensagem nova',event_at:'2026-10-30T12:02:00Z'};
  h.messages['lead-1']=[video];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const player=thread.querySelector('video');
  assert.ok(player);
  let pauses=0;
  player.pause=()=>{
    assert.equal(thread.querySelector('video'),player);
    pauses++;
  };

  const downloads=h.mediaCalls.length;
  video.body='Legenda confirmada depois do vídeo.';
  await h.intervals[0].cb();
  await settle();
  assert.match(thread.textContent,/Legenda confirmada depois do vídeo/);
  assert.equal(thread.querySelector('video'),player,'Atualizar a legenda deve manter o mesmo player');
  assert.equal(pauses,0);
  assert.equal(h.mediaCalls.length,downloads);

  video.body='Medidas atualizadas na legenda.';
  h.messages['lead-1'].push(next);
  await h.intervals[0].cb();
  await settle();
  assert.equal(thread.querySelector('video'),player);
  assert.equal(pauses,0);
  assert.match(thread.textContent,/Medidas atualizadas na legenda/);
  assert.match(thread.textContent,/Mensagem nova/);
  assert.equal(h.mediaCalls.length,downloads);

  h.messages['lead-1']=[next];
  await h.intervals[0].cb();
  await settle();
  assert.equal(pauses,1);
  assert.equal(thread.querySelector('video'),null);
  assert.match(thread.textContent,/Mensagem nova/);
});

test('a legenda confirmada de uma foto preserva os players e a prévia do anexo',async()=>{
  const h=harness();
  const photo={id:'foto-eco',kind:'image',direction:'saida',media_name:'foto-ficticia.jpg',
    body:'',event_at:'2026-10-30T12:03:00Z'};
  h.messages['lead-1']=[
    {id:'audio-1',direction:'entrada',kind:'audio',event_at:'2026-10-30T12:01:00Z'},
    {id:'video-1',direction:'entrada',kind:'video',event_at:'2026-10-30T12:02:00Z'},
    photo
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const audio=thread.querySelector('audio'),video=thread.querySelector('video'),preview=thread.querySelector('img');
  assert.ok(audio&&video&&preview);
  let pauses=0;
  audio.pause=video.pause=()=>{pauses++};

  photo.body='Legenda da foto confirmada no eco';
  await h.intervals[0].cb();
  await settle();

  assert.match(thread.children[2].textContent,/Legenda da foto confirmada no eco/);
  assert.equal(thread.querySelector('audio'),audio,'O player de áudio deve ser preservado.');
  assert.equal(thread.querySelector('video'),video,'O player de vídeo deve ser preservado.');
  assert.equal(thread.querySelector('img'),preview,'A prévia da foto deve ser preservada.');
  assert.equal(pauses,0);
  assert.equal(h.mediaCalls.length,3);
});

test('preserva o vídeo que permanece no histórico ao chegar a mensagem 201',async()=>{
  const h=harness();
  const start=Date.parse('2026-10-30T12:00:00Z');
  const message=(id,kind,offset)=>({id,kind,direction:'entrada',body:kind==='text'?'Mensagem fictícia '+id:'',
    event_at:new Date(start+offset*1000).toISOString()});
  h.messages['lead-1']=[message('audio-antigo','audio',0),
    ...Array.from({length:198},(_,index)=>message('texto-'+(index+1),'text',index+1)),
    message('video-atual','video',199)];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const audio=thread.querySelector('audio');
  const video=thread.querySelector('video');
  assert.ok(audio&&video);
  let audioPauses=0,videoPauses=0;
  audio.pause=()=>{audioPauses++};
  video.pause=()=>{videoPauses++};
  const downloads=h.mediaCalls.length;

  h.messages['lead-1'].push(message('nova','text',200));
  await h.intervals[0].cb();
  await settle();
  assert.equal(thread.children.length,200);
  assert.equal(thread.children[0].dataset.messageId,'texto-1');
  assert.equal(thread.children.at(-1).dataset.messageId,'nova');
  assert.equal(thread.querySelector('video'),video);
  assert.equal(videoPauses,0);
  assert.equal(thread.querySelector('audio'),null);
  assert.equal(audioPauses,1);
  assert.equal(h.mediaCalls.length,downloads);
});

test('preserva o vídeo quando o eco da Zappy completa o texto em outro cartão',async()=>{
  const h=harness();
  const echo={id:'eco-ficticio',direction:'saida',kind:'unknown',event_at:'2026-10-30T12:02:00Z'};
  h.messages['lead-1']=[
    {id:'video-atual',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'},
    echo
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();

  const thread=h.elements.get('messages');
  const video=thread.querySelector('video');
  assert.ok(video);
  assert.match(thread.textContent,/Mensagem com formato não identificado/);
  let pauses=0;
  video.pause=()=>{pauses++};
  const downloads=h.mediaCalls.length;

  Object.assign(echo,{kind:'text',body:'Texto fictício confirmado pelo aplicativo.'});
  await h.intervals[0].cb();
  await settle();

  assert.match(thread.textContent,/Texto fictício confirmado pelo aplicativo/);
  assert.doesNotMatch(thread.textContent,/Mensagem com formato não identificado/);
  assert.equal(thread.querySelector('video'),video,'Completar o eco deve preservar o player existente.');
  assert.equal(pauses,0);
  assert.equal(h.mediaCalls.length,downloads);
});

test('preserva o vídeo em reprodução quando outro cartão vira um vídeo confirmado',async()=>{
  const h=harness();
  const echo={id:'eco-de-video',direction:'saida',kind:'unknown',event_at:'2026-10-30T12:02:00Z'};
  h.messages['lead-1']=[
    {id:'video-atual',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'},
    echo
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const initial=thread.children[0];
  const video=initial.querySelector('video');
  assert.ok(video);
  assert.match(thread.children[1].textContent,/Mensagem com formato não identificado/);
  let pauses=0;
  video.pause=()=>{pauses++};

  Object.assign(echo,{kind:'video',media_name:'confirmado.mp4',body:'Legenda fictícia confirmada.'});
  await h.intervals[0].cb();
  await settle();

  assert.equal(thread.children[0],initial,'Só o cartão confirmado deve ser substituído.');
  assert.equal(thread.children[0].querySelector('video'),video);
  assert.equal(pauses,0);
  assert.equal(thread.children[1].dataset.messageId,echo.id);
  assert.match(thread.children[1].textContent,/confirmado\.mp4.*Legenda fictícia/s);
  assert.ok(thread.children[1].querySelector('video'));
  assert.equal(thread.children.length,2);
  assert.deepEqual(h.mediaCalls.map(url=>new URL(url,'https://fixture.invalid').searchParams.get('message_id')),
    ['video-atual','eco-de-video']);
});

test('preserva áudio e vídeo quando uma mensagem atrasada entra no meio do histórico',async()=>{
  const h=harness();
  h.messages['lead-1']=[
    {id:'audio-1',direction:'entrada',kind:'audio',event_at:'2026-10-30T12:00:00Z'},
    {id:'video-1',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'},
    {id:'text-1',direction:'saida',kind:'text',body:'Mensagem posterior',event_at:'2026-10-30T12:03:00Z'}
  ];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const audio=thread.querySelector('audio'),video=thread.querySelector('video');
  assert.ok(audio&&video);
  let pauses=0;
  audio.pause=video.pause=()=>{pauses++};

  h.messages['lead-1'].push({id:'late',direction:'entrada',kind:'text',
    body:'Mensagem atrasada',event_at:'2026-10-30T12:02:00Z'});
  await h.intervals[0].cb();
  await settle();

  assert.deepEqual(thread.children.map(card=>card.dataset.messageId),['audio-1','video-1','late','text-1']);
  assert.equal(thread.querySelector('audio'),audio,'O player de áudio deve permanecer no histórico.');
  assert.equal(thread.querySelector('video'),video,'O player de vídeo deve permanecer no histórico.');
  assert.equal(pauses,0);
  assert.equal(h.mediaCalls.length,2);
});

test('histórico desempata mensagens simultâneas pela gravação e preserva o player na atualização',async()=>{
  const h=harness();
  const event_at='2026-12-24T15:00:00Z';
  const events=[
    {id:'z-texto',kind:'text',direction:'entrada',body:'Cliente voltou a escrever',event_at,created_at:'2026-12-24T15:00:00.800Z'},
    {id:'a-texto',kind:'text',direction:'saida',body:'Consultor respondeu',event_at,created_at:'2026-12-24T15:00:00.800Z'},
    {id:'m-video',kind:'video',direction:'entrada',event_at,created_at:'2026-12-24T15:00:00.100Z'},
  ];
  h.messages['lead-1']=events;
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages');
  const player=thread.querySelector('video');
  assert.ok(player);
  let pauses=0;
  player.pause=()=>{pauses++};
  const ids=()=>thread.children.map(card=>card.dataset.messageId);
  assert.deepEqual(ids(),['m-video','a-texto','z-texto']);

  events.reverse();
  await h.intervals[0].cb();
  await settle();

  assert.deepEqual(ids(),['m-video','a-texto','z-texto']);
  assert.equal(thread.querySelector('video'),player);
  assert.equal(pauses,0);
});

test('atualização restaura a mídia quando a consulta volta com o mesmo histórico',async()=>{
  let historyUnavailable=false;
  const h=harness({beforeMessageRead:()=>{
    if(historyUnavailable)throw Error('Histórico fictício indisponível');
  }});
  h.messages['lead-1']=[{id:'video-1',direction:'entrada',kind:'video',event_at:'2026-10-30T12:01:00Z'}];
  await settle();
  const open=()=>h.elements.get('leads').children[0].onclick();
  const thread=h.elements.get('messages');
  const sync=h.elements.get('sync');

  await open();
  await settle();
  const player=thread.querySelector('video');
  assert.ok(player);

  historyUnavailable=true;
  await open();
  assert.match(sync.textContent,/Falha ao consultar a conversa/);
  assert.match(thread.textContent,/Falha ao carregar mensagens/);
  assert.equal(thread.querySelector('video'),null);

  historyUnavailable=false;
  await h.intervals[0].cb();
  await settle();
  assert.equal(thread.querySelectorAll('video').length,1,'a atualização deve restaurar o vídeo');
  assert.notEqual(thread.querySelector('video'),player);
  assert.match(sync.textContent,/Atualização automática/);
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
  const findImageButton=card=>card.children.flatMap(node=>[node,...node.querySelectorAll('button')])
    .find(node=>node.attrs['aria-label']==='Ampliar foto');
  const imageButton=findImageButton(items[1]);
  const image=imageButton?.querySelector('img');
  assert.ok(image,'Foto deve ficar visível na conversa e permitir ampliação');
  const audio=items[2].children.map(n=>n.querySelector('audio')).find(Boolean);
  assert.ok(audio,'Áudio deve aparecer sem clique');
  assert.equal(audio.controls,true,'Áudio precisa ter controle de reprodução');
  assert.equal(h.mediaCalls.length,2,'Cada mídia deve ser baixada uma vez');
  h.intervals[0].cb();await settle();
  assert.equal(h.mediaCalls.length,2,'Atualização não deve baixar a mesma mídia novamente');
  assert.equal(findImageButton(h.elements.get('messages').children[1]),imageButton);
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
    {id:'test-zappy',source:'zapi',display_name:'Contato da Zappy',is_test:true,stage:'novo'},
    {id:'legacy-test',source:'muse',display_name:'[TESTE MUSE] Contato de teste antigo',stage:'novo'}
  );
  await settle();
  assert.equal(h.elements.get('result-total').textContent,'1');
  const conversations=h.elements.get('leads').textContent;
  assert.match(conversations,/Contato marcado para teste.*TESTE FICTÍCIO/);
  assert.match(conversations,/Contato do simulador.*TESTE FICTÍCIO/);
  assert.match(conversations,/Contato da Zappy.*TESTE FICTÍCIO/);
  assert.match(conversations,/Contato de teste antigo.*TESTE FICTÍCIO/);
});
test('atualização do Piloto reflete a marca de teste da Zappy nos indicadores e na conversa',async()=>{
  const h=harness();
  const lead=h.leads[0];
  Object.assign(lead,{source:'zapi',is_test:false});
  const conversation=()=>h.elements.get('leads').children.find(button=>button.dataset.leadId===lead.id);
  await settle();
  assert.equal(h.elements.get('result-total').textContent,'1');
  assert.doesNotMatch(conversation().textContent,/TESTE FICTÍCIO/);

  lead.is_test=true;
  await h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('result-total').textContent,'0');
  assert.equal(h.elements.get('kpi-active').textContent,'0');
  assert.match(conversation().textContent,/TESTE FICTÍCIO/);
  await conversation().onclick();
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);

  lead.is_test=false;
  await h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('result-total').textContent,'1');
  assert.equal(h.elements.get('kpi-active').textContent,'1');
  assert.doesNotMatch(conversation().textContent,/TESTE FICTÍCIO/);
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
test('Copiloto da Zappy aguarda histórico comercial antes de gerar automaticamente',async()=>{
  const h=harness();
  h.leads[0].source='zapi';
  h.messages['lead-1']=[];
  await settle();
  const openConversation=()=>h.elements.get('leads').children[0].onclick();

  await openConversation();
  await settle();
  assert.equal(h.aiCalls.length,0,'a abertura sem histórico não deve consultar a IA');
  assert.match(h.elements.get('ai-status').textContent,/Aguardando mensagens sincronizadas/);

  h.messages['lead-1'].push({id:'protocol-1',direction:'entrada',kind:'protocol',event_at:'2026-10-30T12:00:00Z'});
  await openConversation();
  await settle();
  assert.equal(h.aiCalls.length,0,'eventos técnicos não bastam para gerar a sugestão');

  h.messages['lead-1'].push({id:'msg-1',direction:'entrada',kind:'text',body:'Gostaria de um sofá para a sala.',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();
  await settle();
  assert.equal(h.aiCalls.length,0,'a sincronização em segundo plano não deve consultar a IA');

  await openConversation();
  await settle();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Gostaria de um sofá para a sala/);
  assert.match(h.elements.get('ai-status').textContent,/gerada automaticamente/);

  await openConversation();
  await settle();
  assert.equal(h.aiCalls.length,1,'a reabertura reaproveita a sugestão já gerada');
});

test('Copiloto mantém a sugestão da Zappy após eventos técnicos e descarta após texto confirmado',async()=>{
  const h=harness();
  h.leads[0].source='zapi';
  h.messages['lead-1'][0].body='Achei caro para o sofá que estou procurando.';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const suggestion=h.elements.get('suggestion-text').textContent;
  const briefing=h.elements.get('ai-briefing').value;
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.match(h.elements.get('ai-live-tip').textContent,/objeção de preço/);

  const echo={id:'eco-late',direction:'saida',kind:'unknown',event_at:'2026-10-30T12:03:00Z'};
  h.messages['lead-1'].push(
    {id:'reaction',direction:'entrada',kind:'reaction',event_at:'2026-10-30T12:01:00Z'},
    {id:'protocol',direction:'saida',kind:'protocol',event_at:'2026-10-30T12:02:00Z'},
    echo
  );
  await h.intervals[0].cb();
  await settle();

  assert.equal(h.elements.get('suggestion-text').textContent,suggestion);
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.equal(h.elements.get('ai-briefing').value,briefing);
  assert.match(h.elements.get('ai-live-tip').textContent,/objeção de preço/);
  assert.match(h.elements.get('messages').textContent,/Mensagem com formato não identificado/);
  assert.equal(h.aiCalls.length,1);

  Object.assign(echo,{kind:'text',body:'Enviei as opções com as medidas.'});
  await h.intervals[0].cb();
  await settle();
  assert.equal(h.elements.get('suggestion-copy').disabled,true);
  assert.match(h.elements.get('ai-briefing').value,/Enviei as opções com as medidas/);
  assert.equal(h.aiCalls.length,1);
});

test('Copiloto acompanha a confirmação de vídeo no celular sem fechar a conversa ou pausar o player',async()=>{
  const h=harness({mobile:true});
  const now=Date.now(),previous=new Date(now-36*3600000).toISOString(),recent=new Date(now-5*60000).toISOString();
  const lead=h.leads[0];
  Object.assign(lead,{source:'zapi',last_message_at:recent,
    commercial_message:[{direction:'entrada',event_at:previous}]});
  const echo={id:'eco-video',direction:'saida',kind:'unknown',body:'',event_at:recent};
  h.messages[lead.id]=[
    {id:'pedido',direction:'entrada',kind:'text',body:'Quero revisar as medidas da mesa.',
      event_at:new Date(Date.parse(previous)-1000).toISOString()},
    {id:'historico',direction:'entrada',kind:'video',body:'Vídeo fictício do ambiente',event_at:previous},
    echo
  ];
  await settle();
  h.elements.get('close-conversation-tools').listeners.click();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  const thread=h.elements.get('messages'),layout=h.elements.get('conversation-layout');
  const original=thread.querySelector('video');
  let pauses=0;
  original.pause=()=>pauses++;
  h.elements.get('copilot-top').listeners.click();
  assert.equal(layout.dataset.mobileThread,'true');
  assert.equal(h.elements.get('conversation-tools-panel').hidden,false);
  assert.equal(pauses,0);
  const interval=/Pelo histórico, a última mensagem foi há 1 dia\(s\)/;
  assert.match(h.aiCalls[0].options.body.briefing,interval);

  Object.assign(echo,{kind:'video',body:'Legenda fictícia do eco'});
  lead.commercial_message=[{direction:'saida',event_at:recent}];
  h.intervals[0].cb();
  await settle();
  assert.equal(layout.dataset.mobileThread,'true');
  assert.equal(thread.querySelector('video'),original);
  assert.equal(thread.querySelectorAll('video').length,2);
  assert.equal(pauses,0);
  h.elements.get('ai-purpose').value='retomada';
  await h.elements.get('ai-generate').listeners.click();
  const confirmed=h.aiCalls.at(-1).options.body.briefing;
  assert.match(confirmed,/Legenda fictícia do eco/);
  assert.doesNotMatch(confirmed,interval);
});

test('Copiloto calcula o intervalo de retomada pela última mensagem comercial',async()=>{
  const h=harness();
  const now=Date.now();
  const recent=new Date(now-5*60000).toISOString();
  h.leads[0].source='zapi';
  h.messages['lead-1'][0].event_at=new Date(now-36*3600000).toISOString();
  const echo={id:'eco-recente',direction:'saida',kind:'unknown',event_at:recent,body:''};
  h.messages['lead-1'].push({id:'protocol-recente',direction:'entrada',kind:'protocol',event_at:recent},echo);
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.equal(h.aiCalls.length,1);
  const interval=/Pelo histórico, a última mensagem foi há 1 dia\(s\)/;
  assert.match(h.aiCalls[0].options.body.briefing,interval);

  h.elements.get('ai-purpose').value='retomada';
  await h.elements.get('ai-generate').listeners.click();
  assert.equal(h.aiCalls.length,2);
  assert.match(h.aiCalls[1].options.body.briefing,interval);

  Object.assign(echo,{kind:'text',body:'Enviei as opções com as medidas.'});
  await h.intervals[0].cb();
  await settle();
  await h.elements.get('ai-generate').listeners.click();
  assert.equal(h.aiCalls.length,3);
  assert.doesNotMatch(h.aiCalls[2].options.body.briefing,interval);
  assert.match(h.aiCalls[2].options.body.briefing,/Enviei as opções com as medidas/);
});

test('Copiloto da Zappy aceita contexto fornecido manualmente sem histórico sincronizado',async()=>{
  const h=harness();
  h.leads[0].source='zapi';
  h.messages['lead-1']=[];
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.equal(h.aiCalls.length,0);

  const briefing=h.elements.get('ai-briefing');
  briefing.value='Atendi o cliente na loja e combinamos de revisar as medidas do sofá.';
  briefing.listeners.input();
  await h.elements.get('ai-generate').listeners.click();
  await settle();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/combinamos de revisar as medidas do sofá/);
  assert.match(h.elements.get('ai-status').textContent,/Sugestão gerada\./);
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

test('os alertas de follow-up contam a atividade comercial e preservam a data da Muse',async()=>{
  const h=harness();
  const now=Date.now();
  const ago=hours=>new Date(now-hours*3600000).toISOString();
  const onlyTechnical={id:'technical',display_name:'Conversa apenas técnica',source:'zapi',stage:'novo',
    last_message_at:ago(4*24),commercial_message:[]};
  const withPastExchange={id:'past',display_name:'Atendimento de oito dias',source:'zapi',stage:'proposta',
    last_message_at:ago(1),commercial_message:[{direction:'saida',event_at:ago(8*24)}]};
  const qualification={id:'muse',display_name:'Qualificação recebida',source:'muse',stage:'novo',
    created_at:ago(4*24),commercial_message:[]};
  h.leads.splice(0,h.leads.length,onlyTechnical,withPastExchange,qualification);
  await settle();

  const counts=()=>['followup-home-24','followup-home-72','followup-home-168'].map(id=>String(h.elements.get(id).textContent));
  assert.deepEqual(counts(),['0','1','1']);
  assert.equal(String(h.elements.get('followup-total').textContent),'2');
  assert.equal(String(h.elements.get('fu-3-count').textContent),'1');
  assert.equal(String(h.elements.get('fu-7-count').textContent),'1');
  const shortcuts=h.elements.get('followup-alert-quicklist').textContent;
  assert.match(shortcuts,/Atendimento de oito dias · 8d/);
  assert.match(shortcuts,/Qualificação recebida · 4d/);
  assert.doesNotMatch(shortcuts,/Conversa apenas técnica/);

  withPastExchange.commercial_message=[{direction:'entrada',event_at:ago(1)}];
  await h.intervals[0].cb();
  await settle();
  assert.deepEqual(counts(),['0','1','0']);
});

test('Meu Dia só sinaliza inatividade da Zappy a partir de uma troca comercial',async()=>{
  const now=Date.now();
  const ago=hours=>new Date(now-hours*3600000).toISOString();
  const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'});
  const technical={id:'technical',display_name:'Cliente aguardando primeiro contato',source:'zapi',stage:'novo',
    last_message_at:ago(100),commercial_message:[]};
  const overdue={...technical,id:'overdue',display_name:'Cliente com retorno vencido',
    next_contact_on:localDate.format(new Date(ago(48)))};
  const exchanged={...technical,id:'exchanged',display_name:'Cliente com conversa antiga',last_message_at:ago(1),
    commercial_message:[{direction:'entrada',event_at:ago(96)}]};
  const muse={id:'muse',display_name:'Cliente qualificado pela Muse',source:'muse',stage:'novo',created_at:ago(36)};
  const manual={id:'manual',display_name:'Cliente de origem manual',source:'manual',stage:'novo',last_message_at:ago(36)};
  const h=harness();
  h.leads.splice(0,h.leads.length,technical,overdue,exchanged,muse,manual);
  await settle();

  const column=key=>h.elements.get('day-col-'+key).textContent;
  assert.match(column('today'),/Cliente aguardando primeiro contato.*Primeiro contato pendente/);
  assert.doesNotMatch(column('late'),/Cliente aguardando primeiro contato/);
  assert.match(column('late'),/Cliente com retorno vencido.*Retorno vencido/);
  assert.match(column('late'),/Cliente com conversa antiga.*Sem movimentação/);
  assert.match(column('next'),/Cliente qualificado pela Muse.*Sem movimentação/);
  assert.match(column('next'),/Cliente de origem manual.*Sem movimentação/);

  technical.commercial_message=[{direction:'entrada',event_at:technical.last_message_at}];
  h.intervals[0].cb();
  await settle();
  assert.doesNotMatch(column('today'),/Cliente aguardando primeiro contato/);
  assert.match(column('late'),/Cliente aguardando primeiro contato.*Sem movimentação/);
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
    {id:'quote',display_name:'Orçamento de teste',stage:'orcamento_a_elaborar',next_contact_on:'2020-01-01',next_contact_action:'Confirmar medidas',last_message_at:'2026-10-30T12:00:00Z'},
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

test('troca de conversa antes da autenticação cancela a sugestão automática anterior',async()=>{
  let releaseSession;
  const sessionPending=new Promise(resolve=>{releaseSession=resolve});
  let delayNextSession=false;
  let firstHistoryRead=true;
  const h=harness({beforeMessageRead:()=>{
    if(!firstHistoryRead)return;
    firstHistoryRead=false;
    delayNextSession=true;
  },beforeSessionRead:()=>{
    if(!delayNextSession)return;
    delayNextSession=false;
    return sessionPending;
  }});
  h.leads[0].source='zapi';
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',stage:'novo',source:'zapi'});
  h.messages['lead-2']=[{...h.messages['lead-1'][0],id:'msg-2',body:'Estou pesquisando uma mesa de jantar.'}];
  await settle();
  const open=id=>h.elements.get('leads').children.find(button=>button.dataset.leadId===id).onclick();

  await open('lead-1');
  await settle();
  assert.equal(delayNextSession,false);
  assert.equal(h.aiCalls.length,0);
  await open('lead-2');
  await settle();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/mesa de jantar/);

  releaseSession();
  await settle();
  assert.equal(h.aiCalls.length,1,'a conversa anterior saiu da fila antes de chamar a IA');
  assert.match(h.elements.get('ai-status').textContent,/gerada automaticamente/);
  assert.equal(h.elements.get('ai-generate').disabled,false);
  assert.equal(h.elements.get('send-content').value,'');
});

test('histórico atualizado antes da autenticação evita enviar contexto antigo à IA',async()=>{
  let releaseSession;
  const sessionPending=new Promise(resolve=>{releaseSession=resolve});
  let delayNextSession=false;
  let firstHistoryRead=true;
  const h=harness({beforeMessageRead:()=>{
    if(!firstHistoryRead)return;
    firstHistoryRead=false;
    delayNextSession=true;
  },beforeSessionRead:()=>{
    if(!delayNextSession)return;
    delayNextSession=false;
    return sessionPending;
  }});
  h.leads[0].source='zapi';
  await settle();
  await h.elements.get('leads').children[0].onclick();
  await settle();
  assert.equal(delayNextSession,false);
  h.messages['lead-1'].push({id:'msg-2',direction:'entrada',kind:'text',body:'Prefiro uma medida menor.',event_at:'2026-10-30T12:02:00Z'});
  h.intervals[0].cb();
  await settle();

  releaseSession();
  await settle();
  assert.equal(h.aiCalls.length,0,'o histórico mudou antes de chamar a IA');
  assert.match(h.elements.get('ai-status').textContent,/contexto mudou/);
  const button=h.elements.get('ai-generate');
  assert.equal(button.disabled,false);
  await button.listeners.click();
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Prefiro uma medida menor/);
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

test('abrir Atendidos hoje no Piloto consulta um envio confirmado sem esperar o próximo ciclo',async()=>{
  const h=harness();
  const now=new Date().toISOString();
  const lead={id:'echo-recent',display_name:'Contato com eco recente',stage:'negociacao',source:'zapi',
    crm_last_message_direction:'entrada',last_message_at:now,latest_outgoing:[]};
  h.leads.push(lead);
  await settle();
  const filter=h.elements.get('today-queue-filter');
  const requests=()=>h.requests.filter(request=>request.table==='crm_pilot_leads').length;
  const before=requests();
  filter.value='resposta';
  filter.listeners.change();
  await settle();
  assert.equal(requests(),before,'Alterar o filtro Respostas pendentes usa a carteira atual.');

  lead.latest_outgoing=[{event_at:now}];
  filter.value='atendidos';
  filter.listeners.change();
  await settle();
  assert.equal(requests(),before+1,'Abrir Atendidos hoje deve consultar a carteira uma vez.');
  assert.match(h.elements.get('today-queue').textContent,/Contato com eco recente.*Mensagem enviada hoje/);
});

test('atendidos hoje mantém o envio e Meu Dia deixa a nova resposta em aberto',async()=>{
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
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 1 de/,'O cliente que voltou a escrever ainda aguarda atendimento.');
  h.leads.push({
    id:'outgoing-without-confirmation',display_name:'Cliente com evento sem envio confirmado',
    stage:'negociacao',crm_last_message_direction:'saida',last_message_at:today+'T12:00:00-03:00',latest_outgoing:[]
  });
  await h.intervals[0].cb();
  await settle();
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 1 de/);
  assert.doesNotMatch(queue.textContent,/Cliente com evento sem envio confirmado/);
  const delayed=h.leads.find(lead=>lead.id==='late-confirmation');
  delayed.latest_outgoing=[{event_at:today+'T11:45:00-03:00'}];
  await h.intervals[0].cb();
  await settle();
  assert.match(queue.textContent,/Cliente com confirmação tardia/);
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 1 de/,'O eco de um envio anterior à resposta não fecha a pendência.');
  filter.value='resposta';
  filter.listeners.change();
  assert.match(queue.textContent,/Cliente que respondeu.*Possível resposta pendente/);
  const replied=h.leads.find(lead=>lead.id==='replied');
  replied.last_message_at=today+'T12:15:00-03:00';
  replied.latest_outgoing=[{event_at:replied.last_message_at}];
  replied.crm_last_message_direction='saida';
  await h.intervals[0].cb();
  await settle();
  assert.doesNotMatch(queue.textContent,/Cliente que respondeu/);
  assert.match(h.elements.get('day-progress-label').textContent,/Você já concluiu 2 de/);
  const query=h.requests.find(request=>request.table==='crm_pilot_leads');
  assert.deepEqual(query.filter,{column:'owner_consultant_id',value:'consultora-fixture'});
  assert.equal(query.embeddedFilters['latest_outgoing.source'],'eq.zapi');
  assert.equal(query.embeddedFilters['latest_outgoing.direction'],'eq.saida');
  assert.equal(query.embeddedFilters['latest_outgoing.kind'],'not.in.(protocol,reaction,unknown)');
  assert.deepEqual(query.embeddedOrders.latest_outgoing,[['event_at',false]]);
  assert.equal(query.embeddedLimits.latest_outgoing,1);
});

test('Meu Dia usa a mensagem comercial para manter o tempo e a ordem das pendências',async()=>{
  const h=harness();
  const now=Date.now();
  const before=minutes=>new Date(now-minutes*60000).toISOString();
  const waiting={id:'waiting',display_name:'Cliente esperando há mais tempo',stage:'negociacao',source:'zapi',
    last_message_at:before(38),commercial_message:[{direction:'entrada',event_at:before(38)}]};
  const recent={id:'recent',display_name:'Cliente esperando há menos tempo',stage:'negociacao',source:'zapi',
    last_message_at:before(12),commercial_message:[{direction:'entrada',event_at:before(12)}]};
  const proposal={id:'proposal',display_name:'Proposta já atrasada',stage:'proposta',source:'zapi',
    last_message_at:before(49*60),commercial_message:[{direction:'saida',event_at:before(49*60)}]};
  h.leads.splice(0,h.leads.length,waiting,recent,proposal);
  await settle();
  const today=h.elements.get('day-col-today');
  const late=h.elements.get('day-col-late');
  assert.deepEqual(today.children.map(card=>card.children[0].textContent),[waiting.display_name,recent.display_name]);
  assert.match(today.children[0].textContent,/esperando há 38 min/);
  assert.match(late.textContent,/Proposta já atrasada.*Proposta sem resposta há 2 d/);

  waiting.last_message_at=proposal.last_message_at=before(1);
  await h.intervals[0].cb();
  await settle();
  assert.deepEqual(today.children.map(card=>card.children[0].textContent),[waiting.display_name,recent.display_name]);
  assert.match(today.children[0].textContent,/esperando há 38 min/);
  assert.match(late.textContent,/Proposta já atrasada.*Proposta sem resposta há 2 d/);

  waiting.last_message_at=before(2);
  waiting.commercial_message=[{direction:'entrada',event_at:waiting.last_message_at}];
  await h.intervals[0].cb();
  await settle();
  assert.deepEqual(today.children.map(card=>card.children[0].textContent),[recent.display_name,waiting.display_name]);
  assert.match(today.children[1].textContent,/esperando há 2 min/);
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

test('abrir e fechar o Copiloto mantém a conversa no celular até voltar à lista',async()=>{
  const h=harness();
  h.leads.push({id:'lead-2',display_name:'Segundo contato fictício',source:'zapi',stage:'novo'});
  h.messages['lead-2']=[{id:'other',direction:'entrada',kind:'text',body:'Outro histórico',event_at:'2026-10-30T12:05:00Z'}];
  await settle();
  for(const id of ['copilot-top','close-conversation-tools','search'])h.elements.get(id).focus=()=>{};
  const layout=h.document.getElementById('conversation-layout');
  const panel=h.elements.get('conversation-tools-panel');
  const trigger=h.elements.get('copilot-top');
  const close=h.elements.get('close-conversation-tools');
  close.listeners.click();
  await h.elements.get('leads').children[0].onclick();
  assert.equal(layout.dataset.mobileThread,'true');

  trigger.listeners.click();
  assert.equal(layout.dataset.mobileThread,'true');
  assert.equal(panel.hidden,false);
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  assert.match(h.elements.get('messages').textContent,/Mensagem original/);
  trigger.listeners.click();
  assert.equal(layout.dataset.mobileThread,'true');
  assert.equal(panel.hidden,true);

  trigger.listeners.click();
  h.elements.get('back-to-contact-list').listeners.click();
  assert.equal(layout.dataset.mobileThread,'false');
  assert.equal(panel.hidden,true);
  trigger.listeners.click();
  assert.equal(layout.dataset.mobileThread,'false');
  await h.elements.get('leads').children[1].onclick();
  assert.equal(layout.dataset.mobileThread,'true');
  assert.equal(panel.hidden,false);
  assert.match(h.elements.get('contact-summary').textContent,/Segundo contato fictício/);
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

test('cards abrem propostas e prospecção e não tratam mensagem apenas não lida como pendência',async()=>{
  const h=harness();
  h.leads.push(
    {id:'quote-card',display_name:'Cliente da proposta',stage:'proposta'},
    {id:'builder-card',display_name:'Construtora da fila',stage:'novo',is_builder:true},
    {id:'unread-card',display_name:'Só não lido',stage:'em_atendimento',last_message_at:'2026-10-30T12:00:00Z'}
  );
  await settle();
  const queue=h.elements.get('today-queue');
  const cards=h.elements.get('today-priorities').children;
  assert.doesNotMatch(queue.textContent,/Só não lido/);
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
  assert.match(queue.textContent,/Só não lido/);
});

test('Meu Dia mantém primeiro contato após evento técnico e atualiza as filas com a primeira mensagem comercial',async()=>{
  const stamp='2026-10-30T12:20:00Z';
  const base={source:'zapi',stage:'novo',last_message_at:stamp};
  const customer={...base,id:'technical-customer',display_name:'Cliente com evento técnico',commercial_message:[]};
  const builder={...base,id:'technical-builder',display_name:'Construtora com evento técnico',is_builder:true,commercial_message:[]};
  const contacted={...base,id:'contacted',display_name:'Cliente já atendido',
    commercial_message:[{direction:'saida',event_at:stamp}]};
  const muse={...base,id:'muse-lead',display_name:'Qualificação Muse',source:'muse',last_message_at:null};
  const h=harness();
  h.leads.splice(0,h.leads.length,customer,builder,contacted,muse);
  await settle();

  const card=folder=>h.elements.get('today-priorities').children.find(item=>item.dataset.folder===folder);
  const queue=h.elements.get('today-queue');
  assert.equal(card('prospeccao').children[1].textContent,'1');
  assert.equal(card('construtoras').children[1].textContent,'1');
  card('construtoras').onclick();
  assert.match(queue.textContent,/Construtora com evento técnico/);
  assert.doesNotMatch(queue.textContent,/Cliente com evento técnico/);
  card('prospeccao').onclick();
  assert.match(queue.textContent,/Cliente com evento técnico/);
  assert.doesNotMatch(queue.textContent,/Cliente já atendido|Qualificação Muse/);

  customer.commercial_message=[{direction:'entrada',event_at:stamp}];
  h.intervals[0].cb();
  await settle();
  assert.equal(card('prospeccao').children[1].textContent,'0');
  assert.equal(card('construtoras').children[1].textContent,'1');
  assert.doesNotMatch(queue.textContent,/Cliente com evento técnico/);
  card('resposta').onclick();
  assert.match(queue.textContent,/Cliente com evento técnico/);
});

test('a leitura comercial da Zappy atualiza contador, selo e filtro sem mudar a data bruta',async()=>{
  const h=harness();
  const lastSeen='2026-10-30T12:10:00Z';
  const newest='2026-10-30T12:20:00Z';
  const technical={id:'technical',display_name:'Só evento técnico',source:'zapi',stage:'em_atendimento',
    last_message_at:newest,commercial_message:[]};
  const alreadyRead={id:'read',display_name:'Conversa já lida',source:'zapi',stage:'em_atendimento',
    last_message_at:newest,last_read_at:lastSeen,commercial_message:[{direction:'entrada',event_at:lastSeen}]};
  const muse={id:'muse',display_name:'Atividade Muse',source:'muse',stage:'em_atendimento',
    last_message_at:newest,last_read_at:lastSeen};
  h.leads.splice(0,h.leads.length,technical,alreadyRead,muse);
  await settle();

  const count=()=>h.elements.get('kpi-unread').textContent;
  const badge=id=>h.elements.get('leads').children.find(button=>button.dataset.leadId===id).textContent;
  const queue=h.elements.get('today-queue');
  const filter=h.elements.get('today-queue-filter');
  filter.value='nao-lida';
  filter.listeners.change();
  assert.equal(count(),'1');
  assert.match(badge('muse'),/Nova atividade/);
  assert.doesNotMatch(badge('technical'),/Nova atividade/);
  assert.doesNotMatch(badge('read'),/Nova atividade/);
  assert.match(queue.textContent,/Atividade Muse/);
  assert.doesNotMatch(queue.textContent,/Só evento técnico|Conversa já lida/);

  alreadyRead.commercial_message=[{direction:'entrada',event_at:newest}];
  h.intervals[0].cb();
  await settle();
  assert.equal(count(),'2');
  assert.match(badge('read'),/Nova atividade/);
  assert.match(queue.textContent,/Conversa já lida/);
  assert.doesNotMatch(queue.textContent,/Só evento técnico/);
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
