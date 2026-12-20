'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const templates = require('../lib/whatsapp-templates.cjs');
const handler = require('../api/muse-templates.js');

const TOKEN = 'unit-muse-token';
const WABA = '554491331133';

const res = () => ({
  code: 200,
  headers: {},
  setHeader(name, value) { this.headers[name] = value; return this; },
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});

function withEnv(overrides, fn) {
  const keys = ['MUSE_API_TOKEN_SHA256', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID'];
  const old = {};
  for (const key of keys) old[key] = process.env[key];
  process.env.MUSE_API_TOKEN_SHA256 = createHash('sha256').update(TOKEN).digest('hex');
  process.env.WHATSAPP_ACCESS_TOKEN = 'unit-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '5511999999999';
  delete process.env.WHATSAPP_WABA_ID;
  for (const [key, value] of Object.entries(overrides || {})) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const previousFetch = globalThis.fetch;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = previousFetch;
      for (const key of keys) {
        if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      }
    });
}

test('validateSpec aceita template com variável e exemplo', () => {
  const result = templates.validateSpec({
    name: 'convite_visita_obras_resort',
    category: 'MARKETING',
    language: 'pt_BR',
    body_text: 'Olá, {{1}}, tudo bem?',
    body_example: ['Maria'],
  });
  assert.equal(result.ok, true);
  assert.equal(result.spec.components[0].example.body_text[0][0], 'Maria');
});

test('validateSpec exige exemplo quando há variável', () => {
  const result = templates.validateSpec({
    name: 'convite_x', category: 'MARKETING', body_text: 'Olá, {{1}}!',
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'template_example_required');
});

test('validateSpec rejeita nome e categoria inválidos', () => {
  assert.equal(templates.validateSpec({ name: 'Nome Inválido', category: 'MARKETING', body_text: 'Oi' }).error, 'template_name_invalid');
  assert.equal(templates.validateSpec({ name: 'ok_name', category: 'SPAM', body_text: 'Oi' }).error, 'template_category_invalid');
  assert.equal(templates.validateSpec({ name: 'ok_name', category: 'UTILITY', body_text: 'x'.repeat(1025) }).error, 'template_body_invalid');
});

test('resolveWabaId: pedido válido vence, env é o fallback', () => {
  assert.equal(templates.resolveWabaId({ WHATSAPP_WABA_ID: WABA }, '123456789'), '123456789');
  assert.equal(templates.resolveWabaId({ WHATSAPP_WABA_ID: WABA }, null), WABA);
  assert.equal(templates.resolveWabaId({}, 'abc'), null);
  assert.equal(templates.resolveWabaId({}, null), null);
});

test('envStatus devolve só booleanos', () => {
  const status = templates.envStatus({ WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: '12345' });
  assert.deepEqual(status, { has_access_token: true, has_phone_number_id: true, has_waba_env: false });
});

test('createTemplate posta na WABA certa com o corpo certo', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ id: '999888777', status: 'PENDING' }) };
  };
  const result = await templates.createTemplate(
    { WHATSAPP_ACCESS_TOKEN: 'unit-token' },
    WABA,
    { name: 'convite_visita_obras_resort', category: 'MARKETING', body_text: 'Olá, {{1}}!', body_example: ['Maria'] },
    fetchImpl,
  );
  assert.equal(result.ok, true);
  assert.equal(result.template.id, '999888777');
  assert.equal(result.template.status, 'PENDING');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith('/' + WABA + '/message_templates'));
  const sent = JSON.parse(calls[0].options.body);
  assert.equal(sent.name, 'convite_visita_obras_resort');
  assert.equal(sent.category, 'MARKETING');
  assert.equal(sent.components[0].text, 'Olá, {{1}}!');
});

test('listTemplates resume os templates da WABA', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: [
        { id: '111', name: 'novo_lead_consultora', status: 'APPROVED', category: 'MARKETING', language: 'pt_BR' },
        { id: '222', name: 'convite_visita_obras_resort', status: 'PENDING', category: 'MARKETING', language: 'pt_BR' },
      ],
    }),
  });
  const result = await templates.listTemplates({ WHATSAPP_ACCESS_TOKEN: 'unit-token' }, WABA, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.templates.length, 2);
  assert.equal(result.templates[0].name, 'novo_lead_consultora');
});

test('handler GET env exige autenticação e devolve booleanos', async () => {
  await withEnv({}, async () => {
    const semAuth = res();
    await handler({ method: 'GET', headers: {}, query: { action: 'env' } }, semAuth);
    assert.equal(semAuth.code, 401);
    const comAuth = res();
    await handler({ method: 'GET', headers: { authorization: 'Bearer ' + TOKEN }, query: { action: 'env' } }, comAuth);
    assert.equal(comAuth.code, 200);
    assert.deepEqual(comAuth.body.env, { has_access_token: true, has_phone_number_id: true, has_waba_env: false });
  });
});

test('handler GET list usa o waba_id da query', async () => {
  await withEnv({}, async () => {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: '111', name: 'novo_lead_consultora', status: 'APPROVED', category: 'MARKETING', language: 'pt_BR' }] }),
    });
    const resposta = res();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer ' + TOKEN }, query: { action: 'list', waba_id: WABA } },
      resposta,
    );
    assert.equal(resposta.code, 200);
    assert.equal(resposta.body.waba_id, WABA);
    assert.equal(resposta.body.templates[0].name, 'novo_lead_consultora');
  });
});
