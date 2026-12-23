'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifySignature, normalizeEvent } = require('../api/zappy-inbound.js');

const instance = '643de1d0-819a-4bd5-bfcb-b444a1ab873a';
const template = {
  event: 'message.received',
  payload: {
    instance_id: instance,
    message: {
      id: '3EB0C767D12345', from: '5544999999999@s.whatsapp.net', push_name: 'Cliente Teste',
      is_group: false, is_from_me: false, type: 'text', text: 'Teste integração',
      timestamp: '2026-10-29T19:00:00Z',
    }
  }
};
const clone = () => JSON.parse(JSON.stringify(template));

test('assinatura HMAC-SHA256 autêntica do corpo bruto', () => {
  const raw = Buffer.from(JSON.stringify(template)), secret = 'unit-test-only';
  const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(verifySignature(raw, signature, secret), true);
  assert.equal(verifySignature(Buffer.from('{}'), signature, secret), false);
  assert.equal(verifySignature(raw, signature, 'wrong'), false);
  assert.equal(verifySignature(raw, undefined, secret), false);
});

test('mensagem recebida com telefone padrão', () => {
  const value = normalizeEvent(clone(), instance);
  assert.equal(value.phone, '5544999999999');
  assert.equal(value.body, 'Teste integração');
  assert.equal(value.messageId, '3EB0C767D12345');
});

test('mensagem recebida com remetente @lid e sender_pn válido', () => {
  const event = clone();
  event.payload.message.from = '1234567890123@lid';
  event.payload.message.sender_pn = '5544999999999@s.whatsapp.net';
  assert.equal(normalizeEvent(event, instance)?.phone, '5544999999999');
});


test('aceita PN em dígitos e @c.us sem transformar LID em telefone', () => {
  for (const phone of ['5544999999999','5544999999999@c.us','5544999999999@s.whatsapp.net']) {
    const received=clone();
    received.payload.message.from=phone;
    assert.equal(normalizeEvent(received,instance)?.phone,'5544999999999');
    const sent=clone();
    sent.event='message.sent';
    sent.payload.message.is_from_me=true;
    sent.payload.message.to=phone;
    assert.equal(normalizeEvent(sent,instance)?.phone,'5544999999999');
  }
  const lid=clone();
  lid.payload.message.from='1234567890123@lid';
  assert.equal(normalizeEvent(lid,instance),null);
  lid.payload.message.sender_pn='5544999999999@c.us';
  assert.equal(normalizeEvent(lid,instance)?.phone,'5544999999999');
  lid.payload.message.sender_pn='123@g.us';
  assert.equal(normalizeEvent(lid,instance),null);
});

test('mensagem sem telefone confiável é ignorada', () => {
  const event = clone();
  event.payload.message.from = '1234567890123@lid';
  assert.equal(normalizeEvent(event, instance), null);
});

test('ignora grupo, próprio envio e outra instância', () => {
  const group = clone(); group.payload.message.is_group = true;
  assert.equal(normalizeEvent(group, instance), null);
  const sent = clone(); sent.payload.message.is_from_me = true;
  assert.equal(normalizeEvent(sent, instance), null);
  assert.equal(normalizeEvent(clone(), 'other-instance'), null);
});



test('registra saída apenas com destinatário WhatsApp confiável', () => {
  const sent=clone(); sent.event='message.sent'; sent.payload.message.is_from_me=true;
  sent.payload.message.from='5544888888888@s.whatsapp.net';
  sent.payload.message.to='5544777777777@s.whatsapp.net';
  sent.payload.message.push_name='Consultor de teste';
  const result=normalizeEvent(sent,instance);
  assert.equal(result.phone,'5544777777777');
  assert.equal(result.direction,'saida');
  assert.equal(result.name,'Cliente');
  assert.equal(normalizeEvent(clone(),instance).name,'Cliente Teste');
  const echo=clone();echo.payload.message.is_from_me=true;
  echo.payload.message.to='5544777777777@s.whatsapp.net';
  echo.payload.message.push_name='Consultor de teste';
  assert.equal(normalizeEvent(echo,instance).direction,'saida');
  assert.equal(normalizeEvent(echo,instance).name,'Cliente');
  delete sent.payload.message.to;
  assert.equal(normalizeEvent(sent,instance),null);
  sent.payload.message.to='123456@lid';
  assert.equal(normalizeEvent(sent,instance),null);
  sent.payload.message.to='5544777777777@g.us';
  assert.equal(normalizeEvent(sent,instance),null);
});

test('normaliza o formato oficial top-level de message.sent da Zappy', () => {
  const event = {
    event: 'message.sent',
    payload: {
      instance_id: instance,
      message_id: 'zappy-outbound-123',
      to: '5544777777777@s.whatsapp.net',
      type: 'text',
      content: 'Resposta enviada pelo CRM',
      timestamp: '2026-11-09T12:45:03Z'
    }
  };
  const value = normalizeEvent(event, instance);
  assert.equal(value?.phone, '5544777777777');
  assert.equal(value?.direction, 'saida');
  assert.equal(value?.messageId, 'zappy-outbound-123');
  assert.equal(value?.kind, 'text');
  assert.equal(value?.body, 'Resposta enviada pelo CRM');
});

test('classifica como saída o eco recebido com is_from_me e destinatário confiável', () => {
  const event = clone();
  event.payload.message.is_from_me = true;
  event.payload.message.to = '5544777777777@s.whatsapp.net';
  const value = normalizeEvent(event, instance);
  assert.equal(value?.phone, '5544777777777');
  assert.equal(value?.direction, 'saida');
});

test('classifica saída sincronizada pelo dispositivo usando o campo chat como destinatário', () => {
  const event = clone();
  event.payload.message.is_from_me = true;
  event.payload.message.from = '5544888888888@s.whatsapp.net';
  event.payload.message.chat = '5544777777777@s.whatsapp.net';
  delete event.payload.message.to;
  delete event.payload.message.recipient_pn;
  const value = normalizeEvent(event, instance);
  assert.equal(value?.phone, '5544777777777');
  assert.equal(value?.direction, 'saida');
  assert.equal(value?.body, 'Teste integração');
});

test('POST autenticado salva mensagem mesmo quando PostgREST responde 201 sem corpo', async () => {
  const handler = require('../api/zappy-inbound.js');
  const owner = 'ff819b24-a03e-4e24-a37b-8369db465fd9';
  const secret = 'unit-test-only';
  const raw = Buffer.from(JSON.stringify(template));
  const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  const previousEnv = {};
  const updates = {
    VERCEL_ENV: 'production', ZAPPY_INBOUND_ENABLED: 'true',
    SUPABASE_URL: 'https://unit-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fake-unit-key',
    CRM_THIAGO_USER_ID: owner, ZAPPY_INSTANCE_ID: instance, ZAPPY_WEBHOOK_SECRET: secret
  };
  for (const [key,value] of Object.entries(updates)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }
  const oldFetch = globalThis.fetch;
  let createdMessages = 0;
  let createdLeads = 0;
  const mockResponse = (status, data) => ({
    ok: status >= 200 && status < 300, status,
    json: async () => {
      if (data === undefined) throw new SyntaxError('Unexpected end of JSON input');
      return data;
    }
  });
  globalThis.fetch = async (url, options) => {
    const path = String(url);
    if (path.includes('crm_pilot_leads?')) return mockResponse(200, []);
    if (path.endsWith('crm_pilot_leads') && options.method === 'POST') {
      createdLeads += 1;
      return mockResponse(201, [{ id: 'a00fba56-2c7e-4748-bd5d-87f6e3643756', owner_consultant_id: owner }]);
    }
    if (path.includes('crm_pilot_messages?')) return mockResponse(200, []);
    if (path.endsWith('crm_pilot_messages') && options.method === 'POST') {
      assert.equal(options.headers.Prefer, 'return=minimal');
      createdMessages += 1;
      return mockResponse(201, undefined); // PostgREST retorna corpo vazio
    }
    throw new Error('Endpoint inesperado em teste: ' + path);
  };
  const req = {
    method: 'POST',
    headers: { 'x-webhook-signature': signature, 'content-length': String(raw.length) },
    async *[Symbol.asyncIterator]() { yield raw; }
  };
  const res = {
    statusCode: 200, setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    end() { return this; }
  };
  try {
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true, status: 'stored' });
    assert.equal(createdLeads, 1);
    assert.equal(createdMessages, 1);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('mídia mantém legenda e nome do documento sem dados de download',()=>{
  const event=clone();
  event.payload.message.type='document';
  event.payload.message.caption='Orçamento da sala';
  event.payload.message.filename='orcamento.pdf';
  event.payload.message.direct_path='/v/private/path';
  event.payload.message.media_key='secret-should-not-be-stored';
  delete event.payload.message.text;
  const value=normalizeEvent(event,instance);
  assert.equal(value.body,'Orçamento da sala');
  assert.equal(value.mediaName,'orcamento.pdf');
  assert.equal(JSON.stringify({body:value.body,kind:value.kind,mediaName:value.mediaName}).includes('secret-should-not-be-stored'),false);
});


test('captura metadados privados de imagem recebida sem incluir em campos visíveis do CRM',()=>{
  const event=clone();
  event.payload.message.type='image';
  event.payload.message.caption='Foto sala';
  event.payload.message.mimetype='image/jpeg';
  event.payload.message.file_length=1024;
  event.payload.message.direct_path='/v/t62-private/';
  event.payload.message.media_key='unit-test-private-key';
  event.payload.message.file_sha256='unit-test-hash';
  delete event.payload.message.text;
  const value=normalizeEvent(event,instance);
  assert.equal(value.kind,'image');
  assert.equal(value.body,'Foto sala');
  assert.equal(value.mediaDownload.direct_path,'/v/t62-private/');
  assert.equal(value.mediaDownload.media_key,'unit-test-private-key');
  assert.equal(value.mimeType,'image/jpeg');
  assert.equal(value.mediaLength,1024);
  assert.ok(!value.body.includes('unit-test-private-key'));
});

test('envio pelo dispositivo usa o mesmo identificador no reenvio e no eco', () => {
  const sent = {
    event: 'message.sent',
    timestamp: Date.parse('2026-12-02T01:30:00Z') / 1000,
    payload: {
      instance_id: instance, message_id: 'device-test-1', source: 'device',
      to: '5544777777777@s.whatsapp.net', type: 'text',
      message: { id: 'device-test-1', chat: '5544777777777@s.whatsapp.net', is_from_me: true,
        type: 'text', text: 'Resposta fictícia' }
    }
  };
  const first = normalizeEvent(sent, instance);
  assert.equal(first.phone, '5544777777777');
  assert.equal(first.direction, 'saida');
  assert.equal(first.body, 'Resposta fictícia');
  assert.equal(first.eventAt, '2026-12-02T01:30:00.000Z');
  const identity = event => [event.instanceId, event.messageId];
  const echo = {...sent, event: 'message.received'};
  assert.deepEqual(identity(normalizeEvent(JSON.parse(JSON.stringify(sent)), instance)), identity(first));
  assert.deepEqual(identity(normalizeEvent(echo, instance)), identity(first));
});

test('distingue a origem de envios assinados e grava cada mensagem uma vez', async t => {
  const handler = require('../api/zappy-inbound.js');
  const owner = 'ff819b24-a03e-4e24-a37b-8369db465fd9';
  const lead = 'a00fba56-2c7e-4748-bd5d-87f6e3643756';
  const secret = 'fictitious-webhook-secret';
  const phone = '5544777777777';
  const text = 'Mensagem fictícia que não deve ir ao log';
  const updates = {
    VERCEL_ENV: 'preview', ZAPPY_INBOUND_ENABLED: 'true',
    SUPABASE_URL: 'https://unit-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fake-unit-key',
    CRM_THIAGO_USER_ID: owner, ZAPPY_INSTANCE_ID: instance, ZAPPY_WEBHOOK_SECRET: secret
  };
  const previous = Object.fromEntries(Object.keys(updates).map(key => [key, process.env[key]]));
  Object.assign(process.env, updates);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const saved = new Map();
  const logs = [];
  const writes = [];
  t.mock.method(console, 'info', (name, details) => logs.push({ name, ...details }));
  t.mock.method(console, 'warn', (name, details) => logs.push({ name, ...details }));
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://unit-test.invalid');
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') {
      assert.equal(url.searchParams.get('phone'), 'eq.' + phone);
      return Response.json([{ id: lead, owner_consultant_id: owner }]);
    }
    assert.equal(url.pathname, '/rest/v1/crm_pilot_messages');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('instance_id'), 'eq.' + instance);
      const id = url.searchParams.get('external_message_id').slice(3);
      return Response.json(saved.has(id) ? [saved.get(id)] : []);
    }
    assert.equal(options.method, 'POST');
    const row = JSON.parse(options.body);
    assert.equal(row.instance_id, instance);
    assert.equal(row.lead_id, lead);
    assert.equal(row.direction, 'saida');
    writes.push(row.external_message_id);
    saved.set(row.external_message_id, row);
    return new Response(null, { status: 201 });
  });

  async function deliver(event) {
    const raw = Buffer.from(JSON.stringify(event));
    const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    const req = {
      method: 'POST',
      url: '/api/zappy-inbound?origem=cima',
      headers: { 'x-webhook-signature': signature },
      async *[Symbol.asyncIterator]() { yield raw; }
    };
    const res = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
      end() { return this; }
    };
    await handler(req, res);
    return res;
  }

  const device = {
    event: 'message.sent',
    payload: {
      instance_id: instance, message_id: 'fake-device-id', source: 'device', to: phone, type: 'text',
      message: { id: 'fake-device-id', chat: phone, is_from_me: true, type: 'text', text }
    }
  };
  const api = {
    event: 'message.sent',
    payload: { instance_id: instance, message_id: 'fake-api-id', source: 'api', to: phone, type: 'text', content: text }
  };
  const unknown = { ...api, payload: { ...api.payload, message_id: 'fake-unknown-id', source: undefined } };
  const echo = { ...device, event: 'message.received' };
  const ignored = { ...api, payload: { ...api.payload, source: 'valor arbitrário privado', to: '1@lid' } };

  assert.equal((await deliver(device)).body.status, 'stored');
  assert.equal((await deliver(device)).body.status, 'duplicate');
  assert.equal((await deliver(echo)).body.status, 'duplicate');
  assert.equal((await deliver(api)).body.status, 'stored');
  assert.equal((await deliver(unknown)).body.status, 'stored');
  assert.equal((await deliver(ignored)).code, 204);

  assert.deepEqual(writes, ['fake-device-id', 'fake-api-id', 'fake-unknown-id']);
  assert.deepEqual(logs.map(({ name, webhook_origin, event_type, status, send_source }) =>
    [name, webhook_origin, event_type, status, send_source]), [
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'device'],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'duplicate', 'device'],
    ['zappy_inbound_persisted', 'cima', 'message.received', 'duplicate', undefined],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'api'],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'unknown'],
    ['zappy_inbound_ignored_message', 'cima', 'message.sent', undefined, 'unknown']
  ]);
  const serialized = JSON.stringify(logs);
  for (const value of [phone, text, secret, 'fake-device-id', 'fake-api-id', 'valor arbitrário privado']) {
    assert.equal(serialized.includes(value), false);
  }
});

// ---------------------------------------------------------------------------
// Multi-instância (18/12/2026): rota da consultora Juliana via
// ZAPPY_INSTANCE_ROUTES. A instância legada (Thiago) segue intacta; rotas de
// consultora são ingestão pura (sem ponte, sem resposta automática).
// ---------------------------------------------------------------------------
const { parseInstanceRoutes, resolveInstanceRoute } = require('../api/zappy-inbound.js');

const THIAGO_INSTANCE = instance; // '643de1d0-...' dos templates acima
const THIAGO_OWNER = 'ff819b24-a03e-4e24-a37b-8369db465fd9';
const THIAGO_SECRET = 'fictitious-thiago-secret';
const JULIANA_INSTANCE = '7a04e947-82aa-48cc-a16c-5f5cfa8548ac';
const JULIANA_OWNER = '26a3b44c-39ad-44c7-a053-4a22043f9ece';
const JULIANA_SECRET = 'fictitious-juliana-secret';
const CLIENT = '5544999999999';

const routesJson = (entry) => JSON.stringify({ [JULIANA_INSTANCE]: entry });
const multiEnv = (extra = {}) => ({
  VERCEL_ENV: 'production', ZAPPY_INBOUND_ENABLED: 'true',
  SUPABASE_URL: 'https://unit-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fake-unit-key',
  CRM_THIAGO_USER_ID: THIAGO_OWNER, ZAPPY_INSTANCE_ID: THIAGO_INSTANCE,
  ZAPPY_WEBHOOK_SECRET: THIAGO_SECRET,
  ZAPPY_INSTANCE_ROUTES: routesJson({ owner: JULIANA_OWNER, store: 'Casa Bonita', secret: JULIANA_SECRET }),
  ...extra
});

test('parseInstanceRoutes: legada + consultora, com segredo próprio e fallback', () => {
  const routes = parseInstanceRoutes(multiEnv());
  const legacy = routes.get(THIAGO_INSTANCE);
  assert.deepEqual(
    { kind: legacy.kind, owner: legacy.owner, store: legacy.store, secret: legacy.secret, bridgeReply: legacy.bridgeReply },
    { kind: 'legacy', owner: THIAGO_OWNER, store: 'Casa Bonita - piloto', secret: THIAGO_SECRET, bridgeReply: true }
  );
  const juliana = routes.get(JULIANA_INSTANCE);
  assert.deepEqual(
    { kind: juliana.kind, owner: juliana.owner, store: juliana.store, secret: juliana.secret, bridgeReply: juliana.bridgeReply },
    { kind: 'consultant', owner: JULIANA_OWNER, store: 'Casa Bonita', secret: JULIANA_SECRET, bridgeReply: false }
  );
  // Sem secret na entrada, cai para o ZAPPY_WEBHOOK_SECRET; sem store, 'Casa Bonita'.
  const fallback = parseInstanceRoutes(multiEnv({
    ZAPPY_INSTANCE_ROUTES: routesJson({ owner: JULIANA_OWNER })
  })).get(JULIANA_INSTANCE);
  assert.equal(fallback.secret, THIAGO_SECRET);
  assert.equal(fallback.store, 'Casa Bonita');
  assert.equal(resolveInstanceRoute(multiEnv(), JULIANA_INSTANCE).owner, JULIANA_OWNER);
  assert.equal(resolveInstanceRoute(multiEnv(), 'instancia-desconhecida'), null);
  assert.equal(resolveInstanceRoute(multiEnv(), ''), null);
});

test('parseInstanceRoutes: entradas inválidas são ignoradas sem derrubar a legada', () => {
  const env = multiEnv({
    ZAPPY_INSTANCE_ROUTES: JSON.stringify({
      [JULIANA_INSTANCE]: { owner: 'nao-e-uuid', store: 'Casa Bonita', secret: 'x' },
      'outra-invalida': 'texto-solto'
    })
  });
  const routes = parseInstanceRoutes(env);
  assert.equal(routes.has(JULIANA_INSTANCE), false);
  assert.equal(routes.get(THIAGO_INSTANCE).kind, 'legacy');
  const malformed = parseInstanceRoutes(multiEnv({ ZAPPY_INSTANCE_ROUTES: '{json-quebrado' }));
  assert.equal(malformed.size, 1);
  assert.equal(malformed.get(THIAGO_INSTANCE).kind, 'legacy');
  // instance_id repetido nas duas configs: a legada prevalece.
  const clash = parseInstanceRoutes(multiEnv({
    ZAPPY_INSTANCE_ROUTES: JSON.stringify({ [THIAGO_INSTANCE]: { owner: JULIANA_OWNER, store: 'Casa Bonita', secret: 'x' } })
  }));
  assert.equal(clash.get(THIAGO_INSTANCE).kind, 'legacy');
  assert.equal(clash.get(THIAGO_INSTANCE).owner, THIAGO_OWNER);
});

// Executa o handler com env/fetch controlados e devolve o que foi observado.
async function runHandler(t, { env, event, secret }) {
  const handler = require('../api/zappy-inbound.js');
  const previous = {};
  for (const key of [...Object.keys(env), 'BRIDGE_WHATSAPP_ENABLED', 'BRIDGE_TEST_PHONES', 'ZAPPY_API_KEY']) {
    previous[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const calls = [];
  const leadInserts = [];
  const messageInserts = [];
  const infoLogs = [];
  t.mock.method(console, 'info', (name, details) => infoLogs.push({ name, ...details }));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push(url.origin + url.pathname);
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') return Response.json([]);
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'POST') {
      const row = JSON.parse(options.body);
      leadInserts.push(row);
      return Response.json([{ id: 'b10fba56-2c7e-4748-bd5d-87f6e3643756', owner_consultant_id: row.owner_consultant_id }], { status: 201 });
    }
    if (url.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'GET') return Response.json([]);
    if (url.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'POST') {
      messageInserts.push(JSON.parse(options.body));
      return new Response(null, { status: 201 });
    }
    throw new Error('Endpoint inesperado em teste: ' + url.pathname);
  });
  const raw = Buffer.from(JSON.stringify(event));
  const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  const req = {
    method: 'POST', url: '/api/zappy-inbound?origem=juliana',
    headers: { 'x-webhook-signature': signature, 'content-length': String(raw.length) },
    async *[Symbol.asyncIterator]() { yield raw; }
  };
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; }
  };
  await handler(req, res);
  return { res, calls, leadInserts, messageInserts, infoLogs };
}

const julianaEvent = () => {
  const event = clone();
  event.payload.instance_id = JULIANA_INSTANCE;
  return event;
};

test('evento da Juliana é gravado para ELA, na loja real, com o segredo dela', async t => {
  const { res, leadInserts, messageInserts } = await runHandler(t, {
    env: multiEnv(), event: julianaEvent(), secret: JULIANA_SECRET
  });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { received: true, status: 'stored' });
  assert.equal(leadInserts.length, 1);
  assert.equal(leadInserts[0].owner_consultant_id, JULIANA_OWNER);
  assert.equal(leadInserts[0].store, 'Casa Bonita');
  assert.equal(leadInserts[0].phone, CLIENT);
  assert.equal(messageInserts.length, 1);
  assert.equal(messageInserts[0].instance_id, JULIANA_INSTANCE);
});

test('evento da Juliana assinado com o segredo do Thiago é rejeitado (401)', async t => {
  const { res, leadInserts } = await runHandler(t, {
    env: multiEnv(), event: julianaEvent(), secret: THIAGO_SECRET
  });
  assert.equal(res.code, 401);
  assert.deepEqual(res.body, { error: 'invalid_signature' });
  assert.equal(leadInserts.length, 0);
});

test('instância desconhecida com assinatura legada válida recebe 403', async t => {
  const event = clone();
  event.payload.instance_id = '00000000-0000-4000-8000-000000000000';
  const { res, leadInserts } = await runHandler(t, {
    env: multiEnv(), event, secret: THIAGO_SECRET
  });
  assert.equal(res.code, 403);
  assert.deepEqual(res.body, { error: 'wrong_instance' });
  assert.equal(leadInserts.length, 0);
});

test('instância do Thiago inalterada com ZAPPY_INSTANCE_ROUTES presente', async t => {
  const { res, leadInserts, messageInserts } = await runHandler(t, {
    env: multiEnv(), event: clone(), secret: THIAGO_SECRET
  });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { received: true, status: 'stored' });
  assert.equal(leadInserts.length, 1);
  assert.equal(leadInserts[0].owner_consultant_id, THIAGO_OWNER);
  assert.equal(leadInserts[0].store, 'Casa Bonita - piloto');
  assert.equal(messageInserts[0].instance_id, THIAGO_INSTANCE);
});

// ---------------------------------------------------------------------------
// Opção C (aprovada pelo Bruno em 23/12/2026): colisão conhecida de dono
// (crm_owner_mismatch) NÃO é falha de armazenamento. O handler confirma 200
// sem gravar nada, para a Zappy encerrar as retentativas do mesmo evento, e
// registra log estruturado da colisão sem telefone nem dados pessoais.
// Qualquer outro erro de armazenamento segue como hoje: 503 + retry.
// ---------------------------------------------------------------------------

// Runner próprio: permite controlar a resposta da busca de lead e a URL
// (?origem=...) e captura warn/error/info para asserções de log.
async function runCollisionScenario(t, { url, leadGet }) {
  const handler = require('../api/zappy-inbound.js');
  const env = multiEnv();
  const previous = {};
  for (const key of Object.keys(env)) { previous[key] = process.env[key]; process.env[key] = env[key]; }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const warnLogs = [];
  const errorLogs = [];
  const infoLogs = [];
  const leadInserts = [];
  const messageInserts = [];
  t.mock.method(console, 'warn', (name, details) => warnLogs.push({ name, ...details }));
  t.mock.method(console, 'error', (name, message) => errorLogs.push({ name, message }));
  t.mock.method(console, 'info', (name, details) => infoLogs.push({ name, ...details }));
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const u = new URL(String(input));
    if (u.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') return leadGet();
    if (u.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'POST') {
      const row = JSON.parse(options.body);
      leadInserts.push(row);
      return Response.json([{ id: 'b10fba56-2c7e-4748-bd5d-87f6e3643756', owner_consultant_id: row.owner_consultant_id }], { status: 201 });
    }
    if (u.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'GET') return Response.json([]);
    if (u.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'POST') {
      messageInserts.push(JSON.parse(options.body));
      return new Response(null, { status: 201 });
    }
    throw new Error('Endpoint inesperado em teste: ' + u.pathname);
  });
  const raw = Buffer.from(JSON.stringify(julianaEvent()));
  const signature = 'sha256=' + createHmac('sha256', JULIANA_SECRET).update(raw).digest('hex');
  const req = {
    method: 'POST', url,
    headers: { 'x-webhook-signature': signature, 'content-length': String(raw.length) },
    async *[Symbol.asyncIterator]() { yield raw; }
  };
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; }
  };
  await handler(req, res);
  return { res, warnLogs, errorLogs, infoLogs, leadInserts, messageInserts };
}

test('colisão de dono (lead de outra consultora) responde 200 sem gravar — Opção C', async t => {
  const { res, warnLogs, errorLogs, leadInserts, messageInserts } = await runCollisionScenario(t, {
    url: '/api/zappy-inbound?origem=aline',
    // O telefone do evento já existe como lead do Thiago (outro dono).
    leadGet: () => Response.json([{ id: 'c20fba56-2c7e-4748-bd5d-87f6e3643756', owner_consultant_id: THIAGO_OWNER }])
  });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { received: true, status: 'owner_collision' });
  assert.equal(leadInserts.length, 0);
  assert.equal(messageInserts.length, 0);
  const collision = warnLogs.find(l => l.name === 'zappy_inbound_owner_collision');
  assert.ok(collision);
  assert.equal(collision.webhook_origin, 'aline');
  assert.equal(errorLogs.some(l => l.name === 'zappy_inbound_storage_failed'), false);
  // O log da colisão nunca expõe telefone, nome, corpo da mensagem ou segredo.
  const serialized = JSON.stringify(warnLogs);
  for (const value of [CLIENT, 'Cliente Teste', 'Teste integração', JULIANA_SECRET]) {
    assert.equal(serialized.includes(value), false);
  }
});

test('erro genérico de armazenamento segue 503 como hoje — Opção C', async t => {
  const { res, errorLogs, messageInserts } = await runCollisionScenario(t, {
    url: '/api/zappy-inbound?origem=grasiele',
    leadGet: () => new Response('erro fictício de storage', { status: 500 })
  });
  assert.equal(res.code, 503);
  assert.deepEqual(res.body, { error: 'storage_unavailable' });
  assert.equal(messageInserts.length, 0);
  assert.ok(errorLogs.some(l => l.name === 'zappy_inbound_storage_failed'));
});

test('rótulo origem=grasiele é reconhecido no log de persistência', async t => {
  const { res, infoLogs } = await runCollisionScenario(t, {
    url: '/api/zappy-inbound?origem=grasiele',
    leadGet: () => Response.json([])
  });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, 'stored');
  const persisted = infoLogs.find(l => l.name === 'zappy_inbound_persisted');
  assert.ok(persisted);
  assert.equal(persisted.webhook_origin, 'grasiele');
});

test('instância de consultora NUNCA dispara reply da ponte (ingestão pura)', async t => {
  // Ponte totalmente armada: flag ligada, telefone da cliente na allowlist
  // e chave de envio presente. Mesmo assim, nada pode sair pela Zappy.
  const env = multiEnv({
    BRIDGE_WHATSAPP_ENABLED: 'true', BRIDGE_TEST_PHONES: CLIENT, ZAPPY_API_KEY: 'fictitious-api-key'
  });
  const { res, calls, infoLogs } = await runHandler(t, {
    env, event: julianaEvent(), secret: JULIANA_SECRET
  });
  assert.equal(res.code, 200);
  assert.equal(res.body.status, 'stored');
  assert.equal(calls.some(u => u.includes('zappy.api.br')), false);
  assert.equal(infoLogs.some(l => l.name === 'zappy_bridge_result'), false);
});
