'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const sender = require('../lib/whatsapp-template-send.cjs');
const handler = require('../api/muse-templates.js');

const CAMPAIGN = 'porto-rico-recesso-2026';
const TEMPLATE = 'convite_visita_obras_resort';
const TO = '5544999111639';
const ENV = {
  WHATSAPP_ACCESS_TOKEN: 'token-teste',
  WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
  WHATSAPP_WABA_ID: '1850697478969543',
};

// Banco falso em memória para os testes da lib (deps injetadas).
function fakeDb() {
  const rows = new Map();
  let seq = 0;
  const key = (r) => [r.campaign, r.recipient, r.template_name].join('|');
  const rest = async (config, path, options = {}) => {
    const url = new URL('http://x/' + path);
    const method = options.method || 'GET';
    if (method === 'GET') {
      const campaign = (url.searchParams.get('campaign') || '').replace(/^eq\./, '');
      const recipient = (url.searchParams.get('recipient') || '').replace(/^eq\./, '');
      return [...rows.values()].filter(r =>
        r.campaign === campaign && (!recipient || r.recipient === recipient));
    }
    if (method === 'POST') {
      const row = JSON.parse(options.body);
      const existing = rows.get(key(row));
      const saved = existing
        ? { ...existing, ...row }
        : { id: 'row-' + (++seq), created_at: new Date().toISOString(), ...row };
      rows.set(key(saved), saved);
      return [saved];
    }
    if (method === 'PATCH') {
      const id = (url.searchParams.get('id') || '').replace(/^eq\./, '');
      const fields = JSON.parse(options.body);
      for (const [k, row] of rows) {
        if (row.id === id) { const saved = { ...row, ...fields }; rows.set(k, saved); return [saved]; }
      }
      return [];
    }
    throw new Error('método inesperado ' + method);
  };
  return { rows, rest };
}

function makeDeps(db, overrides = {}) {
  const calls = { sends: [] };
  const deps = {
    cfg: () => ({ url: 'http://x', service: 'k' }),
    rest: db.rest,
    resolveWabaId: () => '1850697478969543',
    listTemplates: async () => ({
      ok: true,
      waba_id: '1850697478969543',
      templates: [{ id: '1069282778904423', name: TEMPLATE, status: 'APPROVED', category: 'MARKETING', language: 'pt_BR' }],
    }),
    sendImpl: async (env, to, name, language, params) => {
      calls.sends.push({ to, name, language, params });
      return { messages: [{ id: 'wamid.TESTE123' }] };
    },
    now: () => new Date('2026-12-22T12:00:00.000Z'),
    ...overrides,
  };
  return { deps, calls };
}

const INPUT = { campaign: CAMPAIGN, to: TO, template_name: TEMPLATE, body_params: ['Angelita'] };

test('validateSendInput normaliza e valida os campos', () => {
  const ok = sender.validateSendInput({ ...INPUT, to: '+55 (44) 99911-1639' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.to, TO);
  assert.equal(ok.value.language, 'pt_BR');
  assert.equal(sender.validateSendInput({ ...INPUT, campaign: 'com espaço' }).error, 'campaign_invalid');
  assert.equal(sender.validateSendInput({ ...INPUT, to: '123' }).error, 'recipient_invalid');
  assert.equal(sender.validateSendInput({ ...INPUT, template_name: 'Nome Inválido' }).error, 'template_name_invalid');
  assert.equal(sender.validateSendInput({ ...INPUT, body_params: [''] }).error, 'body_params_invalid');
  assert.equal(sender.validateSendInput({ ...INPUT, body_params: Array(11).fill('x') }).error, 'body_params_invalid');
});

test('sendTemplate envia template aprovado e registra o message id', async () => {
  const db = fakeDb();
  const { deps, calls } = makeDeps(db);
  const result = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(result.ok, true);
  assert.equal(result.already_sent, false);
  assert.equal(result.send.status, 'sent');
  assert.equal(result.send.wa_message_id, 'wamid.TESTE123');
  assert.equal(result.send.sent_at, '2026-12-22T12:00:00.000Z');
  assert.equal(calls.sends.length, 1);
  assert.deepEqual(calls.sends[0].params, ['Angelita']);
});

test('sendTemplate é idempotente: segundo envio devolve already_sent sem reenviar', async () => {
  const db = fakeDb();
  const { deps, calls } = makeDeps(db);
  await sender.sendTemplate(ENV, INPUT, deps);
  const again = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(again.ok, true);
  assert.equal(again.already_sent, true);
  assert.equal(again.send.wa_message_id, 'wamid.TESTE123');
  assert.equal(calls.sends.length, 1);
});

test('opt-out registrado bloqueia qualquer envio da campanha ao destinatário', async () => {
  const db = fakeDb();
  const { deps, calls } = makeDeps(db);
  const opt = await sender.registerOptOut(ENV, { campaign: CAMPAIGN, to: TO, template_name: TEMPLATE }, deps);
  assert.equal(opt.ok, true);
  const result = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'recipient_opted_out');
  assert.equal(calls.sends.length, 0);
});

test('template não aprovado ou inexistente não envia', async () => {
  const db = fakeDb();
  const pending = makeDeps(db, {
    listTemplates: async () => ({
      ok: true, templates: [{ id: '1', name: TEMPLATE, status: 'PENDING', category: 'MARKETING', language: 'pt_BR' }],
    }),
  });
  const r1 = await sender.sendTemplate(ENV, INPUT, pending.deps);
  assert.equal(r1.error, 'template_not_approved');
  assert.equal(pending.calls.sends.length, 0);

  const missing = makeDeps(db, { listTemplates: async () => ({ ok: true, templates: [] }) });
  const r2 = await sender.sendTemplate(ENV, INPUT, missing.deps);
  assert.equal(r2.error, 'template_not_found');
});

test('falha da Graph marca failed e a nova tentativa pode enviar', async () => {
  const db = fakeDb();
  let failFirst = true;
  const { deps, calls } = makeDeps(db, {
    sendImpl: async (env, to, name, language, params) => {
      calls.sends.push({ to, name, language, params });
      if (failFirst) {
        failFirst = false;
        throw Object.assign(new Error('graph_400_131030_OAuthException número não permitido'), { code: 'graph_send_failed' });
      }
      return { messages: [{ id: 'wamid.RETRY' }] };
    },
  });
  const r1 = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'graph_send_failed');
  assert.match(r1.detail, /graph_400_131030/);
  const rows = [...db.rows.values()];
  assert.equal(rows[0].status, 'failed');
  const r2 = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(r2.ok, true);
  assert.equal(r2.send.wa_message_id, 'wamid.RETRY');
});

test('sending recente trava envio concorrente', async () => {
  const db = fakeDb();
  const { deps } = makeDeps(db);
  await db.rest(null, 'crm_template_sends', {
    method: 'POST',
    body: JSON.stringify({
      campaign: CAMPAIGN, recipient: TO, template_name: TEMPLATE, language: 'pt_BR',
      body_params: [], status: 'sending', updated_at: '2026-12-22T11:59:30.000Z',
    }),
  });
  const result = await sender.sendTemplate(ENV, INPUT, deps);
  assert.equal(result.error, 'send_in_progress');
});

// ---- Handler (fetch global falso roteando Supabase REST + Graph) ----

const TOKEN = 'unit-muse-token';
const res = () => ({
  code: 200,
  headers: {},
  setHeader(name, value) { this.headers[name] = value; return this; },
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});

function handlerSetup() {
  const keys = ['MUSE_API_TOKEN_SHA256', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID',
    'WHATSAPP_WABA_ID', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  const old = {};
  for (const key of keys) old[key] = process.env[key];
  process.env.MUSE_API_TOKEN_SHA256 = createHash('sha256').update(TOKEN).digest('hex');
  process.env.WHATSAPP_ACCESS_TOKEN = 'token-teste';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789012345';
  process.env.WHATSAPP_WABA_ID = '1850697478969543';
  process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-teste';

  const db = fakeDb();
  const state = { graphMessages: 0 };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const text = (payload, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });
    const href = String(url);
    if (href.includes('graph.facebook.com') && href.includes('/message_templates')) {
      return text({
        data: [{ id: '1069282778904423', name: TEMPLATE, status: 'APPROVED', category: 'MARKETING', language: 'pt_BR' }],
      });
    }
    if (href.includes('graph.facebook.com') && href.includes('/messages')) {
      state.graphMessages += 1;
      return text({ messages: [{ id: 'wamid.HANDLER1' }] });
    }
    if (href.includes('/rest/v1/crm_template_sends')) {
      const path = href.split('/rest/v1/')[1];
      const rows = await db.rest(null, path, options);
      return text(rows, options.method === 'POST' ? 201 : 200);
    }
    throw new Error('fetch inesperado: ' + href);
  };
  const makeReq = (body, headers = {}) => ({
    method: 'POST',
    headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json', ...headers },
    body: Buffer.from(JSON.stringify(body)),
  });
  return {
    makeReq,
    state,
    db,
    restore() {
      globalThis.fetch = previousFetch;
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      }
    },
  };
}

test('handler POST send: sem autenticação é 401 e nada envia', async () => {
  const s = handlerSetup();
  try {
    const x = res();
    await handler(s.makeReq(INPUT, { authorization: 'Bearer errado' }), x);
    assert.equal(x.code, 401);
    assert.equal(s.state.graphMessages, 0);
  } finally { s.restore(); }
});

test('handler POST send: envia, registra e é idempotente', async () => {
  const s = handlerSetup();
  try {
    const first = res();
    await handler(s.makeReq({ action: 'send', ...INPUT }), first);
    assert.equal(first.code, 200);
    assert.equal(first.body.already_sent, false);
    assert.equal(first.body.send.status, 'sent');
    assert.equal(first.body.send.wa_message_id, 'wamid.HANDLER1');
    const second = res();
    await handler(s.makeReq({ action: 'send', ...INPUT }), second);
    assert.equal(second.code, 200);
    assert.equal(second.body.already_sent, true);
    assert.equal(s.state.graphMessages, 1);
    const list = res();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer ' + TOKEN }, query: { action: 'sends', campaign: CAMPAIGN } },
      list,
    );
    assert.equal(list.code, 200);
    assert.equal(list.body.sends.length, 1);
    assert.equal(list.body.sends[0].recipient, TO);
  } finally { s.restore(); }
});

test('handler POST opt_out bloqueia o send seguinte com 422', async () => {
  const s = handlerSetup();
  try {
    const opt = res();
    await handler(s.makeReq({ action: 'opt_out', campaign: CAMPAIGN, to: TO, template_name: TEMPLATE }), opt);
    assert.equal(opt.code, 201);
    const blocked = res();
    await handler(s.makeReq({ action: 'send', ...INPUT }), blocked);
    assert.equal(blocked.code, 422);
    assert.equal(blocked.body.error, 'recipient_opted_out');
    assert.equal(s.state.graphMessages, 0);
  } finally { s.restore(); }
});
