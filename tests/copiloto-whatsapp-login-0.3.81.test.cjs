const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const SESSION_KEY = 'okadaCopilotSession';
const REMEMBERED_KEY = 'okadaCopilotRememberedSession';
const EMAIL_KEY = 'okadaCopilotLastEmail';
const PASSWORD = 'senha-super-secreta-1';
const EMAIL = 'consultora@example.test';

const flush = async (turns = 60) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };

// Storage fiel: áreas local e session como stores separados e persistentes
// entre "aberturas" do painel (novas execuções do script).
function createArea() {
  const map = new Map();
  return {
    map,
    get: async key => (key === undefined ? Object.fromEntries(map) : { [key]: map.get(key) }),
    set: async values => { for (const [k, v] of Object.entries(values)) map.set(k, v); },
    remove: async key => { map.delete(key); },
    setAccessLevel: async () => {},
  };
}

function jsonResponse(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }

function createPanel({ local, sessionArea, fixture }) {
  const elements = {};
  const timers = {};
  const element = id => elements[id] ??= {
    value: '', textContent: '', dataset: {}, attributes: {},
    hidden: ['live-advice', 'live-copy', 'result', 'confirm-chat', 'unlink-chat', 'link-chat',
      'panel-account', 'workspace', 'link-body', 'manual-body', 'advice-sections', 'link-badge', 'wait-slot'].includes(id),
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    disabled: false, events: {},
    replaceChildren() { this.value = ''; },
    querySelector() { return element('login-submit'); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(event, handler) { this.events[event] = handler; },
  };
  const chrome = {
    runtime: { id: 'fixture-extension', getManifest: () => ({ version: '0.3.81' }), onMessage: { addListener: () => {} } },
    tabs: {
      onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
      query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
      sendMessage: async () => null,
    },
    storage: { session: sessionArea, local },
  };
  const context = {
    chrome,
    navigator: { locks: { request: async (_k, cb) => cb() }, clipboard: { writeText: async () => {} } },
    document: { getElementById: element, documentElement: { dataset: { theme: 'light' } } },
    confirm: () => true,
    Option: function () {},
    URL, URLSearchParams, AbortSignal, AbortController,
    supabaseUrl: 'https://example.test', publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: fixture.fetch,
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers };
}

// Fetch do Supabase configurável: grants de senha/refresh + REST mínimo.
function createFetch(fixture) {
  fixture.refreshCalls = [];
  return async (url, options) => {
    const u = new URL(url);
    if (u.pathname === '/auth/v1/token') {
      const body = JSON.parse(options.body);
      const grant = u.searchParams.get('grant_type');
      if (grant === 'password') {
        if (fixture.passwordError) return jsonResponse(400, { error: 'invalid_grant' });
        return jsonResponse(200, {
          access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600,
          user: { id: 'user-1', email: body.email, user_metadata: { full_name: 'Consultora Um' } },
        });
      }
      if (grant === 'refresh_token') {
        fixture.refreshCalls.push(body.refresh_token);
        if (fixture.refreshThrows) throw new TypeError('Failed to fetch');
        if (fixture.refreshResponse) return fixture.refreshResponse(body.refresh_token);
        if (body.refresh_token !== fixture.expectedRefresh) return jsonResponse(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
        const next = 'refresh-' + (parseInt(String(body.refresh_token).split('-')[1] || '1', 10) + 1);
        return jsonResponse(200, {
          access_token: 'access-next', refresh_token: next, expires_in: 3600,
          user: { id: 'user-1', email: EMAIL, user_metadata: { full_name: 'Consultora Um' } },
        });
      }
    }
    if (u.pathname === '/rest/v1/crm_pilot_leads') {
      if (fixture.leadsStatus) return jsonResponse(fixture.leadsStatus, {});
      return jsonResponse(200, fixture.contacts || []);
    }
    if (u.pathname === '/rest/v1/profiles') return jsonResponse(200, []);
    if (u.pathname === '/auth/v1/user') return jsonResponse(200, { id: 'user-1', email: EMAIL });
    return jsonResponse(200, []);
  };
}

async function login(panel, { keep }) {
  panel.element('email').value = EMAIL;
  panel.element('password').value = PASSWORD;
  panel.element('keep-session').checked = keep;
  await panel.element('login').events.submit({ preventDefault() {}, submitter: panel.element('login-submit') });
  await flush();
}

test('L1: login com a caixa marcada grava o lembrado (só refresh token) e nunca a senha', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  assert.equal(panel.element('workspace').hidden, true, 'sem sessão, fica no login');
  await login(panel, { keep: true });
  assert.equal(panel.element('workspace').hidden, false, 'entrou no workspace');
  const remembered = local.map.get(REMEMBERED_KEY);
  assert.ok(remembered, 'registro lembrado gravado');
  assert.equal(remembered.refreshToken, 'refresh-1');
  assert.equal(remembered.email, EMAIL);
  assert.ok(sessionArea.map.get(SESSION_KEY)?.accessToken, 'credenciais na área de sessão');
  assert.equal(local.map.get(EMAIL_KEY), EMAIL, 'e-mail salvo em chave própria');
  const everything = JSON.stringify([...local.map.entries(), ...sessionArea.map.entries()]);
  assert.equal(everything.includes(PASSWORD), false, 'a senha não aparece em nenhum storage');
  assert.equal(JSON.stringify(remembered).includes('password'), false, 'o lembrado não tem campo de senha');
});

test('L2: login com a caixa desmarcada não deixa lembrado, mas salva o e-mail', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  await login(panel, { keep: false });
  assert.equal(panel.element('workspace').hidden, false);
  assert.equal(local.map.has(REMEMBERED_KEY), false, 'sem registro lembrado');
  assert.ok(sessionArea.map.get(SESSION_KEY), 'a sessão da abertura existe');
  assert.equal(local.map.get(EMAIL_KEY), EMAIL);
});

test('L3: fechar e reabrir o painel com a área de sessão viva entra direto, sem refresh', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  fixture.fetch = createFetch(fixture);
  const first = createPanel({ local, sessionArea, fixture });
  await flush();
  await login(first, { keep: true });
  const second = createPanel({ local, sessionArea, fixture });
  await flush();
  assert.equal(second.element('workspace').hidden, false, 'reabriu direto no workspace');
  assert.equal(fixture.refreshCalls.length, 0, 'nenhum refresh foi necessário');
});

test('L4: reiniciar o navegador (área de sessão zerada) entra via refresh com rotação', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = { expectedRefresh: 'refresh-1' };
  fixture.fetch = createFetch(fixture);
  const first = createPanel({ local, sessionArea, fixture });
  await flush();
  await login(first, { keep: true });
  sessionArea.map.clear(); // o navegador fechou: chrome.storage.session some
  const second = createPanel({ local, sessionArea, fixture });
  await flush();
  assert.deepEqual(fixture.refreshCalls, ['refresh-1'], 'renovou com o refresh token guardado');
  assert.equal(second.element('workspace').hidden, false, 'entrou no workspace após renovar');
  assert.equal(local.map.get(REMEMBERED_KEY).refreshToken, 'refresh-2', 'o refresh token rotacionou e foi regravado');
  assert.equal(sessionArea.map.get(SESSION_KEY)?.accessToken, 'access-next');
});

test('L5: falha transitória na restauração NÃO apaga o lembrado (rede, 5xx, erro pós-refresh)', async () => {
  for (const mode of ['rede', '500', 'pos-refresh']) {
    const local = createArea(), sessionArea = createArea(), fixture = { expectedRefresh: 'refresh-1' };
    local.map.set(REMEMBERED_KEY, { email: EMAIL, userId: 'user-1', displayName: 'Consultora Um', refreshToken: 'refresh-1' });
    local.map.set(EMAIL_KEY, EMAIL);
    if (mode === 'rede') fixture.refreshThrows = true;
    if (mode === '500') fixture.refreshResponse = () => jsonResponse(500, {});
    if (mode === 'pos-refresh') fixture.leadsStatus = 401;
    fixture.fetch = createFetch(fixture);
    const panel = createPanel({ local, sessionArea, fixture });
    await flush();
    assert.equal(panel.element('workspace').hidden, true, mode + ': não entrou com a falha');
    assert.ok(local.map.get(REMEMBERED_KEY), mode + ': o registro lembrado sobreviveu');
    // A falha passou: uma nova abertura entra.
    fixture.refreshThrows = false; fixture.refreshResponse = null; fixture.leadsStatus = 0;
    const again = createPanel({ local, sessionArea, fixture });
    await flush();
    assert.equal(again.element('workspace').hidden, false, mode + ': a abertura seguinte entra');
  }
});

test('L9: 400 genérico no refresh não é revogação — o lembrado fica', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  local.map.set(REMEMBERED_KEY, { email: EMAIL, userId: 'user-1', displayName: 'Consultora Um', refreshToken: 'refresh-1' });
  fixture.refreshResponse = () => jsonResponse(400, { error: 'invalid_request', message: 'falha genérica' });
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  assert.equal(panel.element('workspace').hidden, true);
  assert.ok(local.map.get(REMEMBERED_KEY), 'na dúvida, não apaga');
});

test('L6: refresh revogado de verdade encerra o lembrado, mas o e-mail reabre preenchido', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  local.map.set(REMEMBERED_KEY, { email: EMAIL, userId: 'user-1', displayName: 'Consultora Um', refreshToken: 'refresh-velho' });
  local.map.set(EMAIL_KEY, EMAIL);
  fixture.refreshResponse = () => jsonResponse(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  assert.equal(panel.element('workspace').hidden, true, 'volta ao login');
  assert.equal(local.map.has(REMEMBERED_KEY), false, 'revogação inequívoca remove o lembrado');
  assert.equal(panel.element('email').value, EMAIL, 'o e-mail reabre preenchido pela chave própria');
  assert.match(panel.element('status').textContent, /não é mais válida/i, 'mensagem clara de sessão encerrada');
});

test('L7: 401 no uso comum renova em silêncio antes de deslogar; revogação aí sim encerra', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = { expectedRefresh: 'refresh-1' };
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  await login(panel, { keep: true });
  // A carteira passa a responder 401: a renovação silenciosa segura a sessão.
  fixture.leadsStatus = 401;
  await panel.element('refresh-contacts').events.click();
  await flush();
  assert.deepEqual(fixture.refreshCalls, ['refresh-1'], 'o 401 disparou a renovação via refresh');
  assert.equal(panel.element('workspace').hidden, false, 'a sessão sobrevive ao 401 renovável');
  assert.equal(panel.element('login').hidden, true, 'não voltou ao login');
  assert.equal(local.map.get(REMEMBERED_KEY).refreshToken, 'refresh-2', 'rotação regravada');
  // Agora o refresh também foi revogado: aí a sessão encerra de verdade.
  fixture.refreshResponse = () => jsonResponse(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
  await panel.element('refresh-contacts').events.click();
  await flush();
  assert.equal(panel.element('workspace').hidden, true, 'com a revogação, volta ao login');
  assert.equal(local.map.has(REMEMBERED_KEY), false, 'e o lembrado é removido');
});

test('L8: Sair (logout explícito) apaga sessão e lembrado; o e-mail fica', async () => {
  const local = createArea(), sessionArea = createArea(), fixture = {};
  fixture.fetch = createFetch(fixture);
  const panel = createPanel({ local, sessionArea, fixture });
  await flush();
  await login(panel, { keep: true });
  await panel.element('sign-out').events.click();
  await flush();
  assert.equal(sessionArea.map.has(SESSION_KEY), false, 'sessão apagada');
  assert.equal(local.map.has(REMEMBERED_KEY), false, 'lembrado apagado no logout explícito');
  assert.equal(local.map.get(EMAIL_KEY), EMAIL, 'a chave de e-mail sobrevive');
  assert.equal(panel.element('workspace').hidden, true);
});
