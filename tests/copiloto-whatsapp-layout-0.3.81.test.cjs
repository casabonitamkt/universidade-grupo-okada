const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const html = fs.readFileSync(path.join(folder, 'panel.html'), 'utf8');
const css = fs.readFileSync(path.join(folder, 'panel.css'), 'utf8');
const js = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8');

const PROVISIONAL = 'Orientação provisória: conversa ainda não vinculada a um contato do CRM. Confira o nome acima e confirme o contato para vincular.';
const NOTE_TEXT = 'Confirme se este é o contato aberto no WhatsApp. A orientação usa as mensagens sincronizadas no CRM ou, enquanto não há sincronização, as mensagens visíveis na conversa aberta.';

// ---------------- estrutura (panel.html) ----------------

const LEGACY_IDS = ['login', 'email', 'password', 'keep-session', 'workspace', 'panel-account', 'sign-out',
  'follow-whatsapp', 'follow-status', 'confirm-chat', 'copy-chat-diagnostic', 'chat-diagnostic-status',
  'unlink-chat', 'link-chat', 'refresh-contacts', 'contact', 'search', 'whatsapp-contact-name',
  'live-heading', 'live-enabled', 'live-status', 'live-advice', 'live-copy', 'purpose', 'question',
  'generate', 'result', 'draft', 'copy', 'analysis', 'status', 'theme'];
const NEW_IDS = ['link-badge', 'wait-slot', 'link-toggle', 'link-summary', 'link-body', 'manual-toggle',
  'manual-body', 'advice-sections', 'advice-situation', 'advice-situation-text', 'advice-next',
  'advice-next-text', 'advice-draft', 'advice-draft-text', 'advice-care', 'advice-care-text'];

test('T-ID-1: os 32 ids legados e os 16 novos existem exatamente uma vez', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, 'nenhum id duplicado');
  for (const id of [...LEGACY_IDS, ...NEW_IDS]) assert.equal(ids.filter(x => x === id).length, 1, 'id ' + id);
  assert.equal(LEGACY_IDS.length, 32);
  assert.equal(NEW_IDS.length, 16);
});

test('T-ORD-1/2: barra de status primeiro, orientação antes de vínculo e manual, tema fora do header', () => {
  const workspaceAt = html.indexOf('<section id="workspace"');
  const after = html.slice(workspaceAt);
  assert.match(after, /^<section id="workspace" hidden>\s*<div class="status-bar">/, 'status-bar é o primeiro filho do workspace');
  const order = ['id="panel-account"', 'id="link-badge"', 'id="wait-slot"', 'id="theme"'].map(s => after.indexOf(s));
  assert.ok(order.every(i => i >= 0) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3], 'ordem na barra: conta, selo, espera, tema');
  const header = html.slice(0, html.indexOf('<main>'));
  assert.equal(header.includes('id="theme"'), false, 'o botão de tema saiu do header');
  assert.ok(html.indexOf('id="advice-sections"') < html.indexOf('id="link-body"'), 'orientação antes do vínculo');
  assert.ok(html.indexOf('id="live-advice"') < html.indexOf('id="manual-body"'), 'orientação antes da pergunta manual');
});

test('T-ORD-3/4/5: corpos recolhíveis nascem hidden, nota byte-idêntica no manual, rodapé e #status no lugar', () => {
  assert.match(html, /<div id="link-body" hidden>/);
  assert.match(html, /<div id="manual-body" hidden>/);
  assert.match(html, /<button id="link-toggle"[^>]*aria-expanded="false"/);
  assert.match(html, /<button id="manual-toggle"[^>]*aria-expanded="false"/);
  const manualBody = html.slice(html.indexOf('<div id="manual-body"'), html.indexOf('</div>', html.indexOf('<div id="manual-body"')));
  for (const id of ['id="purpose"', 'id="question"', 'id="generate"']) assert.ok(manualBody.includes(id), id + ' dentro de #manual-body');
  assert.ok(manualBody.includes(NOTE_TEXT), 'a nota longa está byte-idêntica dentro de #manual-body');
  assert.equal(manualBody.includes('id="result"'), false, '#result fora do corpo recolhível');
  assert.ok(html.indexOf('id="result"') > html.indexOf('manual-box'), '#result depois da caixa manual');
  const footerAt = html.indexOf('panel-footer');
  assert.ok(footerAt > html.indexOf('id="result"'), 'rodapé depois do resultado');
  const footer = html.slice(footerAt, html.indexOf('</footer>'));
  for (const id of ['id="copy-chat-diagnostic"', 'id="chat-diagnostic-status"', 'id="sign-out"']) assert.ok(footer.includes(id), id + ' no rodapé');
  assert.match(html, /<\/section>\s*<p id="status" role="status"><\/p>/, '#status fora do workspace, último de main (F1)');
  const linkBody = html.slice(html.indexOf('<div id="link-body"'), html.indexOf('</section>', html.indexOf('<div id="link-body"')));
  for (const id of ['follow-whatsapp', 'follow-status', 'whatsapp-contact-name', 'confirm-chat', 'search', 'contact', 'refresh-contacts', 'link-chat', 'unlink-chat'])
    assert.ok(linkBody.includes('id="' + id + '"'), id + ' dentro de #link-body');
});

test('T-WAIT-1/2: slot de espera nasce vazio e hidden; o selo "esperando há" vive só no panel.js, sob o predicado da F7', () => {
  assert.match(html, /<span id="wait-slot"[^>]*hidden[^>]*>\s*<\/span>/);
  for (const [name, content] of [['panel.html', html], ['panel.css', css]])
    assert.doesNotMatch(content, /esperando há/i, name + ' sem texto de espera');
  assert.match(js, /esperando há/, 'panel.js traz o selo de espera da F7');
  assert.ok(js.includes('updateWaitSeal'), 'o JS escreve no slot de espera pelo predicado da F7 (updateWaitSeal)');
  assert.ok(js.includes('wait-slot'), 'o JS referencia o slot de espera');
});

// ---------------- CSS: tokens, contraste, orçamento ----------------

function themeTokens(selectorRe) {
  const block = css.match(selectorRe)?.[1] || '';
  const tokens = {};
  for (const m of block.matchAll(/(--[a-z-]+)\s*:\s*(#[0-9a-f]{3,6})\b/gi)) tokens[m[1]] = m[2];
  return tokens;
}
function luminance(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map(c => c + c).join('');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
const NEW_TOKENS = ['--green-bg', '--green-ink', '--green-line', '--amber-bg', '--amber-ink', '--amber-line', '--red-bg', '--red-ink', '--red-line'];

test('T-CSS-1/2: tokens novos nos dois temas e contraste >= 4,5:1 nos pares de texto/fundo', () => {
  const light = themeTokens(/:root\{([^}]*)\}/);
  const dark = themeTokens(/:root\[data-theme=dark\]\{([^}]*)\}/);
  for (const t of NEW_TOKENS) { assert.ok(light[t], 'claro ' + t); assert.ok(dark[t], 'escuro ' + t); }
  const pairs = [['--ink', '--bg'], ['--ink', '--paper'], ['--muted', '--bg'], ['--muted', '--paper'],
    ['--on-accent', '--accent'], ['--green-ink', '--green-bg'], ['--amber-ink', '--amber-bg']];
  for (const [name, tokens] of [['claro', light], ['escuro', dark]])
    for (const [fg, bg] of pairs)
      assert.ok(contrast(tokens[fg], tokens[bg]) >= 4.5, `${name}: ${fg} sobre ${bg} = ${contrast(tokens[fg], tokens[bg]).toFixed(2)}`);
});

test('T-CSS-3/4: orçamento de altura no CSS e acento único de ação', () => {
  const h1 = css.match(/h1\{[^}]*?font-size:(\d+)px/) || css.match(/h1\{[^}]*?font:(\d+)px/);
  assert.ok(h1 && Number(h1[1]) <= 18, 'h1 <= 18px');
  const headerPad = css.match(/header\{[^}]*?padding:(\d+)px/);
  assert.ok(headerPad && Number(headerPad[1]) <= 10, 'padding vertical do header <= 10px');
  const barPad = css.match(/\.status-bar\{[^}]*?padding:(\d+)px/);
  assert.ok(barPad && Number(barPad[1]) <= 6, 'padding vertical da barra <= 6px');
  assert.match(css, /\.badge\{[^}]*?height:22px/, 'selo com altura 22px');
  assert.match(css, /\.wait-slot\{[^}]*?height:22px/, 'slot de espera com a geometria do selo');
  assert.match(css, /#live-advice\[data-view="sections"\]\{[^}]*?display:none/, 'visão seccionada esconde o bruto sem o remover');
  const noRoots = css.replace(/:root(\[data-theme=dark\])?\{[^}]*\}/g, '');
  for (const m of noRoots.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/var\(--(amber|red)-/.test(m[2]))
      assert.match(m[1], /#link-badge|#wait-slot|#advice-care/, 'âmbar/vermelho só em selo e faixa de alerta: ' + m[1].trim());
  }
  assert.match(css, /\.primary\{[^}]*?background:var\(--accent\)/, '.primary usa o acento único');
});

// ---------------- comportamento (harness vm) ----------------

const flush = async (turns = 30) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };
const HIDDEN_AT_START = ['live-advice', 'live-copy', 'result', 'confirm-chat', 'unlink-chat', 'link-chat',
  'panel-account', 'workspace', 'link-body', 'manual-body', 'advice-sections', 'advice-situation',
  'advice-next', 'advice-draft', 'advice-care', 'link-badge', 'wait-slot', 'whatsapp-contact-name'];

function createPanel(fixture) {
  const elements = {};
  const timers = {};
  const posts = [];
  const records = [];
  const linked = { ...(fixture.linked || {}) };
  let onRuntimeMessage = null;
  const element = id => elements[id] ??= {
    value: '', textContent: '', dataset: {}, attributes: {},
    hidden: HIDDEN_AT_START.includes(id),
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    events: {},
    replaceChildren() { this.value = ''; },
    querySelector() { return element('submit'); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(event, handler) { this.events[event] = handler; },
  };
  const chrome = {
    runtime: { id: 'fixture-extension', getManifest: () => ({ version: '0.3.81' }), onMessage: { addListener: h => { onRuntimeMessage = h; } } },
    tabs: {
      onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
      query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
      sendMessage: async (_tab, message) => {
        if (message.type === 'okada-conversation-messages') return { messages: (fixture.visible || []).map(m => ({ ...m })) };
        return fixture.chat;
      },
    },
    storage: {
      session: {
        get: async () => ({ okadaCopilotSession: { accessToken: 'test', userId: 'pilot', email: 'consultora@example.test', displayName: 'Consultora Teste', expiresAt: Date.now() + 600000 } }),
        set: async () => {}, remove: async () => {},
      },
      local: {
        get: async key => ({ [key]: linked[key] }),
        set: async values => { Object.assign(linked, values); },
        remove: async key => { delete linked[key]; },
        setAccessLevel: async () => {},
      },
    },
  };
  const documentElement = { dataset: { theme: 'light' } };
  const context = {
    chrome,
    navigator: { locks: { request: async (_k, cb) => cb() }, clipboard: { writeText: async () => {} } },
    document: { getElementById: element, documentElement },
    confirm: () => true,
    Option: function () {},
    URL, URLSearchParams, AbortSignal, AbortController,
    supabaseUrl: 'https://example.test', publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: async (url, options) => ({
      ok: true,
      json: async () => {
        if (url.includes('/rest/v1/crm_pilot_leads')) {
          const q = new URL(url).searchParams;
          const id = q.get('id')?.slice(3);
          return (fixture.contacts || []).filter(c => !id || c.id === id);
        }
        if (url.includes('/rest/v1/crm_pilot_messages')) return (fixture.crm || []).map(m => ({ ...m }));
        if (url.includes('/rest/v1/crm_copilot_generations')) { records.push(JSON.parse(options.body)[0]); return [{ id: 'registro-fixture' }]; }
        if (url.includes('/functions/v1/crm-copiloto')) {
          const { briefing } = JSON.parse(options.body);
          posts.push(briefing);
          return { analysis: typeof fixture.analysis === 'function' ? fixture.analysis(briefing) : fixture.analysis };
        }
        if (url.includes('/rest/v1/profiles')) return [];
        return [];
      },
    }),
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers, posts, records, linked, documentElement, fixture,
    open: async (cycles = 2) => { for (let i = 0; i < cycles; i++) { await timers[900](); await flush(); } },
    runtime: (msg, sender) => onRuntimeMessage && onRuntimeMessage(msg, sender || { id: 'fixture-extension', tab: { id: 1 } }),
  };
}

const anaContact = { id: 'ana', display_name: 'Ana Cliente', phone: '5544991112222', stage: 'novo' };
const anaChat = () => ({ phone: '5544991112222', label: 'Ana Cliente', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } });
const anaVisible = () => ([
  { id: 'v1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar para seis pessoas.' },
  { id: 'v2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou verificar as opções.' },
]);
const fernandaContact = { id: 'fernanda', display_name: 'Fernanda Teste', phone: '5544900000000', stage: 'novo' };
const fernandaChat = () => ({ reason: 'no-phone', label: 'Fernanda Teste', contextKey: 'ctx-fernanda', activity: { total: 2, lastId: 'f2', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } });
const fernandaVisible = () => ([
  { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá com chaise para a sala.' },
  { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou separar as opções.' },
]);
const FULL_ADVICE = 'A cliente quer uma mesa para seis pessoas e perguntou do prazo de entrega.\n\nPergunte quando ela precisa da mesa e ofereça medir o espaço.\nMensagem para WhatsApp: Olá! Separei opções de mesa para seis pessoas. Posso te mostrar?\nCuidado: não prometa prazo sem confirmar o estoque.';

test('T-ADV-1: marcadores completos viram quatro seções fiéis e o bruto continua integral', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-advice').textContent, 'A cliente quer uma mesa para seis pessoas e perguntou do prazo de entrega.\n\nPergunte quando ela precisa da mesa e ofereça medir o espaço.\nMensagem para WhatsApp: Olá! Sou Consultora, da Casa Bonita. Separei opções de mesa para seis pessoas. Posso te mostrar?\nCuidado: não prometa prazo sem confirmar o estoque.', '#live-advice guarda o texto integral (com a abertura com nome imposta pela garantia do Item 1, 0.3.84)');
  assert.equal(panel.element('live-advice').hidden, false);
  assert.equal(panel.element('live-advice').dataset.view, 'sections');
  assert.equal(panel.element('advice-sections').hidden, false);
  assert.equal(panel.element('advice-situation-text').textContent, 'A cliente quer uma mesa para seis pessoas e perguntou do prazo de entrega.');
  assert.equal(panel.element('advice-next-text').textContent, 'Pergunte quando ela precisa da mesa e ofereça medir o espaço.');
  assert.equal(panel.element('advice-draft-text').textContent, 'Olá! Sou Consultora, da Casa Bonita. Separei opções de mesa para seis pessoas. Posso te mostrar?');
  assert.equal(panel.element('advice-draft-text').textContent, panel.element('live-copy').dataset.draft, 'a seção é o mesmo rascunho do botão copiar');
  assert.equal(panel.element('advice-care-text').textContent, 'não prometa prazo sem confirmar o estoque.');
  for (const s of ['advice-situation', 'advice-next', 'advice-draft', 'advice-care']) assert.equal(panel.element(s).hidden, false, s);
});

test('T-ADV-2/3/4: degradação graciosa sem marcadores e com marcador único', async () => {
  const single = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: 'Orientação única e direta para a cliente.' });
  await flush(); await single.open(2);
  assert.equal(single.element('advice-sections').hidden, true, 'bloco único: sem visão seccionada');
  assert.equal(single.element('live-advice').dataset.view, undefined);
  assert.equal(single.element('live-advice').hidden, false);
  assert.equal(single.element('live-advice').textContent, 'Orientação única e direta para a cliente.');

  const two = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: 'Primeiro parágrafo da situação.\n\nSegundo parágrafo com a orientação.' });
  await flush(); await two.open(2);
  assert.equal(two.element('advice-sections').hidden, false);
  assert.equal(two.element('advice-situation-text').textContent, 'Primeiro parágrafo da situação.');
  assert.equal(two.element('advice-next-text').textContent, 'Segundo parágrafo com a orientação.');
  assert.equal(two.element('advice-draft').hidden, true);
  assert.equal(two.element('advice-care').hidden, true);

  const careOnly = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: 'Situação em um parágrafo.\nCuidado: cuidado final.' });
  await flush(); await careOnly.open(2);
  assert.equal(careOnly.element('advice-care-text').textContent, 'cuidado final.');
  assert.equal(careOnly.element('advice-draft').hidden, true);
  assert.equal(careOnly.element('advice-situation-text').textContent, 'Situação em um parágrafo.');

  const draftOnly = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: 'Situação em um parágrafo.\nMensagem para WhatsApp: Texto pronto.' });
  await flush(); await draftOnly.open(2);
  assert.equal(draftOnly.element('advice-draft-text').textContent, 'Olá! Sou Consultora, da Casa Bonita. Texto pronto.');
  assert.equal(draftOnly.element('advice-care').hidden, true);
});

test('T-ADV-5/8: as seções só cortam o texto gerado e nunca viram HTML', async () => {
  const fixtures = [FULL_ADVICE, 'Um <b>negrito</b> e <img src=x onerror=alert(1)> na situação.\n\nPróximo passo qualquer.\nMensagem para WhatsApp: Rascunho.\nCuidado: atenção.'];
  const normalize = s => s.replace(/\s+/g, ' ').trim();
  for (const analysis of fixtures) {
    const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis });
    await flush(); await panel.open(2);
    const joined = ['advice-situation-text', 'advice-next-text', 'advice-draft-text', 'advice-care-text']
      .map(id => panel.element(id).textContent).filter(Boolean).join(' ');
    const expected = analysis
      .replace(/Mensagem para WhatsApp: (Olá! )?/, 'Mensagem para WhatsApp: Olá! Sou Consultora, da Casa Bonita. ')
      .replace(/Mensagem para WhatsApp:/gi, '').replace(/Cuidado:/gi, '');
    assert.equal(normalize(joined), normalize(expected), 'concatenação das seções reconstrói o advice a menos dos rótulos');
  }
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: fixtures[1] });
  await flush(); await panel.open(2);
  assert.ok(panel.element('advice-situation-text').textContent.includes('<b>negrito</b>'), 'tags ficam texto literal (textContent)');
});

test('T-ADV-6 + T-BADGE: andar B mostra selo Provisória, status literal e rascunho com copiar (F2)', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('live-status').textContent, PROVISIONAL, 'o texto longo continua literal (F2)');
  assert.equal(panel.element('live-copy').hidden, false, 'andar B copia (F2: botão Copiar em todos os andares)');
  assert.equal(panel.element('advice-draft-text').textContent, 'Olá! Sou Consultora, da Casa Bonita. Separei opções de mesa para seis pessoas. Posso te mostrar?');
  const badge = panel.element('link-badge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.dataset.kind, 'provisional');
  assert.equal(badge.textContent, 'Provisória');
});

test('T-BADGE-1: conversa vinculada mostra selo verde e resumo com o nome', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  const badge = panel.element('link-badge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.dataset.kind, 'linked');
  assert.equal(badge.textContent, 'Vinculada');
  assert.equal(panel.element('link-summary').textContent, 'Ana Cliente');
});

test('T-BADGE-2: ciclo de follow sem casamento não apaga o selo Provisória', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('link-badge').dataset.kind, 'provisional');
  await panel.open(3);
  assert.equal(panel.element('link-badge').hidden, false);
  assert.equal(panel.element('link-badge').dataset.kind, 'provisional');
});

test('T-BADGE-3 + T-STRIP-1/2: confirmar exigido abre a faixa; recolher só mexe no contêiner', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('confirm-chat').hidden, false, 'confirmar visível');
  assert.equal(panel.element('link-body').hidden, false, 'a faixa abriu sozinha para a ação exigida');
  const toggle = panel.element('link-toggle');
  assert.equal(typeof toggle.events.click, 'function', 'o toggle tem handler');
  const before = ['confirm-chat', 'unlink-chat', 'whatsapp-contact-name'].map(id => panel.element(id).hidden);
  toggle.events.click(); await flush();
  assert.equal(panel.element('link-body').hidden, true, 'recolheu');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.events.click(); await flush();
  assert.equal(panel.element('link-body').hidden, false, 'expandiu');
  assert.deepEqual(['confirm-chat', 'unlink-chat', 'whatsapp-contact-name'].map(id => panel.element(id).hidden), before,
    'os hidden internos são soberanos: o recolhimento não os tocou');
});

test('T-ADV-7: trocar de conversa limpa seções, bruto e selo', async () => {
  const panel = createPanel({ contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  assert.equal(panel.element('advice-sections').hidden, false);
  panel.runtime({ type: 'okada-selection-changing' });
  await flush();
  assert.equal(panel.element('advice-sections').hidden, true);
  for (const id of ['advice-situation-text', 'advice-next-text', 'advice-draft-text', 'advice-care-text'])
    assert.equal(panel.element(id).textContent, '', id);
  assert.equal(panel.element('live-advice').dataset.view, undefined);
  assert.equal(panel.element('link-badge').hidden, true, 'o selo da conversa anterior some');
});

test('T-MAN-1: pergunta manual recolhida expande e gera com #result fora da caixa', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush(); await panel.open(2);
  const toggle = panel.element('manual-toggle');
  assert.equal(typeof toggle.events.click, 'function', 'o toggle manual tem handler');
  assert.equal(panel.element('manual-body').hidden, true, 'nasce recolhida');
  toggle.events.click(); await flush();
  assert.equal(panel.element('manual-body').hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  panel.element('question').value = 'Como tratar a objeção de preço?';
  await panel.element('generate').events.click();
  await flush();
  assert.equal(panel.element('result').hidden, false, 'o resultado manual aparece fora da caixa');
  assert.equal(panel.element('manual-body').hidden, false, 'a caixa não fecha com a geração');
});

test('T-THEME-1: alternar o tema persiste na chave global e na da usuária', async () => {
  const panel = createPanel({ contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [], analysis: FULL_ADVICE });
  await flush();
  assert.equal(panel.documentElement.dataset.theme, 'light', 'claro é o padrão');
  await panel.element('theme').events.click();
  await flush();
  assert.equal(panel.documentElement.dataset.theme, 'dark');
  assert.equal(panel.element('theme').textContent, 'Fundo branco');
  assert.equal(panel.element('theme').getAttribute('aria-pressed'), 'true');
  assert.equal(panel.linked['okadaCopilotTheme'], 'dark', 'chave global gravada');
  assert.equal(panel.linked['okadaCopilotTheme:pilot'], 'dark', 'chave da usuária gravada');
});

test('T-THEME-2/3: tema salvo é aplicado na abertura e a chave da usuária vence a global', async () => {
  const dark = createPanel({ contacts: [], chat: null, visible: [], crm: [], linked: { okadaCopilotTheme: 'dark' } });
  await flush();
  assert.equal(dark.documentElement.dataset.theme, 'dark');
  assert.equal(dark.element('theme').textContent, 'Fundo branco');

  const plain = createPanel({ contacts: [], chat: null, visible: [], crm: [] });
  await flush();
  assert.equal(plain.documentElement.dataset.theme, 'light', 'sem chave, claro');

  const perUser = createPanel({ contacts: [], chat: null, visible: [], crm: [], linked: { okadaCopilotTheme: 'light', 'okadaCopilotTheme:pilot': 'dark' } });
  await flush();
  assert.equal(perUser.documentElement.dataset.theme, 'dark', 'a preferência da usuária vence em openSession');
});
