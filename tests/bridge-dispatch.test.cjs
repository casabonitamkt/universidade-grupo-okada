'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const handler = require('../api/bridge-dispatch.js');
const integration = require('../lib/muse-integration.cjs');

test('despacho Cloud guarda o diagnóstico da recusa sem copiar o texto do provedor', async t => {
  const env = {
    CRON_SECRET: 'cron-ficticio',
    WHATSAPP_PHONE_NUMBER_ID: '100000000000001',
    WHATSAPP_ACCESS_TOKEN: 'token-ficticio',
  };
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const cases = [
    ['recusado', 9, Response.json({
      error: { code: 10, error_subcode: 123, type: 'OAuthException', message: 'Conteúdo privado fictício' },
    }, { status: 400 })],
    ['sem-json', 0, new Response('Conteúdo privado fictício', { status: 502 })],
    ['aceito', 0, Response.json({ messages: [{ id: 'resposta-ficticia' }] })],
  ];
  const recipient = '5500000000000';
  const queued = cases.map(([id, attempts]) => ({
    id, attempts, recipient, channel: 'whatsapp_cloud', text: 'Resposta fictícia',
  }));
  const writes = new Map();
  t.mock.method(console, 'info', () => {});
  t.mock.method(integration, 'cfg', () => ({}));
  t.mock.method(integration, 'rest', async (_config, path, options) => {
    const [table, query] = path.split('?');
    assert.equal(table, 'crm_bridge_pending_sends');
    const filter = new URLSearchParams(query);
    if (!options) {
      assert.equal(filter.get('status'), 'eq.pending');
      return queued;
    }
    assert.equal(options.method, 'PATCH');
    writes.set(filter.get('id'), JSON.parse(options.body));
  });
  const responses = cases.map(([, , response]) => response);
  const network = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://graph.facebook.com/v21.0/' + env.WHATSAPP_PHONE_NUMBER_ID + '/messages');
    assert.equal(options.method, 'POST');
    assert.equal(JSON.parse(options.body).to, recipient);
    return responses.shift();
  });

  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    end(body) { this.body = JSON.parse(body); return this; },
  };
  await handler({ method: 'GET', headers: { authorization: 'Bearer ' + env.CRON_SECRET } }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { sent: 1, failed: 2, checked: 3 });
  assert.deepEqual(writes.get('eq.recusado'), {
    attempts: 10, status: 'failed', last_error: 'graph_send_failed:http_400:code_10:subcode_123:OAuthException',
  });
  assert.deepEqual(writes.get('eq.sem-json'), { attempts: 1, last_error: 'graph_send_failed:http_502' });
  assert.equal(writes.get('eq.aceito').status, 'sent');
  assert.ok(writes.get('eq.aceito').sent_at);
  assert.equal(network.mock.callCount(), 3);
});
