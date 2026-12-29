const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');

const NO_CLIENT = 'Conversa sem mensagem de cliente: todas as mensagens desta conversa são suas (ex.: a conversa com você mesmo). Abra a conversa que chegou do cliente para gerar a orientação.';
const NO_CONTEXT = 'Ainda não há mensagens legíveis nesta conversa para orientar. A orientação aparece sozinha assim que houver mensagens do cliente.';
const NO_VISIBLE = 'Não consegui ler a conversa aberta no WhatsApp: este contato não tem histórico sincronizado no CRM e as mensagens visíveis desta conversa não foram lidas. Abra a conversa do cliente no WhatsApp Web — ou vincule a conversa aberta ao contato — e gere de novo. Nenhuma orientação genérica foi gerada.';
const PROVISIONAL = 'Orientação provisória: conversa ainda não vinculada a um contato do CRM. Confira o nome acima e confirme o contato para vincular.';

const flush = async (turns = 30) => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); };

function createPanel(fixture) {
  const elements = {};
  const timers = {};
  const posts = [];
  const briefings = [];
  const records = [];
  const localSets = [];
  const linked = { ...(fixture.linked || {}) };
  let onRuntimeMessage = null;
  const element = id => elements[id] ??= {
    value: '',
    dataset: {},
    hidden: ['live-advice', 'live-copy', 'result', 'confirm-chat', 'unlink-chat', 'panel-account', 'workspace'].includes(id),
    checked: ['follow-whatsapp', 'live-enabled'].includes(id),
    events: {},
    replaceChildren() { this.value = ''; },
    querySelector() { return element('submit'); },
    addEventListener(event, handler) { this.events[event] = handler; },
  };
  const chrome = {
    runtime: { id: 'fixture-extension', getManifest: () => ({ version: '0.3.80' }), onMessage: { addListener: h => { onRuntimeMessage = h; } } },
    tabs: {
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
      query: async () => [{ id: 1, windowId: 7, status: 'complete', url: 'https://web.whatsapp.com/' }],
      sendMessage: async (_tab, message) => {
        if (message.type === 'okada-conversation-messages') {
          if (fixture.channelDead) return null;
          return { messages: (fixture.visible || []).map(m => ({ ...m })) };
        }
        return fixture.chat;
      },
    },
    storage: {
      session: {
        get: async () => ({ okadaCopilotSession: { accessToken: 'test', userId: 'pilot', email: 'consultora@example.test', displayName: 'Consultora Teste', expiresAt: Date.now() + 600000 } }),
        set: async () => {},
        remove: async () => {},
      },
      local: {
        get: async key => ({ [key]: linked[key] }),
        set: async values => { localSets.push(values); Object.assign(linked, values); },
        remove: async key => { delete linked[key]; },
        setAccessLevel: async () => {},
      },
    },
  };
  const context = {
    chrome,
    navigator: { locks: { request: async (_k, cb) => cb() }, clipboard: { writeText: async () => {} } },
    document: { getElementById: element },
    confirm: () => fixture.confirmResult !== false,
    Option: function () {},
    URL, URLSearchParams, AbortSignal, AbortController,
    supabaseUrl: 'https://example.test',
    publicKey: 'fake',
    setInterval: (handler, interval) => { timers[interval] = handler; },
    fetch: async (url, options) => ({
      ok: true,
      json: async () => {
        if (url.includes('/rest/v1/crm_pilot_leads')) {
          const q = new URL(url).searchParams;
          const id = q.get('id')?.slice(3);
          return (fixture.contacts || []).filter(c => !id || c.id === id);
        }
        if (url.includes('/rest/v1/crm_pilot_messages')) {
          const q = new URL(url).searchParams;
          const lead = q.get('lead_id')?.slice(3);
          return (fixture.crmByLead?.[lead] ?? fixture.crm ?? []).map(m => ({ ...m }));
        }
        if (url.includes('/rest/v1/crm_copilot_generations')) {
          records.push(JSON.parse(options.body)[0]);
          return [{ id: 'registro-fixture' }];
        }
        if (url.includes('/functions/v1/crm-copiloto')) {
          const { briefing } = JSON.parse(options.body);
          posts.push(briefing);
          briefings.push(briefing);
          if (fixture.holdCopilot) {
            return new Promise(resolve => { (fixture.pending ??= []).push(resolve); });
          }
          const analysis = typeof fixture.analysis === 'function' ? fixture.analysis(briefing) : fixture.analysis;
          return { analysis: analysis || 'Passo a passo do atendimento.\nMensagem para WhatsApp: Rascunho fictício.\nCuidado: revisar antes de enviar.' };
        }
        if (url.includes('/rest/v1/profiles')) return [];
        return [];
      },
    }),
  };
  const source = fs.readFileSync(path.join(folder, 'panel.js'), 'utf8').split('\n').slice(1).join('\n');
  vm.runInNewContext(source, context);
  return { element, timers, posts, briefings, records, localSets, linked, fixture,
    open: async (cycles = 2) => { for (let i = 0; i < cycles; i++) { await timers[900](); await flush(); } },
    runtime: (msg, sender) => onRuntimeMessage && onRuntimeMessage(msg, sender || { id: 'fixture-extension', tab: { id: 1 } }),
  };
}

const anaContact = { id: 'ana', display_name: 'Ana Cliente', phone: '5544991112222', stage: 'novo', next_contact_on: '2026-12-30', next_contact_action: 'Ligar para Ana' };
const anaChat = () => ({ phone: '5544991112222', label: 'Ana Cliente', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } });
const anaVisible = () => ([
  { id: 'v1', direction: 'entrada', kind: 'text', body: 'Quero uma mesa de jantar para seis pessoas.' },
  { id: 'v2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou verificar as opções.' },
]);
const fernandaContact = { id: 'fernanda', display_name: 'Fernanda Teste', phone: '5544900000000', stage: 'etapa-secreta-b1', next_contact_on: '2026-12-31', next_contact_action: 'acao-secreta-b1' };
const fernandaChat = () => ({ reason: 'no-phone', label: 'Fernanda Teste', contextKey: 'ctx-fernanda', activity: { total: 2, lastId: 'f2', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } });
const fernandaVisible = () => ([
  { id: 'f1', direction: 'entrada', kind: 'text', body: 'Preciso de um sofá com chaise para a sala.' },
  { id: 'f2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou separar as opções.' },
]);

test('A1: telefone único gera sozinho a partir das visíveis, com copiar e registro vinculado', async () => {
  const fixture = { contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.match(panel.briefings[0], /mesa de jantar para seis pessoas/);
  assert.equal(panel.element('live-advice').hidden, false);
  assert.match(panel.element('live-advice').textContent, /Passo a passo/);
  assert.equal(panel.element('live-copy').hidden, false);
  assert.equal(panel.element('live-copy').dataset.draft, 'Olá! Sou Consultora, da Casa Bonita. Rascunho fictício.');
  assert.equal(panel.records.length, 1);
  assert.equal(panel.records[0].action_type, 'orientacao_automatica');
  assert.equal(panel.records[0].lead_id, 'ana');
  assert.equal(panel.records[0].action_payload.context_source, 'mensagens_visiveis');
});

test('A2: conversa @lid vinculada gera sozinha como o telefone único', async () => {
  const bruno = { id: 'bruno', display_name: 'Bruno Lid', phone: '5544900001111', stage: 'novo' };
  const fixture = {
    contacts: [bruno],
    chat: { privateId: '111@lid', label: 'Bruno Lid', reason: 'private-id', activity: { total: 2, lastId: 'v2', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } },
    visible: anaVisible(), crm: [],
    linked: { 'okadaChatLink:pilot:111@lid': 'bruno' },
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.equal(panel.element('live-advice').hidden, false);
  assert.equal(panel.element('live-copy').hidden, false);
  assert.equal(panel.records[0].lead_id, 'bruno');
  assert.equal(panel.records[0].action_payload.context_source, 'mensagens_visiveis');
});

test('A3: sem visíveis, o histórico do CRM é o fallback da orientação automática', async () => {
  const fixture = {
    contacts: [anaContact], chat: anaChat(), visible: [],
    crmByLead: { ana: [{ id: 'h1', direction: 'entrada', kind: 'text', body: 'Histórico sincronizado da Ana pede um aparador.' }] },
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.match(panel.briefings[0], /Histórico sincronizado da Ana/);
  assert.equal(panel.records[0].action_payload.context_source, 'historico_crm');
  assert.equal(panel.records[0].action_type, 'orientacao_automatica');
  assert.equal(panel.records[0].lead_id, 'ana');
});

test('B1: no-phone sem confirmação gera orientação provisória sem vínculo e com copiar (F2)', async () => {
  const fixture = { contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.equal(panel.element('live-advice').hidden, false);
  assert.match(panel.element('live-advice').textContent, /Passo a passo/);
  assert.equal(panel.localSets.length, 0, 'nenhum vínculo pode ser gravado no andar B');
  assert.equal(panel.element('contact').value, '', 'o contato não pode ser selecionado à força');
  assert.equal(panel.records.length, 1);
  assert.equal(panel.records[0].lead_id, null);
  assert.equal(panel.records[0].action_type, 'orientacao_automatica');
  assert.equal(panel.element('live-copy').hidden, false, 'F2: o botão Copiar aparece também no andar B');
  assert.equal(panel.element('live-status').textContent, PROVISIONAL);
  assert.equal(panel.element('confirm-chat').hidden, false);
});

test('B2: o briefing provisório não carrega etapa nem retorno do cadastro de mesmo nome', async () => {
  const fixture = { contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.match(panel.briefings[0], /sofá com chaise/);
  assert.doesNotMatch(panel.briefings[0], /etapa-secreta-b1/);
  assert.doesNotMatch(panel.briefings[0], /acao-secreta-b1/);
});

test('B3: confirmar o contato sobe ao andar A e regenera vinculada uma única vez', async () => {
  const fixture = { contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  await panel.element('confirm-chat').events.click();
  await flush();
  await panel.open(1);
  assert.equal(panel.posts.length, 2);
  assert.equal(panel.records.length, 2);
  assert.equal(panel.records[0].lead_id, null);
  assert.equal(panel.records[1].lead_id, 'fernanda');
  assert.equal(panel.element('live-copy').hidden, false);
});

test('E1: conversa só de saídas com identidade verificada não gera e não repete no polling', async () => {
  const fixture = {
    contacts: [anaContact], chat: anaChat(), crm: [],
    visible: [
      { id: 'v1', direction: 'saida', kind: 'text', body: 'preciso de uma mesa de 3 metros' },
      { id: 'v2', direction: 'saida', kind: 'text', body: 'também quero um aparador' },
    ],
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  await panel.timers[30000]();
  await flush();
  assert.equal(panel.posts.length, 0);
  assert.equal(panel.element('live-advice').hidden, true);
  assert.equal(panel.element('live-status').textContent, NO_CLIENT);
});

test('E2: conversa só de saídas no andar B também não gera', async () => {
  const fixture = {
    contacts: [fernandaContact], chat: fernandaChat(), crm: [],
    visible: [
      { id: 'f1', direction: 'saida', kind: 'text', body: 'nota para mim mesma' },
      { id: 'f2', direction: 'saida', kind: 'text', body: 'lembrar de verificar' },
    ],
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  await panel.timers[30000]();
  await flush();
  assert.equal(panel.posts.length, 0);
  assert.equal(panel.element('live-status').textContent, NO_CLIENT);
});

test('F1: sem visíveis e sem histórico, nada é gerado e o status explica', async () => {
  const fixture = { contacts: [anaContact], chat: anaChat(), visible: [], crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 0);
  assert.equal(panel.element('live-advice').hidden, true);
  assert.equal(panel.element('live-status').textContent, NO_CONTEXT);
});

test('F2: canal de leitura morto não gera e preserva a orientação da mesma conversa', async () => {
  const fixture = { contacts: [fernandaContact], chat: fernandaChat(), visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  const adviceBefore = panel.element('live-advice').textContent;
  assert.ok(adviceBefore);
  fixture.channelDead = true;
  fixture.chat = { ...fernandaChat(), activity: { total: 3, lastId: 'f3', lastIncomingId: 'f1', incoming: 1, previousIncomingIds: [] } };
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  assert.equal(panel.element('live-advice').hidden, false);
  assert.equal(panel.element('live-advice').textContent, adviceBefore);
});

test('F3: grupo e telefone com dois cadastros não geram orientação automática', async () => {
  const group = createPanel({
    contacts: [anaContact],
    chat: { reason: 'unsupported', label: 'Grupo da família', activity: { total: 1, lastId: 'v1', lastIncomingId: 'v1', incoming: 1, previousIncomingIds: [] } },
    visible: anaVisible(), crm: [],
  });
  await flush();
  await group.open(2);
  await group.timers[30000]();
  await flush();
  assert.equal(group.posts.length, 0);

  const outro = { id: 'outro', display_name: 'Outra Ana', phone: '5544991112222', stage: 'novo' };
  const collision = createPanel({
    contacts: [anaContact, outro, fernandaContact], chat: anaChat(), visible: anaVisible(), crm: [],
  });
  await flush();
  await collision.open(2);
  await collision.timers[30000]();
  await flush();
  assert.equal(collision.posts.length, 0);
  // Controle positivo no mesmo painel: uma conversa atendível gera sozinha.
  collision.fixture.chat = fernandaChat();
  collision.fixture.visible = fernandaVisible();
  await collision.open(2);
  assert.equal(collision.posts.length, 1);
});

test('C1: trocar de conversa no meio da geração descarta o resultado atrasado', async () => {
  const bia = { id: 'bia', display_name: 'Bia Cliente', phone: '5544993334444', stage: 'novo' };
  const fixture = {
    contacts: [anaContact, bia], chat: anaChat(), visible: anaVisible(), crm: [],
    holdCopilot: true, pending: [],
    analysis: null,
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(1);
  assert.equal(panel.posts.length, 1, 'a geração da conversa 1 foi disparada');
  fixture.chat = { phone: '5544993334444', label: 'Bia Cliente', activity: { total: 2, lastId: 'b2', lastIncomingId: 'b1', incoming: 1, previousIncomingIds: [] } };
  fixture.visible = [
    { id: 'b1', direction: 'entrada', kind: 'text', body: 'Quero um guarda-roupa planejado.' },
    { id: 'b2', direction: 'saida', kind: 'text', body: 'Boa tarde, vou verificar.' },
  ];
  await panel.timers[900]();
  await flush();
  fixture.pending[0]({ analysis: 'Análise atrasada da conversa um.\nMensagem para WhatsApp: Não usar.\nCuidado: x' });
  await flush();
  assert.doesNotMatch(panel.element('live-advice').textContent, /conversa um/);
  assert.equal(panel.posts.length, 2, 'a conversa 2 dispara a sua própria geração após o descarte');
  fixture.pending[1]({ analysis: 'Análise da conversa dois.\nMensagem para WhatsApp: Rascunho da Bia.\nCuidado: revisar.' });
  await flush();
  assert.match(panel.element('live-advice').textContent, /conversa dois/);
  assert.equal(panel.records.length, 1);
  assert.equal(panel.records[0].lead_id, 'bia');
});

test('C2: polling repetido sem mudança não regenera', async () => {
  const fixture = { contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  for (let i = 0; i < 3; i++) { await panel.timers[900](); await flush(); }
  for (let i = 0; i < 2; i++) { await panel.timers[30000](); await flush(); }
  assert.equal(panel.posts.length, 1);
});

test('C3: mensagem nova do cliente regenera uma única vez', async () => {
  const fixture = {
    contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [],
    analysis: briefing => briefing.includes('duas cadeiras')
      ? 'Orientação atualizada com as cadeiras.\nMensagem para WhatsApp: Rascunho novo.\nCuidado: revisar.'
      : 'Orientação inicial da mesa.\nMensagem para WhatsApp: Rascunho inicial.\nCuidado: revisar.',
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  fixture.visible = [...anaVisible(), { id: 'v3', direction: 'entrada', kind: 'text', body: 'Também quero duas cadeiras.' }];
  fixture.chat = { ...anaChat(), activity: { total: 3, lastId: 'v3', lastIncomingId: 'v3', incoming: 2, previousIncomingIds: ['v1'] } };
  await panel.open(2);
  assert.equal(panel.posts.length, 2);
  assert.match(panel.briefings[1], /duas cadeiras/);
  assert.match(panel.element('live-advice').textContent, /cadeiras/);
});

test('C4: um único ciclo de acompanhamento não dispara geração', async () => {
  const fixture = { contacts: [fernandaContact], chat: { reason: 'no-chat' }, visible: fernandaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  fixture.chat = fernandaChat();
  await panel.timers[900]();
  await flush();
  assert.equal(panel.posts.length, 0);
  await panel.timers[900]();
  await flush();
  assert.equal(panel.posts.length, 1, 'o segundo ciclo estável dispara a geração');
});

test('M1: o campo manual segue gerando sem apagar a orientação automática', async () => {
  const fixture = { contacts: [anaContact], chat: anaChat(), visible: anaVisible(), crm: [] };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1);
  const autoAdvice = panel.element('live-advice').textContent;
  panel.element('question').value = 'Como tratar a objeção de preço?';
  await panel.element('generate').events.click();
  await flush();
  assert.equal(panel.posts.length, 2);
  assert.ok(panel.records.some(r => r.action_type === 'orientacao_manual'));
  assert.equal(panel.element('result').hidden, false);
  assert.ok(panel.element('draft').value);
  assert.equal(panel.element('live-advice').textContent, autoAdvice);
});

test('M2: o portão do Gerar manual continua bloqueando conversa não atribuída', async () => {
  const fixture = {
    contacts: [anaContact],
    chat: { reason: 'no-phone', label: 'Outra Pessoa', contextKey: 'ctx-outra', activity: { total: 1, lastId: 'x1', lastIncomingId: 'x1', incoming: 1, previousIncomingIds: [] } },
    visible: anaVisible(), crm: [],
  };
  const panel = createPanel(fixture);
  await flush();
  await panel.open(2);
  assert.equal(panel.posts.length, 1, 'a conversa aberta gera a orientação provisória sozinha');
  panel.element('contact').value = 'ana';
  panel.element('contact').events.change();
  await flush();
  assert.equal(panel.element('follow-whatsapp').checked, false);
  await panel.element('generate').events.click();
  await flush();
  assert.equal(panel.posts.length, 1, 'o Gerar manual não gera nada na conversa não atribuída');
  assert.equal(panel.element('status').textContent, NO_VISIBLE);
});
