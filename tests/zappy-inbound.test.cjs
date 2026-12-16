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

test('usa o primeiro horário válido da Zappy antes de recorrer à hora de recebimento', () => {
  const event = clone();
  event.payload.timestamp = Date.parse('2026-10-29T19:01:00Z') / 1000;
  event.timestamp = Date.parse('2026-10-29T20:00:00Z');
  assert.equal(normalizeEvent(event, instance).eventAt, '2026-10-29T19:00:00.000Z');

  event.payload.message.timestamp = 'horário indisponível';
  assert.equal(normalizeEvent(event, instance).eventAt, '2026-10-29T19:01:00.000Z');

  event.payload.timestamp = '1';
  assert.equal(normalizeEvent(event, instance).eventAt, '2026-10-29T20:00:00.000Z');
});

test('eventos protocol da Zappy não são mensagens comerciais',()=>{
  const incoming=clone();
  incoming.payload.message.type='protocol';
  const outgoing={event:'message.sent',payload:{instance_id:instance,message_id:'fixture-protocol',
    source:'device',to:'5544999999999',type:'protocol'}};
  assert.equal(normalizeEvent(incoming,instance),null);
  assert.equal(normalizeEvent(outgoing,instance),null);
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

test('ignora o grupo indicado pelo JID mesmo sem is_group e com telefone de um participante', () => {
  for (const [scope, field] of [['message','chat'],['message','remote_jid'],['payload','chat'],['payload','remote_jid']]) {
    const event=clone();
    delete event.payload.message.is_group;
    event.payload.message.from='1234567890123@lid';
    event.payload.message.sender_pn='5544999999999@s.whatsapp.net';
    const location=scope==='message'?event.payload.message:event.payload;
    location[field]='12345-67890@g.us';
    assert.equal(normalizeEvent(event,instance),null,scope+'.'+field);
  }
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

test('usa o texto confirmado de message.sent quando o espelho não informa o tipo ou texto', () => {
  const text = 'Texto fictício confirmado';
  const event = { event: 'message.sent', payload: {
    instance_id: instance, source: 'device', message_id: 'device-confirmed-text',
    to: '5500000000000', type: 'text', content: text
  } };
  for (const [type, nestedText] of [['unknown', 'Espelho sem tipo'], ['text', ' ']]) {
    event.payload.message = { type, text: nestedText };
    const message = normalizeEvent(event, instance);
    assert.equal(message.kind, 'text');
    assert.equal(message.body, text);
  }
  event.payload.message.type = 'protocol';
  assert.equal(normalizeEvent(event, instance), null);
  event.payload.message.type = 'unknown';
  event.payload.content = ' ';
  assert.equal(normalizeEvent(event, instance).kind, 'unknown');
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
  const mediaWrites = [];
  const updatesFromEcho = [];
  let failNextMetaWrite=false;
  t.mock.method(console, 'info', (name, details) => logs.push({ level: 'info', name, ...details }));
  t.mock.method(console, 'warn', (name, details) => logs.push({ level: 'warn', name, ...details }));
  t.mock.method(console, 'error', (name, details) => logs.push({ level: 'error', name, details }));
  const storage = t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://unit-test.invalid');
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') {
      assert.equal(url.searchParams.get('phone'), 'eq.' + phone);
      return Response.json([{ id: lead, owner_consultant_id: owner }]);
    }
    if (url.pathname === '/rest/v1/crm_pilot_media') {
      if(failNextMetaWrite){
        failNextMetaWrite=false;
        return new Response(null,{status:503});
      }
      mediaWrites.push(JSON.parse(options.body));
      return new Response(null, { status: 201 });
    }
    assert.equal(url.pathname, '/rest/v1/crm_pilot_messages');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('instance_id'), 'eq.' + instance);
      const id = url.searchParams.get('external_message_id').slice(3);
      return Response.json(saved.has(id) ? [saved.get(id)] : []);
    }
    if (options.method === 'PATCH') {
      const row = [...saved.values()].find(item => 'eq.' + item.id === url.searchParams.get('id'));
      assert.equal(url.searchParams.get('lead_id'), 'eq.' + lead);
      assert.equal(url.searchParams.get('direction'), 'eq.' + row.direction);
      assert.equal(url.searchParams.get('kind'), 'eq.unknown');
      assert.equal(row.kind, 'unknown');
      const changes = JSON.parse(options.body);
      updatesFromEcho.push(changes);
      Object.assign(row, changes);
      return Response.json([row]);
    }
    assert.equal(options.method, 'POST');
    const row = JSON.parse(options.body);
    assert.equal(row.instance_id, instance);
    assert.equal(row.lead_id, lead);
    assert.equal(row.direction, row.external_message_id.startsWith('received-') ? 'entrada' : 'saida');
    writes.push(row.external_message_id);
    saved.set(row.external_message_id, { ...row, id: 'fixture-row-' + row.external_message_id });
    return new Response(null, { status: 201 });
  });

  async function deliver(event, signingSecret = secret) {
    const raw = Buffer.from(JSON.stringify(event));
    const signature = 'sha256=' + createHmac('sha256', signingSecret).update(raw).digest('hex');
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
  const group = { ...device, payload: { ...device.payload, message_id:'fake-group-id',
    message:{ ...device.payload.message, chat:'12345-67890@g.us' } } };
  const ignored = { ...api, payload: { ...api.payload, source: 'valor arbitrário privado', to: '1@lid' } };
  const protocol = { ...api, payload: { ...api.payload, message_id:'fake-protocol-id',type:'protocol',source:'device' } };

  assert.equal((await deliver(device)).body.status, 'stored');
  assert.equal((await deliver(device)).body.status, 'duplicate');
  assert.equal((await deliver(echo)).body.status, 'duplicate');
  assert.equal((await deliver(api)).body.status, 'stored');
  assert.equal((await deliver(unknown)).body.status, 'stored');
  assert.equal((await deliver(ignored)).code, 204);
  assert.equal(logs.at(-1).level, 'warn');
  assert.equal((await deliver(protocol)).code, 204);
  assert.equal((await deliver(group)).code, 204);
  assert.equal(logs.at(-1).group, true);
  assert.equal(logs.at(-1).level, 'info');

  const incomingGroup = {event:'message.received',payload:{instance_id:instance,message:{
    id:'received-group-fixture',is_group:true,from:'998877@lid',chat:'group-fixture',sender_pn:phone,type:'text',text
  }}};
  assert.equal((await deliver(incomingGroup)).code, 204);
  assert.equal(logs.at(-1).level, 'info');
  assert.equal(logs.at(-1).group, true);

  const noType = {event:'message.received',payload:{instance_id:instance,message:{id:'received-no-type',from:phone,text}}};
  const unknownType = {event:'message.received',payload:{instance_id:instance,type:'rótulo privado fictício',message:{
    id:'received-unknown-type',from:phone,type:'unknown',direct_path:'/private-path',media_key:'private-media-key'
  }}};
  for (const event of [noType,unknownType]) {
    assert.equal((await deliver(event)).body.status,'stored');
    assert.equal(saved.get(event.payload.message.id).kind,'unknown');
  }
  assert.deepEqual(logs.at(-2).unknown_type,{
    message_type:'missing',payload_type:'missing',message_has_text:true,payload_has_text:false,has_media_metadata:false
  });
  assert.deepEqual(logs.at(-1).unknown_type,{
    message_type:'unknown',payload_type:'other_string',message_has_text:false,payload_has_text:false,has_media_metadata:true
  });
  assert.equal(logs[0].unknown_type,undefined);
  assert.deepEqual(writes, ['fake-device-id', 'fake-api-id', 'fake-unknown-id', 'received-no-type', 'received-unknown-type']);
  assert.deepEqual(logs.map(({ name, webhook_origin, event_type, status, send_source }) =>
    [name, webhook_origin, event_type, status, send_source]), [
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'device'],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'duplicate', 'device'],
    ['zappy_inbound_persisted', 'cima', 'message.received', 'duplicate', undefined],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'api'],
    ['zappy_inbound_persisted', 'cima', 'message.sent', 'stored', 'unknown'],
    ['zappy_inbound_ignored_message', 'cima', 'message.sent', undefined, 'unknown'],
    ['zappy_inbound_ignored_message', 'cima', 'message.sent', undefined, 'device'],
    ['zappy_inbound_ignored_message', 'cima', 'message.sent', undefined, 'device'],
    ['zappy_inbound_ignored_message', 'cima', 'message.received', undefined, undefined],
    ['zappy_inbound_persisted', 'cima', 'message.received', 'stored', undefined],
    ['zappy_inbound_persisted', 'cima', 'message.received', 'stored', undefined]
  ]);

  await t.test('descarta eventos marcados como grupo no payload antes de consultar a carteira',async()=>{
    const outbound={...device,payload:{...device.payload,message_id:'group-device-payload',is_group:true}};
    const inbound={event:'message.received',payload:{instance_id:instance,is_group:true,message:{
      id:'received-group-payload',is_group:false,sender_pn:phone,type:'text',text
    }}};
    const callsBefore=storage.mock.callCount();
    for(const event of [outbound,inbound]){
      assert.equal((await deliver(event)).code,204);
      assert.equal(logs.at(-1).name,'zappy_inbound_ignored_message');
      assert.equal(logs.at(-1).group,true);
      assert.equal(logs.at(-1).level,'info');
    }
    assert.equal(storage.mock.callCount(),callsBefore);
    const direct={...outbound,payload:{...outbound.payload,message_id:'fake-direct-payload',is_group:false}};
    assert.equal((await deliver(direct)).body.status,'stored');
    assert.equal((await deliver(direct)).body.status,'duplicate');
    assert.equal(writes.filter(id=>id==='fake-direct-payload').length,1);
  });

  await t.test('usa o metadado confirmado para completar o mesmo vídeo sem duplicar ou misturar direções', async () => {
    const incomplete = {event:'message.received',payload:{instance_id:instance,message:{
      id:'received-late-video',from:phone,type:'unknown',timestamp:'2026-12-12T18:00:00Z'
    }}};
    const confirmed = structuredClone(incomplete);
    Object.assign(confirmed.payload.message,{
      type:'video',caption:'Legenda fictícia',filename:'video-ficticio.mp4',
      direct_path:'/video-ficticio',media_key:'test-only-key',mimetype:'video/mp4',
      timestamp:'2026-12-12T18:01:00Z'
    });
    assert.equal((await deliver(incomplete)).body.status,'stored');
    assert.equal((await deliver(confirmed)).body.status,'enriched');
    const stored = saved.get('received-late-video');
    assert.equal(stored.kind,'video');
    assert.equal(stored.body,'Legenda fictícia');
    assert.equal(stored.event_at,'2026-12-12T18:00:00.000Z');
    assert.equal(mediaWrites[0].message_id,stored.id);
    assert.equal(mediaWrites[0].media_type,'video');
    assert.equal((await deliver(confirmed)).body.status,'duplicate');
    assert.equal((await deliver(incomplete)).body.status,'duplicate');

    const unrelated = structuredClone(confirmed);
    unrelated.payload.message.type='image';
    assert.equal((await deliver(unrelated)).body.status,'duplicate');
    unrelated.payload.message.type='video';
    Object.assign(unrelated.payload.message,{is_from_me:true,to:phone});
    assert.equal((await deliver(unrelated)).body.status,'duplicate');
    assert.equal(mediaWrites.length,2);
    assert.equal(updatesFromEcho.length,1);
    assert.equal(writes.filter(id=>id==='received-late-video').length,1);

    incomplete.payload.message.id='received-video-retry';
    confirmed.payload.message.id=incomplete.payload.message.id;
    await deliver(incomplete);
    failNextMetaWrite=true;
    assert.equal((await deliver(confirmed)).code,503,'A falha de gravação do anexo deve permitir reenvio');
    assert.equal(saved.get('received-video-retry').kind,'video');
    assert.equal((await deliver(confirmed)).body.status,'duplicate');
    assert.equal(updatesFromEcho.length,2);
    assert.equal(writes.filter(id=>id==='received-video-retry').length,1);
    assert.equal(mediaWrites.at(-1).message_id,saved.get('received-video-retry').id);
  });

  await t.test('recupera o texto confirmado pelo eco do dispositivo no mesmo registro', async () => {
    const id = 'fake-late-device-text';
    const incomplete = { event: 'message.received', payload: { instance_id: instance, message: {
      id, chat: phone, is_from_me: true, type: 'unknown', timestamp: '2026-12-12T18:15:00Z'
    } } };
    const confirmed = { event: 'message.sent', payload: {
      instance_id: instance, source: 'device', message_id: id, to: phone,
      type: 'text', content: text, timestamp: '2026-12-12T18:16:00Z',
      message: { id, type: 'unknown', text: '' }
    } };
    const mediaCount = mediaWrites.length;
    assert.equal((await deliver(incomplete)).body.status, 'stored');
    const before = { ...saved.get(id) };
    assert.equal((await deliver({ ...confirmed, payload: { ...confirmed.payload, content: ' ' } })).body.status, 'duplicate');
    assert.equal((await deliver({ event: 'message.received', payload: { instance_id: instance, message: {
      id, from: phone, type: 'text', text
    } } })).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), before);
    assert.equal((await deliver(confirmed)).body.status, 'enriched');
    assert.equal((await deliver(confirmed)).body.status, 'duplicate');
    assert.equal((await deliver({ ...confirmed, payload: { ...confirmed.payload, content: 'Outro texto fictício' } })).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), { ...before, kind: 'text', body: text });
    assert.equal(writes.filter(messageId => messageId === id).length, 1);
    assert.equal(mediaWrites.length, mediaCount);
  });
  await t.test('preserva tipo, nome e tamanho do vídeo quando o eco chega incompleto', async () => {
    const id = 'fixture-device-video';
    const first = { ...device, payload: { instance_id: instance, source: 'device', message_id: id,
      to: phone, type: 'video', message: { id, chat: phone, is_from_me: true, type: 'video',
        direct_path: '/fixture-video', media_key: 'test-only-key',
        mimetype: 'video/mp4', file_length: 5 * 1024 * 1024, filename: 'video-ficticio.mp4' } } };
    const later = { event: 'message.received', payload: { instance_id: instance, message: {
      id, chat: phone, is_from_me: true, type: 'video', direct_path: '/fixture-video', media_key: 'test-only-key'
    } } };

    assert.equal((await deliver(first)).body.status, 'stored');
    const complete = mediaWrites.at(-1);
    assert.equal((await deliver(later)).body.status, 'duplicate');
    const partial = mediaWrites.at(-1);
    assert.equal(partial.message_id, complete.message_id);
    const storedMetadata = { ...complete, ...partial };
    assert.equal(storedMetadata.mime_type, 'video/mp4');
    assert.equal(storedMetadata.file_length, 5 * 1024 * 1024);
    assert.equal(storedMetadata.filename, 'video-ficticio.mp4');
    assert.equal(writes.filter(messageId => messageId === id).length, 1);

    const another = 'fixture-device-video-later';
    first.payload.message_id = first.payload.message.id = later.payload.message.id = another;
    assert.equal((await deliver(later)).body.status, 'stored');
    const partialFirst = mediaWrites.at(-1);
    assert.equal((await deliver(first)).body.status, 'duplicate');
    const completedLater = { ...partialFirst, ...mediaWrites.at(-1) };
    assert.equal(completedLater.mime_type, 'video/mp4');
    assert.equal(completedLater.file_length, 5 * 1024 * 1024);
    assert.equal(writes.filter(messageId => messageId === another).length, 1);
  });
  const beforeIgnoredEvents = storage.mock.callCount();
  const ack = {event:'message.ack',payload:{instance_id:instance,message_ids:['ack-private-id'],chat:phone}};
  for (const {fields,group,isFromMe} of [
    {fields:{is_from_me:true,is_group:false},group:false,isFromMe:true},
    {fields:{is_from_me:false,chat:'12345-67890@g.us'},group:true,isFromMe:false},
    {fields:{},group:null,isFromMe:null}
  ]) {
    assert.equal((await deliver({...ack,payload:{...ack.payload,...fields}})).code,204);
    assert.deepEqual(logs.at(-1),{
      level:'info',name:'zappy_inbound_ignored_event',webhook_origin:'cima',event_type:'message.ack',
      is_from_me:isFromMe,group
    });
  }
  for (const [state,expected] of [['connected','connected'],['connecting','connecting'],['disconnected','disconnected'],
    ['logged_out','logged_out'],['banned','banned'],['estado privado fictício','unknown'],[undefined,'unknown']]) {
    const event={event:'connection.update',payload:{instance_id:instance,status:state,reason:'motivo privado fictício'}};
    assert.equal((await deliver(event)).code,204);
    assert.deepEqual(logs.at(-1),{
      level:'info',name:'zappy_inbound_ignored_event',webhook_origin:'cima',event_type:'connection.update',
      connection_status:expected
    });
  }
  const trustedStates = logs.filter(log => Object.hasOwn(log, 'connection_status')).length;
  const disconnected = { event: 'connection.update', payload: { instance_id: instance, status: 'disconnected' } };
  assert.equal((await deliver(disconnected, 'another-fixture-secret')).code, 401);
  assert.equal((await deliver({ ...disconnected, payload: { ...disconnected.payload, instance_id: 'other-instance' } })).code, 403);
  assert.equal(logs.filter(log => Object.hasOwn(log, 'connection_status')).length, trustedStates);
  assert.equal(storage.mock.callCount(),beforeIgnoredEvents);
  const serialized = JSON.stringify(logs);
  for (const value of [phone, text, secret, 'fake-device-id', 'fake-api-id', 'fake-group-id', '12345-67890@g.us',
    'valor arbitrário privado', 'rótulo privado fictício', '/private-path', 'private-media-key', 'received-no-type',
    'received-group-fixture', '998877@lid', 'ack-private-id', 'motivo privado fictício', 'estado privado fictício']) {
    assert.equal(serialized.includes(value), false);
  }
});
