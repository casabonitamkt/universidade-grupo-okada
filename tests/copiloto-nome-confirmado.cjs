const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const folder = (require.main === module && process.argv[2]) || path.join(__dirname, '../extensions/copiloto-whatsapp');
const version = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).version;
const account = 'fixture-consultant';
const sender = { id: 'fixture-extension' };

function runScript(file, context, transform = source => source) {
  const source = fs.readFileSync(path.join(folder, file), 'utf8');
  vm.runInNewContext(transform(source), context, { filename: file });
}

function createTab(file, document, extra = {}) {
  let listener;
  runScript(file, {
    document,
    chrome: {
      runtime: { id: sender.id, onMessage: { addListener(handler) { listener = handler; } } },
    },
    ...extra,
  });
  return type => new Promise(resolve => listener({ type }, sender, resolve));
}

async function run() {
  let name = 'Bia Teste';
  let clock = 0;
  let clicks = 0;
  let accept = true;
  let whileConfirming;
  let latestMessage = '1';
  const tasks = [];
  const gestures = new Map();
  const opaqueMessages = prefix => Array.from({ length: 9 }, (_, index) => ({
    value: prefix + index,
    getAttribute() { return this.value; },
  }));
  let messages = opaqueMessages('opaque-A-');
  const title = { getAttribute: () => name, click() { clicks++; } };
  let row = { getAttribute: () => null, querySelectorAll: selector => selector === '[title]' ? [title] : [], contains: () => false };
  const header = {
    querySelector: () => title,
    querySelectorAll: selector => selector === '[title], [dir="auto"]' ? [title, {}] : [],
  };
  const main = {
    querySelector: selector => selector === 'header' ? header : messages[0],
    querySelectorAll: selector => selector === '[data-id]' ? messages : [],
    contains: element => messages.includes(element),
  };
  const whatsapp = createTab('active-chat.js', {
    body: {},
    querySelector: selector => selector === '#main' ? main : title,
    querySelectorAll: () => row ? [row] : [],
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener: (type, listener) => gestures.set(type, listener),
  }, {
    crypto: { randomUUID },
    NodeFilter: { SHOW_TEXT: 4 },
    Date: { now: () => clock },
    setTimeout: callback => tasks.push(callback),
  });
  let crmLead = 'bia';
  const crm = createTab('active-crm.js', {
    querySelector: selector => selector.endsWith('.conversation-box')?{getClientRects:()=>[{}]}:{dataset:{leadId:crmLead}},
  });

  let activeTab = whatsapp;
  const elements = new Map();
  const intervals = new Map();
  const histories = [];
  const actions = new Map();
  const writtenLinks = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: '',
      dataset: {},
      checked: ['follow-whatsapp', 'live-enabled'].includes(id),
      replaceChildren() { this.value = ''; },
      querySelector() { return element('submit'); },
      addEventListener(type, callback) { actions.set(id + ':' + type, callback); },
    });
    return elements.get(id);
  }
  runScript('panel.js', {
    chrome: {
      tabs: { query: async () => [{ id: 1, url: 'https://web.whatsapp.com/' }], sendMessage: (_tab, message) => activeTab(message.type) },
      storage: {
        session: { get: async key => ({ [key]: { accessToken: 'fixture', userId: account, expiresAt: Date.now() + 60000 } }) },
        local: { get: async () => ({}), set: async values => writtenLinks.push(values) },
      },
    },
    document: { getElementById: element },
    navigator: { locks: { request: async (_key, callback) => callback() } },
    confirm: () => {
      whileConfirming?.();
      return accept;
    },
    Option: function () {},
    URL, URLSearchParams,
    AbortSignal,
    AbortController,
    supabaseUrl: 'https://example.test',
    publicKey: 'fixture',
    setInterval: (fn, ms) => intervals.set(ms, fn),
    fetch: async (input, options) => {
      const url = new URL(input);
      assert.equal(options.headers.Authorization, 'Bearer fixture');
      let payload;
      switch (url.pathname) {
        case '/auth/v1/user':
          payload = {id:account,email:'consultor@example.test'};
          break;
        case '/rest/v1/crm_pilot_leads':
          assert.equal(url.searchParams.get('owner_consultant_id'), 'eq.' + account);
          payload = [
            { id: 'ana', display_name: 'Ana Teste', phone: '5500999990001' },
            { id: 'bia', display_name: 'Bia Teste', phone: '551187650002' },
            { id: 'same-one', display_name: 'Nome igual' },
            { id: 'same-two', display_name: 'NOME IGUAL' },
          ];
          break;
        case '/rest/v1/crm_pilot_messages': {
          assert.equal(options.method, 'GET');
          const lead = url.searchParams.get('lead_id');
          histories.push(lead);
          payload = [{ id: latestMessage, direction: 'entrada', kind: 'text', body: 'Objeção de teste ' + lead }];
          break;
        }
        case '/functions/v1/crm-copiloto': {
          const context = JSON.parse(options.body).briefing;
          const lead = context.match(/Cliente: Objeção de teste eq\.(ana|bia)/)?.[1];
          assert.ok(lead);
          payload = { analysis: 'Mensagem para WhatsApp: Resposta para ' + lead + '\nCuidado: revisar' };
          break;
        }
        default:
          assert.fail('Consulta inesperada no teste: ' + url.pathname);
      }
      return { ok: true, json: async () => payload };
    },
  }, source => source.replace(/^import[^\n]*\n/, ''));

  const flush = () => new Promise(setImmediate);
  const follow = async () => {
    await intervals.get(900)();
    await flush();
  };
  const expireProbe = async () => {
    clock+=2000;
    for(const check of tasks.splice(0))check();
    await follow();
  };
  await flush();
  assert.match(element('panel-account').textContent,/consultor@example\.test/);
  assert.equal(clicks, 1);
  await expireProbe();
  const diagnostic = await whatsapp('okada-chat-diagnostic');
  assert.deepEqual(JSON.parse(JSON.stringify(diagnostic)), {
    status: 'no-phone', header: true, titleCandidates: 2, headerLinks: 0, messageIds: 9,
    envelopeIds: 0, plainReadable: 0, probeStatus: 'no_phone_after_title_click', selectedRows: 1,
    idShapes: [{ sig: 'hyph:len9-16', n: 9 }], shapesOverflow: 0,
    plainStages: {
      candidates: { envelope: 0, legacy: 0, bare: 0, other: 9 },
      rejected: { nested: 0, window: 0, group: 0, gate: 0, directionNone: 0, directionConflict: 0 },
      readable: { legacy: 0, bare: 0 },
      distinctChats: { cus: 0, lid: 0, gus: 0, broadcast: 0, newsletter: 0 },
      absenceUsed: 0,
    },
    directionCensus: {
      units: 0,
      rootAncestor: 0, rootDescendant: 0, rootRow: 0, rootNone: 0, rootAmbiguous: 0,
      classIn: 0, classOut: 0, classBoth: 0, classNone: 0,
      classSubIn: 0, classSubOut: 0,
      tailIn: 0, tailOut: 0, tailBoth: 0, tailNone: 0,
      iconByIcon: 0, iconByTestid: 0, iconAny: 0,
      iconCheck: 0, iconDblcheck: 0, iconDblcheckAck: 0, iconTime: 0,
      gapOut: 0, gapIn: 0, gapAmbiguous: 0, gapUnavailable: 0,
      gapBandLe80: 0, gapBand81to199: 0, gapBandGe200: 0,
      votesAgree: 0, votesConflict: 0, votesNone: 0,
      mainMsgContainers: 0, mainClassIn: 0, mainClassOut: 0,
      mainTailIn: 0, mainTailOut: 0,
    },
  });
  assert.equal(element('contact').value, '');
  assert.deepEqual(histories, []);
  assert.equal(element('confirm-chat').hidden, false, 'O painel deve oferecer confirmação quando o WhatsApp só mostra um nome');
  assert.match(element('follow-status').textContent, /Possível contato pelo nome: Bia Teste/);
  console.log('PASS reproduz os sinais do Chrome e oferece confirmação sem ler o histórico');

  accept=false;
  await actions.get('confirm-chat:click')();
  assert.deepEqual(histories, []);
  accept=true;
  whileConfirming=()=>{messages=opaqueMessages('opaque-B-');};
  await actions.get('confirm-chat:click')();
  assert.deepEqual(histories, [], 'a troca enquanto o diálogo está aberto invalida a confirmação');
  whileConfirming=undefined;
  await follow();
  await actions.get('confirm-chat:click')();
  await flush();
  assert.equal(element('contact').value, 'bia');
  assert.equal(element('live-copy').dataset.draft, 'Resposta para bia');
  assert.equal(element('follow-whatsapp').checked, true);
  latestMessage='2';
  await intervals.get(30000)();
  assert.deepEqual(histories, ['eq.bia', 'eq.bia', 'eq.bia', 'eq.bia']);
  assert.deepEqual(writtenLinks, []);
  console.log('PASS acompanha a conversa confirmada e atualiza a sugestão quando o histórico muda');

  // A different CRM conversation must not revoke the same open WhatsApp chat.
  crmLead='ana';
  activeTab=crm;
  await follow();
  assert.equal(element('contact').value, 'ana');
  assert.equal(element('live-copy').dataset.draft, 'Resposta para ana');
  activeTab=whatsapp;
  await follow();
  assert.equal(element('contact').value, 'bia', 'volta a acompanhar a mesma conversa sem nova confirmação');
  assert.equal(element('confirm-chat').hidden, true);
  assert.equal(element('live-copy').dataset.draft, 'Resposta para bia');
  const historiesAfterTabSwitch=['eq.bia', 'eq.bia', 'eq.bia', 'eq.bia', 'eq.ana', 'eq.ana', 'eq.bia', 'eq.bia'];
  assert.deepEqual(histories, historiesAfterTabSwitch);
  console.log('PASS voltar do CRM mantém a confirmação no mesmo WhatsApp e respeita a carteira de cada aba');

  // The page may reuse the same nodes while changing the conversation.
  messages.forEach(message=>{message.value+='-other-chat-same-name';});
  await intervals.get(30000)();
  await follow();
  assert.equal(element('contact').value, '', 'um nome igual não autoriza histórico ao trocar de conversa');
  assert.equal(element('live-advice').hidden, true);
  assert.equal(element('live-copy').dataset.draft, '');
  assert.deepEqual(histories, historiesAfterTabSwitch);
  await actions.get('confirm-chat:click')();
  await flush();
  gestures.get('pointerdown')({target:{closest:()=>row}});
  await follow();
  assert.equal(element('contact').value, 'bia');
  assert.equal(element('live-copy').dataset.draft, 'Resposta para bia');
  const otherRow={contains:()=>false};
  gestures.get('pointerdown')({target:{closest:()=>otherRow}});
  await follow();
  assert.equal(element('contact').value, '');
  assert.equal(element('live-copy').dataset.draft, '');
  console.log('PASS conserva a confirmação na mesma conversa e limpa ao interagir com outra linha');

  name='Nome igual';
  messages=opaqueMessages('opaque-homonyms-');
  await follow();
  await expireProbe();
  assert.equal(element('confirm-chat').hidden, true);
  assert.equal(element('contact').value, '');
  name='Apelido de Ana';
  messages=opaqueMessages('opaque-alias-');
  await follow();
  await expireProbe();
  assert.equal(element('confirm-chat').hidden, true);
  element('contact').value='ana';
  actions.get('contact:change')();
  await flush();
  await actions.get('link-chat:click')();
  await flush();
  assert.equal(element('contact').value, 'ana');
  assert.equal(element('follow-whatsapp').checked, true);
  assert.match(element('follow-status').textContent, /Acompanhando o contato confirmado/);
  assert.deepEqual(writtenLinks, []);
  console.log('PASS evita sugestão entre homônimos e permite confirmação explícita pelo contato selecionado');

  crmLead='bia';
  activeTab = crm;
  await follow();
  assert.equal(element('contact').value, 'bia');
  assert.equal(element('live-copy').dataset.draft, 'Resposta para bia');
  console.log('PASS seleção no CRM atualiza o histórico e a sugestão de Bia');

  activeTab=whatsapp;
  name='Nome salvo no WhatsApp';
  messages=[{getAttribute:()=> 'false_5511987650002@c.us_mensagem-ficticia'}];
  await follow();
  assert.equal(element('contact').value, 'bia');
  assert.match(element('follow-status').textContent, /Conversa localizada na carteira do CRM/);
  assert.equal(element('confirm-chat').hidden, true);
  assert.deepEqual(writtenLinks, []);
  console.log('PASS identificador telefônico do WhatsApp seleciona cadastro antigo com o mesmo celular');
}

module.exports = run;

if (require.main === module) {
  run().catch(error => {
    console.error('FAIL Copiloto %s:', version, error.message);
    process.exitCode = 1;
  });
}
