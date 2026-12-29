'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

// ---------- storages separados e fiéis ----------
function webStorage() {
  const map = new Map();
  return {
    map,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  };
}

// Extrai um literal de objeto a partir de um marcador, com balanceamento de chaves.
function extractObject(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'marcador encontrado: ' + marker);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') { depth--; if (depth === 0) return source.slice(open, i + 1); }
  }
  throw new Error('objeto não fechado: ' + marker);
}

function adapterFromHtml(file, marker, prelude = '') {
  const localStorage = webStorage(), sessionStorage = webStorage();
  const sandbox = { localStorage, sessionStorage };
  vm.createContext(sandbox);
  vm.runInContext(prelude + '\n__adapter = ' + extractObject(read(file), marker) + ';', sandbox);
  return { adapter: sandbox.__adapter, localStorage, sessionStorage };
}

function exerciseAdapter({ adapter, localStorage, sessionStorage }, label) {
  const KEY = 'sb-test-auth-token';
  // Preferência ligada (padrão): grava no local e remove a cópia do session.
  sessionStorage.setItem(KEY, 'velha');
  adapter.setItem(KEY, 'nova-local');
  assert.equal(localStorage.getItem(KEY), 'nova-local', label + ': sessão no localStorage com a preferência ligada');
  assert.equal(sessionStorage.getItem(KEY), null, label + ': a cópia do outro storage some na gravação');
  assert.equal(adapter.getItem(KEY), 'nova-local');
  // Troca a preferência: a próxima gravação migra e a sessão velha não volta.
  localStorage.setItem('cb_keep_login_v1', 'false');
  adapter.setItem(KEY, 'nova-session');
  assert.equal(sessionStorage.getItem(KEY), 'nova-session', label + ': com a preferência desligada, grava no sessionStorage');
  assert.equal(localStorage.getItem(KEY), null, label + ': a cópia velha do localStorage é removida na troca');
  assert.equal(adapter.getItem(KEY), 'nova-session', label + ': a leitura segue a preferência atual, sem sessão velha');
  // Volta a preferência: migra de novo, sem deixar cópia para trás.
  localStorage.setItem('cb_keep_login_v1', 'true');
  adapter.setItem(KEY, 'nova-local-2');
  assert.equal(localStorage.getItem(KEY), 'nova-local-2');
  assert.equal(sessionStorage.getItem(KEY), null);
  adapter.removeItem(KEY);
  assert.equal(localStorage.getItem(KEY), null, label + ': removeItem limpa o local');
  assert.equal(sessionStorage.getItem(KEY), null, label + ': removeItem limpa o session');
}

test('W1: o adaptador de storage migra entre storages em TODAS as páginas (inclusive Piloto e Master)', () => {
  exerciseAdapter(adapterFromHtml('index.html', 'const loginStorage=',
    "function keepLoginEnabled(){try{return localStorage.getItem('cb_keep_login_v1')!=='false'}catch(_){return true}}"), 'index.html');
  exerciseAdapter(adapterFromHtml('crm-piloto.html', 'const storage='), 'crm-piloto.html');
  exerciseAdapter(adapterFromHtml('crm-master.html', 'const storage='), 'crm-master.html');
  const keepPrelude = "const keep=()=>{try{return localStorage.getItem('cb_keep_login_v1')!=='false'}catch{return true}};";
  exerciseAdapter(adapterFromHtml('arquiteto-tarefas.html', 'const storage=', keepPrelude), 'arquiteto-tarefas.html');
  exerciseAdapter(adapterFromHtml('marketing-tarefas.html', 'const storage=', keepPrelude), 'marketing-tarefas.html');
});

test('W2: todo createClient explicita persistSession e autoRefreshToken', () => {
  const files = ['index.html', 'crm-piloto.html', 'crm-master.html', 'arquiteto-tarefas.html', 'marketing-tarefas.html', 'assets/crm-access.js'];
  for (const file of files) {
    const source = read(file);
    const calls = [...source.matchAll(/createClient\([\s\S]*?\)\)/g)].map(m => m[0]);
    assert.ok(calls.length >= 1, file + ' cria o cliente');
    for (const call of calls) {
      assert.match(call, /persistSession:\s*true/, file + ': persistSession explícito');
      assert.match(call, /autoRefreshToken:\s*true/, file + ': autoRefreshToken explícito (não depende do default do SDK)');
    }
  }
});

test('W3: os formulários de login continuam amigos do gerenciador de senhas', () => {
  const index = read('index.html');
  assert.match(index, /<form id="loginForm"[^>]*>/);
  assert.match(index, /name="username"[^>]*autocomplete="username"|autocomplete="username"[^>]*name="username"/);
  assert.match(index, /name="password"[^>]*autocomplete="current-password"|autocomplete="current-password"[^>]*name="password"/);
  const access = read('crm-acesso.html');
  assert.match(access, /<form id="access-login-form">/);
  assert.match(access, /id="access-email"[^>]*name="username"[^>]*autocomplete="username"/);
  assert.match(access, /id="access-password"[^>]*name="password"[^>]*autocomplete="current-password"/);
  assert.match(access, /id="access-login-button" type="submit"/);
  for (const file of ['index.html', 'crm-acesso.html']) assert.doesNotMatch(read(file), /autocomplete="off"/, file);
});

test('W4: nenhum código grava senha em storage ou log', () => {
  const files = ['index.html', 'crm-piloto.html', 'crm-master.html', 'arquiteto-tarefas.html', 'marketing-tarefas.html', 'crm-acesso.html', 'assets/crm-access.js'];
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /(localStorage|sessionStorage)\.setItem\([^)]*password/i, file + ': sem senha em storage');
    assert.doesNotMatch(source, /console\.log\([^)]*password/i, file + ': sem senha em log');
  }
});

// ---------- fluxo do crm-acesso com storages separados ----------
class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this._text = ''; this.hidden = false; this.disabled = false; this.value = ''; this.checked = false; this.listeners = {}; this.attributes = {}; this.classList = { add: () => {}, toggle: () => {} }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => typeof x === 'string' ? x : x.textContent).join(''); }
  set innerHTML(_) { throw new Error('Never render Auth or push data as HTML'); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this._text = ''; this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}

function accessHarness() {
  const elements = new Map(), calls = [], redirects = [];
  const localStorage = webStorage(), sessionStorage = webStorage();
  let authListener, clientOptions = null;
  const el = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const fixtureUser = { id: '11111111-1111-4111-8111-111111111111', email: 'consultora.ficticia@example.invalid' };
  const fixtureSession = { user: fixtureUser, access_token: 'fictitious-human-session' };
  const auth = {
    onAuthStateChange(fn) { authListener = fn; return { data: { subscription: { unsubscribe() {} } } }; },
    async getSession() { calls.push({ method: 'getSession' }); return { data: { session: null }, error: null }; },
    async signInWithPassword(input) { calls.push({ method: 'signInWithPassword', input }); return { error: null, data: { session: fixtureSession } }; },
    async signOut() { calls.push({ method: 'signOut' }); return { error: null }; },
  };
  const client = { auth, from() { return { select() { return this; }, eq() { return this; }, async single() { return { data: { id: fixtureUser.id, full_name: 'Consultora Fictícia', role: 'consultant', store: 'Loja de teste' }, error: null }; } }; } };
  const location = { origin: 'https://crm.example.invalid', pathname: '/crm-acesso.html', search: '', hash: '', assign: url => redirects.push(url) };
  const window = { location, history: { replaceState: () => {} }, supabase: { createClient: (_url, _key, options) => { clientOptions = options; return client; } }, CrmMobile: { init() {}, mount() { return { dispose() {} }; } } };
  const context = { window, document: { body: { dataset: { page: 'access' } }, getElementById: el }, localStorage, sessionStorage, URLSearchParams, setTimeout: (fn, delay) => { if (delay === 0) queueMicrotask(fn); return 1; } };
  vm.runInNewContext(read('assets/crm-access.js'), context);
  return { calls, el, redirects, localStorage, sessionStorage, clientOptions, fixtureSession };
}

test('W5: login no crm-acesso NÃO zera a senha no sucesso e navega de verdade para a carteira', async () => {
  const h = accessHarness();
  await settle();
  h.el('access-email').value = 'consultora.ficticia@example.invalid';
  h.el('access-password').value = 'fictitious-pass';
  h.el('access-keep').checked = true;
  await h.el('access-login-form').listeners.submit({ preventDefault() {} });
  await settle(); await settle();
  assert.equal(h.calls.filter(x => x.method === 'signInWithPassword').length, 1);
  assert.equal(h.el('access-password').value, 'fictitious-pass', 'o campo de senha não é apagado no sucesso (o Chrome precisa dele para oferecer salvar)');
  assert.equal(h.el('access-account').hidden, false, 'a conta é renderizada antes da navegação');
  assert.deepEqual(h.redirects, ['/crm-piloto.html'], 'navegação real pós-login: o gesto que assegura a oferta de salvar do Chrome');
  assert.equal(h.localStorage.getItem('cb_keep_login_v1'), 'true', 'a preferência foi gravada no submit');
});

test('W6: o adaptador capturado do crm-acesso migra entre storages separados', async () => {
  const h = accessHarness();
  await settle();
  assert.ok(h.clientOptions?.auth?.storage, 'o cliente recebeu o adaptador');
  exerciseAdapter({ adapter: h.clientOptions.auth.storage, localStorage: h.localStorage, sessionStorage: h.sessionStorage }, 'crm-access.js');
});
