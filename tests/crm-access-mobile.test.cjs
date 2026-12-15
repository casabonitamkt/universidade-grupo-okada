'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const mobile=fs.readFileSync(path.join(__dirname,'../assets/crm-mobile.js'),'utf8');
const access=fs.readFileSync(path.join(__dirname,'../assets/crm-access.js'),'utf8');
const worker=fs.readFileSync(path.join(__dirname,'../crm-sw.js'),'utf8');
const fixtureUser={id:'11111111-1111-4111-8111-111111111111',email:'consultora.ficticia@example.invalid'};
const fixtureSession={user:fixtureUser,access_token:'fictitious-human-session'};
const fixtureKey=Buffer.concat([Buffer.from([4]),Buffer.alloc(64,1)]).toString('base64url');
const endpoint='https://fcm.googleapis.com/fcm/send/fictitious-subscription';
const settle=()=>new Promise(resolve=>setImmediate(resolve));
class Element{
  constructor(tag='div'){this.tagName=tag.toUpperCase();this.children=[];this._text='';this.hidden=false;this.disabled=false;this.value='';this.checked=false;this.listeners={};this.attributes={};this.classList={add:()=>{},toggle:()=>{}};}
  set textContent(value){this._text=String(value);this.children=[];}
  get textContent(){return this._text+this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}
  set innerHTML(_){throw new Error('Never render Auth or push data as HTML');}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this._text='';this.children=children;}
  setAttribute(key,value){this.attributes[key]=value;}
  addEventListener(type,fn){this.listeners[type]=fn;}
}
function all(element,predicate){return element.children.flatMap(x=>typeof x==='string'?[]:[...(predicate(x)?[x]:[]),...all(x,predicate)]);}
function mobileHarness(options={}){
  const calls=[],steps=[],events={},documentEvents={},container=new Element('section');
  let localSubscription=options.existing?subscription():null,permission=options.permission||'default',unsubscribed=0;
  function subscription(){return {endpoint,toJSON(){return {endpoint,keys:{p256dh:'fictitious-public-key',auth:'fictitious-auth'}}},async unsubscribe(){steps.push('unsubscribe-device');unsubscribed++;localSubscription=null;return true;}};}
  const registration={active:{},pushManager:{async getSubscription(){return localSubscription;},async subscribe(settings){steps.push('subscribe-device');assert.equal(settings.userVisibleOnly,true);localSubscription=subscription();return localSubscription;}}};
  const window={isSecureContext:true,atob:v=>Buffer.from(v,'base64').toString('binary'),addEventListener:(type,fn)=>{events[type]=fn;},matchMedia:()=>({matches:options.standalone??false}),PushManager:function(){},navigator:{userAgent:options.ios?'iPhone':'Android',maxTouchPoints:options.ios?1:0,serviceWorker:{register:async(url,settings)=>{steps.push('register');assert.equal(url,'/crm-sw.js');assert.equal(settings.scope,'/');return registration;},getRegistration:async()=>registration,ready:Promise.resolve(registration)}}};
  window.Notification={get permission(){return permission;},requestPermission(){steps.push('request-permission');permission=options.denied?'denied':'granted';return Promise.resolve(permission);}};
  const document={hidden:false,createElement:tag=>new Element(tag),addEventListener:(type,listener)=>{documentEvents[type]=listener;}};
  const context={window,document,Uint8Array,AbortSignal,
    fetch:async(url,request)=>{steps.push('api-'+request.method);calls.push({url,request});const body=request.body?JSON.parse(request.body):null;return options.handler?options.handler(body,request):{ok:true,status:200,json:async()=>body?{ok:true}:{public_key:fixtureKey,subscribed:false,subscription_count:0,user_id:fixtureUser.id}};}
  };
  vm.runInNewContext(mobile,context);
  const getToken=async()=>{steps.push('token');return options.token===null?null:'fictitious-human-session';};
  const panel=options.noMount?null:window.CrmMobile.mount({container,getToken});
  function changeVisibility(hidden){document.hidden=hidden;documentEvents.visibilitychange?.();}
  return {window,panel,container,calls,steps,events,getToken,changeVisibility,setPermission:value=>{permission=value;},unsubscribed:()=>unsubscribed,button:text=>all(container,e=>e.tagName==='BUTTON'&&e.textContent===text)[0]};
}
test('PWA initialization never requests permission or registers an account subscription automatically',async()=>{
  const h=mobileHarness({noMount:true});h.window.CrmMobile.init();await settle();
  assert.equal(h.steps.includes('request-permission'),false);assert.equal(h.calls.length,0);
  assert.equal(h.steps.includes('subscribe-device'),false);
});
test('mobile configuration uses a human session and disables notifications in iPhone browser until installed',async()=>{
  const h=mobileHarness({ios:true});await settle();
  assert.match(h.container.textContent,/tela inicial/);
  assert.equal(h.button('Ativar avisos neste aparelho').disabled,true);
  assert.equal(h.calls[0].request.headers.Authorization,'Bearer fictitious-human-session');
  assert.equal(h.calls[0].request.cache,'no-store');
  assert.equal(h.steps.includes('request-permission'),false);
});
test('permission is requested by the click before async Auth work; subscription and test follow confirmation',async()=>{
  const h=mobileHarness();await settle();h.steps.length=0;
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
  const click=h.button('Ativar avisos neste aparelho').onclick();
  assert.equal(h.steps[0],'request-permission');await click;
  const post=h.calls.find(x=>x.request.method==='POST');assert.equal(JSON.parse(post.request.body).action,'subscribe');
  assert.equal(JSON.parse(post.request.body).subscription.endpoint,endpoint);
  assert.equal(h.button('Testar aviso neste aparelho').disabled,false);
  await h.button('Testar aviso neste aparelho').onclick();
  const payload=JSON.parse(h.calls.at(-1).request.body);
  assert.equal(payload.action,'test');assert.equal(payload.endpoint,endpoint);
  assert.match(h.container.textContent,/Teste solicitado/);
});
test('an existing device still requires consent when it is not linked to this account',async()=>{
  const h=mobileHarness({existing:true,permission:'granted'});await settle();
  assert.deepEqual(h.calls.filter(x=>x.request.body).map(x=>JSON.parse(x.request.body).action),['subscription_status']);
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
  assert.match(h.container.textContent,/confirmar o vínculo/);
  await h.button('Ativar avisos neste aparelho').onclick();
  assert.equal(h.steps.includes('subscribe-device'),false);
  assert.equal(JSON.parse(h.calls.at(-1).request.body).action,'subscribe');
});
test('a rejected test clears a previously confirmed device link until the user links it again',async()=>{
  let linked=true;
  const h=mobileHarness({existing:true,permission:'granted',handler:async body=>{
    if(body?.action==='test'&&!linked)return {ok:false,status:409,json:async()=>({error:'device_not_subscribed'})};
    if(body?.action==='subscribe')linked=true;
    return {ok:true,status:200,json:async()=>body?{subscribed:linked}:{public_key:fixtureKey}};
  }});
  await settle();
  const testButton=h.button('Testar aviso neste aparelho');
  assert.equal(testButton.disabled,false);
  linked=false;
  await testButton.onclick();
  assert.equal(testButton.disabled,true);
  assert.match(h.container.textContent,/vínculo deste aparelho não está ativo/);
  assert.deepEqual(h.calls.filter(call=>call.request.body).map(call=>JSON.parse(call.request.body).action),['subscription_status','test']);

  await h.button('Ativar avisos neste aparelho').onclick();
  assert.equal(testButton.disabled,false);
  assert.equal(h.steps.includes('request-permission'),false);
  assert.equal(h.steps.includes('subscribe-device'),false);
  assert.equal(JSON.parse(h.calls.at(-1).request.body).action,'subscribe');
});
test('reopening the CRM recognizes an active link without activating or sending a test',async()=>{
  let subscribed=true;
  const h=mobileHarness({existing:true,permission:'granted',handler:async body=>({
    ok:true,status:200,json:async()=>body?{subscribed}:{public_key:fixtureKey,subscribed:true}
  })});
  await settle();
  assert.equal(h.button('Testar aviso neste aparelho').disabled,false);
  assert.match(h.container.textContent,/Avisos vinculados à sua conta neste aparelho/);
  assert.deepEqual(JSON.parse(h.calls.at(-1).request.body),{action:'subscription_status',endpoint});
  assert.equal(h.steps.includes('request-permission'),false);
  subscribed=false;
  await h.panel.refresh();
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
  assert.doesNotMatch(h.container.textContent,/Avisos vinculados/);
  assert.deepEqual(h.calls.filter(x=>x.request.body).map(x=>JSON.parse(x.request.body).action),['subscription_status','subscription_status']);
});
test('returning from phone settings refreshes notification permission without sending or subscribing',async()=>{
  const h=mobileHarness({ios:true,standalone:true,existing:true,permission:'granted',handler:async body=>({
    ok:true,status:200,json:async()=>body?{subscribed:true}:{public_key:fixtureKey}
  })});
  await settle();
  const testButton=h.button('Testar aviso neste aparelho');
  assert.equal(testButton.disabled,false);
  const firstCallCount=h.calls.length;

  h.changeVisibility(true);
  h.setPermission('denied');
  await settle();
  assert.equal(h.calls.length,firstCallCount);
  h.changeVisibility(false);
  await settle();
  assert.equal(testButton.disabled,true);
  assert.equal(h.button('Ativar avisos neste aparelho').disabled,true);
  assert.match(h.container.textContent,/avisos estão bloqueados/);

  h.changeVisibility(true);
  h.setPermission('granted');
  h.changeVisibility(false);
  await settle();
  assert.equal(testButton.disabled,false);
  assert.match(h.container.textContent,/Avisos vinculados à sua conta/);
  assert.deepEqual(h.calls.filter(call=>call.request.body).map(call=>JSON.parse(call.request.body).action),['subscription_status','subscription_status']);
  assert.equal(h.steps.includes('request-permission'),false);
  assert.equal(h.steps.includes('subscribe-device'),false);

  const callCount=h.calls.length;
  h.panel.dispose();
  h.changeVisibility(false);
  await settle();
  assert.equal(h.calls.length,callCount);
});

test('revogar a permissão com a tela aberta impede o teste antes de uma atualização da página',async()=>{
  const h=mobileHarness({existing:true,permission:'granted',handler:async body=>({
    ok:true,status:200,json:async()=>body?{subscribed:true}:{public_key:fixtureKey}
  })});
  await settle();
  const testButton=h.button('Testar aviso neste aparelho');
  assert.equal(testButton.disabled,false);
  h.setPermission('denied');
  await testButton.onclick();
  assert.equal(testButton.disabled,true);
  assert.equal(h.button('Ativar avisos neste aparelho').disabled,true);
  assert.equal(h.button('Desativar avisos deste aparelho').disabled,false);
  assert.match(h.container.textContent,/avisos estão bloqueados/);
  assert.deepEqual(h.calls.filter(call=>call.request.body).map(call=>JSON.parse(call.request.body).action),['subscription_status']);
});

test('permission denial never creates a subscription or sends a test',async()=>{
  const h=mobileHarness({denied:true});await settle();await h.button('Ativar avisos neste aparelho').onclick();
  assert.equal(h.steps.includes('subscribe-device'),false);
  assert.equal(h.calls.some(x=>x.request.method==='POST'),false);
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
});
test('returning twice during a pending device check queues one fresh permission check',async()=>{
  let releaseLink;
  const linkResponse=new Promise(resolve=>{releaseLink=resolve;});
  const h=mobileHarness({ios:true,standalone:true,existing:true,permission:'granted',handler:async body=>
    body?linkResponse:{ok:true,status:200,json:async()=>({public_key:fixtureKey})}
  });
  await settle();
  assert.equal(h.calls.length,2);
  assert.equal(JSON.parse(h.calls[1].request.body).action,'subscription_status');

  h.changeVisibility(true);
  h.setPermission('denied');
  h.changeVisibility(false);
  h.changeVisibility(true);
  h.changeVisibility(false);
  await settle();
  assert.equal(h.calls.length,2);

  releaseLink({ok:true,status:200,json:async()=>({subscribed:true})});
  await settle();
  assert.match(h.container.textContent,/avisos estão bloqueados/);
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
  assert.deepEqual(h.calls.map(call=>call.request.method),['GET','POST','GET']);
  assert.equal(h.steps.includes('request-permission'),false);
  assert.equal(h.steps.includes('subscribe-device'),false);
});
test('failed backend subscription removes the new device subscription and never claims success',async()=>{
  const h=mobileHarness({handler:async body=>body?{ok:false,status:503,json:async()=>({error:'notifications_unavailable'})}:{ok:true,json:async()=>({public_key:fixtureKey})}});
  await settle();await h.button('Ativar avisos neste aparelho').onclick();
  assert.equal(h.unsubscribed(),1);
  assert.equal(h.button('Testar aviso neste aparelho').disabled,true);
  assert.doesNotMatch(h.container.textContent,/Avisos vinculados/);
});
test('logout removes this device subscription and does not send data to another endpoint',async()=>{
  const h=mobileHarness({existing:true,permission:'granted'});await settle();
  await h.window.CrmMobile.beforeSignOut({getToken:h.getToken});
  assert.equal(h.unsubscribed(),1);
  const payload=JSON.parse(h.calls.at(-1).request.body);assert.equal(payload.action,'unsubscribe');assert.equal(payload.endpoint,endpoint);
});
function workerHarness(paths=['/crm-piloto.html'],options={}){
  const handlers={},notifications=[],navigated=[],opened=[],focused=[],posted=[];
  const origin='https://crm.example.invalid';
  const windows=paths.map(path=>{
    const client={
      url:origin+path,
      async navigate(url){navigated.push({from:path,url});return options.closeOnNavigate?null:client;},
      async focus(){focused.push(path);return client;},
      postMessage(message){posted.push({path,message});}
    };
    return client;
  });
  const self={location:{origin},addEventListener:(name,fn)=>{handlers[name]=fn;},skipWaiting:async()=>{},
    registration:{showNotification:async(title,settings)=>{notifications.push({title,settings});}},
    clients:{claim:async()=>{},matchAll:async()=>windows,openWindow:async url=>opened.push(url)}};
  vm.runInNewContext(worker,{self,URL});
  return {handlers,notifications,navigated,opened,focused,posted};
}
test('service worker always displays generic push content and rejects external navigation',async()=>{
  const h=workerHarness();let work;
  h.handlers.push({data:{json:()=>({title:'Sensitive name must be ignored',body:'Private phone must be ignored',url:'https://evil.example.invalid/?secret=test',tag:'fictitious-event'})},waitUntil:p=>{work=p;}});await work;
  assert.equal(h.notifications.length,1);
  assert.equal(h.notifications[0].title,'Novo lead na sua carteira');
  assert.doesNotMatch(h.notifications[0].settings.body,/Sensitive|Private/);
  assert.equal(h.notifications[0].settings.data.url,'/crm-piloto.html');
  assert.equal(h.handlers.fetch,undefined,'No private content caching');
});
async function openNotification(h,url){
  let work;
  h.handlers.notificationclick({notification:{close(){},data:{url}},waitUntil:promise=>{work=promise;}});
  await work;
}
test('notification opens a new CRM tab when only University and Master tabs are open',async()=>{
  const h=workerHarness(['/aula.html','/crm-master.html','/crm-acesso.html']);
  await openNotification(h,'/crm-piloto.html?lead='+fixtureUser.id+'&token=never-forward');
  assert.deepEqual(h.opened,['https://crm.example.invalid/crm-piloto.html?lead='+fixtureUser.id]);
  assert.deepEqual(h.navigated,[]);
  assert.deepEqual(h.focused,[]);
});
test('notification preserves supervised and demo CRM tabs and reuses only the consultant CRM',async()=>{
  const supervision='/crm-piloto.html?supervisao='+fixtureUser.id;
  const demo='/crm-piloto.html?visao=demonstracao';
  const destination='/crm-piloto.html?lead='+fixtureUser.id;
  const origin='https://crm.example.invalid';
  for(const hasConsultantTab of [false,true]){
    const paths=[supervision,demo,...(hasConsultantTab?['/crm-piloto.html']:[])];
    const h=workerHarness(paths);
    await openNotification(h,destination);
    assert.deepEqual(h.posted,[]);
    assert.deepEqual(h.navigated,hasConsultantTab?[{from:'/crm-piloto.html',url:origin+destination}]:[]);
    assert.deepEqual(h.focused,hasConsultantTab?['/crm-piloto.html']:[]);
    assert.deepEqual(h.opened,hasConsultantTab?[]:[origin+destination]);
  }
});
test('notification reuses the consultant CRM and ignores external links',async()=>{
  const h=workerHarness(['/aula.html','/crm-piloto.html?lead='+fixtureUser.id,'/crm-master.html']);
  await openNotification(h,'https://other.example.invalid/crm-piloto.html?lead='+fixtureUser.id);
  assert.deepEqual(h.navigated,[{from:'/crm-piloto.html?lead='+fixtureUser.id,url:'https://crm.example.invalid/crm-piloto.html'}]);
  assert.deepEqual(h.focused,['/crm-piloto.html?lead='+fixtureUser.id]);
  assert.deepEqual(h.opened,[]);
});
test('notification asks the matching CRM tab to reopen the lead even if the selected conversation changed',async()=>{
  const destination='/crm-piloto.html?lead='+fixtureUser.id;
  const h=workerHarness(['/crm-piloto.html','/crm-master.html',destination]);
  await openNotification(h,destination);
  assert.deepEqual(h.focused,[destination]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.posted)),[{path:destination,message:{type:'crm-notification-lead',leadId:fixtureUser.id}}]);
  assert.deepEqual(h.navigated,[]);
  assert.deepEqual(h.opened,[]);
});
test('notification opens a new CRM tab if the tab being reused closes',async()=>{
  const h=workerHarness(['/crm-piloto.html'],{closeOnNavigate:true});
  await openNotification(h,'/crm-piloto.html?lead='+fixtureUser.id);
  assert.deepEqual(h.opened,['https://crm.example.invalid/crm-piloto.html?lead='+fixtureUser.id]);
  assert.deepEqual(h.focused,[]);
});
function accessHarness(options={}){
  const elements=new Map(),calls=[],timers=[],storageData=new Map(),historyCalls=[],redirects=[];let authListener;
  const el=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const location={origin:'https://crm.example.invalid',pathname:'/recuperar-senha.html',search:options.search||'',hash:options.hash||'',assign:url=>redirects.push(url)};
  const storage={getItem:key=>storageData.get(key)??null,setItem:(key,value)=>storageData.set(key,value),removeItem:key=>storageData.delete(key)};
  const auth={
    onAuthStateChange(fn){authListener=fn;return {data:{subscription:{unsubscribe(){}}}};},
    async getSession(){calls.push({method:'getSession'});return {data:{session:options.session||null},error:null};},
    async verifyOtp(input){calls.push({method:'verifyOtp',input});return options.verifyError?{error:{message:'invalid'},data:{session:null}}:{error:null,data:{session:fixtureSession}};},
    async resetPasswordForEmail(email,input){calls.push({method:'resetPasswordForEmail',email,input});return {error:options.requestError||null};},
    async updateUser(input){calls.push({method:'updateUser',input});return {error:null,data:{user:fixtureUser}};},
    async signOut(input){calls.push({method:'signOut',input});authListener?.('SIGNED_OUT',null);return {error:null};},
    async signInWithPassword(input){calls.push({method:'signInWithPassword',input});return {error:null,data:{session:fixtureSession}};}
  };
  const client={auth,from(){return {
    select(){return this;},eq(_column,id){this.userId=id;return this;},
    async single(){return options.profile?options.profile(this.userId):{data:{id:fixtureUser.id,full_name:'Consultora Fictícia',role:'consultant',store:'Loja de teste'},error:null};}
  };}};
  const window={location,history:{replaceState:(_a,_b,url)=>historyCalls.push(url)},supabase:{createClient:()=>client},CrmMobile:{init(){},mount(){return {dispose(){}}},beforeSignOut:async()=>{if(options.pushLogoutError)throw new Error('fictitious_revocation_failure');}}};
  const context={window,document:{body:{dataset:{page:options.page||'recovery'}},getElementById:el},localStorage:storage,sessionStorage:storage,URLSearchParams,setTimeout:(fn,delay)=>{if(delay===0)queueMicrotask(fn);else timers.push({fn,delay});return 1;}};
  vm.runInNewContext(access,context);
  return {calls,elements,el,auth,historyCalls,redirects,timers,emit:(event,session)=>authListener(event,session)};
}
const submit=element=>element.listeners.submit({preventDefault(){}});
test('recovery request occurs only on submit and uses the same-origin configured callback',async()=>{
  const h=accessHarness();await settle();assert.equal(h.calls.some(x=>x.method==='resetPasswordForEmail'),false);
  h.el('recovery-email').value='consultora.ficticia@example.invalid';await submit(h.el('recovery-request-form'));
  const call=h.calls.find(x=>x.method==='resetPasswordForEmail');assert.equal(call.input.redirectTo,'https://crm.example.invalid/recuperar-senha.html');
  assert.equal(h.el('recovery-request-button').disabled,true);assert.equal(h.timers[0].delay,60000);
});
test('assisted recovery exchanges the one-time hash with Auth, cleans URL, validates and updates password',async()=>{
  const h=accessHarness({search:'?token_hash=fictitious_recovery_hash_123456789&type=recovery'});await settle();
  const verify=h.calls.find(x=>x.method==='verifyOtp');assert.equal(verify.input.type,'recovery');assert.equal(verify.input.token_hash,'fictitious_recovery_hash_123456789');
  assert.equal(h.el('recovery-update').hidden,false);assert.equal(h.historyCalls.at(-1),'/recuperar-senha.html');
  assert.doesNotMatch(h.el('recovery-identity').textContent,/fictitious_recovery_hash/);
  h.el('recovery-password').value='Fictitious password 123!';h.el('recovery-confirm').value='Different test password';
  await submit(h.el('recovery-update-form'));assert.equal(h.calls.some(x=>x.method==='updateUser'),false);
  h.el('recovery-confirm').value='Fictitious password 123!';await submit(h.el('recovery-update-form'));
  assert.equal(h.calls.filter(x=>x.method==='updateUser').length,1);
  assert.equal(h.calls.find(x=>x.method==='signOut').input.scope,'global');
  assert.equal(h.el('recovery-complete').hidden,false);assert.equal(h.el('recovery-password').value,'');
});
test('expired or wrong-type assisted recovery never falls back to an existing user session',async()=>{
  for(const options of [{verifyError:true,search:'?token_hash=fictitious_recovery_hash_123456789&type=recovery'},{search:'?token_hash=fictitious_recovery_hash_123456789&type=magiclink'}]){
    const h=accessHarness({...options,session:fixtureSession});await settle();
    assert.equal(h.calls.filter(x=>x.method==='getSession').length,0);
    assert.equal(h.el('recovery-update').hidden,true);
    assert.match(h.el('recovery-request-status').textContent,/link/);
    assert.equal(h.historyCalls.at(-1),'/recuperar-senha.html');
  }
});
test('recovery without a verified link never permits a password update',async()=>{
  const h=accessHarness({session:fixtureSession});await settle();
  h.el('recovery-password').value='Fictitious password 123!';h.el('recovery-confirm').value='Fictitious password 123!';
  await submit(h.el('recovery-update-form'));
  assert.equal(h.el('recovery-update').hidden,true);assert.equal(h.calls.some(x=>x.method==='updateUser'),false);
});
test('mobile login keeps the existing account and does not call signup',async()=>{
  const h=accessHarness({page:'access'});await settle();h.el('access-email').value='consultora.ficticia@example.invalid';h.el('access-password').value='fictitious-pass';h.el('access-keep').checked=true;
  await submit(h.el('access-login-form'));
  assert.equal(h.calls.filter(x=>x.method==='signInWithPassword').length,1);
  assert.equal(h.el('access-account').hidden,false);assert.equal(h.el('access-master-link').hidden,true);
  assert.equal(h.el('access-password').value,'');
});
test('first mobile login reports an unavailable profile after Auth accepts the password',async()=>{
  const h=accessHarness({page:'access',profile:()=>({data:null,error:{code:'PGRST116'}})});
  await settle();
  h.el('access-email').value=fixtureUser.email;
  h.el('access-password').value='fictitious-pass';
  await submit(h.el('access-login-form'));
  assert.match(h.el('access-login-status').textContent,/login foi reconhecido.*perfil não está disponível/);
  assert.equal(h.el('access-login').hidden,false);
  assert.equal(h.el('access-account').hidden,true);
  assert.equal(h.el('access-mobile').hidden,true);
  assert.equal(h.el('access-login-button').disabled,false);
});
test('switching mobile accounts removes the previous identity before the new profile arrives',async()=>{
  const director={id:'4215da90-7c48-4c6b-bd96-af504c9557b5',email:'diretoria.ficticia@example.invalid'};
  let finishProfile;
  const pending=new Promise(resolve=>{finishProfile=resolve;});
  const h=accessHarness({page:'access',session:{...fixtureSession,user:director},profile:id=>id===director.id
    ?{data:{id,full_name:'Diretoria fictícia',role:'admin'},error:null}:pending});
  await settle();
  assert.equal(h.el('access-master-link').hidden,false);
  h.emit('SIGNED_IN',fixtureSession);
  await settle();
  assert.equal(h.el('access-account').hidden,true);
  assert.equal(h.el('access-account-name').textContent,'');
  assert.equal(h.el('access-account-details').textContent,'');
  assert.equal(h.el('access-master-link').hidden,true);
  finishProfile({data:null,error:{code:'PGRST116'}});
  await settle();
  assert.equal(h.el('access-login').hidden,false);
  assert.match(h.el('access-login-status').textContent,/perfil não está disponível/);
});
test('mobile login resumes the specific lead from a notification through the portfolio link',async()=>{
  const lead='11111111-1111-4111-8111-111111111111';
  const h=accessHarness({page:'access',search:'?lead='+lead});
  await settle();
  h.el('access-email').value='consultora.ficticia@example.invalid';h.el('access-password').value='fictitious-pass';
  await submit(h.el('access-login-form'));
  assert.equal(h.el('access-account').hidden,false);
  assert.equal(h.el('access-open-portfolio').href,'/crm-piloto.html?lead='+lead);
  assert.equal(h.el('access-open-portfolio').textContent,'Abrir atendimento do aviso');
  assert.deepEqual(h.redirects,[]);

  const invalid=accessHarness({page:'access',session:fixtureSession,search:'?lead=https%3A%2F%2Fother.example.invalid%2F'});
  await settle();
  assert.equal(invalid.el('access-open-portfolio').href,'/crm-piloto.html');
  assert.deepEqual(invalid.redirects,[]);
});
test('failed push revocation cannot prevent Auth logout on a shared device',async()=>{
  const h=accessHarness({page:'access',session:fixtureSession,pushLogoutError:true});await settle();
  await h.el('access-signout').onclick();await settle();
  assert.equal(h.calls.filter(x=>x.method==='signOut').length,1);
  assert.equal(h.calls.find(x=>x.method==='signOut').input.scope,'local');
  assert.equal(h.el('access-account').hidden,true);
  assert.match(h.el('access-login-status').textContent,/Sessão encerrada/);
  assert.match(h.el('access-login-status').textContent,/aparelho compartilhado/);
});
test('University recovery redirect and first-login link are present; all inline scripts parse',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  assert.match(html,/href="\/recuperar-senha\.html"/);
  assert.match(html,/location\.assign\('\/crm-acesso\.html\?primeiro=1'\)/);
  assert.match(html,/ev==='PASSWORD_RECOVERY'/);
  for(const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))if(match[1].trim())new vm.Script(match[1]);
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'../manifest.webmanifest'),'utf8'));
  assert.equal(manifest.start_url,'/crm-acesso.html?app=1');assert.equal(manifest.display,'standalone');
});
