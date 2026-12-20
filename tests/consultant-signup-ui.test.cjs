'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../conectar-whatsapp-consultora.html'), 'utf8');
const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
const director = script.match(/var DIRECTORS=new Set\(\['([^']+)'/)[1];
const settle = () => new Promise(resolve => setImmediate(resolve));

async function renderSignup(record) {
  const handlers = new Map();
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      hidden:true, textContent:'', value:id==='coex-consultant'?'grasiele':'',
      classList:{toggle(name, value) { elements.get(id).error = value; }},
      addEventListener() {},
    });
    return elements.get(id);
  }
  const client = {
    auth:{async getSession() { return {data:{session:{access_token:'session-fixture', user:{id:director}}}}; }},
    from() { return {select(){return this;},eq(){return this;},async single(){return {data:{role:'admin'}};}}; },
  };
  const window = {
    supabase:{createClient:()=>client},
    addEventListener:(event, listener)=>handlers.set(event, listener),
  };
  async function fetch(url, opts) {
    assert.equal(url, '/api/embedded-signup-session');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.headers.Authorization, 'Bearer session-fixture');
    const body = JSON.parse(opts.body);
    assert.equal(body.consultant_slug, 'grasiele');
    return record(body.session_info.event);
  }
  vm.runInNewContext(script, {window, document:{getElementById:element}, URL, fetch});
  await settle();
  assert.equal(element('coex-main').hidden, false);
  return {
    status:element('coex-status'),
    report:(event, data={})=>handlers.get('message')({
      origin:'https://www.facebook.com', data:{type:'WA_EMBEDDED_SIGNUP', event, data},
    }),
  };
}

test('a conclusão da Meta espera a confirmação de registro e mostra a falha do CRM', async () => {
  let finish;
  const waiting = new Promise(resolve=>{finish=resolve;});
  const page = await renderSignup(()=>waiting);
  const report = page.report('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', {phone_number_id:'123456789'});
  await settle();
  const pending = page.status.textContent;
  finish(Response.json({recorded:false, error:'record_failed'}, {status:500}));
  await report;
  assert.match(pending, /Confirmando o registro no CRM/);
  assert.match(page.status.textContent, /CRM ainda não confirmou o registro/);
  assert.equal(page.status.error, true);
});

test('registro confirmado identifica a conclusão da etapa e mantém a validação do primeiro eco pendente', async () => {
  const page = await renderSignup(()=>Response.json({recorded:true, finished:true}));
  await page.report('FINISH', {phone_number_id:'123456789'});
  assert.match(page.status.textContent, /Evento de cadastro registrado no CRM/);
  assert.match(page.status.textContent, /primeiro eco/);
  assert.equal(page.status.error, false);
});

test('conclusão da conta Meta sem número mostra a pendência mesmo após gravar o evento', async () => {
  const page = await renderSignup(()=>Response.json({recorded:true, finished:true}));
  await page.report('FINISH_ONLY_WABA', {waba_id:'123456789'});
  assert.match(page.status.textContent, /número da consultora ainda está pendente/);
});

test('confirmação atrasada do registro não apaga o estado de cancelamento', async () => {
  let finish;
  const waiting = new Promise(resolve=>{finish=resolve;});
  const page = await renderSignup(event=>event==='CANCEL'?Response.json({recorded:true}):waiting);
  const report = page.report('FINISH', {phone_number_id:'123456789'});
  await page.report('CANCEL');
  finish(Response.json({recorded:true, finished:true}));
  await report;
  assert.match(page.status.textContent, /cancelado na Meta/);
});
