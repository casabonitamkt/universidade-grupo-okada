'use strict';
// Every identity, endpoint key and network response in this suite is synthetic.
// Modules run with isolated environment values and a closed, mocked network.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createHash}=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const USER='11111111-1111-4111-8111-111111111111';
const OTHER='22222222-2222-4222-8222-222222222222';
const DIRECTOR='4215da90-7c48-4c6b-bd96-af504c9557b5';
const LEAD='33333333-3333-4333-8333-333333333333';
const JOB='44444444-4444-4444-8444-444444444444';
const DEVICE='55555555-5555-4555-8555-555555555555';
const ENDPOINT='https://fcm.googleapis.com/fcm/send/fictitious-device';
const OTHER_ENDPOINT='https://fcm.googleapis.com/fcm/send/fictitious-other-device';
const HUMAN='human_fixture_not_an_actual_session';
const MUSE='muse_fixture_not_an_actual_credential';
const PUBLIC_KEY=Buffer.concat([Buffer.from([4]),Buffer.alloc(64,7)]).toString('base64url');
const AUTH_KEY=Buffer.alloc(16,9).toString('base64url');
function clone(value){return JSON.parse(JSON.stringify(value));}
function subscription(endpoint=ENDPOINT){return {endpoint,keys:{p256dh:PUBLIC_KEY,auth:AUTH_KEY}};}
function device(endpoint=ENDPOINT){return {id:DEVICE,endpoint,p256dh:PUBLIC_KEY,auth:AUTH_KEY};}
function job(values={}){return {id:JOB,lead_id:LEAD,user_id:USER,kind:'new_lead',attempts:1,...values};}
function lead(values={}){return {id:LEAD,owner_consultant_id:USER,is_test:false,archived_at:null,display_name:'Lead inteiramente fictício',assigned_at:'2026-12-12T09:00:00Z',first_contact_at:null,stage:'novo',...values};}
function response(data,status=200){return new Response(status===204?null:JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});}
function res(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(value){this.data=clone(value);return this;}};}
function request(method='GET',body,headers={}){return {method,headers:{authorization:'Bearer '+HUMAN,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})};}
function harness(options={}){
  const calls=[],sends=[],logs=[];
  const environment={
    SUPABASE_URL:'https://mjtphztvjnfjlhtxtwjz.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY:'fixture_service_value_not_a_secret',
    MUSE_API_TOKEN_SHA256:createHash('sha256').update(MUSE).digest('hex'),
    CRM_PUSH_VAPID_PUBLIC_KEY:PUBLIC_KEY,
    CRM_PUSH_VAPID_PRIVATE_KEY:'fixture_private_value_not_a_secret',
    ...options.env
  };
  const userId=options.userId||USER;
  const fetchMock=async(input,init={})=>{
    const url=new URL(String(input)),method=init.method||'GET';
    const body=init.body?JSON.parse(init.body):null;
    calls.push({url,method,body,headers:init.headers});
    assert.equal(url.origin,environment.SUPABASE_URL,'network is restricted to the mocked project');
    if(url.pathname==='/auth/v1/user')return response({id:userId},options.authStatus||200);
    if(url.pathname==='/rest/v1/profiles'){
      assert.equal(url.searchParams.get('id'),'eq.'+userId);
      return response(options.noProfile?[]:[{id:userId,role:options.role||'consultant',store:'Loja fictícia',full_name:'Conta fictícia'}]);
    }
    if(url.pathname==='/rest/v1/crm_push_subscriptions'){
      if(method==='GET'){
        assert.equal(url.searchParams.get('user_id'),'eq.'+userId);
        assert.equal(url.searchParams.get('revoked_at'),'is.null');
        return response(options.devices||[]);
      }
      if(options.failMetadata&&body?.last_success_at)return response({message:'fixture_metadata_failure'},503);
      return response(null,204);
    }
    if(url.pathname==='/rest/v1/rpc/crm_claim_notification_jobs')return response(options.jobs||[]);
    if(url.pathname==='/rest/v1/crm_pilot_leads'){
      const found=(options.leads||[]).find(row=>'eq.'+row.id===url.searchParams.get('id'));
      const selected=(url.searchParams.get('select')||'').split(',');
      return response(found?[Object.fromEntries(selected.map(key=>[key,found[key]]))]:[]);
    }
    if(url.pathname==='/rest/v1/crm_notification_jobs'&&method==='PATCH')return response(null,204);
    throw new Error('Unexpected mocked request: '+url.pathname);
  };
  const webpush={sendNotification:async(sub,payload,settings)=>{
    sends.push({subscription:clone(sub),payload:JSON.parse(payload),settings:clone(settings)});
    if(options.pushStatus)throw Object.assign(new Error('synthetic provider failure'),{statusCode:options.pushStatus});
    return {statusCode:201};
  }};
  const cache=new Map();
  function load(filename){
    const absolute=path.resolve(ROOT,filename);
    assert.ok(absolute.startsWith(ROOT+path.sep));
    if(cache.has(absolute))return cache.get(absolute).exports;
    const module={exports:{}};cache.set(absolute,module);
    const source=fs.readFileSync(absolute,'utf8');
    const requireMock=(name)=>{
      if(name==='./crm-web-push.cjs')return webpush;
      if(name.startsWith('.'))return load(path.relative(ROOT,path.resolve(path.dirname(absolute),name)));
      if(name.startsWith('node:'))return require(name);
      throw new Error('Unexpected dependency: '+name);
    };
    vm.runInNewContext('(function(require,module,exports){\n'+source+'\n})',{
      process:{env:environment},fetch:fetchMock,URL,URLSearchParams,Buffer,AbortSignal,
      console:{error:(...args)=>logs.push(args)}
    },{filename:absolute})(requireMock,module,module.exports);
    return module.exports;
  }
  return {load,calls,sends,logs,environment,async invoke(req,file='api/crm-notifications.js'){
    const result=res();await load(file)(req,result);return result;
  }};
}
function patches(h,table){return h.calls.filter(c=>c.url.pathname==='/rest/v1/'+table&&c.method==='PATCH');}

test('the Muse and notification handlers load in the Vercel module mode',async()=>{
  for(const handler of [require('../api/muse-leads.js'),require('../api/crm-notifications.js')]){
    const result=res();
    await handler({method:'OPTIONS',headers:{}},result);
    assert.equal(result.statusCode,405);
  }
});
test('the ESM adapter loads the pinned library and validates input before sending',async()=>{
  const {sendNotification}=require('../lib/crm-web-push.cjs');
  await assert.rejects(sendNotification({endpoint:''},null,{}),/subscription with at least an endpoint/);
});

test('notifications require an authenticated human and do not accept the Muse credential',async()=>{
  for(const headers of [{authorization:''},{authorization:'Bearer '+MUSE}]){
    const h=harness(),out=await h.invoke(request('GET',undefined,headers));
    assert.equal(out.statusCode,401);assert.equal(out.data.error,'authentication_required');
    assert.equal(h.calls.length,0);assert.equal(h.sends.length,0);
  }
  const h=harness({authStatus:401}),out=await h.invoke(request());
  assert.equal(out.statusCode,401);assert.equal(h.calls.length,1);
});

test('notifications require a consultant or a specifically approved director with the admin role',async()=>{
  for(const options of [{role:'student'},{role:'admin'},{noProfile:true},{userId:DIRECTOR,role:'viewer'}]){
    const h=harness(options),out=await h.invoke(request());
    assert.equal(out.statusCode,403);assert.equal(h.sends.length,0);
    assert.ok(h.calls.every(c=>!c.url.pathname.includes('crm_push_subscriptions')));
  }
  for(const options of [{},{userId:DIRECTOR,role:'admin'}]){
    const h=harness(options),out=await h.invoke(request());
    assert.equal(out.statusCode,200);assert.equal(out.data.user_id,options.userId||USER);
  }
});

test('director-only authorization rejects a consultant and an unlisted administrator',async()=>{
  for(const options of [{},{role:'admin'}]){
    const h=harness(options);
    await assert.rejects(h.load('lib/crm-auth.cjs').actor(request(),{directorOnly:true}),error=>error.code==='forbidden');
  }
  const h=harness({userId:DIRECTOR,role:'admin'});
  const actor=await h.load('lib/crm-auth.cjs').actor(request(),{directorOnly:true});
  assert.equal(actor.director,true);assert.equal(actor.id,DIRECTOR);
});

test('untrusted Origin and unsupported method are refused before querying data',async()=>{
  const h=harness(),out=await h.invoke(request('GET',undefined,{origin:'https://attacker.invalid'}));
  assert.equal(out.statusCode,403);assert.equal(out.data.error,'origin_not_allowed');assert.equal(h.calls.length,0);
  const method=await h.invoke(request('DELETE'));
  assert.equal(method.statusCode,405);assert.equal(h.calls.length,0);
  const host='crm-fixture-preview.vercel.app';
  const preview=harness({env:{VERCEL_ENV:'preview',VERCEL_URL:host}});
  const result=await preview.invoke(request('POST',{action:'test'},{host,origin:'https://'+host}));
  assert.equal(result.statusCode,403);assert.equal(result.data.error,'origin_not_allowed');
  assert.equal(preview.calls.length,0);assert.equal(preview.sends.length,0);
});

test('GET exposes only public push configuration and the current account subscription count',async()=>{
  const h=harness({devices:[device()]}),out=await h.invoke(request());
  assert.equal(out.statusCode,200);
  assert.deepEqual(out.data,{public_key:PUBLIC_KEY,user_id:USER,subscribed:true,subscription_count:1});
  assert.match(out.headers['Cache-Control'],/no-store/);assert.equal(out.headers.Vary,'Authorization');
  const serialized=JSON.stringify(out.data);
  for(const hidden of [AUTH_KEY,ENDPOINT,h.environment.CRM_PUSH_VAPID_PRIVATE_KEY,h.environment.SUPABASE_SERVICE_ROLE_KEY])assert.ok(!serialized.includes(hidden));
});

test('subscription status checks only the verified account and never sends a push',async()=>{
  for(const [devices,expected] of [[[device()],true],[[device(OTHER_ENDPOINT)],false],[[],false]]){
    const h=harness({devices});
    const result=await h.invoke(request('POST',{action:'subscription_status',endpoint:ENDPOINT,user_id:OTHER}));
    assert.equal(result.statusCode,200);
    assert.deepEqual(result.data,{subscribed:expected});
    const query=h.calls.find(c=>c.url.pathname.endsWith('/crm_push_subscriptions'));
    assert.equal(query.url.searchParams.get('select'),'endpoint');
    assert.equal(query.url.searchParams.get('user_id'),'eq.'+USER);
    assert.equal(query.url.searchParams.get('revoked_at'),'is.null');
    assert.equal(query.url.searchParams.has('endpoint'),false);
    assert.ok(h.calls.every(call=>call.method==='GET'));
    assert.equal(h.sends.length,0);
  }
});

test('subscribe binds the endpoint to the verified account, ignoring caller-supplied ownership',async()=>{
  const h=harness(),out=await h.invoke(request('POST',{action:'subscribe',user_id:OTHER,subscription:{...subscription(),user_id:OTHER}}));
  assert.equal(out.statusCode,201);assert.equal(out.data.subscribed,true);
  const insert=h.calls.find(c=>c.url.pathname.endsWith('/crm_push_subscriptions')&&c.method==='POST');
  assert.equal(insert.url.searchParams.get('on_conflict'),'endpoint');
  assert.equal(insert.body.user_id,USER);assert.equal(insert.body.endpoint,ENDPOINT);assert.equal(insert.body.revoked_at,null);
  assert.equal(insert.headers.Prefer,'resolution=merge-duplicates,return=minimal');
  assert.equal(h.sends.length,0);
});

test('push endpoints accept only approved HTTPS provider hosts and reject SSRF destinations',async()=>{
  const h=harness(),push=h.load('lib/crm-notifications.cjs');
  for(const url of [ENDPOINT,'https://updates.push.services.mozilla.com/wpush/v2/fictitious','https://web.push.apple.com/fictitious','https://a.push.apple.com/fictitious','https://a.notify.windows.com/fictitious'])assert.equal(push.endpointAllowed(url),true,url);
  for(const url of ['http://fcm.googleapis.com/fake','https://127.0.0.1/private','https://localhost/private','https://[::1]/private','https://169.254.169.254/latest/meta-data','https://fcm.googleapis.com.attacker.invalid/fake','https://attackerpush.apple.com/fake','https://push.apple.com.attacker.invalid/fake','https://user:password@fcm.googleapis.com/fake','https://fcm.googleapis.com:8443/fake','https://fcm.googleapis.com/fake#fragment','data:text/plain,test','//fcm.googleapis.com/fake']){
    assert.equal(push.endpointAllowed(url),false,url);
    const out=await h.invoke(request('POST',{action:'subscribe',subscription:subscription(url)}));
    assert.equal(out.statusCode,422);assert.equal(out.data.error,'unsupported_push_endpoint');
  }
  assert.ok(h.calls.every(c=>c.method==='GET'));assert.equal(h.sends.length,0);
});

test('malformed subscription keys, non-JSON bodies, invalid actions and oversized bodies are refused',async()=>{
  for(const change of [{p256dh:'bad'},{auth:'bad'},{p256dh:Buffer.alloc(64).toString('base64url')}]){
    const h=harness(),sub=subscription();Object.assign(sub.keys,change);
    const out=await h.invoke(request('POST',{action:'subscribe',subscription:sub}));
    assert.equal(out.statusCode,422);assert.equal(out.data.error,'invalid_push_subscription');
  }
  for(const [req,status,code] of [
    [request('POST',{}, {'content-type':'text/plain'}),415,'json_required'],
    [{...request('POST'),body:'{bad'},400,'invalid_json'],
    [request('POST',[]),422,'invalid_payload'],
    [request('POST',{action:'unknown'}),422,'invalid_action'],
    [request('POST',{padding:'x'.repeat(9000)}),413,'payload_too_large']
  ]){
    const h=harness(),out=await h.invoke(req);
    assert.equal(out.statusCode,status);assert.equal(out.data.error,code);assert.equal(h.sends.length,0);
  }
});

test('device limit blocks new devices but permits an explicit refresh of an existing endpoint',async()=>{
  const devices=Array.from({length:8},(_,i)=>device(ENDPOINT+'-'+i));
  const h=harness({devices}),out=await h.invoke(request('POST',{action:'subscribe',subscription:subscription()}));
  assert.equal(out.statusCode,422);assert.equal(out.data.error,'device_limit_reached');
  assert.ok(h.calls.every(c=>c.method==='GET'));
  const refreshed=await h.invoke(request('POST',{action:'subscribe',subscription:subscription(devices[0].endpoint)}));
  assert.equal(refreshed.statusCode,201);
});

test('unsubscribe is scoped to both account and endpoint, including when VAPID is unavailable',async()=>{
  const h=harness({env:{CRM_PUSH_VAPID_PUBLIC_KEY:undefined,CRM_PUSH_VAPID_PRIVATE_KEY:undefined}});
  const out=await h.invoke(request('POST',{action:'unsubscribe',endpoint:ENDPOINT}));
  assert.equal(out.statusCode,200);assert.equal(out.data.subscribed,false);
  const patch=patches(h,'crm_push_subscriptions')[0];
  assert.equal(patch.url.searchParams.get('user_id'),'eq.'+USER);
  assert.equal(patch.url.searchParams.get('endpoint'),'eq.'+ENDPOINT);
  assert.ok(Date.parse(patch.body.revoked_at));assert.equal(h.sends.length,0);
});

test('test notifications target only the explicitly selected device owned by this account',async()=>{
  const h=harness({devices:[device(),device(OTHER_ENDPOINT)]});
  const out=await h.invoke(request('POST',{action:'test',endpoint:ENDPOINT}));
  assert.equal(out.statusCode,200);assert.equal(h.sends.length,1);assert.equal(h.sends[0].subscription.endpoint,ENDPOINT);
  assert.equal(h.sends[0].payload.type,'test');assert.match(h.sends[0].payload.body,/fictício/);
  assert.deepEqual(out.data,{accepted_by_push_service:true,device_delivery_confirmed:false});
  const other=harness({devices:[device()]});
  const denied=await other.invoke(request('POST',{action:'test',endpoint:OTHER_ENDPOINT}));
  assert.equal(denied.statusCode,409);assert.equal(denied.data.error,'device_not_subscribed');assert.equal(other.sends.length,0);
});

test('404 and 410 revoke an expired device; a temporary provider error keeps it active',async()=>{
  for(const status of [404,410,503]){
    const h=harness({pushStatus:status}),push=h.load('lib/crm-notifications.cjs');
    const outcome=await push.sendOne(h.load('lib/muse-integration.cjs').cfg(),device(),{tag:'fictitious-notification',type:'test'});
    assert.equal(outcome.accepted,false);assert.equal(outcome.permanent,status===404||status===410);
    const patch=patches(h,'crm_push_subscriptions')[0];
    assert.ok(patch.body.last_error_at);assert.equal(Boolean(patch.body.revoked_at),status===404||status===410);
    assert.equal(patch.url.searchParams.get('id'),'eq.'+DEVICE);
  }
});

test('provider acceptance is preserved when updating local success metadata fails',async()=>{
  const h=harness({failMetadata:true}),push=h.load('lib/crm-notifications.cjs');
  const result=await push.sendOne(h.load('lib/muse-integration.cjs').cfg(),device(),{tag:'fictitious-notification',type:'test'});
  assert.equal(result.accepted,true);assert.equal(h.sends.length,1);
  assert.equal(patches(h,'crm_push_subscriptions').length,1);
});

test('a stored unsafe endpoint is never sent to the push SDK',async()=>{
  const h=harness(),push=h.load('lib/crm-notifications.cjs');
  const outcome=await push.sendOne(h.load('lib/muse-integration.cjs').cfg(),device('https://127.0.0.1/private'),{type:'test'});
  assert.equal(outcome.accepted,false);assert.equal(outcome.code,'endpoint_rejected');assert.equal(h.sends.length,0);assert.equal(h.calls.length,0);
});

test('dispatch suppresses missing, reassigned, test, legacy-test and archived leads',async()=>{
  for(const rows of [[],[lead({owner_consultant_id:OTHER})],[lead({is_test:true})],[lead({display_name:'[TESTE MUSE] fictício'})],[lead({archived_at:'2026-12-12T10:00:00Z'})]]){
    const h=harness({jobs:[job()],leads:rows,devices:[device()]}),push=h.load('lib/crm-notifications.cjs');
    const result=await push.dispatch(h.load('lib/muse-integration.cjs').cfg(),{leadId:LEAD});
    assert.equal(result.accepted,0);assert.equal(h.sends.length,0);
    const patch=patches(h,'crm_notification_jobs')[0];
    assert.equal(patch.body.status,'suppressed');assert.equal(patch.url.searchParams.get('status'),'eq.sending');
    assert.ok(h.calls.every(c=>!c.url.pathname.endsWith('/crm_push_subscriptions')));
  }
});

test('dispatch suppresses a stalled notification if first contact or closure occurred after queuing',async()=>{
  for(const changed of [{first_contact_at:'2026-12-12T10:00:00Z'},{stage:'ganho'},{stage:'perdido'},{assigned_at:null}]){
    const h=harness({jobs:[job({kind:'stalled'})],leads:[lead(changed)],devices:[device()]}),push=h.load('lib/crm-notifications.cjs');
    const result=await push.dispatch(h.load('lib/muse-integration.cjs').cfg());
    assert.equal(result.accepted,0);assert.equal(h.sends.length,0);
    assert.equal(patches(h,'crm_notification_jobs')[0].body.status,'suppressed');
  }
});

test('an eligible lead produces a generic private payload and records provider acceptance only',async()=>{
  const h=harness({jobs:[job()],leads:[lead()],devices:[device()]}),push=h.load('lib/crm-notifications.cjs');
  const outcome=await push.dispatch(h.load('lib/muse-integration.cjs').cfg(),{leadId:LEAD,limit:5});
  assert.equal(outcome.status,'accepted_by_push_service');assert.equal(outcome.accepted,1);
  assert.equal(h.sends.length,1);assert.equal(h.sends[0].payload.type,'lead');
  assert.equal(h.sends[0].payload.url,'/crm-piloto.html?lead='+LEAD);
  assert.ok(!JSON.stringify(h.sends[0].payload).includes('inteiramente fictício'));
  const patch=patches(h,'crm_notification_jobs')[0];assert.equal(patch.body.status,'sent');assert.ok(patch.body.accepted_at);
  assert.ok(!Object.hasOwn(patch.body,'delivered_at'));assert.ok(!Object.hasOwn(outcome,'device_delivery_confirmed'));
  const claim=h.calls.find(c=>c.url.pathname.endsWith('/crm_claim_notification_jobs'));
  assert.deepEqual(claim.body,{p_limit:5,p_lead_id:LEAD});
});

test('an unresolved stalled lead receives the SLA notification type',async()=>{
  const h=harness({jobs:[job({kind:'stalled'})],leads:[lead()],devices:[device()]}),push=h.load('lib/crm-notifications.cjs');
  await push.dispatch(h.load('lib/muse-integration.cjs').cfg());
  assert.equal(h.sends.length,1);assert.equal(h.sends[0].payload.type,'sla');
});

test('no device and temporary push failures retain a bounded retry without claiming delivery',async()=>{
  for(const options of [{devices:[]},{devices:[device()],pushStatus:503},{devices:[device()],pushStatus:503,attempts:8}]){
    const h=harness({...options,jobs:[job({attempts:options.attempts||1})],leads:[lead()]}),push=h.load('lib/crm-notifications.cjs');
    const outcome=await push.dispatch(h.load('lib/muse-integration.cjs').cfg());
    assert.equal(outcome.accepted,0);assert.equal(outcome.status,'queued');
    const patch=patches(h,'crm_notification_jobs')[0];
    assert.equal(patch.body.status,options.attempts===8?'failed':'pending');
    assert.equal(patch.body.error_code,options.devices.length?'push_unavailable':'no_active_device');
    assert.ok(Date.parse(patch.body.next_attempt_at));assert.ok(!patch.body.accepted_at);
  }
});

test('missing VAPID configuration does not claim jobs, send pushes or expose secret configuration',async()=>{
  const h=harness({env:{CRM_PUSH_VAPID_PRIVATE_KEY:undefined}}),push=h.load('lib/crm-notifications.cjs');
  const out=await push.dispatch(h.load('lib/muse-integration.cjs').cfg());
  assert.equal(out.status,'not_configured');assert.equal(out.accepted,0);assert.equal(h.calls.length,0);assert.equal(h.sends.length,0);
  const http=await h.invoke(request());assert.equal(http.statusCode,503);assert.deepEqual(http.data,{error:'push_not_configured'});
});

test('Muse status validates the current hash without customer queries or credential disclosure',async()=>{
  const h=harness(),out=await h.invoke(request('GET',undefined,{authorization:'Bearer '+MUSE}),'api/muse-status.js');
  assert.equal(out.statusCode,200);assert.deepEqual(out.data,{authenticated:true,integration:'muse',scopes:['leads:write','uploads:write'],customer_data_returned:false});
  assert.equal(h.calls.length,0);assert.equal(h.sends.length,0);
  for(const value of [MUSE,h.environment.MUSE_API_TOKEN_SHA256,h.environment.SUPABASE_SERVICE_ROLE_KEY])assert.ok(!JSON.stringify(out.data).includes(value));
  for(const authorization of ['', 'Bearer '+HUMAN,'Bearer muse_fixture_wrong_value']){
    const denied=await h.invoke(request('GET',undefined,{authorization}),'api/muse-status.js');
    assert.equal(denied.statusCode,401);assert.deepEqual(denied.data,{error:'authentication_required'});
  }
  const method=await h.invoke(request('POST',{}, {authorization:'Bearer '+MUSE}),'api/muse-status.js');
  assert.equal(method.statusCode,405);assert.equal(h.calls.length,0);assert.equal(h.logs.length,0);
});
