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

test('eco parcial usa a primeira data válida para preservar o dia do atendimento', () => {
  const messageAt = '2026-12-17T02:58:00.000Z';
  const envelopeAt = '2026-12-17T03:14:00.000Z';
  const event = {
    event: 'message.sent', timestamp: Date.parse(envelopeAt) / 1000,
    payload: {
      instance_id: instance, message_id: 'eco-hora-ficticio', to: '5500000000000',
      type: 'text', content: 'Resposta fictícia', timestamp: messageAt,
      message: {type:'text', timestamp:'invalid date'},
    },
  };
  assert.equal(normalizeEvent(event, instance)?.eventAt, messageAt);
  event.payload.message.timestamp = '0';
  assert.equal(normalizeEvent(event, instance)?.eventAt, messageAt);
  event.payload.timestamp = 'invalid date';
  assert.equal(normalizeEvent(event, instance)?.eventAt, envelopeAt);
  event.payload.message.timestamp = Date.parse(messageAt);
  assert.equal(normalizeEvent(event, instance)?.eventAt, messageAt);
});

test('recupera o texto confirmado quando o espelho de message.sent vem incompleto', () => {
  const event = {
    event: 'message.sent',
    payload: { instance_id: instance, message_id: 'device-confirmed', to: '5500000000000',
      type: 'text', content: 'Texto fictício confirmado' }
  };
  for (const message of [{ type: 'unknown' }, { type: 'text', text: ' ' }, { text: '' }]) {
    event.payload.message = message;
    const value = normalizeEvent(event, instance);
    assert.equal(value.kind, 'text');
    assert.equal(value.body, event.payload.content);
  }
  event.payload.message = { type: 'video', caption: 'Legenda original' };
  assert.equal(normalizeEvent(event, instance).kind, 'video');
  assert.equal(normalizeEvent(event, instance).body, 'Legenda original');
  event.payload.message = { type: 'unknown' };
  event.payload.content = ' ';
  assert.equal(normalizeEvent(event, instance).kind, 'unknown');
  event.payload.message.text = 'Texto fictício no espelho';
  assert.equal(normalizeEvent(event, instance).kind, 'text');
  assert.equal(normalizeEvent(event, instance).body, event.payload.message.text);
});

test('classifica como saída o eco recebido com is_from_me e destinatário confiável', () => {
  const event = clone();
  event.payload.message.is_from_me = true;
  event.payload.message.to = '5544777777777@s.whatsapp.net';
  const value = normalizeEvent(event, instance);
  assert.equal(value?.phone, '5544777777777');
  assert.equal(value?.direction, 'saida');
});

test('reconhece a confirmação de texto no evento de saída do aplicativo', () => {
  const event = clone();
  event.payload.type = 'text';
  event.payload.message = { ...event.payload.message, is_from_me: true,
    to: '5544777777777@s.whatsapp.net', type: 'unknown', text: 'Resposta fictícia enviada no aplicativo' };
  assert.equal(normalizeEvent(event, instance).kind, 'text');
  assert.equal(normalizeEvent(event, instance).body, event.payload.message.text);
  event.payload.content = event.payload.message.text;
  event.payload.message.text = ' ';
  assert.equal(normalizeEvent(event, instance).body, event.payload.content);

  event.payload.message.is_from_me = false;
  assert.equal(normalizeEvent(event, instance).kind, 'unknown');
  event.payload.message.is_from_me = true;
  event.payload.message.type = 'video';
  event.payload.message.caption = 'Legenda fictícia';
  assert.equal(normalizeEvent(event, instance).kind, 'video');
  assert.equal(normalizeEvent(event, instance).body, 'Legenda fictícia');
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
    CRM_THIAGO_USER_ID: owner, ZAPPY_INSTANCE_ID: instance, ZAPPY_WEBHOOK_SECRET: secret,
    BRIDGE_WHATSAPP_ENABLED: 'false'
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
  const media = new Map();
  const logs = [];
  const writes = [];
  const completions = [];
  const expectedDirections = new Map();
  let concurrentEcho;
  let parallelMessageUpdate;
  let failMediaWriteFor;
  let parallelMediaUpdate;
  t.mock.method(console, 'info', (name, details) => logs.push({ name, ...details }));
  t.mock.method(console, 'warn', (name, details) => logs.push({ name, ...details }));
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://unit-test.invalid');
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') {
      assert.equal(url.searchParams.get('phone'), 'eq.' + phone);
      return Response.json([{ id: lead, owner_consultant_id: owner }]);
    }
    if (url.pathname === '/rest/v1/crm_pilot_media') {
      const row = JSON.parse(options.body);
      if (options.method === 'POST') {
        assert.equal(url.searchParams.get('on_conflict'), 'message_id');
        if (failMediaWriteFor === row.message_id) {
          failMediaWriteFor = undefined;
          return new Response(null, { status: 503 });
        }
        if (options.headers.Prefer === 'resolution=ignore-duplicates,return=representation') {
          if (media.has(row.message_id)) return Response.json([]);
          media.set(row.message_id, row);
          return Response.json([{ message_id: row.message_id }], { status: 201 });
        }
        assert.equal(options.headers.Prefer, 'resolution=merge-duplicates,return=minimal');
        media.set(row.message_id, { ...media.get(row.message_id), ...row });
        return new Response(null, { status: 201 });
      }
      assert.equal(options.method, 'PATCH');
      const id = url.searchParams.get('message_id').slice(3);
      if (parallelMediaUpdate?.id === id) {
        media.get(id).download_metadata = parallelMediaUpdate.download;
        parallelMediaUpdate = undefined;
      }
      const current = media.get(id);
      if (url.searchParams.has('or')) {
        assert.equal(url.searchParams.get('or'), '(file_length.is.null,file_length.eq.0)');
        assert.deepEqual(Object.keys(row), ['file_length']);
        if (!current || url.searchParams.get('media_type') !== 'eq.' + current.media_type ||
            (current.file_length != null && current.file_length !== 0)) {
          return new Response(null, { status: 204 });
        }
      }
      for (const [filter, value] of url.searchParams) {
        if (!filter.startsWith('download_metadata->>')) continue;
        assert.equal(value, 'is.null');
        if (current.download_metadata[filter.slice('download_metadata->>'.length)] != null) {
          return Response.json([]);
        }
      }
      media.set(id, { ...current, ...row });
      return options.headers.Prefer === 'return=minimal'
        ? new Response(null, { status: 204 })
        : Response.json([{ message_id: id }]);
    }
    assert.equal(url.pathname, '/rest/v1/crm_pilot_messages');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('instance_id'), 'eq.' + instance);
      const id = url.searchParams.get('external_message_id').slice(3);
      return Response.json(saved.has(id) ? [saved.get(id)] : []);
    }
    if (options.method === 'PATCH') {
      const record = [...saved.values()].find(row => 'eq.' + row.id === url.searchParams.get('id'));
      assert.equal(url.searchParams.get('lead_id'), 'eq.' + record.lead_id);
      assert.equal(url.searchParams.get('direction'), 'eq.saida');
      assert.equal(record.direction, 'saida');
      assert.equal(url.searchParams.get('kind'), 'eq.' + record.kind);
      const changes = JSON.parse(options.body);
      if (record.kind !== 'unknown') {
        const expectedBody = record.body === null ? 'is.null' : 'eq.' + record.body;
        assert.equal(url.searchParams.get('body'), expectedBody);
        assert.deepEqual(Object.keys(changes), ['body']);
        if (parallelMessageUpdate?.id === record.external_message_id) {
          record.body = parallelMessageUpdate.body;
          parallelMessageUpdate = undefined;
          return Response.json([]);
        }
      }
      completions.push(record.external_message_id);
      Object.assign(record, changes);
      return Response.json([{ id: record.id }]);
    }
    assert.equal(options.method, 'POST');
    const row = JSON.parse(options.body);
    assert.equal(row.instance_id, instance);
    assert.equal(row.lead_id, lead);
    assert.equal(row.direction, expectedDirections.get(row.external_message_id) ?? 'saida');
    writes.push(row.external_message_id);
    const record = { ...row, id: 'fixture-row-' + row.external_message_id };
    if (concurrentEcho === row.external_message_id) {
      saved.set(row.external_message_id, { ...record, kind: 'unknown', body: '' });
      return new Response(null, { status: 409 });
    }
    saved.set(row.external_message_id, record);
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

  function incompleteEcho(id) {
    return { event: 'message.received', payload: { instance_id: instance, message: {
      id, chat: phone, is_from_me: true, type: 'unknown', timestamp: '2026-12-12T18:15:00Z'
    } } };
  }

  function confirmEcho(id, content = text) {
    return { event: 'message.sent', payload: {
      instance_id: instance, source: 'device', message_id: id, to: phone, type: 'text', content,
      timestamp: '2026-12-12T18:16:00Z', message: { id, type: 'unknown' }
    } };
  }

  await t.test('preenche o texto confirmado na mesma saída e preserva horário e duplicatas', async () => {
    const id = 'fake-device-echo-later';
    const partial = incompleteEcho(id);
    partial.payload.timestamp = partial.payload.message.timestamp;
    partial.payload.message.timestamp = 'invalid date';
    assert.equal((await deliver(partial)).body.status, 'stored');
    const stored = { ...saved.get(id) };
    assert.equal((await deliver(confirmEcho(id, ' '))).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), stored);
    assert.equal((await deliver(confirmEcho(id))).body.status, 'enriched');
    assert.equal((await deliver(confirmEcho(id, 'Texto diferente'))).body.status, 'duplicate');
    assert.equal((await deliver(incompleteEcho(id))).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), { ...stored, kind: 'text', body: text });
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('completa o eco quando a confirmação só traz texto na mensagem interna', async () => {
    const id = 'fixture-device-nested-text';
    const initial = await deliver(incompleteEcho(id));
    assert.equal(initial.code, 200);
    assert.equal(initial.body.status, 'stored');
    const original = { ...saved.get(id) };
    const confirmation = confirmEcho(id);
    delete confirmation.payload.content;
    confirmation.payload.message.text = text;

    const completed = await deliver(confirmation);
    assert.equal(completed.code, 200);
    assert.equal(completed.body.status, 'enriched');
    assert.deepEqual(saved.get(id), { ...original, kind: 'text', body: text });
    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('completa no mesmo registro o texto confirmado em um eco message.received do aplicativo', async () => {
    const id = 'fixture-device-received-text';
    assert.equal((await deliver(incompleteEcho(id))).body.status, 'stored');
    const original = { ...saved.get(id) };
    const confirmation = incompleteEcho(id);
    confirmation.payload.type = 'text';
    confirmation.payload.message.text = text;
    confirmation.payload.message.timestamp = '2026-12-12T18:16:00Z';

    const completed = await deliver(confirmation);
    assert.equal(completed.code, 200);
    assert.equal(completed.body.status, 'enriched');
    assert.deepEqual(saved.get(id), { ...original, kind: 'text', body: text });
    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('preenche a saída já classificada como texto quando o eco do aplicativo traz o corpo', async () => {
    for (const [suffix, blank] of [['empty', ''], ['spaces', '   '], ['legacy-null', null]]) {
      const id = 'fixture-text-body-' + suffix;
      const initial = incompleteEcho(id);
      Object.assign(initial.payload.message, { type: 'text', text: blank });
      assert.equal((await deliver(initial)).body.status, 'stored');
      if (blank === null) saved.get(id).body = null;
      const original = { ...saved.get(id) };
      assert.equal(original.kind, 'text');

      const confirmation = incompleteEcho(id);
      Object.assign(confirmation.payload, { type: 'text', content: text });
      Object.assign(confirmation.payload.message, { type: 'text', text: '', timestamp: '2026-12-12T18:16:00Z' });
      assert.equal((await deliver(confirmation)).body.status, 'enriched');
      assert.deepEqual(saved.get(id), { ...original, body: text });
      assert.equal((await deliver(confirmEcho(id, 'Outro corpo em um reenvio'))).body.status, 'duplicate');
      assert.deepEqual(saved.get(id), { ...original, body: text });
      assert.equal(writes.filter(value => value === id).length, 1);
      assert.equal(completions.filter(value => value === id).length, 1);
    }
  });

  await t.test('preserva o texto preenchido por outro eco durante a confirmação', async () => {
    const id = 'fixture-text-body-concurrent';
    const initial = incompleteEcho(id);
    initial.payload.message.type = 'text';
    assert.equal((await deliver(initial)).body.status, 'stored');
    parallelMessageUpdate = { id, body: 'Primeiro texto fictício confirmado' };
    assert.equal((await deliver(confirmEcho(id))).body.status, 'duplicate');
    assert.equal(saved.get(id).body, 'Primeiro texto fictício confirmado');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 0);
  });

  await t.test('preserva registros de outro lead ou direção com o mesmo identificador', async () => {
    const id = 'fake-device-echo-other';
    const record = { id: 'other-row', kind: 'unknown', body: '', direction: 'saida', lead_id: 'other-lead' };
    for (const unrelated of [record, { ...record, direction: 'entrada', lead_id: lead }]) {
      saved.set(id, { ...unrelated });
      assert.equal((await deliver(confirmEcho(id))).body.status, 'duplicate');
      assert.deepEqual(saved.get(id), unrelated);
    }
  });

  await t.test('completa o registro se o eco incompleto for gravado em paralelo', async () => {
    const id = 'fake-device-echo-concurrent';
    concurrentEcho = id;
    assert.equal((await deliver(confirmEcho(id, 'Texto da gravação simultânea'))).body.status, 'enriched');
    assert.equal(saved.get(id).kind, 'text');
    assert.equal(saved.get(id).body, 'Texto da gravação simultânea');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('preserva os dados de download quando o eco do vídeo chega incompleto', async () => {
    const metadata = {
      mimetype: 'video/mp4', filename: 'video-ficticio.mp4', file_length: 5 * 1024 * 1024,
      file_sha256: 'fixture-sha', file_enc_sha256: 'fixture-enc-sha', url: 'https://fixture.invalid/video'
    };
    for (const completeFirst of [true, false]) {
      const id = completeFirst ? 'fixture-media-full-first' : 'fixture-media-partial-first';
      const video = { id, chat: phone, is_from_me: true, type: 'video', direct_path: '/fixture-video', media_key: 'fixture-only' };
      const complete = { event: 'message.sent', payload: {
        instance_id: instance, source: 'device', message_id: id, to: phone, type: 'video', message: { ...video, ...metadata }
      } };
      const partial = { event: 'message.received', payload: {
        instance_id: instance, file_length: completeFirst ? null : ' ', message: video
      } };
      const [first, second] = completeFirst ? [complete, partial] : [partial, complete];
      assert.equal((await deliver(first)).body.status, 'stored');
      assert.equal((await deliver(second)).body.status, 'duplicate');
      const attachment = media.get(saved.get(id).id);
      assert.equal(attachment.mime_type, metadata.mimetype);
      assert.equal(attachment.filename, metadata.filename);
      assert.equal(attachment.file_length, metadata.file_length);
      assert.equal(attachment.download_metadata.file_sha256, metadata.file_sha256);
      assert.equal(attachment.download_metadata.file_enc_sha256, metadata.file_enc_sha256);
      assert.equal(attachment.download_metadata.url, metadata.url);
      assert.equal(writes.filter(value => value === id).length, 1);
    }
  });

  await t.test('preserva o formato do vídeo quando um eco posterior só traz espaços', async () => {
    const id = 'fixture-video-formato-vazio';
    const full = incompleteEcho(id);
    Object.assign(full.payload.message, {
      type: 'video', mimetype: 'video/mp4', direct_path: '/fixture-video', media_key: 'fixture-only'
    });
    assert.equal((await deliver(full)).body.status, 'stored');
    const record = saved.get(id);
    const confirmed = structuredClone(media.get(record.id));

    const partial = structuredClone(full);
    partial.payload.message.mimetype = ' \t ';
    assert.equal((await deliver(partial)).body.status, 'duplicate');
    assert.deepEqual(media.get(record.id), confirmed);

    partial.payload.mime_type = ' video/mp4 ';
    assert.equal(normalizeEvent(partial, instance).mimeType, 'video/mp4');
    assert.equal((await deliver(partial)).body.status, 'duplicate');
    assert.deepEqual(media.get(record.id), confirmed);
    assert.equal(writes.filter(value => value === id).length, 1);
  });

  await t.test('mantém o tamanho confirmado do vídeo quando o eco seguinte informa zero', async () => {
    const id = 'fixture-video-tamanho-zero';
    const size = 13 * 1024 * 1024;
    const full = incompleteEcho(id);
    Object.assign(full.payload.message, {
      type: 'video', direct_path: '/video-ficticio', media_key: 'fixture-only',
      mimetype: 'video/mp4', file_length: size
    });
    assert.equal((await deliver(full)).body.status, 'stored');
    const record = saved.get(id);
    assert.equal(media.get(record.id).file_length, size);

    const partial = structuredClone(full);
    partial.payload.message.file_length = 0;
    partial.payload.file_length = '0';
    assert.equal((await deliver(partial)).body.status, 'duplicate');
    assert.equal(media.get(record.id).file_length, size);
    assert.equal(writes.filter(value => value === id).length, 1);

    partial.payload.file_length = String(size);
    assert.equal(normalizeEvent(partial, instance).mediaLength, size);
  });

  await t.test('preenche o tamanho ausente com ou sem os dados de download no eco parcial', async () => {
    for (const [kind, direction, mimetype] of [['video','saida','video/mp4'],['document','entrada','application/pdf']]) {
      const id = 'fixture-tamanho-tardio-' + kind;
      expectedDirections.set(id, direction);
      const original = incompleteEcho(id);
      Object.assign(original.payload.message, {
        type: kind, mimetype, from: phone, is_from_me: direction === 'saida',
        direct_path: '/arquivo-ficticio', media_key: 'fixture-only'
      });
      assert.equal((await deliver(original)).body.status, 'stored');
      const record = saved.get(id);
      const attachment = media.get(record.id);
      assert.equal(attachment.file_length ?? null, null);
      const partial = structuredClone(original);
      if (direction === 'entrada') {
        delete partial.payload.message.direct_path;
        delete partial.payload.message.media_key;
      }
      partial.payload.file_length = '12500';
      assert.equal((await deliver(partial)).body.status, 'duplicate');
      assert.deepEqual(media.get(record.id), { ...attachment, file_length: 12500 });
      partial.payload.file_length = '13000';
      assert.equal((await deliver(partial)).body.status, 'duplicate');
      assert.deepEqual(media.get(record.id), { ...attachment, file_length: 12500 });
      assert.equal(writes.filter(value => value === id).length, 1);
    }
  });

  await t.test('mantém o tamanho registrado quando outro eco parcial repete os dados de download', async () => {
    const committedSize = 5 * 1024 * 1024;
    const partialSize = 13 * 1024 * 1024;
    for (const complete of [true, false]) {
      const id = 'fixture-tamanho-repetido-' + complete;
      const event = incompleteEcho(id);
      Object.assign(event.payload.message, {
        type: 'video', mimetype: 'video/mp4', file_length: committedSize,
        direct_path: '/video-ficticio', media_key: 'fixture-only'
      });
      if (complete) Object.assign(event.payload.message, {
        file_sha256: 'fixture-sha', file_enc_sha256: 'fixture-enc-sha', url: 'https://fixture.invalid/video'
      });
      assert.equal((await deliver(event)).body.status, 'stored');
      const idInCrm = saved.get(id).id;
      const initial = structuredClone(media.get(idInCrm));
      assert.equal(initial.file_length, committedSize);

      const retry = incompleteEcho(id);
      Object.assign(retry.payload.message, {
        type: 'video', file_length: partialSize, direct_path: '/video-ficticio', media_key: 'fixture-only'
      });
      assert.equal((await deliver(retry)).body.status, 'duplicate');
      assert.deepEqual(media.get(idInCrm), initial);
      assert.equal(writes.filter(value => value === id).length, 1);
    }
  });

  await t.test('mantém a verificação gravada em paralelo e aproveita o formato do eco', async () => {
    const externalId = 'fixture-media-metadata-concurrent';
    const partial = incompleteEcho(externalId);
    Object.assign(partial.payload.message, {
      type: 'video', direct_path: '/fixture-video', media_key: 'fixture-only'
    });
    assert.equal((await deliver(partial)).body.status, 'stored');
    const id = saved.get(externalId).id;
    const download = {
      ...media.get(id).download_metadata,
      file_sha256: 'fixture-sha',
      file_enc_sha256: 'fixture-enc-sha',
      url: 'https://fixture.invalid/video'
    };
    parallelMediaUpdate = { id, download };
    partial.payload.message.mimetype = 'video/mp4';
    assert.equal((await deliver(partial)).body.status, 'duplicate');
    assert.deepEqual(media.get(id).download_metadata, download);
    assert.equal(media.get(id).mime_type, 'video/mp4');
    assert.equal(writes.filter(value => value === externalId).length, 1);
  });

  await t.test('ignora dados de download inutilizáveis no eco posterior de um vídeo', async () => {
    const id = 'fixture-video-download-preservado';
    const event = incompleteEcho(id);
    Object.assign(event.payload.message, {
      type: 'video', caption: 'Legenda fictícia',
      filename: 'demonstracao.mp4', mimetype: 'video/mp4', file_length: 1024,
      direct_path: '/video-ficticio', media_key: 'fixture-media-key'
    });
    assert.equal((await deliver(event)).body.status, 'stored');
    const stored = { ...saved.get(id) };
    const attachment = structuredClone(media.get(stored.id));

    for (const partial of [{ direct_path: '' }, { direct_path: 'video-sem-barra' }, { media_key: ' ' }]) {
      const retry = structuredClone(event);
      Object.assign(retry.payload.message, partial);
      assert.equal((await deliver(retry)).body.status, 'duplicate');
      assert.deepEqual(media.get(stored.id), attachment);
    }
    assert.deepEqual(saved.get(id), stored);
    assert.equal(writes.filter(value => value === id).length, 1);
  });

  await t.test('confirma o vídeo no mesmo eco e recupera metadados em um reenvio após falha', async () => {
    const id = 'fixture-video-confirmado';
    const incomplete = incompleteEcho(id);
    const confirmation = structuredClone(incomplete);
    Object.assign(confirmation.payload.message, {
      type: 'video', timestamp: '2026-12-12T18:16:00Z', caption: 'Legenda fictícia',
      filename: 'demonstracao.mp4', mimetype: 'video/mp4', file_length: 1024,
      direct_path: '/video-ficticio', media_key: 'fixture-media-key'
    });
    assert.equal((await deliver(incomplete)).body.status, 'stored');
    const initial = { ...saved.get(id) };
    failMediaWriteFor = initial.id;
    assert.equal((await deliver(confirmation)).code, 503);
    assert.deepEqual(saved.get(id), {
      ...initial, kind: 'video', media_name: 'demonstracao.mp4', body: 'Legenda fictícia'
    });
    assert.equal(media.has(initial.id), false);

    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.equal(media.get(initial.id).mime_type, 'video/mp4');
    assert.equal(media.get(initial.id).file_length, 1024);
    assert.equal((await deliver(incomplete)).body.status, 'duplicate');
    const differentKind = structuredClone(confirmation);
    differentKind.payload.message.type = 'image';
    assert.equal((await deliver(differentKind)).body.status, 'duplicate');
    assert.equal(media.get(initial.id).media_type, 'video');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('completa a legenda tardia do vídeo mesmo com a legenda interna vazia', async () => {
    const id = 'fixture-video-legenda-tardia';
    const initialEcho = incompleteEcho(id);
    Object.assign(initialEcho.payload.message, {
      type: 'video', filename: 'demonstracao.mp4', mimetype: 'video/mp4', file_length: 1024,
      direct_path: '/video-ficticio', media_key: 'fixture-media-key'
    });
    assert.equal((await deliver(initialEcho)).body.status, 'stored');
    const initial = { ...saved.get(id) };
    const attachment = structuredClone(media.get(initial.id));
    const confirmation = { event: 'message.sent', payload: {
      instance_id: instance, source: 'device', message_id: id, to: phone,
      type: 'video', caption: 'Legenda fictícia confirmada', timestamp: '2026-12-12T18:16:00Z',
      message: { id, type: 'video', caption: '  ' }
    } };

    const nestedCaption = structuredClone(confirmation);
    nestedCaption.payload.message.caption = 'Legenda da mensagem';
    assert.equal(normalizeEvent(nestedCaption, instance).body, 'Legenda da mensagem');
    assert.equal((await deliver(confirmation)).body.status, 'enriched');
    assert.deepEqual(saved.get(id), { ...initial, body: 'Legenda fictícia confirmada' });
    assert.deepEqual(media.get(initial.id), attachment);
    confirmation.payload.caption = 'Outra legenda em um reenvio';
    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), { ...initial, body: 'Legenda fictícia confirmada' });
    assert.equal(writes.filter(value => value === id).length, 1);
  });

  await t.test('aceita o tipo confirmado do vídeo quando a mensagem aninhada ainda traz unknown', async () => {
    const id = 'fixture-video-tipo-no-evento';
    assert.equal((await deliver(incompleteEcho(id))).body.status, 'stored');
    const initial = { ...saved.get(id) };
    const confirmation = { event: 'message.sent', payload: {
      instance_id: instance, source: 'device', message_id: id, to: phone,
      type: 'video', filename: 'exemplo.mp4', caption: 'Legenda fictícia',
      mime_type: 'video/mp4', timestamp: '2026-12-12T18:16:00Z',
      message: { id, type: 'unknown', direct_path: '/video-ficticio', media_key: 'fixture-media-key', file_length: 1024 }
    } };

    const partial = structuredClone(confirmation);
    partial.payload.message.media_key = '';
    assert.equal((await deliver(partial)).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), initial);
    assert.equal(media.has(initial.id), false);

    assert.equal((await deliver(confirmation)).body.status, 'enriched');
    assert.deepEqual(saved.get(id), {
      ...initial, kind: 'video', body: 'Legenda fictícia', media_name: 'exemplo.mp4'
    });
    assert.equal(media.get(initial.id).media_type, 'video');
    assert.equal(media.get(initial.id).mime_type, 'video/mp4');
    assert.equal(media.get(initial.id).file_length, 1024);
    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });

  await t.test('completa tipo e legenda do vídeo no eco message.received do aplicativo', async () => {
    const id = 'fixture-video-confirmado-pelo-app';
    const first = incompleteEcho(id);
    assert.equal((await deliver(first)).body.status, 'stored');
    const initial = { ...saved.get(id) };
    const confirmation = structuredClone(first);
    Object.assign(confirmation.payload, {
      type: 'video', filename: 'exemplo.mp4', caption: 'Legenda fictícia do aplicativo', mime_type: 'video/mp4'
    });
    Object.assign(confirmation.payload.message, {
      caption: '  ', timestamp: '2026-12-12T18:16:00Z',
      direct_path: '/video-ficticio', media_key: 'fixture-media-key', file_length: 1024
    });

    const incoming = structuredClone(confirmation);
    incoming.payload.message.is_from_me = false;
    const incomingMessage = normalizeEvent(incoming, instance);
    assert.equal(incomingMessage.kind, 'unknown');
    assert.equal(incomingMessage.mediaDownload, null);

    const incomplete = structuredClone(confirmation);
    incomplete.payload.message.media_key = '';
    assert.equal((await deliver(incomplete)).body.status, 'duplicate');
    assert.deepEqual(saved.get(id), initial);
    assert.equal(media.has(initial.id), false);

    const completed = await deliver(confirmation);
    assert.equal(completed.code, 200);
    assert.equal(completed.body.status, 'enriched');
    assert.deepEqual(saved.get(id), {
      ...initial, kind: 'video', body: 'Legenda fictícia do aplicativo', media_name: 'exemplo.mp4'
    });
    assert.equal(media.get(initial.id).media_type, 'video');
    assert.equal(media.get(initial.id).mime_type, 'video/mp4');
    assert.equal(media.get(initial.id).file_length, 1024);
    assert.equal((await deliver(confirmation)).body.status, 'duplicate');
    assert.equal(writes.filter(value => value === id).length, 1);
    assert.equal(completions.filter(value => value === id).length, 1);
  });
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
async function runHandler(t, { env, event, secret, existingLeads=[], existingMessages=[] }) {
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
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'GET') {
      return Response.json(existingLeads.filter(lead => url.searchParams.get('phone') === 'eq.' + lead.phone));
    }
    if (url.pathname === '/rest/v1/crm_pilot_leads' && options.method === 'POST') {
      const row = JSON.parse(options.body);
      leadInserts.push(row);
      return Response.json([{ id: 'b10fba56-2c7e-4748-bd5d-87f6e3643756', owner_consultant_id: row.owner_consultant_id }], { status: 201 });
    }
    if (url.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'GET') {
      return Response.json(existingMessages.filter(row =>
        url.searchParams.get('instance_id') === 'eq.' + row.instance_id &&
        url.searchParams.get('external_message_id') === 'eq.' + row.external_message_id
      ));
    }
    if (url.pathname === '/rest/v1/crm_pilot_messages' && options.method === 'PATCH') {
      const row = existingMessages.find(message =>
        url.searchParams.get('id') === 'eq.' + message.id &&
        url.searchParams.get('lead_id') === 'eq.' + message.lead_id &&
        url.searchParams.get('direction') === 'eq.' + message.direction &&
        url.searchParams.get('kind') === 'eq.' + message.kind
      );
      if (!row) return Response.json([]);
      Object.assign(row, JSON.parse(options.body));
      return Response.json([{id:row.id}]);
    }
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

test('confirma o eco na carteira da consultora mesmo com o mesmo identificador na instância legada', async t => {
  const externalId = 'eco-ficticio-compartilhado';
  const lead = { id:'lead-juliana', owner_consultant_id:JULIANA_OWNER, phone:CLIENT };
  const incomplete = {direction:'saida',kind:'unknown',body:'',event_at:'2026-12-18T13:00:00.000Z',external_message_id:externalId};
  const legacy = {...incomplete,id:'mensagem-thiago',lead_id:'lead-thiago',instance_id:THIAGO_INSTANCE};
  const juliana = {...incomplete,id:'mensagem-juliana',lead_id:lead.id,instance_id:JULIANA_INSTANCE};
  const content = 'Confirmação fictícia do aplicativo da consultora';
  const event = {
    event:'message.sent',timestamp:Date.parse('2026-12-18T13:00:01Z')/1000,
    payload:{instance_id:JULIANA_INSTANCE,source:'device',message_id:externalId,to:CLIENT,type:'text',content}
  };
  const {res,calls,leadInserts,messageInserts} = await runHandler(t,{
    env:multiEnv(),event,secret:JULIANA_SECRET,
    existingLeads:[lead],existingMessages:[legacy,juliana]
  });
  assert.equal(res.code,200);
  assert.deepEqual(res.body,{received:true,status:'enriched'});
  assert.deepEqual(juliana,{...incomplete,id:juliana.id,lead_id:lead.id,instance_id:JULIANA_INSTANCE,kind:'text',body:content});
  assert.deepEqual(legacy,{...incomplete,id:'mensagem-thiago',lead_id:'lead-thiago',instance_id:THIAGO_INSTANCE});
  assert.deepEqual(leadInserts,[]);
  assert.deepEqual(messageInserts,[]);
  assert.ok(calls.every(url=>url.startsWith('https://unit-test.invalid/')));
});

test('completa o eco da rota adicional sem alterar o eco de outra carteira', async t => {
  const extraInstance='instancia-adicional-ficticia';
  const extraOwner='11111111-1111-4111-8111-111111111111';
  const extraSecret='fictitious-extra-route-secret';
  const lead={id:'lead-adicional',owner_consultant_id:extraOwner,phone:'5500000000001'};
  const externalId='eco-ficticio-rota-adicional';
  const incomplete={direction:'saida',kind:'unknown',body:'',event_at:'2026-12-21T12:00:00.000Z',external_message_id:externalId};
  const added={...incomplete,id:'mensagem-adicional',lead_id:lead.id,instance_id:extraInstance};
  const other={...incomplete,id:'mensagem-outra-carteira',lead_id:'lead-juliana',instance_id:JULIANA_INSTANCE};
  const originalOther={...other};
  const content='Texto fictício confirmado pelo aplicativo';
  const event={event:'message.sent',payload:{
    instance_id:extraInstance,source:'device',message_id:externalId,to:lead.phone,
    type:'text',content,message:{id:externalId,type:'unknown',text:''}
  }};
  const {res,calls,leadInserts,messageInserts}=await runHandler(t,{
    env:multiEnv({ZAPPY_INSTANCE_ROUTES_EXTRA:JSON.stringify({[extraInstance]:{owner:extraOwner,secret:extraSecret}})}),
    secret:extraSecret,event,existingLeads:[lead],existingMessages:[other,added]
  });
  assert.equal(res.code,200);
  assert.deepEqual(res.body,{received:true,status:'enriched'});
  assert.deepEqual(added,{...incomplete,id:added.id,lead_id:lead.id,instance_id:extraInstance,kind:'text',body:content});
  assert.deepEqual(other,originalOther);
  assert.deepEqual(leadInserts,[]);
  assert.deepEqual(messageInserts,[]);
  assert.ok(calls.every(url=>url.startsWith('https://unit-test.invalid/')));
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
