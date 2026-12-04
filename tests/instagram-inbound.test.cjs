'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { Readable } = require('node:stream');
const handler = require('../api/instagram-inbound.js');

const vars = {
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
  const saved = Object.fromEntries(Object.keys(vars).map(key => [key,process.env[key]]));
  const originalLog = console.info;
  const logs = [];
  console.info = (...args) => logs.push(args);
  Object.assign(process.env,vars,options.env);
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
test('acknowledges signed events and logs only a test receipt without identifiers or text',async()=>{
  assert.deepEqual((await request({body:payload('200')})).logs,[['instagram_internal_direct_received','casa_bonita']]);
  assert.deepEqual((await request({body:payload('201')})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('200',{is_echo:true})})).logs,[['instagram_webhook_delivery','signed_unsupported_message']]);
});

test('confirms Sierra independently and ignores swapped senders and Outlet as a receiver',async()=>{
  assert.deepEqual((await request({body:payload('400',{},'300')})).logs,[['instagram_internal_direct_received','sierra']]);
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
  assert.deepEqual(await request({body:payload('600',{},'500'),env}),{code:204,body:undefined,logs:[['instagram_internal_direct_received','outlet']]});
  assert.deepEqual((await request({body:payload('200',{},'500'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('600',{},'100'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('600',{},'300'),env})).logs,[['instagram_webhook_delivery','signed_unauthorized_sender']]);
  assert.deepEqual((await request({body:payload('200'),env})).logs,[['instagram_internal_direct_received','casa_bonita']]);
  assert.deepEqual((await request({body:payload('400',{},'300'),env})).logs,[['instagram_internal_direct_received','sierra']]);
  assert.equal((await request({body:payload('600',{},'500'),env,signature:'invalid'})).code,401);
  assert.equal((await request({body:payload('600',{},'500'),env:{...env,INSTAGRAM_PILOT_OUTLET_TEST_SENDER_ID:''}})).code,503);
});
