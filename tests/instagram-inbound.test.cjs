'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { Readable } = require('node:stream');
const handler = require('../api/instagram-inbound.js');
const bridge = require('../lib/muse-bridge.cjs');

const vars = {
  BRIDGE_INSTAGRAM_ENABLED:'false',
  INSTAGRAM_WEBHOOK_ENABLED:'true',
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN:'test-token',
  INSTAGRAM_PILOT_ACCOUNT_ID:'100',
  INSTAGRAM_PILOT_TEST_SENDER_ID:'200',
  INSTAGRAM_PILOT_SIERRA_ACCOUNT_ID:'300',
  INSTAGRAM_PILOT_SIERRA_TEST_SENDER_ID:'400',
  INSTAGRAM_PILOT_OUTLET_ACCOUNT_ID:'',
  INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID:'',
  INSTAGRAM_APP_SECRET:'test-secret',
};
async function request(options) {
  const env = {...vars,...options.env};
  const saved = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
  const originalLog = console.info;
  const logs = [];
  console.info = (...args) => logs.push(args);
  Object.assign(process.env,env);
  const raw = options.raw ?? JSON.stringify(options.body ?? {});
  const req = Readable.from([Buffer.from(raw)]);
  req.method = options.method ?? 'POST';
  req.query = options.query ?? {};
  req.headers = {'x-hub-signature-256':options.signature ??
    'sha256='+createHmac('sha256',vars.INSTAGRAM_APP_SECRET).update(raw).digest('hex')};
  const res = {setHeader(){},status(code){this.code=code;return this},end(body){this.body=body;return this}};
  try {
    await handler(req,res);
    return {code:res.code,body:res.body,logs};
  } finally {
    console.info = originalLog;
    for (const [key,value] of Object.entries(saved)) {
      if(value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  }
}
const payload = (sender, extra={}, recipient='100') => ({
  object:'instagram',
  entry:[{id:recipient,messaging:[{sender:{id:sender},recipient:{id:recipient},message:{mid:'internal-1',text:'Private content',...extra}}]}],
});
test('requires explicit enablement and validates the Meta challenge',async()=>{
  const query={'hub.mode':'subscribe','hub.verify_token':'test-token','hub.challenge':'123456'};
  assert.equal((await request({method:'GET',query,env:{INSTAGRAM_WEBHOOK_ENABLED:'false'}})).code,503);
  assert.deepEqual(await request({method:'GET',query}),{code:200,body:'123456',logs:[]});
  assert.equal((await request({method:'GET',query:{...query,'hub.verify_token':'wrong'}})).code,403);
});
test('rejects unsigned, oversized and invalid events',async()=>{
  assert.deepEqual(await request({body:payload('200'),signature:'invalid'}),
    {code:401,body:undefined,logs:[['instagram_webhook_delivery','signature_missing_or_malformed']]});
  assert.deepEqual((await request({body:payload('200'),signature:'sha256='+'0'.repeat(64)})).logs,
    [['instagram_webhook_delivery','signature_mismatch']]);
  assert.deepEqual((await request({body:{object:'instagram',entry:[]}})).logs,
    [['instagram_webhook_delivery','signed_without_instagram_entries']]);
  assert.equal((await request({raw:'{'})).code,400);
  assert.equal((await request({raw:' '.repeat(256*1024+1)})).code,413);
});
test('acknowledges signed events and logs only fixed categories without identifiers or text',async()=>{
  assert.deepEqual((await request({body:payload('200')})).logs,[
    ['instagram_internal_direct_received','casa_bonita'], ['instagram_bridge_result','disabled']
  ]);
  assert.deepEqual((await request({body:payload('201')})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('200',{is_echo:true})})).logs,[['instagram_webhook_delivery','signed_unsupported_message']]);
});

test('confirms Sierra independently and ignores swapped senders and Outlet as a receiver',async()=>{
  assert.deepEqual((await request({body:payload('400',{},'300')})).logs,[
    ['instagram_internal_direct_received','sierra'], ['instagram_bridge_result','disabled']
  ]);
  assert.deepEqual((await request({body:payload('200',{},'300')})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('400',{},'500')})).logs,[['instagram_webhook_delivery','signed_unknown_account']]);
});

test('callback refuses to verify when signed delivery cannot be processed',async()=>{
  const query={'hub.mode':'subscribe','hub.verify_token':'test-token','hub.challenge':'123456'};
  for (const env of [
    {INSTAGRAM_APP_SECRET:''},
    {INSTAGRAM_PILOT_SIERRA_TEST_SENDER_ID:''},
    {INSTAGRAM_PILOT_SIERRA_ACCOUNT_ID:'100'},
  ]) {
    assert.equal((await request({method:'GET',query,env})).code,503);
  }
});

test('diagnostic logs contain only fixed categories and preserve rejection status',async()=>{
  const body=payload('987654321');
  const result=await request({body});
  assert.equal(result.code,204);
  assert.deepEqual(result.logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.equal(JSON.stringify(result.logs).includes('987654321'),false);
  assert.equal(JSON.stringify(result.logs).includes('Private content'),false);
  const invalid=payload('200'); delete invalid.entry[0].messaging[0].message.mid;
  assert.deepEqual((await request({body:invalid})).logs,[['instagram_webhook_delivery','signed_unsupported_message']]);
});

test('Outlet optional pilot remains isolated from Casa Bonita and Sierra',async()=>{
  const env={INSTAGRAM_PILOT_OUTLET_ACCOUNT_ID:'500',INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID:'600'};
  assert.deepEqual(await request({body:payload('600',{},'500'),env}),{code:204,body:undefined,logs:[
    ['instagram_internal_direct_received','outlet'], ['instagram_bridge_result','disabled']
  ]});
  assert.deepEqual((await request({body:payload('200',{},'500'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('600',{},'100'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('600',{},'300'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('200'),env})).logs,[
    ['instagram_internal_direct_received','casa_bonita'], ['instagram_bridge_result','disabled']
  ]);
  assert.deepEqual((await request({body:payload('400',{},'300'),env})).logs,[
    ['instagram_internal_direct_received','sierra'], ['instagram_bridge_result','disabled']
  ]);
  assert.equal((await request({body:payload('600',{},'500'),env,signature:'invalid'})).code,401);
  assert.equal((await request({body:payload('600',{},'500'),env:{...env,INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID:''}})).code,503);
});

test('Outlet entrega o Direct assinado à ponte e responde pelo perfil do próprio Outlet',async t=>{
  const events = [], replies = [];
  t.mock.method(bridge,'processEvent',async (_config,event)=>{
    events.push(event);
    return {reply:'Resposta de homologação.',ready:true};
  });
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    replies.push({url,body:JSON.parse(options.body)});
    return new Response('{}',{status:200});
  });
  const env={BRIDGE_INSTAGRAM_ENABLED:'true',INSTAGRAM_ACCESS_TOKEN:'test-only',
    INSTAGRAM_PILOT_OUTLET_ACCOUNT_ID:'500',INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID:'600',
    SUPABASE_URL:'https://mjtphztvjnfjlhtxtwjz.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'};

  await request({body:payload('400',{},'500'),env});
  await request({body:payload('600',{is_echo:true},'500'),env});
  await request({body:payload('600',{},'500'),env,signature:'invalid'});
  assert.deepEqual([events.length,replies.length],[0,0]);

  const update=await request({body:payload('600',{attachments:[{type:'image'}]},'500'),env});
  assert.equal(update.code,204);
  assert.deepEqual(update.logs,[
    ['instagram_internal_direct_received','outlet'],
    ['instagram_send_host','graph.instagram.com'],
    ['instagram_bridge_result','replied_ready']
  ]);
  assert.equal(events.length,1);
  assert.equal(events[0].is_test,true);
  assert.equal(events[0].channel_account_id,'500');
  assert.equal(events[0].external_contact_id,'600');
  assert.equal(events[0].has_media,true);
  assert.equal(replies.length,1);
  assert.match(replies[0].url,/^https:\/\/graph\.instagram\.com\/v\d+\.\d+\/500\/messages$/);
  assert.equal(replies[0].body.recipient.id,'600');
});

test('a ponte só tenta o segundo host da Graph após rejeição da credencial',async t=>{
  const expired={status:401,code:190,type:'OAuthException'};
  const denied={status:403,code:200,type:'OAuthException'};
  const scenarios=[
    {name:'token aceito no primeiro host',responses:[{status:200}],hosts:['graph.instagram.com'],result:'replied'},
    {name:'token aceito no segundo host',responses:[expired,{status:200}],hosts:['graph.instagram.com','graph.facebook.com'],result:'replied'},
    {name:'token recusado nos dois hosts',responses:[expired,expired],hosts:['graph.instagram.com','graph.facebook.com'],result:'failed'},
    {name:'permissão recusada',responses:[denied],hosts:['graph.instagram.com'],result:'failed'},
  ];
  const env={BRIDGE_INSTAGRAM_ENABLED:'true',INSTAGRAM_ACCESS_TOKEN:'test-only',
    SUPABASE_URL:'https://mjtphztvjnfjlhtxtwjz.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'};
  for (const scenario of scenarios) {
    await t.test(scenario.name,async test=>{
      const hosts=[];
      const diagnostics=[];
      test.mock.method(bridge,'processEvent',async()=>({reply:'Resposta fictícia.',ready:false}));
      test.mock.method(console,'error',(...items)=>diagnostics.push(items));
      test.mock.method(globalThis,'fetch',async url=>{
        const result=scenario.responses[hosts.length];
        hosts.push(new URL(url).hostname);
        assert.ok(result,'O adaptador não deve repetir o envio fora da sequência prevista.');
        const body=result.code?{error:{code:result.code,type:result.type,message:'Dados falsos do provedor.'}}:{};
        return new Response(JSON.stringify(body),{status:result.status});
      });
      const delivery=await request({body:payload('200'),env});
      assert.equal(delivery.code,204);
      assert.deepEqual(hosts,scenario.hosts);
      assert.deepEqual(delivery.logs.at(-1),['instagram_bridge_result',scenario.result]);
      if (scenario.result==='failed') {
        const error=scenario.responses.at(-1);
        assert.deepEqual(diagnostics,[['instagram_bridge_failed','graph_'+error.status+'_'+error.code+'_x_'+error.type]]);
      } else assert.deepEqual(diagnostics,[]);
    });
  }
});
