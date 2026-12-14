'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../assets/crm-muse.js'),'utf8');
const A='11111111-1111-4111-8111-111111111111';
const B='22222222-2222-4222-8222-222222222222';
const PHOTO='33333333-3333-4333-8333-333333333333';
const lead=id=>({id,source:'muse',display_name:'[TESTE MUSE] Exemplo'});
const details=(id=A)=>({lead_id:id,channel:'instagram',city:'Cidade fictícia',state:'PR',product_interest:'Sofá de teste',room:'Sala fictícia',qualification_summary:'Pré-atendimento fictício, sem contato real.',is_test:true,attachments:[{upload_id:PHOTO,filename:'ambiente-ficticio.png',mime_type:'image/png',byte_size:8}]});
const response=data=>({ok:true,status:200,json:async()=>data});
const defer=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
class Element{
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.hidden=false;this._text='';}
  set textContent(value){this._text=String(value);this.children=[];}
  get textContent(){return this._text+this.children.map(child=>typeof child==='string'?child:child.textContent).join('');}
  set innerHTML(_value){throw new Error('HTML recebido da integração não deve ser interpretado');}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this._text='';this.children=children;}
}
function all(element,predicate){return element.children.flatMap(child=>typeof child==='string'?[]:[...(predicate(child)?[child]:[]),...all(child,predicate)]);}
function harness(handler,options={}){
  const container=new Element('section'),calls=[],created=[],revoked=[],window={};
  const context={window,document:{createElement:tag=>new Element(tag)},AbortController,
    fetch:async(url,request)=>{calls.push({url,request});return handler(url,request);},
    URL:{createObjectURL:blob=>{const url='blob:muse-test-'+(created.length+1);created.push({blob,url});return url;},revokeObjectURL:url=>revoked.push(url)}
  };
  vm.runInNewContext(source,context);
  const panel=window.CrmMuse.createPanel({container,getToken:async()=>options.token??'human-session-test',demoMode:options.demoMode||false});
  return {panel,container,calls,created,revoked,findButton:text=>all(container,item=>item.tagName==='BUTTON'&&item.textContent===text)[0]};
}
test('qualificação Muse aparece sem mensagens, identifica teste e usa texto seguro',async()=>{
  const data=details();data.qualification_summary='<img src=x onerror=alert(1)>\nResumo fictício';
  const h=harness(()=>response(data));
  await h.panel.load(lead(A));
  assert.equal(h.container.hidden,false);
  for(const text of ['Lead qualificado pela Muse','TESTE FICTÍCIO','Instagram','Cidade fictícia / PR','Sofá de teste','Sala fictícia',data.qualification_summary])assert.ok(h.container.textContent.includes(text));
  assert.equal(all(h.container,item=>item.tagName==='IMG').length,0,'A foto deve exigir abertura explícita e HTML no resumo não pode executar');
  assert.equal(h.calls[0].url,'/api/muse-leads?lead_id='+A);
  assert.equal(h.calls[0].request.headers.Authorization,'Bearer human-session-test');
  assert.equal(h.calls[0].request.cache,'no-store');
});
test('demonstração e leads legados não consultam endpoints privados Muse',async()=>{
  const demo=harness(()=>{throw new Error('Não deve consultar a API real');},{demoMode:true});
  await demo.panel.load(lead(A));
  assert.equal(demo.calls.length,0);assert.equal(demo.container.hidden,true);
  const legacy=harness(()=>response(details()));
  await legacy.panel.load({id:A,source:'zapi'});
  assert.equal(legacy.calls.length,0);assert.equal(legacy.container.hidden,true);
});
test('resposta de qualificação atrasada não invade a conversa selecionada',async()=>{
  const delayed=defer();
  const h=harness(url=>url.endsWith(A)?delayed.promise:response({...details(B),city:'Segunda cidade fictícia'}));
  const first=h.panel.load(lead(A));
  await new Promise(resolve=>setImmediate(resolve));
  await h.panel.load(lead(B));
  delayed.resolve(response(details(A)));await first;
  assert.ok(h.calls[0].request.signal.aborted);
  assert.match(h.container.textContent,/Segunda cidade fictícia/);
  assert.doesNotMatch(h.container.textContent,/Cidade fictícia \/ PR/);
});
test('foto exige sessão humana, preserva blob no refresh e revoga ao fechar ou trocar o lead',async()=>{
  const h=harness(url=>url.startsWith('/api/muse-photo?')
    ?{ok:true,status:200,blob:async()=>new Blob(['fake-png'],{type:'image/png'})}:response(details()));
  await h.panel.load(lead(A));
  await h.findButton('Abrir foto privada').onclick();
  assert.equal(h.calls[1].url,'/api/muse-photo?upload_id='+PHOTO);
  assert.equal(h.calls[1].request.headers.Authorization,'Bearer human-session-test');
  const image=all(h.container,item=>item.tagName==='IMG')[0];
  assert.equal(image.src,'blob:muse-test-1');
  await h.panel.load(lead(A));
  assert.equal(all(h.container,item=>item.tagName==='IMG')[0],image,'Refresh de metadados iguais não refaz a imagem');
  assert.equal(h.created.length,1);assert.equal(h.revoked.length,0);
  h.findButton('Fechar foto').onclick();
  assert.deepEqual(h.revoked,['blob:muse-test-1']);
  await h.findButton('Abrir foto privada').onclick();
  await h.panel.load({id:B,source:'zapi'});
  assert.deepEqual(h.revoked,['blob:muse-test-1','blob:muse-test-2']);
  assert.equal(h.container.hidden,true);
});
test('foto que termina após a troca da conversa é descartada sem criar URL',async()=>{
  const delayed=defer();
  const h=harness(url=>url.startsWith('/api/muse-photo?')?{ok:true,status:200,blob:()=>delayed.promise}:response(details()));
  await h.panel.load(lead(A));
  const loading=h.findButton('Abrir foto privada').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  await h.panel.load({id:B,source:'zapi'});
  delayed.resolve(new Blob(['fake-png'],{type:'image/png'}));await loading;
  assert.equal(h.calls[1].request.signal.aborted,true);
  assert.equal(h.created.length,0);assert.equal(h.container.hidden,true);
});
test('revogação do acesso remove metadados e todas as fotos já abertas',async()=>{
  let allowed=true;
  const h=harness(url=>url.startsWith('/api/muse-photo?')
    ?{ok:true,status:200,blob:async()=>new Blob(['fake-png'],{type:'image/png'})}
    :allowed?response(details()):{ok:false,status:403});
  await h.panel.load(lead(A));await h.findButton('Abrir foto privada').onclick();
  allowed=false;await h.panel.load(lead(A));
  assert.deepEqual(h.revoked,['blob:muse-test-1']);
  assert.equal(all(h.container,item=>item.tagName==='IMG').length,0);
  assert.doesNotMatch(h.container.textContent,/Cidade fictícia/);
  assert.match(h.container.textContent,/Não foi possível consultar/);
});

test('recusa de acesso ao abrir outro anexo fecha as fotos da qualificação anterior',async()=>{
  const data=details();
  data.attachments.push({...data.attachments[0],upload_id:B,filename:'segunda-foto-ficticia.png'});
  const h=harness(url=>url.endsWith(PHOTO)
    ?{ok:true,status:200,blob:async()=>new Blob(['fake-png'],{type:'image/png'})}
    :url.endsWith(B)?{ok:false,status:404,json:async()=>({error:'lead_not_found'})}:response(data));
  await h.panel.load(lead(A));
  const buttons=all(h.container,item=>item.tagName==='BUTTON');
  await buttons[0].onclick();
  assert.equal(all(h.container,item=>item.tagName==='IMG').length,1);
  await buttons[1].onclick();

  assert.deepEqual(h.revoked,['blob:muse-test-1']);
  assert.equal(all(h.container,item=>item.tagName==='IMG').length,0);
  assert.doesNotMatch(h.container.textContent,/Resumo do pré-atendimento|segunda-foto-ficticia/);
  assert.match(h.container.textContent,/qualificação não está mais disponível/);
});

test('a falta de um anexo mantém a qualificação acessível',async()=>{
  const h=harness(url=>url.endsWith(PHOTO)
    ?{ok:false,status:404,json:async()=>({error:'photo_not_found'})}:response(details()));
  await h.panel.load(lead(A));
  await h.findButton('Abrir foto privada').onclick();
  assert.match(h.container.textContent,/Resumo do pré-atendimento/);
  assert.match(h.container.textContent,/Não foi possível abrir a foto/);
  assert.equal(h.findButton('Abrir foto privada').disabled,false);
});

test('foto que o navegador não consegue exibir libera a URL e permite nova tentativa',async()=>{
  const data=details();
  const pngHeader=Uint8Array.of(0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a);
  const h=harness(url=>url.endsWith(PHOTO)
    ?{ok:true,status:200,blob:async()=>new Blob([pngHeader],{type:'image/png'})}:response(data));
  await h.panel.load(lead(A));
  await h.findButton('Abrir foto privada').onclick();
  const failedImage=all(h.container,item=>item.tagName==='IMG')[0];
  failedImage.onerror?.();

  assert.deepEqual(h.revoked,['blob:muse-test-1']);
  assert.equal(all(h.container,item=>item.tagName==='IMG').length,0);
  assert.match(h.container.textContent,/Resumo do pré-atendimento/);
  assert.match(h.container.textContent,/O navegador não conseguiu exibir esta foto/);
  const retry=h.findButton('Abrir foto privada');
  assert.equal(retry.hidden,false);
  assert.equal(retry.disabled,false);

  await retry.onclick();
  failedImage.onerror?.();
  assert.equal(all(h.container,item=>item.tagName==='IMG')[0].src,'blob:muse-test-2');
  assert.deepEqual(h.revoked,['blob:muse-test-1'],'Erro atrasado da primeira abertura não fecha uma foto reaberta');
  assert.equal(h.calls.filter(call=>call.url.endsWith(PHOTO)).length,2);
  h.findButton('Fechar foto').onclick();
  assert.deepEqual(h.revoked,['blob:muse-test-1','blob:muse-test-2']);
});

test('resposta com outro lead ou foto de tipo inválido não é apresentada',async()=>{
  const wrong=harness(()=>response(details(B)));
  await wrong.panel.load(lead(A));
  assert.doesNotMatch(wrong.container.textContent,/Cidade fictícia/);
  const invalid=harness(url=>url.startsWith('/api/muse-photo?')
    ?{ok:true,status:200,blob:async()=>new Blob(['<svg/>'],{type:'image/svg+xml'})}:response(details()));
  await invalid.panel.load(lead(A));await invalid.findButton('Abrir foto privada').onclick();
  assert.equal(invalid.created.length,0);
  assert.match(invalid.container.textContent,/Não foi possível abrir a foto/);
});
test('Master exclui somente testes Muse dos indicadores e mantém seu timestamp de entrada',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../crm-master.html'),'utf8');
  const helpers=html.slice(html.indexOf('const isMuseTest='),html.indexOf('const node='));
  const contacts=[
    {...lead(A),created_at:'2026-12-12T10:00:00Z'},
    {id:B,source:'muse',display_name:'Exemplo fictício de lead normal',created_at:'2026-12-12T09:00:00Z'},
    {id:'legacy',source:'zapi',display_name:'[TESTE MUSE] Texto legado',last_message_at:'2026-12-11T09:00:00Z'}
  ];
  const helpersResult=new Function('leads',helpers+';return {businessLeads,leadActivity};')(contacts);
  assert.deepEqual(helpersResult.businessLeads().map(item=>item.id),[B,'legacy']);
  assert.equal(helpersResult.leadActivity(contacts[0]),contacts[0].created_at);
  assert.equal(helpersResult.leadActivity(contacts[2]),contacts[2].last_message_at);
});

function assignmentHarness(request){
  const script=fs.readFileSync(path.join(__dirname,'../assets/crm-muse-assignment.js'),'utf8');
  const owner='55555555-5555-4555-8555-555555555555';
  const revision='66666666-6666-4666-8666-666666666666';
  const move='77777777-7777-4777-8777-777777777777';
  const candidates=[{id:A,full_name:'Alfa'},{id:B,full_name:'Beta'},{id:owner,full_name:'Gama'}];
  const form=new Element('form'),controls=new Element('fieldset'),select=new Element('select');
  const status=new Element('p'),history=new Element('ul'),window={};
  let submit;
  form.querySelector=selector=>({fieldset:controls,select,'[role="status"]':status,ul:history})[selector];
  form.addEventListener=(event,listener)=>{assert.equal(event,'submit');submit=listener;};
  function Option(text,value){this.textContent=text;this.value=value;}
  const calls=[],updates=[];
  const current={...lead(PHOTO),owner_consultant_id:A};
  let result={owner_consultant_id:A,candidates,revision:null,history:[]};
  vm.runInNewContext(script,{window,AbortController,Option,document:{createElement:tag=>new Element(tag)},crypto:{randomUUID:()=>move}});
  const panel=window.CrmMuseAssignment.create({
    form,
    request:async(id,body)=>{
      calls.push({id,body});
      return request(id,body,result);
    },
    onUpdated(id,ownerId){updates.push({id,ownerId});current.owner_consultant_id=ownerId;}
  });
  return {panel,current,calls,updates,select,status,history,controls,owner,candidates,revision,
    submit:()=>submit({preventDefault(){}}),setResult:next=>{result=next;}};
}

test('Master sincroniza a carteira e o histórico quando outra sessão reatribui o lead durante uma gravação',async()=>{
  const {panel,current,calls,updates,select,status,history,controls,owner,candidates,revision,submit,setResult}=assignmentHarness(async(id,body,result)=>{
    if(body)throw Object.assign(new Error('Conflito'),{status:409});
    return result;
  });
  await panel.load(current);
  assert.deepEqual(updates,[]);
  setResult({owner_consultant_id:owner,candidates,revision,history:[{
    changed_at:'2026-12-14T00:59:00Z',actor_name:'Diretora fictícia',prior_owner_name:'Alfa',new_owner_name:'Gama'
  }]});
  select.value=B;
  await submit();
  assert.deepEqual(updates,[{id:PHOTO,ownerId:owner}]);
  assert.equal(calls.length,3);
  assert.equal(calls[1].body.expected_owner,A);
  assert.equal(calls[2].body,undefined);
  assert.deepEqual(select.children.map(option=>option.value),['',A,B]);
  assert.match(history.textContent,/Diretora fictícia moveu de Alfa para Gama/);
  assert.match(status.textContent,/A atribuição mudou/);
  assert.equal(controls.disabled,false);
});

test('Master relê uma reatribuição observada e preserva a gravação em andamento',async()=>{
  let delayedRead,delayedWrite;
  const {panel,current,calls,updates,select,history,owner,candidates,revision,submit,setResult}=assignmentHarness(async(id,body,result)=>{
    if(body)return delayedWrite.promise;
    return delayedRead?.promise??result;
  });
  await panel.load(current);
  select.value=B;
  await panel.refresh(current,A);
  assert.equal(select.value,B);
  assert.equal(calls.length,1);

  delayedRead=defer();
  const refresh=panel.refresh(current,owner);
  await panel.refresh(current,owner);
  assert.equal(calls.length,2,'Agrupa leituras simultâneas da mesma conversa');
  delayedRead.resolve({owner_consultant_id:owner,candidates,revision,history:[{
    changed_at:'2026-12-14T00:59:00Z',actor_name:'Diretora fictícia',prior_owner_name:'Alfa',new_owner_name:'Gama'
  }]});
  await refresh;
  assert.deepEqual(updates,[{id:PHOTO,ownerId:owner}]);
  assert.match(history.textContent,/Diretora fictícia moveu de Alfa para Gama/);
  assert.deepEqual(select.children.map(option=>option.value),['',A,B]);

  delayedRead=null;
  delayedWrite=defer();
  select.value=B;
  const saving=submit();
  await panel.refresh(current,A);
  assert.equal(calls.length,3,'Uma leitura antiga da carteira não cancela a gravação em andamento');
  assert.equal(calls[2].body.expected_owner,owner);
  const confirmed={owner_consultant_id:B,candidates,revision:'nova-revisao',history:[]};
  setResult(confirmed);delayedWrite.resolve(confirmed);
  await saving;
  await panel.refresh(current,owner);
  assert.equal(calls.length,4);
  assert.equal(calls[3].body,undefined);
  assert.equal(current.owner_consultant_id,B,'Uma carteira atrasada não desfaz a atribuição confirmada');
});
