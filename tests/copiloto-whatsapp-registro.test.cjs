const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');
const read = file => fs.readFileSync(path.join(folder, file), 'utf8');

// ---------- panel.js helpers: trava de contexto e linha de auditoria ----------

function loadHelpers() {
  const source = read('panel.js');
  const start = source.indexOf('function activityHasNewIncoming');
  const end = source.indexOf('function buildBriefing');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(source.slice(start, end)
    + '\nmodule.exports={contextHasIncoming,assessGenerationContext,buildGenerationRecord,noClientMessageWarning};', context);
  return context.module.exports;
}

const outgoingOnly = [
  { id: 'm2', direction: 'saida', kind: 'text', body: 'também quero um aparador para a entrada' },
  { id: 'm1', direction: 'saida', kind: 'text', body: 'preciso de uma mesa de 3 metros' },
];
const withIncoming = [
  { id: 'm2', direction: 'saida', kind: 'text', body: 'boa tarde' },
  { id: 'm1', direction: 'entrada', kind: 'text', body: 'sou de Umuarama, preciso de uma mesa de 3 metros' },
];

test('conversa só com mensagens de saída é bloqueada: aviso e nenhuma geração válida', () => {
  const { assessGenerationContext, contextHasIncoming, noClientMessageWarning } = loadHelpers();
  assert.equal(contextHasIncoming(outgoingOnly), false);
  assert.deepEqual({ ...assessGenerationContext(outgoingOnly) },
    { blocked: true, reason: 'sem-mensagem-de-cliente' });
  assert.match(noClientMessageWarning, /Conversa sem mensagem de cliente/);
});

test('conversa com entrada real do cliente gera normalmente', () => {
  const { assessGenerationContext, contextHasIncoming } = loadHelpers();
  assert.equal(contextHasIncoming(withIncoming), true);
  assert.deepEqual({ ...assessGenerationContext(withIncoming) }, { blocked: false, reason: null });
  // Mídia do cliente também é mensagem de entrada.
  assert.equal(assessGenerationContext([
    { id: 'm1', direction: 'entrada', kind: 'image', body: '' },
  ]).blocked, false);
});

test('histórico vazio não é a conversa falsa: a geração segue e declara a indisponibilidade', () => {
  const { assessGenerationContext } = loadHelpers();
  assert.deepEqual({ ...assessGenerationContext([]) }, { blocked: false, reason: null });
  assert.deepEqual({ ...assessGenerationContext(null) }, { blocked: false, reason: null });
  assert.deepEqual({ ...assessGenerationContext(undefined) }, { blocked: false, reason: null });
  // Mensagem sem direção conhecida não prova ausência do cliente.
  assert.deepEqual({ ...assessGenerationContext([
    { id: 'm1', kind: 'text', body: 'Teste interno' },
    { id: 'm2', direction: 'saida', kind: 'text', body: 'boa tarde' },
  ]) }, { blocked: false, reason: null });
});

test('a linha de auditoria carrega sugestão, fonte do contexto e conversa', () => {
  const { buildGenerationRecord } = loadHelpers();
  const contact = { id: 'lead-1', phone: '5544999999999', display_name: 'Cliente Teste' };
  const manual = buildGenerationRecord({
    consultantId: 'user-1', contact, purpose: 'resposta', kind: 'orientacao_manual',
    suggestion: 'Situação: ... Mensagem para WhatsApp: ...', contextSource: 'mensagens_visiveis',
    conversationKey: 'ctx-abc',
  });
  assert.equal(manual.consultant_id, 'user-1');
  assert.equal(manual.lead_id, 'lead-1');
  assert.equal(manual.event_type, 'geracao');
  assert.equal(manual.purpose, 'resposta');
  assert.equal(manual.outcome, 'gerada');
  assert.equal(manual.action_type, 'orientacao_manual');
  assert.equal(manual.action_payload.context_source, 'mensagens_visiveis');
  assert.equal(manual.action_payload.conversation_key, 'ctx-abc');
  assert.equal(manual.action_payload.contact_phone, '5544999999999');
  assert.match(manual.action_payload.suggestion, /Mensagem para WhatsApp/);

  const live = buildGenerationRecord({
    consultantId: 'user-1', contact, kind: 'sugestao_ao_vivo',
    suggestion: 'sugestão ao vivo', contextSource: 'historico_crm', conversationKey: null,
  });
  assert.equal(live.action_type, 'sugestao_ao_vivo');
  assert.equal(live.purpose, 'resposta');
  assert.equal(live.action_payload.context_source, 'historico_crm');
  assert.equal(live.action_payload.conversation_key, null);

  const long = buildGenerationRecord({ consultantId: 'u', contact, suggestion: 'x'.repeat(5000) });
  assert.equal(long.action_payload.suggestion.length, 2000);
  assert.equal(long.action_payload.context_source, 'historico_crm');
});

// ---------- recordGeneration: sucesso e falha explícita ----------

function loadRecorder(requestStub) {
  const source = read('panel.js');
  const start = source.indexOf('async function recordGeneration');
  const end = source.indexOf('async function followWhatsApp');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ module: { exports: {} }, request: requestStub });
  vm.runInContext(source.slice(start, end) + '\nmodule.exports={recordGeneration};', context);
  return context.module.exports;
}

test('recordGeneration grava em crm_copilot_generations e confirma a linha', async () => {
  const calls = [];
  const { recordGeneration } = loadRecorder(async (path, options) => {
    calls.push({ path, options });
    return [{ id: 'row-1' }];
  });
  const row = { consultant_id: 'user-1', lead_id: 'lead-1', event_type: 'geracao' };
  assert.equal(await recordGeneration({ accessToken: 'token' }, row), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/rest/v1/crm_copilot_generations');
  assert.deepEqual([...calls[0].options.body], [row]);
  assert.equal(calls[0].options.headers.Prefer, 'return=representation');
});

test('recordGeneration devolve false quando o banco não confirma ou a escrita falha', async () => {
  const empty = loadRecorder(async () => []);
  assert.equal(await empty.recordGeneration({ accessToken: 't' }, {}), false);
  const failing = loadRecorder(async () => { throw Object.assign(new Error('rls'), { status: 403 }); });
  assert.equal(await failing.recordGeneration({ accessToken: 't' }, {}), false);
});

// ---------- fiação no painel ----------

test('o fluxo manual trava antes da IA e registra a geração com a fonte certa', () => {
  const panel = read('panel.js');
  const start = panel.indexOf("$('generate').addEventListener");
  const end = panel.indexOf("$('draft').addEventListener");
  assert.ok(start >= 0 && end > start);
  const handler = panel.slice(start, end);
  const guardAt = handler.indexOf('assessGenerationContext(messages)');
  const aiAt = handler.indexOf("/functions/v1/crm-copiloto");
  assert.ok(guardAt >= 0 && aiAt > guardAt, 'a trava vem antes da chamada de geração');
  assert.match(handler, /noClientMessageWarning/);
  assert.match(handler, /recordGeneration\(active,buildGenerationRecord\(\{/);
  assert.match(handler, /kind:'orientacao_manual'/);
  assert.match(handler, /messagesFromWhatsApp\?'mensagens_visiveis':'historico_crm'/);
  assert.match(handler, /o registro no CRM falhou/);
});

test('o fluxo ao vivo trava sem mensagem de cliente e registra a sugestão', () => {
  const panel = read('panel.js');
  const start = panel.indexOf('async function checkLive');
  const end = panel.indexOf("$('live-enabled').addEventListener");
  assert.ok(start >= 0 && end > start);
  const live = panel.slice(start, end);
  assert.match(live, /assessGenerationContext\(messages\)\.blocked/);
  assert.match(live, /noClientMessageWarning/);
  assert.match(live, /recordGeneration\(active,buildGenerationRecord\(\{/);
  assert.match(live, /kind:'sugestao_ao_vivo'/);
  assert.match(live, /contextSource:'historico_crm'/);
  assert.match(live, /o registro no CRM falhou/);
});

test('a versão de homologação é a 0.3.65', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, '0.3.65');
});

// ---------- item 0: o caminho da conversa vinculada manualmente ----------
// Reprodução do reteste das 16:04 (21/12): conversa aberta no número
// particular do Thiago, lead da contraparte com o telefone do Bruno
// cadastrado, contato selecionado à mão e botão Vincular. Na 0.3.60 esse
// caminho gerou a saudação genérica: o casamento automático é só pelo
// telefone cadastrado e o Vincular nem criava vínculo para conversa com
// telefone.

function loadLinkHelpers() {
  const source = read('panel.js');
  const start = source.indexOf('function contactPhoneKey');
  const end = source.indexOf('async function verifyFollowedContact');
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(source.slice(start, end)
    + '\nmodule.exports={contactPhoneKey,manualLinkMatches,matchFollowedContact};', context);
  return context.module.exports;
}

const counterpartLead = { id: 'lead-contraparte', phone: '5544999936434', display_name: '[TESTE MUSE] Contraparte Homologação' };
const thiagoPersonalPhone = '5544987654321';

test('o casamento automático nunca atribui a conversa do particular ao lead da contraparte', () => {
  const { matchFollowedContact } = loadLinkHelpers();
  // Mesmo com o id vinculado informado, havendo telefone na conversa o
  // casamento é só pelo telefone cadastrado — e o do lead é outro número.
  const { contact } = matchFollowedContact(
    { phone: thiagoPersonalPhone }, [counterpartLead], counterpartLead.id, null);
  assert.equal(contact, null);
});

test('o vínculo manual vale só para o contato e a conversa vinculados', () => {
  const { contactPhoneKey, manualLinkMatches } = loadLinkHelpers();
  const link = { contactId: counterpartLead.id, phone: contactPhoneKey(thiagoPersonalPhone) };
  assert.equal(manualLinkMatches(link, counterpartLead.id, thiagoPersonalPhone), true);
  // A conversa do Bruno (telefone cadastrado no lead) não herda o vínculo.
  assert.equal(manualLinkMatches(link, counterpartLead.id, counterpartLead.phone), false);
  // Outro contato selecionado não usa o vínculo.
  assert.equal(manualLinkMatches(link, 'outro-lead', thiagoPersonalPhone), false);
  assert.equal(manualLinkMatches(null, counterpartLead.id, thiagoPersonalPhone), false);
  // Celular brasileiro sem o nono dígito casa com o vínculo normalizado.
  assert.equal(manualLinkMatches(
    { contactId: counterpartLead.id, phone: contactPhoneKey('5544998765432') },
    counterpartLead.id, '554498765432'), true);
});

function loadBriefing() {
  const source = read('panel.js');
  const start = source.indexOf('const instruction=');
  const end = source.indexOf('async function loadContacts');
  assert.ok(start >= 0 && end > start);
  const slice = source.slice(start, end) + '\nglobalThis.__t={buildBriefing};';
  const context = vm.createContext({ chrome: { storage: { session: {}, local: {} } }, navigator: { locks: {} } });
  vm.runInContext(slice, context);
  return context;
}

test('com o vínculo manual, o briefing do cenário 9 usa a fala do cliente; sem ele, era o histórico vazio', () => {
  const context = loadBriefing();
  const visible = [
    { id: 'm2', direction: 'entrada', kind: 'image', body: '' },
    { id: 'm1', direction: 'entrada', kind: 'text', body: 'Olá, boa tarde, sou de Umuarama PR, preciso de uma mesa de 3 metros com tampo de vidro e pintura em laca bege, com 8 cadeiras em madeira com couro sintético marrom, e decorações tipo vaso, esculturas, centros de mesa' },
  ];
  const briefing = context.__t.buildBriefing(
    { display_name: counterpartLead.display_name, stage: 'novo' }, visible,
    { purpose: 'resposta', question: '', attendantName: 'Thiago Gomes' });
  assert.match(briefing, /mesa de 3 metros/);
  assert.match(briefing, /O cliente já escreveu nesta conversa/);
  assert.doesNotMatch(briefing, /Histórico indisponível/);
  // Sem as mensagens visíveis (o que a 0.3.60 enxergava), sobra o vazio
  // que produzia a abertura genérica.
  const empty = context.__t.buildBriefing(
    { display_name: counterpartLead.display_name, stage: 'novo' }, [],
    { purpose: 'resposta', question: '', attendantName: 'Thiago Gomes' });
  assert.match(empty, /Histórico indisponível/);
});

test('o Vincular cria o vínculo manual para conversa com telefone antes da falha antiga', () => {
  const panel = read('panel.js');
  const start = panel.indexOf("$('link-chat').addEventListener");
  const end = panel.indexOf("$('unlink-chat').addEventListener");
  assert.ok(start >= 0 && end > start);
  const handler = panel.slice(start, end);
  const linkAt = handler.indexOf('manualChatLink={contactId:contact.id,phone:contactPhoneKey(chat.phone)}');
  const failAt = handler.indexOf('Não foi possível confirmar o vínculo com a conversa aberta.');
  assert.ok(linkAt >= 0 && failAt > linkAt, 'o ramo de telefone vem antes da falha');
  assert.match(handler, /if\(chat\?\.phone\)\{/);
});

test('a leitura das mensagens visíveis cai para o vínculo manual quando o seguir não casa', () => {
  const panel = read('panel.js');
  const start = panel.indexOf('function shapeVisibleMessages');
  const end = panel.indexOf('async function followWhatsApp');
  assert.ok(start >= 0 && end > start);
  const slice = panel.slice(start, end);
  assert.match(slice, /manualLinkMatches\(manualChatLink,contactId,chat\?\.phone\)/);
  assert.match(slice, /return readManuallyLinkedMessages\(contactId\);/);
  assert.match(slice, /readFollowedActivity\(contactId\)\?\?await readManuallyLinkedActivity\(contactId\)/);
});
