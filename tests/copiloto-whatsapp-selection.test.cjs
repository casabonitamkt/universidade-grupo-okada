const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const verifyNameConfirmation = require('./copiloto-nome-confirmado.cjs');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');

test('só a mudança da conversa selecionada invalida o rascunho ou a confirmação pelo nome',()=>{
  const events=new Map(),notifications=[];
  let value='true',jid='5500000000001@c.us',observe,options;
  const title={getAttribute:()=> 'Contato fictício'};
  const selected={querySelectorAll:()=>[title],contains:()=>false,
    getAttribute:name=>name==='data-jid'?jid:value,closest:()=>selected};
  const other={contains:()=>false};
  const anchor={getAttribute:()=> 'mensagem-ficticia'};
  const main={contains:node=>node===anchor,querySelector:()=>anchor,querySelectorAll:()=>[]};
  const context=vm.createContext({
    crypto:{randomUUID:(()=>{let index=0;return ()=>String(++index);})()},
    chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async message=>notifications.push(message.type)}},
    MutationObserver:class {
      constructor(callback){observe=callback;}
      observe(_node,configuration){options=configuration;}
    },
    document:{documentElement:{},querySelector:()=>main,querySelectorAll:()=>[selected],
      addEventListener:(event,callback)=>events.set(event,callback)}
  });
  vm.runInContext(fs.readFileSync(path.join(folder,'active-chat.js'),'utf8').replace(/\}\)\(\);\s*$/,
    'globalThis.confirmSelection=()=>scopeNameConfirmation({reason:"no-phone",label:"Contato fictício"});})();'),context);
  const key=context.confirmSelection().contextKey;
  assert.ok(key);
  events.get('pointerdown')({target:{closest:()=>selected}});
  events.get('click')({target:{closest:()=>selected}});
  observe([{target:selected,attributeName:'aria-selected',oldValue:'true'}]);
  assert.deepEqual(notifications,[]);
  assert.equal(context.confirmSelection().contextKey,key);
  assert.equal(options.attributeOldValue,true);

  // The chat list may mount or recycle rows that were never selected.
  let otherSelected='false';
  const recycledRow={getAttribute:()=>otherSelected,closest:()=>recycledRow};
  observe([{target:recycledRow,attributeName:'aria-selected',oldValue:null}]);
  otherSelected=null;
  observe([{target:recycledRow,attributeName:'aria-selected',oldValue:'false'}]);
  assert.deepEqual(notifications,[]);
  assert.equal(context.confirmSelection().contextKey,key);

  events.get('pointerdown')({target:{closest:()=>other}});
  events.get('click')({target:{closest:()=>other}});
  assert.deepEqual(notifications,['okada-selection-changing']);
  assert.notEqual(context.confirmSelection().contextKey,key);
  value='false';observe([{target:selected,attributeName:'aria-selected',oldValue:'true'}]);
  assert.equal(notifications.length,2);
  value='true';
  jid='5500000000001@s.whatsapp.net';
  observe([{target:selected,attributeName:'data-jid',oldValue:'5500000000001@c.us'}]);
  assert.equal(notifications.length,2);
  jid='1000000000999@lid';
  observe([{target:selected,attributeName:'data-jid',oldValue:'5500000000001@s.whatsapp.net'}]);
  assert.equal(notifications.length,3);
  otherSelected='true';
  observe([{target:recycledRow,attributeName:'aria-selected',oldValue:null}]);
  assert.equal(notifications.length,4);
});

test('reads a single private chat ID without treating it as a phone', () => {
  let ids = ['true_123456789@lid_A'];
  const title = { getAttribute: () => 'Bruno' };
  const main = {
    querySelector: () => ({ querySelector: () => title, querySelectorAll: () => [] }),
    querySelectorAll: () => ids.map(id => ({ getAttribute: () => id })),
  };
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener() {} } } },
    document: { querySelector: () => main, querySelectorAll: () => [], addEventListener() {} },
  });
  vm.runInContext(fs.readFileSync(path.join(folder, 'active-chat.js'), 'utf8').replace(/\}\)\(\);\s*$/, 'Object.assign(globalThis,{readActiveChat,readChatDiagnostic,followActiveChat,getProbeStatus:()=>probeStatus});})();'), context);
  const read = () => vm.runInContext('readActiveChat()', context);
  assert.equal(read().privateId, '123456789@lid');
  const diagnostic = JSON.stringify(vm.runInContext('readChatDiagnostic()', context));
  assert.match(diagnostic, /private-id/);
  assert.doesNotMatch(diagnostic, /Bruno|123456789|@lid/);
  assert.equal(read().phone, undefined);

  ids = ['123456789@lid'];
  assert.equal(read().privateId, '123456789@lid');

  ids.push('false_987654321@lid_B');
  assert.equal(read().reason, 'ambiguous');
  assert.equal(read().privateId, undefined);

  ids = ['false_123456-123@g.us_C'];
  assert.equal(read().reason, 'unsupported');
});

test('remembers an explicitly linked chat and keeps live advice when switching', async () => {
  const linked = {};
  const elements = {};
  const timers = {};
  let holdAdvice;
  let finishAdvice;
  let holdGenerationRecord=false;
  let finishGenerationRecord;
  let heldRequestSignal;
  let holdCancelableAdvice=false;
  let heldAdviceSignal;
  let holdHistory=false;
  let heldHistorySignal;
  let priceObjection=false;
  let controlArrived=false;
  let reactionArrived=false;
  let unknownArrived=false;
  let latestCustomerMessage='';
  let simultaneousMessages=[];
  let videoCaption=null;
  let brunoStage='novo';
  let briefingCalls=0;
  let lastBriefing;
  let includePhoneCollision = false;
  let emptyPortfolio = false;
  let profileRole = 'consultant';
  let pilotTestUntil = null;
  let roleReads = 0;
  let withdrawnContact = null;
  let whatsappReads = 0;
  let museHistoryReads = 0;
  let holdFollowRead = false;
  let holdTabLookup = false;
  let finishTabLookup;
  let onRuntimeMessage;
  let onTabActivated;
  let onTabUpdated;
  let onTabRemoved;
  let followedTabStatus = 'complete';
  let followedTabUrl = 'https://web.whatsapp.com/';
  let panelWindowHasTab = true;
  const tabQueries = [];
  const followReads = [];
  const generationRequests = [];
  const generationRecords = [];
  const clipboard = [];
  let activeChat = { privateId: '123456789@lid', label: 'Bruno', reason: 'private-id' };
  const element = id => elements[id] ??= {
    value: '',
    dataset: {},
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    events: {},
    replaceChildren() { this.value = ''; },
    querySelector() { return element('submit'); },
    addEventListener(event, handler) { this.events[event] = handler; },
  };
  const chrome = {
    runtime: { id: 'fixture-extension', onMessage: { addListener: handler => { onRuntimeMessage = handler; } } },
    tabs: {
      onActivated: { addListener: handler => { onTabActivated = handler; } },
      onUpdated: { addListener: handler => { onTabUpdated = handler; } },
      onRemoved: { addListener: handler => { onTabRemoved = handler; } },
      query: async filters => {
        tabQueries.push(filters);
        if (holdTabLookup) {
          holdTabLookup = false;
          return new Promise(resolve => { finishTabLookup = resolve; });
        }
        if (filters.lastFocusedWindow) return [{ id: 44, windowId: 8 }];
        return panelWindowHasTab ? [{ id: 1, windowId: 7, status: followedTabStatus, url: followedTabUrl }] : [];
      },
      sendMessage: async (_tab, message) => {
        whatsappReads++;
        if (holdFollowRead && message.type === 'okada-follow-chat') {
          return new Promise(resolve => followReads.push(resolve));
        }
        return activeChat;
      },
    },
    storage: {
      session: {
        get: async () => ({
          okadaCopilotSession: { accessToken: 'test', userId: 'pilot', expiresAt: Date.now() + 60000 },
        }),
      },
      local: {
        get: async key => ({ [key]: linked[key] }),
        set: async values => Object.assign(linked, values),
        remove: async key => { delete linked[key]; },
      },
    },
  };
  const context = {
    chrome,
    navigator:{locks:{request:async (_, callback)=>callback()},clipboard:{writeText:async text=>clipboard.push(text)}},
    document: { getElementById: element },
    confirm: () => true,
    Option: function () {},
    URL, URLSearchParams,
    AbortSignal,
    AbortController,
    supabaseUrl: 'https://example.test',
    publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: async (url, options) => ({
      ok: true,
      json: async () => {
        if(url.endsWith('/auth/v1/user'))return {id:'pilot',email:'pilot@example.test'};
        if(url.includes('/rest/v1/profiles?')){
          roleReads++;
          const query=new URL(url).searchParams;
          assert.equal(query.get('id'),'eq.pilot');
          const profile={role:profileRole,pilot_test_until:pilotTestUntil};
          const fields=query.get('select').split(',');
          return profileRole?[Object.fromEntries(fields.map(field=>[field,profile[field]]))]:[];
        }
        if (url.includes('_leads')) {
          const query=new URL(url).searchParams;
          assert.equal(query.get('owner_consultant_id'), 'eq.pilot');
          assert.equal(query.get('source'),'neq.muse');
          const contact=query.get('id')?.slice(3);
          if (emptyPortfolio) return [];
          return [
            { id: 'bruno', display_name: 'Bruno', stage: brunoStage },
            { id: 'ana-1', display_name: 'Ana' },
            { id: 'ana-2', display_name: 'ANA' },
            { id: 'lucas', display_name: 'Lucas', phone: '554499992222' },
            { id: 'muse', display_name: '[TESTE MUSE] Qualificação fictícia', source: 'muse' },
            ...(includePhoneCollision ? [{ id: 'outro', display_name: 'Outro', phone: '5544999992222' }] : []),
          ].filter(row=>row.id!==withdrawnContact&&(!contact||row.id===contact)&&
            (query.get('source')!=='neq.muse'||row.source!=='muse'));
        }
        if (url.includes('_messages')) {
          const query=new URL(url).searchParams;
          if(query.get('lead_id')==='eq.muse'){museHistoryReads++;return [];}
          if(query.get('lead_id')==='eq.'+withdrawnContact)return [];
          if(simultaneousMessages.length&&query.get('lead_id')==='eq.bruno'){
            const order=query.get('order').split(',').map(item=>item.split('.')[0]);
            return simultaneousMessages.slice().sort((a,b)=>{
              for(const field of order){
                const difference=b[field].localeCompare(a[field]);
                if(difference)return difference;
              }
              return 0;
            }).map(({id,direction,kind,body})=>({id,direction,kind,body}));
          }
          const kind=query.get('kind');
          const excluded=kind?.startsWith('not.in.(')?kind.slice(8,-1).split(','):kind?.startsWith('neq.')?[kind.slice(4)]:[];
          const history=[
            ...(controlArrived?[{id:'control-event',direction:'entrada',kind:'protocol',body:null}]:[]),
            ...(reactionArrived?[{id:'reaction-event',direction:'entrada',kind:'reaction',body:null}]:[]),
            ...(unknownArrived?[{id:'unknown-event',direction:'entrada',kind:'unknown',body:null}]:[]),
            ...(latestCustomerMessage?[{id:'latest-commercial-message',direction:'entrada',kind:'text',body:latestCustomerMessage}]:[]),
            ...(videoCaption!==null?[{id:'fixture-video-caption',direction:'entrada',kind:'video',body:videoCaption}]:[]),
            ...(priceObjection&&url.includes('eq.bruno')?[{id:'price-objection',direction:'entrada',kind:'text',body:'Achei caro e queria entender o que está incluído.'}]:[]),
            {id:url,kind:'text',body:'Teste interno'}
          ].filter(row=>!excluded.includes(row.kind));
          if(holdHistory&&query.get('limit')==='20'){
            holdHistory=false;
            heldHistorySignal=options.signal;
            return new Promise((_,reject)=>{
              heldHistorySignal.addEventListener('abort',()=>reject(heldHistorySignal.reason),{once:true});
            });
          }
          return history;
        }
        if (url.includes('/rest/v1/crm_copilot_generations')) {
          // Registro de auditoria da geração (0.3.62): não é uma geração
          // de IA; o banco confirma a linha gravada.
          generationRecords.push(JSON.parse(options.body));
          if(holdGenerationRecord){
            holdGenerationRecord=false;
            return new Promise(resolve=>{finishGenerationRecord=resolve;});
          }
          return [{ id: 'registro-fixture' }];
        }
        const { briefing } = JSON.parse(options.body);
        generationRequests.push({ path: new URL(url).pathname, briefing });
        briefingCalls++;
        lastBriefing=briefing;
        assert.match(briefing, /Para projeto completo, peça o projeto/);
        assert.match(briefing, /Para um item, peça uma foto do espaço/);
        assert.match(briefing, /investimento, prazo e local de entrega/);
        assert.match(briefing, /Não sugira enviar várias fotos/);
        assert.match(briefing, /receio de comprar de outra cidade/);
        assert.match(briefing, /12 anos de mercado, família há 70 anos/);
        assert.match(briefing, /showroom de 2.000 m²/);
        assert.ok(briefing.length <= 4500);
        if(holdCancelableAdvice){
          holdCancelableAdvice=false;
          heldAdviceSignal=options.signal;
          return new Promise((_,reject)=>{
            heldAdviceSignal.addEventListener('abort',()=>reject(heldAdviceSignal.reason),{once:true});
          });
        }
        if(holdAdvice){
          holdAdvice=false;
          heldRequestSignal=options.signal;
          return new Promise(resolve=>{finishAdvice=resolve;});
        }
        if(briefing.includes('Achei caro'))return {analysis:'Próximo passo: revisar o que está incluído.'};
        return { analysis: 'Próximo passo: combinar retorno.\nMensagem para WhatsApp: Rascunho fictício de retorno.\nCuidado: Revisar antes de enviar.' };
      },
    }),
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  const flush = () => new Promise(setImmediate);
  await flush();
  assert.equal(roleReads,0,'Carteira disponível não precisa de consulta adicional ao perfil.');
  assert.equal(element('contact').value, '');
  assert.match(element('follow-status').textContent,/Possível contato pelo nome: Bruno/);
  activeChat = { privateId: '999@lid', label: 'Fora da carteira', reason: 'private-id' };
  await timers[900]();
  assert.doesNotMatch(element('follow-status').textContent,/Possível contato pelo nome/);
  assert.equal(element('contact').value,'');
  activeChat = { privateId: '888@lid', label: 'Ana', reason: 'private-id' };
  await timers[900]();
  assert.doesNotMatch(element('follow-status').textContent,/Possível contato pelo nome/);
  assert.equal(element('contact').value,'');
  activeChat = { privateId: '123456789@lid', label: 'Bruno', reason: 'private-id' };
  await timers[900]();



  element('contact').value = 'bruno';
  element('contact').events.change();
  await flush();
  assert.match(element('live-advice').textContent, /combinar retorno/);
  assert.equal(generationRequests.at(-1)?.path, '/functions/v1/crm-copiloto', 'A sugestão periódica deve usar a função oficial.');
  await element('link-chat').events.click();
  await flush();
  assert.equal(linked['okadaChatLink:pilot:123456789@lid'], 'bruno');

  element('follow-whatsapp').checked=true;
  holdFollowRead = true;
  const oldFollow = timers[900]();
  await flush();
  assert.equal(followReads.length,1);
  activeChat = { source: 'crm', leadId: 'lucas' };
  onRuntimeMessage({type:'okada-selection-changing'},{id:chrome.runtime.id,tab:{id:1}});
  assert.equal(element('contact').value,'');
  const newFollow = timers[900]();
  await flush();
  assert.equal(followReads.length,2,'Uma leitura pendente da conversa anterior não pode travar a nova seleção.');
  followReads[0]({privateId:'123456789@lid',label:'Bruno'});
  await oldFollow;
  assert.equal(element('contact').value,'','A resposta atrasada não pode restaurar a conversa anterior.');
  void timers[900]();
  await flush();
  assert.equal(followReads.length,2,'Finalizar a leitura anterior não pode liberar uma segunda leitura da conversa atual.');
  holdFollowRead = false;
  followReads[1](activeChat);
  await newFollow;
  await flush();
  assert.equal(element('contact').value, 'lucas');
  assert.match(element('live-advice').textContent, /combinar retorno/);

  holdTabLookup = true;
  const oldTabLookup = timers[900]();
  await flush();
  assert.equal(typeof finishTabLookup,'function');
  activeChat = { privateId: '123456789@lid', label: 'Bruno' };
  onRuntimeMessage({type:'okada-selection-changing'},{id:chrome.runtime.id,tab:{id:1}});
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'bruno');
  const readsBeforeOldTab = whatsappReads;
  finishTabLookup([{id:44}]);
  await oldTabLookup;
  assert.equal(whatsappReads,readsBeforeOldTab,'Uma busca atrasada não deve consultar a aba anterior.');
  assert.equal(element('contact').value,'bruno');

  activeChat = { source: 'crm', leadId: 'muse' };
  const beforeMuse=briefingCalls;
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'','A qualificação da Muse não pode selecionar um contato no painel do WhatsApp.');
  assert.equal(element('live-advice').hidden,true);
  assert.equal(element('generate').disabled,true);
  await element('generate').events.click();
  assert.equal(museHistoryReads,0);
  assert.equal(briefingCalls,beforeMuse);

  activeChat = { source: 'crm', leadId: 'foreign' };
  await timers[900]();
  assert.equal(element('contact').value, '');
  assert.equal(element('live-advice').hidden, true);

  activeChat = { phone: '5544999992222', label:'Lucas - Casa Bonita' };
  await timers[900]();
  await flush();
  assert.equal(element('contact').value, 'lucas', 'O celular salvo sem o nono dígito continua sendo o mesmo contato');
  assert.equal(element('whatsapp-contact-name').textContent,'Nome no WhatsApp · Lucas - Casa Bonita');
  assert.equal(element('whatsapp-contact-name').hidden,false);
  activeChat={...activeChat,label:'LUCAS'};
  await timers[900]();
  assert.equal(element('whatsapp-contact-name').hidden,true);
  activeChat={...activeChat,label:'Lucas - Casa Bonita'};

  includePhoneCollision = true;
  await element('refresh-contacts').events.click();
  await timers[900]();
  assert.equal(element('contact').value, '');
  assert.equal(element('live-advice').hidden, true);
  assert.match(element('follow-status').textContent, /Mais de um cadastro.*Selecione manualmente/);
  assert.equal(element('whatsapp-contact-name').hidden,true);
  assert.equal(element('whatsapp-contact-name').textContent,'');
  includePhoneCollision = false;
  await element('refresh-contacts').events.click();

  activeChat={phone:'5500000000000'};
  await timers[900]();
  assert.match(element('follow-status').textContent,/Nenhum cadastro/);
  assert.equal(element('live-advice').hidden,true);

  activeChat = { reason: 'no-phone', label: 'Bruno' };
  await timers[900]();
  assert.match(element('follow-status').textContent, /Possível contato pelo nome: Bruno/);
  assert.equal(element('contact').value, '');
  assert.equal(element('live-advice').hidden, true);

  activeChat = { privateId: '987654321@lid', label: 'Bruno' };
  await timers[900]();
  assert.equal(element('contact').value, '');
  assert.equal(element('live-advice').hidden, true);

  activeChat = { privateId: '123456789@lid', label: 'Bruno' };
  await timers[900]();
  await flush();
  assert.equal(element('contact').value, 'bruno');
  assert.match(element('live-advice').textContent, /combinar retorno/);
  assert.equal(element('unlink-chat').hidden, false);

  await element('generate').events.click();
  assert.ok(element('draft').value);
  assert.equal(element('live-advice').hidden,false);
  onTabUpdated?.(44,{status:'loading'});
  onTabUpdated?.(1,{title:'A mesma conversa'});
  assert.equal(element('contact').value,'bruno','Atualizações de outra aba ou do título preservam a conversa.');

  followedTabUrl='https://universidade-grupo-okada.vercel.app/crm-piloto.html';
  activeChat={source:'crm',leadId:'bruno'};
  await timers[900]();
  assert.equal(element('contact').value,'bruno');
  holdFollowRead=true;
  const readsBeforeNavigation=followReads.length;
  const previousRoute=timers[900]();
  await flush();
  assert.equal(followReads.length,readsBeforeNavigation+1);
  followedTabUrl='https://universidade-grupo-okada.vercel.app/index.html';
  onTabUpdated(1,{url:followedTabUrl});
  assert.equal(element('contact').value,'','Navegar para outra página do CRM limpa a conversa mesmo sem status loading.');
  assert.equal(element('draft').value,'');
  assert.equal(element('live-advice').hidden,true);
  holdFollowRead=false;
  followReads.at(-1)(activeChat);
  await previousRoute;
  assert.equal(element('contact').value,'','Descarta a seleção atrasada da página anterior.');
  const readsOutsideCrm=whatsappReads;
  await timers[900]();
  assert.equal(whatsappReads,readsOutsideCrm,'O script anterior pode continuar presente, mas o painel só consulta páginas compatíveis.');
  assert.equal(element('contact').value,'');

  followedTabUrl='https://web.whatsapp.com/';
  activeChat={privateId:'123456789@lid',label:'Bruno'};
  onTabUpdated(1,{url:followedTabUrl});
  await timers[900]();
  assert.equal(element('contact').value,'bruno');
  await element('generate').events.click();

  followedTabStatus='loading';
  onTabUpdated?.(1,{status:'loading'});
  assert.equal(element('contact').value,'','Recarregar a aba em uso limpa o contato imediatamente.');
  assert.equal(element('draft').value,'');
  assert.equal(element('live-advice').hidden,true);
  const readsDuringReload=whatsappReads;
  await timers[900]();
  assert.equal(whatsappReads,readsDuringReload,'O painel aguarda a aba concluir a navegação.');
  assert.equal(element('contact').value,'');
  followedTabStatus='complete';
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'bruno','Identifica de novo a conversa após a navegação.');

  await element('generate').events.click();
  assert.ok(element('draft').value);
  panelWindowHasTab=false;
  onTabRemoved?.(1);
  assert.equal(element('contact').value,'','Fechar a aba em uso limpa o contato imediatamente.');
  assert.equal(element('draft').value,'');
  assert.equal(element('live-advice').hidden,true);
  panelWindowHasTab=true;
  await timers[900]();
  await flush();

  // A conversa muda antes de o próximo ciclo automático detectar a troca.
  await element('generate').events.click();
  const draftInPanel=element('draft').value;
  assert.ok(draftInPanel);
  onTabActivated({tabId:44,windowId:8});
  assert.equal(element('contact').value,'bruno','Trocar de aba em outra janela deve preservar a conversa do painel.');
  assert.equal(element('draft').value,draftInPanel);
  assert.equal(element('result').hidden,false);

  onTabActivated({tabId:2,windowId:7});
  assert.equal(element('contact').value,'','Trocar a aba da janela do painel deve limpar o contexto anterior.');
  assert.equal(element('draft').value,'');
  assert.equal(element('result').hidden,true);
  panelWindowHasTab=false;
  const readsBeforeWindowLookup=whatsappReads;
  await timers[900]();
  assert.equal(whatsappReads,readsBeforeWindowLookup,'Uma janela sem aba disponível não deve consultar a última janela focada.');
  assert.equal(tabQueries.at(-1)?.windowId,7);
  assert.equal(element('contact').value,'');
  panelWindowHasTab=true;
  await timers[900]();
  const question = 'Qual é o próximo passo neste rascunho fictício?';
  element('question').value = question;
  await element('generate').events.click();
  const manualRequest = generationRequests.find(request => request.briefing.includes(question));
  assert.equal(manualRequest?.path, '/functions/v1/crm-copiloto',
    'O rascunho manual deve usar a função oficial.');
  await element('copy').events.click();
  await element('live-copy').events.click();
  assert.deepEqual(clipboard,['Rascunho fictício de retorno.','Rascunho fictício de retorno.']);
  activeChat = { source: 'crm', leadId: 'lucas' };
  await Promise.all([element('copy').events.click(),element('live-copy').events.click()]);
  assert.equal(clipboard.length,2,'O rascunho anterior não pode ir para a área de transferência.');
  await flush();
  activeChat = { privateId: '123456789@lid', label: 'Bruno' };
  await timers[900]();
  await flush();

  await element('generate').events.click();
  const copiesBeforeReaction=clipboard.length;
  reactionArrived=true;
  await element('copy').events.click();
  assert.equal(clipboard.length,copiesBeforeReaction+1,'Uma reação isolada não invalida o rascunho manual.');
  assert.equal(clipboard.at(-1),'Rascunho fictício de retorno.');
  reactionArrived=false;

  const copiesBeforeUpdate=clipboard.length;
  latestCustomerMessage='Quero a opção em tom claro.';
  const briefingsBeforeCopy=briefingCalls;
  await element('copy').events.click();
  assert.equal(clipboard.length,copiesBeforeUpdate,'Uma nova mensagem impede copiar o rascunho manual sem revisão.');
  assert.equal(element('result').hidden,true);
  assert.match(element('status').textContent,/histórico mudou/i);
  assert.equal(briefingCalls,briefingsBeforeCopy,'Conferir o histórico ao copiar não pede nova sugestão à IA.');
  await element('live-copy').events.click();
  assert.equal(clipboard.length,copiesBeforeUpdate,'A orientação anterior fica indisponível mesmo antes do próximo ciclo.');
  assert.equal(element('live-copy').hidden,true);
  assert.match(element('live-status').textContent,/histórico mudou/i);
  await timers[30000]();
  assert.match(lastBriefing,/Quero a opção em tom claro/);
  await element('live-copy').events.click();
  assert.equal(clipboard.length,copiesBeforeUpdate+1);

  latestCustomerMessage='Prefiro a opção em tom escuro.';
  await timers[30000]();
  assert.match(lastBriefing,/Prefiro a opção em tom escuro/,'Uma correção com o mesmo identificador também renova a orientação.');
  latestCustomerMessage='';

  const sameSecond='2026-12-23T14:00:00Z';
  simultaneousMessages=[
    {id:'88888888-8888-4888-8888-888888888881',event_at:sameSecond,created_at:'2026-12-23T14:00:00.010Z',direction:'entrada',kind:'text',body:'A mesa deve ter 2 metros.'},
    {id:'ffffffff-ffff-4fff-8fff-fffffffffff2',event_at:sameSecond,created_at:'2026-12-23T14:00:00.010Z',direction:'saida',kind:'text',body:'Vou verificar o tamanho.'},
    {id:'00000000-0000-4000-8000-000000000003',event_at:sameSecond,created_at:'2026-12-23T14:00:00.020Z',direction:'entrada',kind:'text',body:'Corrigindo: 3 metros.'},
  ];
  // No primeiro empate, o UUID de menor valor aparece primeiro no histórico
  // cronológico. A entrada registrada depois encerra a sequência, apesar do UUID.
  const chronological=/Cliente: A mesa deve ter 2 metros\.\nConsultor: Vou verificar o tamanho\.\nCliente: Corrigindo: 3 metros\.$/;
  await timers[30000]();
  assert.match(lastBriefing,chronological,'A sugestão ao vivo termina na mensagem registrada por último.');
  await element('generate').events.click();
  assert.match(lastBriefing,chronological,'A orientação manual usa o mesmo desempate.');
  simultaneousMessages=[];

  videoCaption='';
  await timers[30000]();
  assert.match(lastBriefing,/Cliente: \[Mídia: video\]/);
  const briefingsBeforeCaption=briefingCalls;
  videoCaption='Medidas da sala no vídeo. Meu e-mail é teste@example.test.';
  await timers[30000]();
  assert.equal(briefingCalls,briefingsBeforeCaption+1,'A legenda confirmada no mesmo vídeo muda o contexto.');
  assert.match(lastBriefing,/Cliente: \[Mídia: video\].*Medidas da sala/);
  assert.doesNotMatch(lastBriefing,/teste@example\.test/);
  await timers[30000]();
  assert.equal(briefingCalls,briefingsBeforeCaption+1,'Uma legenda idêntica não renova a sugestão.');
  videoCaption=null;

  latestCustomerMessage='Qual o prazo para o tecido claro?';
  holdAdvice=true;
  const beforeDelayedReply=briefingCalls;
  const liveForOldHistory=timers[30000]();
  await flush();
  assert.equal(briefingCalls,beforeDelayedReply+1);
  assert.equal(element('live-advice').hidden,true);
  latestCustomerMessage='Prefiro consultar a opção escura.';
  finishAdvice({analysis:'Mensagem para WhatsApp: Sugestão antiga sobre tecido claro.'});
  await liveForOldHistory;
  assert.equal(element('live-advice').hidden,true);
  assert.equal(element('live-copy').hidden,true);
  assert.equal(element('live-copy').dataset.draft,'');
  assert.match(element('live-status').textContent,/histórico mudou/i);
  assert.equal(briefingCalls,beforeDelayedReply+1,'A verificação não pode chamar a IA novamente no mesmo ciclo.');
  await timers[30000]();
  assert.match(lastBriefing,/Prefiro consultar a opção escura/);
  assert.equal(element('live-advice').hidden,false);
  latestCustomerMessage='';

  const chatBeforeLiveArrival=activeChat;
  activeChat={...chatBeforeLiveArrival,activity:{incoming:1,lastIncomingId:'live-visible-1'}};
  latestCustomerMessage='Preciso confirmar a medida da mesa.';
  holdAdvice=true;
  const beforeLiveArrival=briefingCalls;
  const beforeLiveRecords=generationRecords.length;
  const liveBeforeArrival=timers[30000]();
  await flush();
  assert.equal(briefingCalls,beforeLiveArrival+1);
  activeChat={...chatBeforeLiveArrival,activity:{incoming:2,lastIncomingId:'live-visible-2'}};
  finishAdvice({analysis:'Mensagem para WhatsApp: Resposta ao pedido de medida antigo.'});
  await liveBeforeArrival;
  assert.equal(element('live-advice').hidden,true,'A sugestão anterior à mensagem visível não deve aparecer.');
  assert.equal(element('live-copy').hidden,true);
  assert.match(element('live-status').textContent,/aguarde a sincronização/i);
  assert.equal(generationRecords.length,beforeLiveRecords);
  await timers[30000]();
  assert.equal(briefingCalls,beforeLiveArrival+1,'Mesma versão do histórico não deve gerar outra sugestão.');
  latestCustomerMessage='Já medi a mesa e quero confirmar o tecido.';
  holdGenerationRecord=true;
  const liveAwaitingRecord=timers[30000]();
  await flush();
  assert.match(lastBriefing,/Já medi a mesa e quero confirmar o tecido/);
  assert.equal(briefingCalls,beforeLiveArrival+2);
  assert.equal(generationRecords.length,beforeLiveRecords+1);
  assert.equal(element('live-advice').hidden,false);

  activeChat.activity={incoming:3,lastIncomingId:'live-visible-3'};
  onRuntimeMessage({type:'okada-incoming-message'},{id:chrome.runtime.id,tab:{id:1}});
  await flush();
  assert.equal(element('live-advice').hidden,true);
  assert.match(element('live-status').textContent,/aguarde a sincronização/i);
  finishGenerationRecord([{ id: 'registro-fixture-atrasado' }]);
  await liveAwaitingRecord;
  assert.match(element('live-status').textContent,/aguarde a sincronização/i,
    'A confirmação tardia da auditoria não pode anunciar como atual uma sugestão descartada.');
  const beforeLiveRetry=briefingCalls;
  const beforeLiveRetryRecords=generationRecords.length;
  await timers[30000]();
  assert.equal(briefingCalls,beforeLiveRetry,'O ciclo seguinte deve aguardar a sincronização após descartar uma sugestão exibida.');
  assert.equal(generationRecords.length,beforeLiveRetryRecords);
  assert.equal(element('live-copy').hidden,true);

  brunoStage='proposta';
  await element('refresh-contacts').events.click();
  await flush();
  assert.equal(briefingCalls,beforeLiveRetry,'Atualizar só a etapa do contato não sincroniza a mensagem recebida.');

  const waitingChat=activeChat;
  activeChat={source:'crm',leadId:'lucas'};
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'lucas');
  assert.equal(element('live-advice').hidden,false);
  const beforeReturnToWaitingChat=briefingCalls;
  activeChat=waitingChat;
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'bruno');
  assert.equal(briefingCalls,beforeReturnToWaitingChat,'Voltar ao contato não pode regenerar a sugestão com o histórico descartado.');
  assert.equal(element('live-advice').hidden,true);
  assert.match(element('live-status').textContent,/sincronização/i);
  latestCustomerMessage='Quero ver amostras antes de confirmar.';
  await timers[30000]();
  assert.match(lastBriefing,/Quero ver amostras/);
  assert.equal(briefingCalls,beforeReturnToWaitingChat+1);
  assert.equal(element('live-advice').hidden,false);
  brunoStage='novo';
  await element('refresh-contacts').events.click();
  await flush();
  activeChat=chatBeforeLiveArrival;
  latestCustomerMessage='';

  const follow=element('follow-whatsapp');
  follow.checked=false;
  follow.events.change();
  activeChat={phone:'5544000000001',label:'Conversa fictícia vinculada',
    activity:{incoming:1,lastIncomingId:'manual-live-1'}};
  await element('link-chat').events.click();
  assert.match(element('follow-status').textContent,/vinculada manualmente/i);
  latestCustomerMessage='Quero confirmar a cor do tecido.';
  holdAdvice=true;
  const beforeLinkedRecord=generationRecords.length;
  const linkedLiveAdvice=timers[30000]();
  await flush();
  assert.match(lastBriefing,/confirmar a cor do tecido/);
  activeChat.activity={incoming:2,lastIncomingId:'manual-live-2'};
  finishAdvice({analysis:'Mensagem para WhatsApp: Sugestão antiga do vínculo manual.'});
  await linkedLiveAdvice;
  assert.equal(element('live-advice').hidden,true,'A sugestão do vínculo manual precisa respeitar a nova mensagem.');
  assert.equal(element('live-copy').hidden,true);
  assert.equal(generationRecords.length,beforeLinkedRecord);

  latestCustomerMessage='Agora queria confirmar a profundidade.';
  await timers[30000]();
  assert.equal(element('live-copy').hidden,false);
  const beforeLinkedCopy=clipboard.length;
  activeChat.activity={incoming:3,lastIncomingId:'manual-live-3'};
  await element('live-copy').events.click();
  assert.equal(clipboard.length,beforeLinkedCopy,'A mensagem ainda não sincronizada também impede copiar no vínculo manual.');
  assert.equal(element('live-copy').hidden,true);
  const beforeLinkedRetry=briefingCalls;
  const beforeLinkedRetryRecords=generationRecords.length;
  await timers[30000]();
  assert.equal(briefingCalls,beforeLinkedRetry,'Descartar ao copiar também deve impedir nova geração com o mesmo histórico.');
  assert.equal(generationRecords.length,beforeLinkedRetryRecords);
  assert.equal(element('live-copy').hidden,true);
  latestCustomerMessage='A profundidade correta é 80 centímetros.';
  await timers[30000]();
  assert.match(lastBriefing,/80 centímetros/);
  assert.equal(briefingCalls,beforeLinkedRetry+1);
  assert.equal(element('live-copy').hidden,false);
  activeChat=chatBeforeLiveArrival;
  latestCustomerMessage='';
  follow.checked=true;
  follow.events.change();
  await flush();

  // O retorno da IA pode chegar antes da próxima verificação periódica da conversa.
  holdAdvice=true;
  activeChat = { source: 'crm', leadId: 'lucas' };
  await timers[900]();
  await flush();
  assert.equal(typeof finishAdvice,'function');
  activeChat = { privateId: '123456789@lid', label: 'Bruno' };
  assert.equal(element('contact').value,'lucas');
  assert.equal(element('live-advice').hidden,true);
  finishAdvice({analysis:'Sugestão atrasada de Lucas'});
  await flush();
  assert.equal(element('contact').value,'bruno');
  assert.doesNotMatch(element('live-advice').textContent,/Sugestão atrasada de Lucas/);
  assert.match(element('live-advice').textContent,/combinar retorno/);

  holdHistory=true;
  activeChat={source:'crm',leadId:'lucas'};
  await timers[900]();
  await flush();
  assert.equal(heldHistorySignal?.aborted,false);
  activeChat={privateId:'123456789@lid',label:'Bruno'};
  await timers[900]();
  await flush();
  assert.equal(heldHistorySignal.aborted,true,'A leitura da conversa anterior deve ser cancelada.');
  assert.equal(element('contact').value,'bruno');
  assert.match(element('live-advice').textContent,/combinar retorno/);

  // Switching must free the live suggestion even when the previous response is still pending.
  holdCancelableAdvice=true;
  activeChat={source:'crm',leadId:'lucas'};
  await timers[900]();
  await flush();
  assert.equal(heldAdviceSignal?.aborted,false);
  const beforeSwitch=briefingCalls;
  activeChat={privateId:'123456789@lid',label:'Bruno'};
  await timers[900]();
  await flush();
  assert.equal(heldAdviceSignal.aborted,true,'A consulta da IA da conversa anterior deve ser cancelada.');
  assert.equal(briefingCalls,beforeSwitch+1);
  assert.equal(element('contact').value,'bruno');
  assert.match(element('live-advice').textContent,/combinar retorno/);

  holdAdvice=true;
  const firstManualRun=element('generate').events.click();
  await flush();
  const finishFirstManual=finishAdvice;
  const firstManualSignal=heldRequestSignal;
  assert.equal(element('generate').disabled,true);
  activeChat={source:'crm',leadId:'lucas'};
  await timers[900]();
  await flush();
  assert.equal(element('contact').value,'lucas');
  assert.equal(element('generate').disabled,false,'A orientação manual anterior não deve prender o botão do contato seguinte.');
  assert.equal(firstManualSignal.aborted,true);

  holdAdvice=true;
  const secondManualRun=element('generate').events.click();
  await flush();
  assert.notEqual(finishAdvice,finishFirstManual);
  finishFirstManual({analysis:'Mensagem para WhatsApp: Resposta atrasada da conversa anterior.'});
  await firstManualRun;
  assert.equal(element('generate').disabled,true,'A resposta anterior não deve liberar o botão da consulta em andamento.');
  assert.equal(element('draft').value,'');
  finishAdvice({analysis:'Mensagem para WhatsApp: Resposta da conversa atual.'});
  await secondManualRun;
  assert.equal(element('draft').value,'Resposta da conversa atual.');
  assert.equal(element('generate').disabled,false);
  activeChat={privateId:'123456789@lid',label:'Bruno'};
  await timers[900]();
  await flush();

  holdAdvice=true;
  const generating=element('generate').events.click();
  await flush();
  activeChat=null;
  finishAdvice({analysis:'Mensagem para WhatsApp: Rascunho de uma conversa que fechou.'});
  await generating;
  await flush();
  assert.equal(element('contact').value,'');
  assert.equal(element('result').hidden,true);
  assert.equal(element('draft').value,'');
  assert.equal(element('live-advice').hidden,true);
  activeChat = { privateId: '123456789@lid', label: 'Bruno' };
  await timers[900]();
  await flush();

  holdAdvice=true;
  const beforeManualContextChange=briefingCalls;
  const previousManual=element('generate').events.click();
  await flush();
  assert.equal(briefingCalls,beforeManualContextChange+1);
  latestCustomerMessage='Antes de decidir, quero confirmar se o tecido é lavável.';
  finishAdvice({analysis:'Mensagem para WhatsApp: Resposta manual sem a mensagem mais recente.'});
  await previousManual;
  assert.equal(element('result').hidden,true);
  assert.equal(element('draft').value,'');
  assert.equal(element('generate').disabled,false);
  assert.match(element('status').textContent,/histórico mudou/i);
  assert.equal(briefingCalls,beforeManualContextChange+1);
  await element('generate').events.click();
  assert.match(lastBriefing,/confirmar se o tecido é lavável/);
  assert.equal(element('result').hidden,false);
  latestCustomerMessage='';

  const listedChat=activeChat;
  activeChat={...listedChat,activity:{incoming:1,lastIncomingId:'false_chat_1'}};
  latestCustomerMessage='Quero revisar o orçamento antes de fechar.';
  holdAdvice=true;
  const beforeUnsyncedArrival=briefingCalls;
  const recordsBeforeUnsyncedArrival=generationRecords.length;
  const beforeArrival=element('generate').events.click();
  await flush();
  assert.equal(briefingCalls,beforeUnsyncedArrival+1);
  activeChat={...listedChat,activity:{incoming:2,lastIncomingId:'false_chat_2'}};
  finishAdvice({analysis:'Mensagem para WhatsApp: Rascunho anterior à nova mensagem.'});
  await beforeArrival;
  assert.equal(element('result').hidden,true);
  assert.equal(element('draft').value,'');
  assert.equal(element('generate').disabled,false);
  assert.match(element('status').textContent,/mensagem nova durante a geração/i);
  assert.equal(briefingCalls,beforeUnsyncedArrival+1);

  await element('generate').events.click();
  assert.equal(briefingCalls,beforeUnsyncedArrival+1,'Gerar novamente deve aguardar a entrada ainda não sincronizada.');
  assert.equal(generationRecords.length,recordsBeforeUnsyncedArrival);
  assert.equal(element('result').hidden,true);
  assert.match(element('status').textContent,/sincronização/i);

  latestCustomerMessage='Preciso rever o prazo de entrega.';
  await element('generate').events.click();
  assert.match(lastBriefing,/rever o prazo de entrega/);
  assert.equal(element('result').hidden,false);
  assert.equal(briefingCalls,beforeUnsyncedArrival+2);

  activeChat.activity={incoming:3,lastIncomingId:'false_chat_3'};
  const copiesBeforeUnsynced=clipboard.length;
  await element('copy').events.click();
  await element('generate').events.click();
  assert.equal(clipboard.length,copiesBeforeUnsynced);
  assert.equal(briefingCalls,beforeUnsyncedArrival+2,'Descartar ao copiar também deve manter a espera.');

  latestCustomerMessage='A entrega pode ficar para janeiro.';
  await element('generate').events.click();
  assert.match(lastBriefing,/entrega pode ficar para janeiro/);
  assert.equal(briefingCalls,beforeUnsyncedArrival+3);
  activeChat.activity={incoming:4,lastIncomingId:'false_chat_4'};
  onRuntimeMessage({type:'okada-incoming-message'},{id:chrome.runtime.id,tab:{id:1}});
  await flush();
  assert.equal(element('result').hidden,true);
  await element('generate').events.click();
  assert.equal(briefingCalls,beforeUnsyncedArrival+3,'O descarte automático também deve impedir a nova geração prematura.');

  latestCustomerMessage='O endereço de entrega foi confirmado.';
  await element('generate').events.click();
  assert.match(lastBriefing,/endereço de entrega foi confirmado/);
  assert.equal(briefingCalls,beforeUnsyncedArrival+4);
  activeChat=listedChat;
  latestCustomerMessage='';

  await element('generate').events.click();
  element('draft').value='Rascunho editado pelo consultor.';
  const copiedBeforeUpdate=clipboard.length;
  holdAdvice=true;
  priceObjection=true;
  const updating=timers[30000]();
  await flush();
  assert.match(lastBriefing,/Cliente: Achei caro/);
  assert.equal(element('contact').value,'bruno');
  assert.equal(element('live-advice').hidden,true);
  assert.equal(element('live-advice').textContent,'');
  assert.equal(element('live-copy').hidden,true);
  await element('live-copy').events.click();
  assert.equal(clipboard.length,copiedBeforeUpdate);
  await element('copy').events.click();
  assert.equal(clipboard.at(-1),'Rascunho editado pelo consultor.');
  finishAdvice({analysis:''});
  await updating;
  assert.match(element('live-status').textContent,/tentará novamente/);
  assert.equal(element('live-copy').hidden,true);
  assert.equal(element('live-advice').hidden,true);
  await timers[30000]();
  assert.match(element('live-advice').textContent,/revisar o que está incluído/);
  assert.equal(element('live-advice').hidden,false);
  assert.equal(element('live-copy').hidden,true);

  const briefingsBeforeControl=briefingCalls;
  controlArrived=true;
  await timers[30000]();
  assert.equal(briefingCalls,briefingsBeforeControl,'Um evento de controle não deve renovar a sugestão.');
  reactionArrived=true;
  await timers[30000]();
  assert.equal(briefingCalls,briefingsBeforeControl,'Uma reação não deve renovar a sugestão.');
  unknownArrived=true;
  await timers[30000]();
  assert.equal(briefingCalls,briefingsBeforeControl,'Um evento sem tipo identificado não deve renovar a sugestão.');
  assert.match(element('live-advice').textContent,/revisar o que está incluído/);
  await element('generate').events.click();
  assert.match(lastBriefing,/Cliente: Achei caro/);
  assert.doesNotMatch(lastBriefing,/Mídia: (protocol|reaction|unknown)/);

  latestCustomerMessage='Confirma o próximo passo do orçamento fictício?';
  holdCancelableAdvice=true;
  const staleLiveAdvice=timers[30000]();
  await flush();
  const oldStageSignal=heldAdviceSignal;
  assert.equal(oldStageSignal.aborted,false);
  assert.match(lastBriefing,/Etapa no CRM: novo/);
  brunoStage='proposta';
  await element('refresh-contacts').events.click();
  assert.equal(oldStageSignal.aborted,true,'A orientação pendente perdeu a etapa e o contexto anteriores.');
  await staleLiveAdvice;
  await flush();
  assert.equal(element('contact').value,'bruno');
  assert.match(lastBriefing,/Etapa no CRM: proposta/);
  const updatedBriefings=briefingCalls;
  await element('refresh-contacts').events.click();
  await flush();
  assert.equal(briefingCalls,updatedBriefings,'Uma carteira idêntica não deve pedir outra orientação.');

  await element('unlink-chat').events.click();
  assert.equal(linked['okadaChatLink:pilot:123456789@lid'], undefined);
  assert.equal(element('contact').value, '');
  assert.equal(element('live-advice').hidden, true);
  assert.equal(element('unlink-chat').hidden, true);

  activeChat={source:'crm',leadId:'lucas'};
  await timers[900]();await flush();
  await element('generate').events.click();
  assert.equal(element('result').hidden,false);
  const beforeWithdraw=clipboard.length;
  withdrawnContact='lucas';
  await element('copy').events.click();
  assert.equal(clipboard.length,beforeWithdraw,'Um contato retirado da carteira não pode ter seu rascunho copiado.');
  assert.equal(element('contact').value,'');
  assert.equal(element('draft').value,'');
  assert.equal(element('live-copy').hidden,true);

  withdrawnContact=null;
  await element('refresh-contacts').events.click();
  await timers[900]();await flush();
  assert.equal(element('contact').value,'lucas');
  withdrawnContact='lucas';
  const priorBriefings=briefingCalls;
  await element('generate').events.click();
  assert.equal(briefingCalls,priorBriefings,'A geração deve parar ao confirmar que o contato saiu da carteira.');
  assert.equal(element('contact').value,'');

  emptyPortfolio = true;
  activeChat = { reason: 'no-phone', label: 'Bruno' };
  const readsBeforeEmptyPortfolio = whatsappReads;
  await element('refresh-contacts').events.click();
  await timers[900]();
  assert.match(element('status').textContent,/Sua conta não tem contatos disponíveis/);
  assert.equal(whatsappReads, readsBeforeEmptyPortfolio, 'Carteira vazia não precisa consultar a aba');
  assert.equal(element('contact').value, '');
  assert.match(element('follow-status').textContent, /Não há contatos disponíveis para acompanhar com esta conta/);
  assert.equal(element('confirm-chat').hidden, true);
  assert.equal(element('live-advice').hidden, true);

  profileRole='arquiteto';
  await element('refresh-contacts').events.click();
  await flush();
  assert.match(element('status').textContent,/perfil Arquiteto.*carteira comercial/);
  assert.equal(element('generate').disabled,true);
  assert.equal(whatsappReads,readsBeforeEmptyPortfolio);
  assert.equal(briefingCalls,priorBriefings);
  assert.equal(roleReads,2);

  pilotTestUntil=new Date(Date.now()+3600000).toISOString();
  await element('refresh-contacts').events.click();
  await flush();
  assert.match(element('status').textContent,/homologação temporária.*ativa.*Nenhum contato de teste.*WhatsApp/);
  assert.equal(element('generate').disabled,true);
  assert.equal(whatsappReads,readsBeforeEmptyPortfolio);
  assert.equal(briefingCalls,priorBriefings);

  pilotTestUntil=new Date(Date.now()-1000).toISOString();
  await element('refresh-contacts').events.click();
  await flush();
  assert.match(element('status').textContent,/perfil Arquiteto.*carteira comercial/);

  profileRole=null;
  await element('refresh-contacts').events.click();
  await flush();
  assert.match(element('status').textContent,/Sua conta não tem contatos disponíveis/);
  assert.equal(roleReads,5);
});

test('reads the selected CRM conversation after a change', () => {
  let handler,observe,visible=true;
  let leadId = 'bruno';
  let response;
  const notifications=[];
  const thread={getClientRects:()=>visible?[{}]:[]};
  const layout={};
  const context = vm.createContext({
    chrome: { runtime: { id: 'copilot', onMessage: { addListener(fn) { handler = fn; } },
      sendMessage:async message=>notifications.push(message.type) } },
    MutationObserver:class {
      constructor(callback){observe=callback;}
      observe(node,options){assert.equal(node,layout);assert.equal(options.attributes,true);}
    },
    document: { querySelector(selector) {
      if(selector==='#conversation-layout')return layout;
      if(selector==='#conversation-layout .conversation-box')return thread;
      assert.equal(selector, '#leads button[data-lead-id][aria-pressed="true"]');
      return leadId ? { dataset: { leadId } } : null;
    } },
  });
  vm.runInContext(fs.readFileSync(path.join(folder, 'active-crm.js'), 'utf8'), context);
  const read = () => {
    handler({ type: 'okada-active-chat' }, { id: 'copilot' }, data => { response = data; });
    return response.leadId;
  };
  assert.equal(read(), 'bruno');
  handler({ type: 'okada-chat-diagnostic' }, { id: 'copilot' }, data => { response = data; });
  assert.equal(response.status,'selected');
  assert.equal(response.leadId,undefined);
  leadId = 'lucas';
  assert.equal(read(), 'lucas');
  handler({ type: 'okada-verify-chat' }, { id: 'copilot' }, data => { response = data; });
  assert.equal(response.leadId,'lucas');
  visible=false;
  handler({ type: 'okada-verify-chat' }, { id: 'copilot' }, data => { response = data; });
  assert.equal(response.leadId,null,'O botão pressionado não identifica uma conversa oculta');
  observe();observe();
  assert.deepEqual(notifications,['okada-selection-changing']);
  handler({ type: 'okada-chat-diagnostic' }, { id: 'copilot' }, data => { response = data; });
  assert.equal(response.status,'no-selection');
  visible=true;observe();
  assert.equal(read(),'lucas');
  leadId = null;
  assert.equal(read(), null);
  handler({ type: 'okada-chat-diagnostic' }, { id: 'copilot' }, data => { response = data; });
  assert.equal(response.status,'no-selection');
});

test('reads the visible contact details phone when that panel replaces the conversation', () => {
  let rowTitle = 'Bruno - Casa Bonita';
  let rowId = null;
  const row = {getAttribute: name => name === 'data-jid' ? rowId : null, querySelectorAll: selector => selector === '[title]' ? [{getAttribute: () => rowTitle}] : []};
  const leaf = textContent => ({textContent, childElementCount: 0, getClientRects: () => [{}]});
  const fields = [leaf('Bruno - Casa Bonita'), leaf('+55 44 99999-2222')];
  const panel = {getClientRects: () => [{}], contains: () => false, querySelector: () => null, querySelectorAll: () => fields};
  const heading = {nodeValue: 'Dados do contato', parentElement: panel};
  let detailsOpen = true;
  let titleOpensDetails = true;
  let clock = 0;
  let selectedRow = row;
  const pendingChecks = [];
  const close = {click(){detailsOpen = false;}};
  panel.querySelector = selector => selector === '#pane-side' ? null : close;
  const title = {get textContent(){return rowTitle;}, getAttribute:()=>null, click(){if(titleOpensDetails)detailsOpen = true;}};
  const chatHeader = {querySelector: () => ({textContent: rowTitle, getAttribute: () => null}), querySelectorAll: () => []};
  const chat = {querySelector: () => chatHeader, querySelectorAll: () => []};
  const context = vm.createContext({
    NodeFilter: {SHOW_TEXT: 4},
    Date: {now: () => clock},
    setTimeout: fn => pendingChecks.push(fn),
    chrome: {runtime: {onMessage: {addListener() {}}}},
    document: {
      body: {},
      addEventListener() {},
      querySelector: selector => detailsOpen ? null : selector === '#main' ? chat : title,
      querySelectorAll: selector => selector.includes('aria-selected') ? [selectedRow] : [],
      createTreeWalker() {
        let pending = detailsOpen;
        return {nextNode() { if (!pending) return null; pending = false; return heading; }};
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(folder, 'active-chat.js'), 'utf8').replace(/\}\)\(\);\s*$/, 'Object.assign(globalThis,{readActiveChat,readChatDiagnostic,followActiveChat,getProbeStatus:()=>probeStatus});})();'), context);
  const read = () => vm.runInContext('readActiveChat()', context);
  assert.equal(read().phone, '5544999992222');
  rowId = '5544999992222@c.us';
  assert.equal(read().phone, '5544999992222');
  // Em uma janela estreita, a ficha de um homônimo pode continuar aberta depois de mudar a linha selecionada.
  rowId = '5544999993333@s.whatsapp.net';
  assert.equal(read().reason, 'changing');
  assert.equal(read().phone, undefined);
  fields[1] = leaf('+55 44 99999-3333');
  assert.equal(read().phone, '5544999993333');
  rowId = '1111111111111@lid';
  assert.equal(read().phone, '5544999993333');
  rowId = '2222222222222@lid';
  assert.equal(read().reason, 'changing');
  assert.equal(read().phone, undefined);
  rowId = null;
  assert.equal(read().reason, 'changing', 'A ficha antiga não deve ser confirmada durante a ausência do identificador');
  assert.equal(read().phone, undefined);
  rowId = '2222222222222@lid';
  assert.equal(read().reason, 'changing');
  fields[1] = leaf('+55 44 99999-4444');
  assert.equal(read().phone, '5544999994444');
  rowId = '5544999994444@c.us';
  assert.equal(read().phone, '5544999994444');
  rowId = null;
  fields[1] = leaf('+55 44 99999-2222');
  detailsOpen = false;
  assert.equal(read().reason, 'no-phone');
  detailsOpen = true;
  assert.equal(read().phone, '5544999992222');
  fields.push(leaf('+55 44 99999-3333'));
  assert.equal(read().phone, undefined);
  fields.pop();
  fields[0] = leaf('Outro contato');
  assert.equal(read().phone, undefined);

  fields[0] = leaf('Bruno - Casa Bonita');
  detailsOpen = false;
  const follow = () => vm.runInContext('followActiveChat()', context);
  const verify = () => vm.runInContext('followActiveChat(false)', context);
  assert.equal(verify().reason,'no-phone');
  assert.equal(detailsOpen,false,'A conferência da cópia não abre a ficha do contato.');
  assert.equal(follow().reason, 'no-phone');
  assert.equal(detailsOpen, true);
  pendingChecks.shift()();
  assert.equal(detailsOpen, false);
  assert.equal(follow().phone, '5544999992222');
  assert.equal(verify().phone,'5544999992222','A conferência aceita o número já confirmado na conversa.');
  assert.equal(verify().label,'Bruno - Casa Bonita','A cópia do nome usa a seleção confirmada no WhatsApp.');
  assert.doesNotMatch(JSON.stringify(vm.runInContext('readChatDiagnostic()',context)),/Bruno|5544999992222/);
  assert.equal(vm.runInContext('getProbeStatus()', context),'close_requested');

  rowTitle = 'Fernanda';
  fields[0] = leaf(rowTitle);
  fields[1] = leaf('+55 44 99999-3333');
  assert.equal(follow().reason, 'no-phone');
  pendingChecks.shift()();
  assert.equal(detailsOpen, false);
  assert.equal(follow().phone, '5544999993333');

  rowTitle = 'Bruno - Casa Bonita';
  fields[0] = leaf(rowTitle);
  fields[1] = leaf('+55 44 99999-2222');
  assert.equal(follow().reason, 'no-phone');
  pendingChecks.shift()();
  assert.equal(follow().phone, '5544999992222');

  selectedRow = {...row};
  assert.equal(follow().reason, 'no-phone');
  rowTitle = 'Fernanda';
  fields[0] = leaf(rowTitle);
  fields[1] = leaf('+55 44 99999-3333');
  pendingChecks.shift()();
  assert.equal(detailsOpen, true, 'does not close the panel after the active row changes');
  assert.equal(vm.runInContext('getProbeStatus()', context),'selection_changed');

  // A slow panel can still be linked, and a click that never opens it is diagnosed.
  detailsOpen = false;
  titleOpensDetails = false;
  assert.equal(follow().reason, 'no-phone');
  pendingChecks.shift()();
  assert.equal(vm.runInContext('getProbeStatus()', context),'opening');
  clock = 2000;
  pendingChecks.shift()();
  assert.equal(vm.runInContext('getProbeStatus()', context),'no_phone_after_title_click');
  assert.equal(follow().reason, 'no-phone');
  assert.equal(pendingChecks.length, 0);

});

test('finds a private ID inside the selected row even without a phone or message IDs',()=>{
  let rowTitle='Contato interno';
  let ids=['123456789@lid'];
  const title={getAttribute:()=> 'Contato interno'};
  const header={querySelector:()=>title,querySelectorAll:()=>[]};
  const main={querySelector:()=>header,querySelectorAll:()=>[]};
  const row={getAttribute:()=>null,querySelectorAll(selector){
    if(selector==='[title]')return [{getAttribute:()=>rowTitle}];
    if(selector==='[data-jid]')return ids.map(id=>({getAttribute:()=>id}));
    return [];
  }};
  let handle;
  const context=vm.createContext({
    chrome:{runtime:{id:'test',onMessage:{addListener:fn=>handle=fn}}},
    NodeFilter:{SHOW_TEXT:4},
    document:{body:{},addEventListener(){},createTreeWalker:()=>({nextNode:()=>null}),querySelector:selector=>selector==='#main'?main:null,
      querySelectorAll:selector=>selector.includes('aria-selected')?[row]:[]}
  });
  vm.runInContext(fs.readFileSync(path.join(folder,'active-chat.js'),'utf8'),context);
  const read=()=>{let value;handle({type:'okada-active-chat'},{id:'test'},v=>{value=v});return value};
  assert.equal(read().privateId,'123456789@lid');
  assert.equal(read().phone,undefined);
  ids.push('987654321@lid');
  assert.equal(read().reason,'ambiguous');
  rowTitle='Outro contato';
  assert.equal(read().reason,'changing');
});

test('preserva o nome do cabeçalho quando a lista não expõe uma linha selecionada', () => {
  const title = { getAttribute: () => 'Contato de teste' };
  const main = {
    querySelector: () => ({ querySelector: () => title, querySelectorAll: () => [] }),
    querySelectorAll: () => []
  };
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener() {} } } },
    document: { querySelector: () => main, querySelectorAll: () => [], addEventListener() {} }
  });
  const script = fs.readFileSync(path.join(folder,'active-chat.js'),'utf8');
  vm.runInContext(script.replace(/\}\)\(\);\s*$/, 'globalThis.readActiveChat=readActiveChat;})();'),context);
  const result = vm.runInContext('readActiveChat()', context);
  assert.equal(result.reason,'no-phone');
  assert.equal(result.label,'Contato de teste');
  assert.equal(result.phone,undefined);
});

test('espera pelo histórico correto inclusive quando o WhatsApp reutiliza a linha de um homônimo',()=>{
  let label='Contato A',rowLabel=label;
  let historyPhone='5544999990001',rowPhone=null,rowPrivateId=null;
  const title={getAttribute:()=>label};
  const header={querySelector:()=>title,querySelectorAll:()=>[]};
  const main={querySelector:()=>header,querySelectorAll:()=>[{getAttribute:()=> 'true_'+historyPhone+'@c.us_msg'}]};
  const row={getAttribute:key=>key==='data-jid'?(rowPhone?rowPhone+'@c.us':rowPrivateId):null,
    querySelectorAll:selector=>selector==='[title]'?[{getAttribute:()=>rowLabel}]:[]};
  let selectedRow=row;
  let handle;
  const context=vm.createContext({
    chrome:{runtime:{id:'test',onMessage:{addListener:fn=>handle=fn}}},
    NodeFilter:{SHOW_TEXT:4},
    document:{body:{},addEventListener(){},createTreeWalker:()=>({nextNode:()=>null}),
      querySelector:selector=>selector==='#main'?main:null,querySelectorAll:()=>[selectedRow]}
  });
  vm.runInContext(fs.readFileSync(path.join(folder,'active-chat.js'),'utf8'),context);
  const read=()=>{let value;handle({type:'okada-verify-chat'},{id:'test'},result=>{value=result});return value;};
  assert.equal(read().phone,historyPhone);
  label='Contato B';
  assert.equal(read().reason,'changing');
  assert.equal(read().phone,undefined);
  rowLabel=label;
  assert.equal(read().reason,'changing');
  assert.equal(read().phone,undefined);
  historyPhone='5544999990002';
  assert.equal(read().phone,historyPhone);
  rowPhone=historyPhone;
  rowLabel=label='Contato B atualizado';
  assert.equal(read().phone,historyPhone,'O identificador independente da linha confirma o mesmo contato ao mudar o nome.');

  // O nome continua igual e a segunda linha não expõe um identificador próprio.
  selectedRow={...row,getAttribute:()=>null};
  const transitioning=read();
  assert.equal(transitioning.reason,'changing');
  assert.equal(transitioning.phone,undefined);
  assert.equal(transitioning.privateId,undefined);
  historyPhone='5544999990003';
  assert.equal(read().phone,historyPhone);

  // Uma linha renovada que comprova o mesmo número continua selecionável.
  rowPhone=historyPhone;
  selectedRow=row;
  assert.equal(read().phone,historyPhone);

  // A lista reaproveita a mesma linha e o título é igual. O histórico da
  // conversa anterior ainda está aberto enquanto o novo contato carrega.
  rowPhone=null;
  rowPrivateId='1000000000999@lid';
  assert.equal(read().reason,'changing');
  assert.equal(read().phone,undefined);
  historyPhone='5544999990004';
  assert.equal(read().phone,historyPhone);
});

test('ignora o telefone do cabeçalho anterior durante a troca mesmo sem mensagens visíveis',()=>{
  const first={label:'Contato fictício A',phone:'5500000000001'};
  const second={label:'Contato fictício B',phone:'5500000000002'};
  let displayed=first;
  const title={getAttribute:()=>displayed.label};
  const header={querySelector:()=>title,querySelectorAll:()=>[{getAttribute:()=>`tel:+${displayed.phone}`}]};
  const main={querySelector:()=>header,querySelectorAll:()=>[]};
  const rowFor=(contact,id)=>({getAttribute:key=>key==='data-jid'?id:null,
    querySelectorAll:selector=>selector==='[title]'?[{getAttribute:()=>contact.label}]:[]});
  const firstRow=rowFor(first,'100000000001@lid'),secondRow=rowFor(second,'100000000002@lid');
  let selected=[firstRow];
  let handle;
  const context=vm.createContext({
    chrome:{runtime:{id:'test',onMessage:{addListener:fn=>handle=fn}}},
    NodeFilter:{SHOW_TEXT:4},
    document:{body:{},addEventListener(){},createTreeWalker:()=>({nextNode:()=>null}),querySelector:selector=>selector==='#main'?main:null,
      querySelectorAll:()=>selected}
  });
  vm.runInContext(fs.readFileSync(path.join(folder,'active-chat.js'),'utf8'),context);
  const read=()=>{let value;handle({type:'okada-verify-chat'},{id:'test'},result=>{value=result});return value;};
  assert.equal(read().phone,first.phone);
  for(const rows of [[firstRow,secondRow],[secondRow]]){
    selected=rows;
    const transitioning=read();
    assert.equal(transitioning.reason,'changing');
    assert.equal(transitioning.phone,undefined);
  }
  displayed=second;
  assert.equal(read().phone,second.phone);

  first.label=second.label='Contato fictício';
  assert.equal(read().phone,second.phone);
  selected=[firstRow];
  const sameName=read();
  assert.equal(sameName.reason,'changing');
  assert.equal(sameName.phone,undefined);
  displayed=first;
  assert.equal(read().phone,first.phone);
});

test('acompanha o contato confirmado pelo nome e descarta a sugestão ao trocar de conversa', verifyNameConfirmation);

test('uses the contact info button and keeps only the verified active conversation', () => {
  let name = 'Pessoa A';
  let phone = '+55 11 99999 0011';
  let drawerOpen = false;
  let clicks = 0;
  let messageId = 'opaque-history-a';
  let rowId;
  const timers = [];
  const events = {};
  const title = { getAttribute: () => name, click() { assert.fail('The header name is plain text'); } };
  const leaf = textContent => ({textContent,childElementCount:0,getClientRects:()=>[{}]});
  const anchor = {getAttribute: () => messageId};
  const row = {querySelectorAll: s => s === '[title]' ? [title] : [], getAttribute: key => key==='data-jid'?rowId:null};
  const button = {
    getAttribute: attribute => ['aria-label','title'].includes(attribute) ? 'Informações de contato' : null,
    click() { clicks++; drawerOpen = true; }
  };
  const header = {
    querySelector: () => title,
    querySelectorAll: s => s.startsWith('button[') ? [button] : []
  };
  const main = {
    contains: node => node === anchor,
    querySelector: s => s === 'header' ? header : anchor,
    querySelectorAll: s => s === '[data-id]' ? [anchor] : []
  };
  const panel = {
    contains: () => false, getClientRects: () => [{}],
    querySelectorAll: () => [leaf(name),leaf(phone)],
    querySelector: s => s.startsWith('button[aria-label=') ? {click() { drawerOpen = false; }} : null
  };
  let listener;
  const source = fs.readFileSync(path.join(folder,'active-chat.js'),'utf8');
  vm.runInNewContext(source,{
    NodeFilter: {SHOW_TEXT:4},
    chrome:{runtime:{id:'fixture',onMessage:{addListener(fn){listener=fn;}}}},
    document:{
      body:{},querySelector:s=>s==='#main'?main:title,
      querySelectorAll:()=>[row],addEventListener:(key,fn)=>{events[key]=fn;},
      createTreeWalker(){
        let next=drawerOpen?{nodeValue:'Dados do contato',parentElement:panel}:null;
        return {nextNode(){const node=next;next=null;return node;}};
      }
    },
    crypto: {randomUUID:()=> 'test-context'},
    setTimeout: fn => timers.push(fn)
  });
  const follow = () => {
    let chat;
    listener({type:'okada-follow-chat'},{id:'fixture'},value=>{chat=value;});
    return chat;
  };

  // A drawer opened manually must stay open. Closing it keeps the right lead.
  drawerOpen = true;
  assert.equal(follow().phone,'5511999990011');
  drawerOpen = false;
  assert.equal(follow().phone,'5511999990011');
  assert.equal(clicks,0);

  // A recycled row and label are insufficient if the actual history changed.
  messageId = 'opaque-history-b';
  phone = '+55 11 99999 0022';
  assert.equal(follow().phone,undefined);
  assert.equal(clicks,1);
  timers.shift()();
  assert.equal(drawerOpen,false);
  assert.equal(follow().phone,'5511999990022');

  events.pointerdown({target:{closest:()=>row}});
  name = 'Pessoa C';
  assert.equal(follow().phone,undefined);
  // Another switch during the asynchronous lookup must invalidate the result.
  events.keydown({target:{closest:()=>row}});
  name = 'Pessoa D';
  phone = '+55 11 99999 0044';
  timers.shift()();
  assert.equal(drawerOpen,true);
  assert.equal(follow().phone,'5511999990044');

  drawerOpen=false;
  name='Pessoa com ID interno';
  messageId='true_123456789@lid_fixture';
  phone='+55 11 99999 0055';
  events.pointerdown({target:{closest:()=>row}});
  const beforePrivate=clicks;
  let verified;
  listener({type:'okada-verify-chat'},{id:'fixture'},value=>{verified=value;});
  assert.equal(verified.privateId,'123456789@lid');
  assert.equal(clicks,beforePrivate,'A verificação passiva não abre a ficha.');

  assert.equal(follow().privateId,'123456789@lid');
  assert.equal(clicks,beforePrivate,'O ID no histórico sozinho não confirma a linha selecionada.');
  rowId='123456789@lid';
  assert.equal(follow().privateId,'123456789@lid');
  assert.equal(clicks,beforePrivate+1,'A ficha pode confirmar o telefone de uma conversa com ID interno.');
  timers.shift()();
  assert.equal(follow().phone,'5511999990055');
  assert.equal(drawerOpen,false);

  messageId='true_223456789@lid_fixture';
  rowId='223456789@lid';
  assert.equal(follow().privateId,'223456789@lid');
  rowId='323456789@lid';
  timers.shift()();
  assert.equal(drawerOpen,true,'Uma linha reaproveitada não autoriza fechar a ficha da seleção anterior.');

  drawerOpen=false;
  events.pointerdown({target:{closest:()=>row}});
  rowId='99999-123@g.us';
  messageId='true_99999-123@g.us_fixture';
  assert.equal(follow().reason,'unsupported');
  assert.equal(clicks,beforePrivate+2,'Conversa de grupo fica fora da consulta à ficha.');
});


test('Copiloto contextual preserva o pedido final e identifica imagem já recebida',()=>{
 const raw=fs.readFileSync(path.join(folder,'panel.js'),'utf8');
 const pieces=[raw.slice(raw.indexOf('const instruction='),raw.indexOf('let session=')),raw.slice(raw.indexOf('function redact('),raw.indexOf('async function loadContacts'))].join('\n');
 const build=vm.runInNewContext(pieces+';buildBriefing');
 const messages=[
  {direction:'entrada',kind:'text',body:'Quero um sofá bege. '+('Texto complementar sobre o projeto. '.repeat(20))+'Confirmam tecido lavável? Meu e-mail é teste@example.com.'},
  {direction:'entrada',kind:'image'},
  ...Array.from({length:18},()=>({direction:'saida',kind:'text',body:'Texto anterior para ocupar o limite. '.repeat(12)}))
 ];
 for(const purpose of ['resposta','followup']){
  const briefing=build({stage:'negociacao',next_contact_on:'2026-12-10',next_contact_action:'Confirmar o tecido'},messages,{purpose,question:'Quais pontos preciso confirmar?'});
  assert.ok(briefing.length<=4500);
  assert.match(briefing,/Quero um sofá bege/);
  assert.match(briefing,/Confirmam tecido lavável/);
  assert.match(briefing,/O cliente já enviou uma imagem/);
  assert.match(briefing,/2026-12-10.*Confirmar o tecido/);
  assert.doesNotMatch(briefing,/teste@example.com/);
 }
});
