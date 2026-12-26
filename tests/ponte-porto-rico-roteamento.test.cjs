'use strict';
// Roteamento da frente de visitantes de Porto Rico — regra do Bruno
// (26/12/2026): as respostas dos clientes desta frente vão TODAS para a
// Aline (foi ela quem fez a prospecção presencial), como exceção ao
// rodízio Aline → Juliana → Grasiele. O casamento é pelo telefone que vai
// no card, pelo sufixo de 8 dígitos, contra a fila da frente (10 PF
// enviados no recesso). Qualquer outro número segue o rodízio intacto.
//
// Cobertura pedida:
// - número da lista → card fixado na Aline (nos dois caminhos de handoff:
//   fluxo normal e válvula do varredor, que montam o mesmo payload);
// - número fora da lista → payload sem consultant (rodízio intacto);
// - lead de teste nunca fixa (telefone real não vai no card de teste);
// - a decisão é pura e tomada só na montagem do payload — conversa já
//   encaminhada nunca é remontada, logo não muda de dona.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://mjtphztvjnfjlhtxtwjz.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const bridge = require('../lib/muse-bridge.cjs');
const integration = require('../lib/muse-integration.cjs');
const routing = require('../lib/porto-rico-routing.cjs');

const ALINE_ID = integration.CONSULTANTS.aline;

// Os 10 PF da fila (fila-envio-porto-rico.csv), todos com status enviado.
const QUEUE = [
  ['Angelita', '5544999111639'],
  ['Charles Piccoli', '5544999725100'],
  ['Edna', '5544991130830'],
  ['Elizabeth Neto Maicon', '5543991183818'],
  ['Flaviane', '5541999985630'],
  ['Hugo', '5544999265110'],
  ['Júnior', '5544999815233'],
  ['Leandro Zonic', '5544999355333'],
  ['Luiz Belinski', '5544999248558'],
  ['Wilson', '5544999021666'],
];

function whatsappEvent(phone, extra = {}) {
  return {
    channel: 'whatsapp',
    channel_account_id: '1850697478969543',
    external_contact_id: phone,
    external_conversation_id: phone,
    phone,
    is_test: false,
    ...extra,
  };
}

function collectedFor(name, extra = {}) {
  return {
    name,
    city: 'Porto Rico',
    product_interest: 'sofá',
    project_described: true,
    summary: 'Pré-atendimento qualificado pela ponte.',
    ...extra,
  };
}

function normalizedRouting(built) {
  const payload = integration.normalizePayload(built, built.external_event_id);
  return payload.routing;
}

// O pin viaja como slug (`consultant: 'aline'`) no payload normalizado;
// quem resolve o slug para o UUID da Aline é a rpc crm_muse_ingest
// (supabase/migrations/20261212052604_muse_lead_integration.sql): com
// consultant/requested presente, ela fixa aquela consultora e NÃO avança
// o estado do rodízio; sem nenhum dos dois, aplica o rodízio. E se o lead
// daquela identidade já existe, ela mantém a dona atual (e devolve
// assignment_conflict se outro nome for pedido) — conversa já encaminhada
// não muda de dona.

test('sufixo de 8 dígitos ignora DDI, DDD e formatação', () => {
  assert.equal(routing.phoneSuffix8('5544999021666'), '99021666');
  assert.equal(routing.phoneSuffix8('+55 (44) 99902-1666'), '99021666');
  assert.equal(routing.phoneSuffix8('44 99902-1666'), '99021666');
  assert.equal(routing.phoneSuffix8('99902-1666'), '99021666');
  assert.equal(routing.phoneSuffix8('123'), '');
  assert.equal(routing.phoneSuffix8(null), '');
  assert.equal(routing.phoneSuffix8(undefined), '');
});

test('os 10 telefones da fila são reconhecidos como da frente', () => {
  assert.equal(routing.PORTO_RICO_VISITOR_SUFFIXES.size, 10);
  for (const [name, phone] of QUEUE) {
    assert.equal(routing.isPortoRicoVisitorPhone(phone), true, name);
    assert.deepEqual(routing.routingForPhone(phone), { store_id: 'casa_bonita', consultant: 'aline' }, name);
  }
});

test('número fora da lista NÃO fixa consultora (rodízio intacto)', () => {
  const outside = [
    '5544999936434', // número de teste do Bruno — fora da fila
    '5544999021667', // vizinho do Wilson (difere no último dígito)
    '5544999111638', // vizinha da Angelita
    '5541987654321', // número qualquer de outra cidade
    '554433543940',  // Natasha — telefone fixo, fora do disparo
    '',
    null,
  ];
  for (const phone of outside) {
    assert.equal(routing.isPortoRicoVisitorPhone(phone), false, String(phone));
    assert.deepEqual(routing.routingForPhone(phone), { store_id: 'casa_bonita' }, String(phone));
  }
});

test('handoff no WhatsApp de número da fila fixa a Aline no payload normalizado', () => {
  for (const [name, phone] of QUEUE) {
    const built = bridge.buildLeadPayload(whatsappEvent(phone), collectedFor(name));
    assert.equal(built.routing.consultant, 'aline', name);
    const r = normalizedRouting(built);
    assert.equal(r.consultant, 'aline', name);
    // O slug 'aline' é a chave que a ingest resolve para o UUID dela:
    assert.equal(integration.CONSULTANTS[r.consultant], ALINE_ID, name);
  }
});

test('handoff no WhatsApp de número fora da fila sai sem consultant (rodízio do CRM)', () => {
  const built = bridge.buildLeadPayload(whatsappEvent('5541987654321'), collectedFor('Cliente Comum'));
  assert.deepEqual(built.routing, { store_id: 'casa_bonita' });
  const r = normalizedRouting(built);
  assert.equal(r.consultant, null);
  assert.equal(r.requested_consultant_id, null);
});

test('válvula do varredor (evento no formato do bridge-sweep) também fixa a Aline', () => {
  // Mesmo formato de evento que lib/bridge-sweep.cjs monta para o card de
  // silêncio: phone = external_contact_id e collected com direct_handoff.
  const phone = '5544999355333'; // Leandro Zonic
  const event = {
    channel: 'whatsapp',
    channel_account_id: '1850697478969543',
    external_contact_id: phone,
    external_conversation_id: phone,
    text: '',
    has_media: false,
    has_audio: false,
    project_described: false,
    phone,
    is_test: false,
  };
  const swept = collectedFor('Leandro Zonic', { direct_handoff: true, handoff_note: 'varredura' });
  const built = bridge.buildLeadPayload(event, swept);
  assert.equal(normalizedRouting(built).consultant, 'aline');
});

test('Direct: o telefone que vale é o WhatsApp coletado (número da fila fixa a Aline)', () => {
  const event = {
    channel: 'instagram',
    channel_account_id: 'acc-teste',
    external_contact_id: 'ig-user-hugo',
    external_conversation_id: 'ig-conv-hugo',
    phone: null,
    is_test: false,
  };
  const built = bridge.buildLeadPayload(event, collectedFor('Hugo', { phone: '(44) 99926-5110' }));
  assert.equal(built.contact.phone, '5544999265110');
  assert.equal(normalizedRouting(built).consultant, 'aline');

  const outside = bridge.buildLeadPayload(event, collectedFor('Outra Pessoa', { phone: '(44) 98877-6655' }));
  assert.equal(normalizedRouting(outside).consultant, null);
  assert.equal(normalizedRouting(outside).requested_consultant_id, null);
});

test('lead de teste nunca fixa consultora (telefone real não vai no card)', () => {
  const phone = '5544999021666'; // Wilson, da fila
  const built = bridge.buildLeadPayload(whatsappEvent(phone, { is_test: true }), collectedFor('Wilson'));
  assert.equal(built.contact.phone, null);
  assert.deepEqual(built.routing, { store_id: 'casa_bonita' });
});

test('decisão é pura: repetir a montagem não muda o resultado nem contamina outras conversas', () => {
  const listed = whatsappEvent('5544999815233'); // Júnior
  const unlisted = whatsappEvent('5541987654321');
  for (let i = 0; i < 3; i++) {
    assert.equal(bridge.buildLeadPayload(listed, collectedFor('Júnior')).routing.consultant, 'aline');
    assert.deepEqual(bridge.buildLeadPayload(unlisted, collectedFor('Cliente Comum')).routing, { store_id: 'casa_bonita' });
  }
});
