'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const html=fs.readFileSync(require('node:path').join(__dirname,'..','crm-piloto.html'),'utf8');
const inlineScripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
const js=inlineScripts.at(-1)?.[1];
assert.ok(js && js.includes('REFRESH_MS=15000'),'CRM deve conter script de atualização automática');

function harness({send,generate,clipboard,userId='thiago-test',builders=[],beforeMessageRead,muse,supervision,architects={},beforeArchitectRead}={}){
  const leads=[
    {id:'lead-1',display_name:'Cliente Um',phone:'5544999991111',stage:'novo',owner_consultant_id:'carteira-a'},
    {id:'lead-2',display_name:'Cliente Dois',phone:'5544999992222',stage:'proposta',owner_consultant_id:'carteira-a'},
    {id:'patricia',display_name:'Patricia',phone:'5544998887777',stage:'novo',source:'muse',owner_consultant_id:'carteira-a',created_at:'2026-12-17T15:58:00Z'}
  ];
  const messages={
    'lead-1':[{id:'msg-1',direction:'entrada',kind:'text',body:'Quero um sofá para a sala. Moro em Umuarama.',event_at:'2026-10-30T12:00:00Z'}],
    'lead-2':[{id:'msg-2',direction:'entrada',kind:'text',body:'Recebi o orçamento ontem.',event_at:'2026-10-30T12:05:00Z'}],
    'patricia':[]
  };
  const requests=[];
  const mediaCalls=[];
  const aiCalls=[];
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
  const window={location:{search:supervision?'?supervisao='+supervision.id:''},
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
      return {data:builders,error:null};
    },
    from:table=>{
      if(table==='architect_portfolio')return {
        select(fields){assert.equal(fields,'id,architect_name,last_contact_at');return this;},
        eq(column,owner){assert.equal(column,'consultant_id');this.owner=owner;return this;},
        async order(column){
          assert.equal(column,'architect_name');
          const owner=this.owner;
          requests.push({table,owner});
          await beforeArchitectRead?.();
          return {data:architects[owner]||[],error:null};
        },
        update(){assert.fail('A supervisão só pode consultar arquitetos');},
      };
      const q={filter:null,
        updated:null,
        select(columns){this.hasCommercialMessage=columns?.includes('commercial_message:');return this},
        in(column,values){this.productLeadIds=values;return this},
        ilike(){return this},
        gte(column,value){this.fromDate=value;return this},
        lt(column,value){this.toDate=value;return this},
        eq(column,value){this.filter={column,value};return this},
        not(){return this},
        async insert(data){requests.push({table,data});return {error:null}},
        update(data){this.updated=data;return this},
        async single(){
          if(table!=='crm_pilot_leads'||!this.updated)throw Error('Unexpected single()');
          const lead=leads.find(l=>l.id===this.filter.value);
          if(!lead)return {data:null,error:{message:'Contato não encontrado'}};
          Object.assign(lead,this.updated);
          return {data:{...lead},error:null};
        },
        order(column,options){this.orderColumn=column;this.ascending=options?.ascending!==false;return this},
        limit(max,options){
          if(options?.referencedTable)return this;
          requests.push({table,filter:this.filter});
          if(table==='crm_pilot_leads')return Promise.resolve({data:leads.map(l=>({...l,
            ...(this.hasCommercialMessage?{commercial_message:(messages[l.id]||[]).slice(-1)}:{})})),error:null});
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
        if(params.get('view')==='summary')return {ok:true,json:async()=>({consultants:[{id:supervision.id,full_name:'Consultora fictícia'}],leads:leads.map(l=>({...l}))})};
        if(params.get('view')==='messages'){const items=(messages[params.get('lead_id')]||[]).map(m=>({...m}));items.sort((a,b)=>new Date(b.event_at)-new Date(a.event_at));return {ok:true,json:async()=>({messages:items})};}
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
  return {elements,leads,messages,requests,intervals,document,documentListeners,windowListeners,mediaCalls,aiCalls,museCalls,navigator,
    authChange:(event,session)=>{navigator.signedOut=!session;onAuthChange?.(event,session);}};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

// Melhoria do Copiloto (Bruno, 18/12/2026): o painel "Dados e Copiloto"
// reconhece a conversa selecionada, faz a varredura automática (contexto,
// onde parou, sugestão pronta) e tem um único botão de abrir/fechar.

test('sem conversa selecionada, o painel mostra a orientação de seleção',async()=>{
  const h=harness();await settle();
  // Estado inicial do HTML servido: a orientação só existe sem seleção.
  assert.match(html,/id="contact-summary" class="contact-summary">Selecione um contato para ver seus dados\.</);
  assert.equal(h.aiCalls.length,0);
  // E o painel volta a esse estado quando a sessão cai (clearInbox):
  const byId=id=>h.elements.get('leads').children.find(b=>b.dataset.leadId===id);
  await byId('lead-1').onclick();await settle();
  assert.match(h.elements.get('contact-summary').textContent,/Cliente Um/);
  h.authChange('SIGNED_OUT',null);
  h.intervals[0].cb();await settle();
  assert.equal(h.elements.get('contact-summary').textContent,'Selecione um contato para ver seus dados.');
  assert.equal(h.elements.get('contact-tools').hidden,true);
  assert.equal(h.elements.get('copilot-scan').hidden,true);
});

test('selecionar a conversa vincula o painel e gera a sugestão sem clique extra',async()=>{
  const h=harness();await settle();
  const byId=id=>h.elements.get('leads').children.find(b=>b.dataset.leadId===id);
  await byId('lead-1').onclick();await settle();
  // O resumo do contato é o da conversa aberta — nunca o texto de seleção.
  assert.match(h.elements.get('contact-summary').textContent,/Cliente Um/);
  assert.doesNotMatch(h.elements.get('contact-summary').textContent,/Selecione um contato/);
  assert.equal(h.elements.get('contact-tools').hidden,false);
  // Varredura: contexto + onde parou + sugestão pronta.
  assert.equal(h.elements.get('copilot-scan').hidden,false);
  assert.match(h.elements.get('copilot-scan-context').textContent,/WhatsApp: 5544999991111/);
  assert.match(h.elements.get('copilot-scan-state').textContent,/Última mensagem: do cliente/);
  assert.match(h.elements.get('copilot-scan-state').textContent,/cidade/);
  assert.equal(h.aiCalls.length,1);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  // Trocar de conversa troca o painel junto e gera a da nova conversa.
  await byId('lead-2').onclick();await settle();
  assert.match(h.elements.get('contact-summary').textContent,/Cliente Dois/);
  assert.equal(h.aiCalls.length,2);
  // Voltar à primeira conversa reaproveita o cache: nenhum custo novo.
  await byId('lead-1').onclick();await settle();
  assert.equal(h.aiCalls.length,2);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
});

test('lead da ponte (Patricia): painel mostra a qualificação coletada e a sugestão pronta para copiar',async()=>{
  const h=harness({muse:lead_id=>({
    lead_id,channel:'whatsapp',city:'Umuarama',state:'PR',product_interest:'Sofá para sala',
    room:'Sala de estar',qualification_summary:'Quer um sofá para a sala nova; enviou foto do ambiente.',
    is_test:false,attachments:[]
  })});
  await settle();
  const button=h.elements.get('leads').children.find(b=>b.dataset.leadId==='patricia');
  await button.onclick();await settle();
  assert.match(h.elements.get('contact-summary').textContent,/Patricia/);
  assert.match(h.elements.get('contact-summary').textContent,/Qualificado pela Muse/);
  assert.equal(h.elements.get('copilot-scan').hidden,false);
  assert.match(h.elements.get('copilot-scan-context').textContent,/Umuarama \/ PR.*Sofá para sala.*Sala de estar/);
  assert.match(h.elements.get('copilot-scan-context').textContent,/enviou foto do ambiente/);
  assert.equal(h.aiCalls.length,1);
  assert.match(h.aiCalls[0].options.body.briefing,/Pré-atendimento recebido da Muse.*Sofá para sala/);
  assert.equal(h.elements.get('suggestion-text').textContent,'Você consegue enviar a referência do sofá?');
  assert.equal(h.elements.get('suggestion-copy').disabled,false);
  assert.equal(h.elements.get('send-panel').hidden,true,'o envio pelo CRM segue fora dos leads da ponte');
});

test('supervisão: o painel reconhece a conversa selecionada, sem gerar nem agir',async()=>{
  const h=harness({supervision:{id:'carteira-a'}});
  await settle();
  const button=h.elements.get('leads').children.find(b=>b.dataset.leadId==='lead-1');
  assert.ok(button,'a carteira supervisionada lista as conversas');
  await button.onclick();await settle();
  // Era o defeito: mesmo com a conversa aberta, o painel ficava em
  // "Selecione um contato para ver seus dados.".
  assert.match(h.elements.get('contact-summary').textContent,/Cliente Um/);
  assert.doesNotMatch(h.elements.get('contact-summary').textContent,/Selecione um contato/);
  assert.equal(h.elements.get('copilot-scan').hidden,false);
  assert.match(h.elements.get('copilot-scan-context').textContent,/WhatsApp: 5544999991111/);
  assert.match(h.elements.get('ai-status').textContent,/Supervisão \(somente leitura\)/);
  // Somente leitura: nenhuma geração de IA e controles de ação travados.
  assert.equal(h.aiCalls.length,0);
  assert.equal(h.elements.get('ai-generate').disabled,true);
  assert.equal(h.elements.get('copilot-closing-run').disabled,true);
});

test('controle único do painel: só o botão do topo abre e fecha',async()=>{
  assert.doesNotMatch(html,/id="open-conversation-tools"/);
  assert.match(html,/id="copilot-top"[^>]*aria-controls="conversation-tools-panel"/);
  const h=harness();await settle();
  const panel=h.elements.get('conversation-tools-panel');
  const trigger=h.elements.get('copilot-top');
  const close=h.elements.get('close-conversation-tools');
  trigger.focus=()=>{};close.focus=()=>{};
  close.listeners.click();
  assert.equal(panel.hidden,true);
  trigger.listeners.click();
  assert.equal(panel.hidden,false);
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  trigger.listeners.click();
  assert.equal(panel.hidden,true);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
});
