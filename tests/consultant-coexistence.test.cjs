'use strict';
// Testes locais da Fase 0 da coexistência (lib/consultant-coexistence.cjs
// e lib/embedded-signup-coexistence.cjs) com um Supabase falso em memória.
// Rodar: node tests/consultant-coexistence.test.cjs
// Nenhuma rede: o `rest` injetado é o stub abaixo e fetch nem é chamado.

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const integration = require('../lib/muse-integration.cjs');
const coex = require('../lib/consultant-coexistence.cjs');
const signup = require('../lib/embedded-signup-coexistence.cjs');
const cloud = require('../lib/whatsapp-cloud-bridge.cjs');

const GRASIELE_ID = 'af95dee3-e9fe-44d3-b599-ce6a771992fe';
const ALINE_ID = 'b3ccd23e-905b-49fa-b9f2-a8679f031a58';
const GRASIELE_PNID = '111222333444555';
const OFFICIAL_PNID = '962779933595006';
const CUSTOMER = '5544998887777';

let seq = 0;
function newDb() {
  return {
    crm_consultant_channels: [{
      id: 'chan-grasiele', consultant_slug: 'grasiele', consultant_id: GRASIELE_ID,
      phone_number_id: GRASIELE_PNID, display_phone_number: '5544997730208',
      waba_id: '1850697478969543', status: 'active', history_shared: true,
      last_echo_at: null, last_message_at: null,
    }],
    crm_consultant_conversations: [],
    crm_consultant_messages: [],
    crm_consultant_history_jobs: [],
    crm_consultant_alerts: [],
    crm_bridge_conversations: [],
    crm_pilot_leads: [],
    calls: 0,
  };
}

function makeRest(db) {
  return async function rest(config, rawPath, options = {}) {
    db.calls += 1;
    const [table, qs] = String(rawPath).split('?');
    const params = new URLSearchParams(qs || '');
    const rows = db[table];
    assert.ok(Array.isArray(rows), 'tabela desconhecida no stub: ' + table);
    const method = options.method || 'GET';
    if (method === 'GET') {
      let out = rows.slice();
      for (const [key, value] of params.entries()) {
        if (['select', 'limit', 'order'].includes(key)) continue;
        const [op, operand] = value.includes('.') ? [value.slice(0, value.indexOf('.')), value.slice(value.indexOf('.') + 1)] : ['eq', value];
        out = out.filter(row => {
          const cell = key === 'collected->>phone' ? row.collected?.phone : row[key];
          if (op === 'eq') return String(cell ?? '') === operand;
          if (value === 'not.is.null') return cell !== null && cell !== undefined;
          if (op === 'gte') return String(cell ?? '') >= operand;
          return false;
        });
      }
      const limit = Number(params.get('limit') || out.length);
      const selected = params.get('select');
      const result = out.slice(0, limit);
      return selected && selected !== '*'
        ? result.map(row => Object.fromEntries(selected.split(',').map(column => [column, row[column]])))
        : result;
    }
    if (method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      const items = Array.isArray(body) ? body : [body];
      const onConflict = params.get('on_conflict');
      const created = [];
      for (const item of items) {
        let conflict = null;
        if (onConflict === 'wamid') conflict = rows.find(r => r.wamid === item.wamid);
        if (onConflict === 'phone_number_id,customer_phone') {
          conflict = rows.find(r => r.phone_number_id === item.phone_number_id && r.customer_phone === item.customer_phone);
        }
        if (conflict) continue; // resolution=ignore-duplicates
        // Defaults que o Postgres aplicaria (ex.: status 'pending' da fila).
        const defaults = table === 'crm_consultant_history_jobs' ? { status: 'pending', attempts: 0 } : {};
        const row = { id: 'row-' + (++seq), created_at: new Date().toISOString(), ...defaults, ...item };
        rows.push(row);
        created.push(row);
      }
      const prefer = options.headers?.Prefer || '';
      return prefer.includes('return=representation') ? created : null;
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(options.body || '{}');
      const id = params.get('id')?.replace(/^eq\./, '');
      const echoFilter = params.get('or');
      const echoBefore = echoFilter?.match(/^\(last_echo_at\.is\.null,last_echo_at\.lt\.(.+)\)$/)?.[1];
      assert.equal(params.size, echoFilter ? 2 : 1);
      if (echoFilter) assert.ok(echoBefore && Number.isFinite(Date.parse(echoBefore)));
      for (const row of rows) {
        if (row.id !== id) continue;
        if (echoBefore && row.last_echo_at && Date.parse(row.last_echo_at) >= Date.parse(echoBefore)) continue;
        Object.assign(row, patch);
      }
      return null;
    }
    throw new Error('método não suportado no stub: ' + method);
  };
}

function depsFor(db) {
  return { rest: makeRest(db), query: integration.query, config: { url: 'stub', service: 'stub' } };
}

function waEvent(changes) {
  return { object: 'whatsapp_business_account', entry: [{ id: '1850697478969543', changes }] };
}
function change(field, value) {
  return { field, value: { metadata: { phone_number_id: GRASIELE_PNID, display_phone_number: '+55 44 99773-0208' }, ...value } };
}
const ENV_ON = { BRIDGE_CONSULTANT_COEX_ENABLED: 'true', WHATSAPP_PHONE_NUMBER_ID: OFFICIAL_PNID };

async function main() {
  // 1) Flag desligada: 'disabled' e zero chamadas ao banco.
  {
    const db = newDb();
    const status = await coex.maybeIngestConsultantEvent(waEvent([change('messages', { messages: [] })]), {}, depsFor(db));
    assert.equal(status, 'disabled');
    assert.equal(db.calls, 0);
    console.log('ok 1 - flag desligada não toca em nada');
  }

  // 2) Mensagem do cliente (messages) vira conversa + mensagem 'in'.
  const db = newDb();
  const deps = depsFor(db);
  coex.clearChannelCache();
  {
    const event = waEvent([change('messages', {
      contacts: [{ wa_id: CUSTOMER, profile: { name: 'Cliente Teste' } }],
      messages: [{ from: CUSTOMER, id: 'wamid.IN1', timestamp: '1797432000', type: 'text', text: { body: 'Oi, quero o sofá' } }],
    })]);
    const status = await coex.maybeIngestConsultantEvent(event, ENV_ON, deps);
    assert.equal(status, 'ingested_messages');
    assert.equal(db.crm_consultant_conversations.length, 1);
    assert.equal(db.crm_consultant_conversations[0].customer_name, 'Cliente Teste');
    assert.equal(db.crm_consultant_conversations[0].link_status, 'unlinked');
    assert.equal(db.crm_consultant_messages.length, 1);
    assert.equal(db.crm_consultant_messages[0].direction, 'in');
    assert.equal(db.crm_consultant_messages[0].origin, 'inbound');
    console.log('ok 2 - messages do cliente ingerido');
  }

  // 3) Echo da consultora pelo app + deduplicação por wamid.
  {
    const echoEvent = waEvent([change('smb_message_echoes', {
      message_echoes: [{ id: 'wamid.OUT1', from: '5544997730208', to: CUSTOMER, timestamp: '1797432060', type: 'text', text: { body: 'Oi! Já te passo os detalhes' } }],
    })]);
    let status = await coex.maybeIngestConsultantEvent(echoEvent, ENV_ON, deps);
    assert.equal(status, 'ingested_echoes');
    assert.equal(db.crm_consultant_messages.length, 2);
    assert.equal(db.crm_consultant_messages[1].direction, 'out');
    assert.equal(db.crm_consultant_messages[1].origin, 'app_echo');
    assert.ok(db.crm_consultant_channels[0].last_echo_at, 'termômetro last_echo_at atualizado');
    status = await coex.maybeIngestConsultantEvent(echoEvent, ENV_ON, deps);
    assert.equal(status, 'ingested_echoes');
    assert.equal(db.crm_consultant_messages.length, 2, 'duplicada por wamid não grava de novo');
    console.log('ok 3 - echo ingerido e deduplicado');
  }

  // Um echo atrasado entra no histórico sem retroceder o último echo do canal.
  {
    const delayedDb = newDb();
    const delayedDeps = depsFor(delayedDb);
    const channel = delayedDb.crm_consultant_channels[0];
    channel.connected_at = '2026-12-13T10:00:00.000Z';
    coex.clearChannelCache();
    await coex.resolveChannel(delayedDeps, GRASIELE_PNID);

    // Outra execução já processou um echo recente. O cache local ainda está antigo.
    channel.last_echo_at = '2026-12-16T12:00:00.000Z';
    const delayedEvent = waEvent([change('smb_message_echoes', {
      message_echoes: [{ id: 'wamid.DELAYED', to: CUSTOMER, type: 'text',
        text: { body: 'Echo atrasado' }, timestamp: Date.parse('2026-12-13T12:00:00.000Z') / 1000 }],
    })]);
    assert.equal(await coex.maybeIngestConsultantEvent(delayedEvent, ENV_ON, delayedDeps), 'ingested_echoes');
    assert.equal(delayedDb.crm_consultant_messages[0].body, 'Echo atrasado');
    const status = await coex.checkSilence(delayedDeps, new Date('2026-12-16T15:00:00.000Z'));
    assert.deepEqual(status, { checked: 1, stale: [], alerts: 0, unverified: 0 });
    assert.equal(channel.last_echo_at, '2026-12-16T12:00:00.000Z');
    console.log('ok 3b - echo atrasado preserva o indicador e entra no histórico');
  }

  // 4) Edit e revoke atualizam a mensagem original.
  {
    const editEvent = waEvent([change('smb_message_echoes', {
      message_echoes: [{ id: 'wamid.EDIT1', type: 'edit', original_message_id: 'wamid.OUT1', timestamp: '1797432120', message: { text: { body: 'Oi! Já te passo os detalhes e as medidas' } } }],
    })]);
    await coex.maybeIngestConsultantEvent(editEvent, ENV_ON, deps);
    const original = db.crm_consultant_messages.find(m => m.wamid === 'wamid.OUT1');
    assert.equal(original.body, 'Oi! Já te passo os detalhes e as medidas');
    assert.equal(original.raw_summary.edited, true);
    const revokeEvent = waEvent([change('smb_message_echoes', {
      message_echoes: [{ id: 'wamid.REV1', type: 'revoke', original_message_id: 'wamid.IN1', timestamp: '1797432180' }],
    })]);
    await coex.maybeIngestConsultantEvent(revokeEvent, ENV_ON, deps);
    const revoked = db.crm_consultant_messages.find(m => m.wamid === 'wamid.IN1');
    assert.equal(revoked.revoked, true);
    assert.equal(revoked.body, null);
    console.log('ok 4 - edit/revoke aplicados na mensagem original');
  }

  // 5) History: webhook só enfileira; o despachante grava com dedup.
  {
    const historyEvent = waEvent([change('history', {
      threads: [{
        id: CUSTOMER,
        messages: [
          { id: 'wamid.HIST1', from: CUSTOMER, to: '5544997730208', timestamp: '1797000000', type: 'text', text: { body: 'Mensagem antiga do cliente' } },
          { id: 'wamid.IN1', from: CUSTOMER, to: '5544997730208', timestamp: '1797432000', type: 'text', text: { body: 'Oi, quero o sofá' } },
          { id: 'wamid.HIST2', from: '5544997730208', to: CUSTOMER, timestamp: '1797000060', type: 'text', text: { body: 'Resposta antiga da consultora' } },
        ],
      }],
    })]);
    const status = await coex.maybeIngestConsultantEvent(historyEvent, ENV_ON, deps);
    assert.equal(status, 'history_queued');
    assert.equal(db.crm_consultant_history_jobs.length, 1);
    const before = db.crm_consultant_messages.length;
    const result = await coex.processHistoryJobs(deps, 3);
    assert.deepEqual(result, { checked: 1, done: 1, failed: 0 });
    // HIST1 e HIST2 novos; wamid.IN1 já existia (dedup entre history e live).
    assert.equal(db.crm_consultant_messages.length, before + 2);
    const histOut = db.crm_consultant_messages.find(m => m.wamid === 'wamid.HIST2');
    assert.equal(histOut.direction, 'out');
    assert.equal(histOut.origin, 'history');
    assert.equal(db.crm_consultant_history_jobs[0].status, 'done');
    console.log('ok 5 - history enfileirado e processado com dedup');
  }

  // 6) account_update de desconexão muda o status do canal.
  {
    const event = waEvent([change('account_update', { event: 'DISCONNECTED' })]);
    const status = await coex.maybeIngestConsultantEvent(event, ENV_ON, deps);
    assert.equal(status, 'disconnected');
    assert.equal(db.crm_consultant_channels[0].status, 'disconnected');
    db.crm_consultant_channels[0].status = 'active'; // restaura p/ os próximos cenários
    console.log('ok 6 - account_update desconexão');
  }

  // 7) Número oficial no mesmo webhook é ignorado pelo módulo.
  {
    const event = waEvent([{ field: 'messages', value: { metadata: { phone_number_id: OFFICIAL_PNID }, messages: [{ from: CUSTOMER, id: 'wamid.OF1', type: 'text', text: { body: 'x' } }] } }]);
    const status = await coex.maybeIngestConsultantEvent(event, ENV_ON, deps);
    assert.equal(status, 'no_consultant_items');
    assert.ok(!db.crm_consultant_messages.some(m => m.wamid === 'wamid.OF1'));
    console.log('ok 7 - número oficial intocado pelo módulo');
  }

  // 8) Vínculo com o card: lead da própria consultora linka; de outra, só sugere.
  {
    const db2 = newDb();
    const deps2 = depsFor(db2);
    coex.clearChannelCache();
    db2.crm_bridge_conversations.push({ lead_id: 'lead-1', external_contact_id: CUSTOMER, collected: {} });
    db2.crm_pilot_leads.push({ id: 'lead-1', owner_consultant_id: GRASIELE_ID });
    const event = waEvent([change('messages', {
      messages: [{ from: CUSTOMER, id: 'wamid.LINK1', timestamp: '1797433000', type: 'text', text: { body: 'Oi' } }],
    })]);
    await coex.maybeIngestConsultantEvent(event, ENV_ON, deps2);
    assert.equal(db2.crm_consultant_conversations[0].lead_id, 'lead-1');
    assert.equal(db2.crm_consultant_conversations[0].link_status, 'linked');

    const db3 = newDb();
    const deps3 = depsFor(db3);
    coex.clearChannelCache();
    db3.crm_bridge_conversations.push({ lead_id: 'lead-2', external_contact_id: CUSTOMER, collected: {} });
    db3.crm_pilot_leads.push({ id: 'lead-2', owner_consultant_id: ALINE_ID });
    await coex.maybeIngestConsultantEvent(event, ENV_ON, deps3);
    assert.equal(db3.crm_consultant_conversations[0].lead_id, null);
    assert.equal(db3.crm_consultant_conversations[0].link_status, 'suggested');
    console.log('ok 8 - vínculo linked x suggested');
  }

  // 9) Monitor de silêncio: >48h em dia útil gera 1 alerta só.
  {
    const db4 = newDb();
    const deps4 = depsFor(db4);
    coex.clearChannelCache();
    db4.crm_consultant_channels[0].last_echo_at = '2026-12-13T12:00:00.000Z'; // domingo
    const wednesday = new Date('2026-12-16T15:00:00.000Z'); // quarta 12:00 em SP
    const first = await coex.checkSilence(deps4, wednesday);
    assert.deepEqual(first.stale, ['grasiele']);
    assert.equal(first.alerts, 1);
    const second = await coex.checkSilence(deps4, wednesday);
    assert.equal(second.alerts, 0, 'alerta não repete em <24h');
    const saturday = await coex.checkSilence(deps4, new Date('2026-12-19T15:00:00.000Z'));
    assert.equal(saturday.stale.length, 0, 'fim de semana não alerta');
    console.log('ok 9 - monitor de silêncio 48h/dia útil');
  }

  // Um canal que ainda não enviou echo usa o horário da conexão.
  {
    const dbWithoutEcho = newDb();
    const firstChannel = dbWithoutEcho.crm_consultant_channels[0];
    firstChannel.connected_at = '2026-12-13T12:00:00.000Z';
    dbWithoutEcho.crm_consultant_channels.push(
      { ...firstChannel, id: 'chan-recent', consultant_slug: 'aline', phone_number_id: '111222333444556',
        connected_at: '2026-12-16T12:00:00.000Z' },
      { ...firstChannel, id: 'chan-with-echo', consultant_slug: 'juliana', phone_number_id: '111222333444557',
        last_echo_at: '2026-12-16T12:00:00.000Z' },
    );
    coex.clearChannelCache();
    const wednesday = new Date('2026-12-16T15:00:00.000Z');
    const result = await coex.checkSilence(depsFor(dbWithoutEcho), wednesday);
    assert.deepEqual(result, { checked: 3, stale: ['grasiele'], alerts: 1, unverified: 0 });
    assert.equal(dbWithoutEcho.crm_consultant_alerts[0].phone_number_id, GRASIELE_PNID);
    console.log('ok 9b - monitor sinaliza canal antigo sem primeiro echo');
  }

  // Canais ativos sem número cadastrado ou sem horário verificável não comprovam silêncio.
  {
    const dbUnverified = newDb();
    const firstChannel = dbUnverified.crm_consultant_channels[0];
    firstChannel.phone_number_id = null;
    dbUnverified.crm_consultant_channels.push(
      { ...firstChannel, id: 'without-time', consultant_slug: 'aline', phone_number_id: '111222333444556' },
      { ...firstChannel, id: 'recent-connection', consultant_slug: 'juliana', phone_number_id: '111222333444557',
        connected_at: '2026-12-16T12:00:00.000Z' },
      { ...firstChannel, id: 'pending-channel', status: 'pending' },
    );
    coex.clearChannelCache();
    const depsUnverified = depsFor(dbUnverified);
    const wednesday = await coex.checkSilence(depsUnverified, new Date('2026-12-16T15:00:00.000Z'));
    assert.deepEqual(wednesday, { checked: 4, stale: [], alerts: 0, unverified: 2 });
    const saturday = await coex.checkSilence(depsUnverified, new Date('2026-12-19T15:00:00.000Z'));
    assert.deepEqual(saturday, wednesday);
    assert.equal(dbUnverified.crm_consultant_alerts.length, 0);
    console.log('ok 9c - monitor conta canais ativos sem confirmação operacional');
  }

  // 10) Trava central: o módulo não tem nenhum caminho de envio.
  {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'consultant-coexistence.cjs'), 'utf8');
    assert.ok(!source.includes('graph.facebook.com'), 'sem chamada Graph de envio');
    assert.ok(!source.includes('sendCloud'), 'sem reutilizar envio do adaptador Cloud');
    assert.ok(!source.includes('processEvent'), 'sem chamar a ponte de atendimento');
    assert.ok(!source.includes('whatsapp-cloud-bridge'), 'sem importar o adaptador que envia');
    console.log('ok 10 - trava de só-ingestão provada no código');
  }

  // 11) Embedded Signup: config, session info e sanitização.
  {
    assert.equal(signup.buildLaunchConfig({}), null, 'sem config_id não lança');
    const cfg = signup.buildLaunchConfig({ WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: '123456', META_APP_ID: '3527283784145401' });
    assert.equal(cfg.extras.featureType, 'whatsapp_business_app_onboarding');
    assert.equal(cfg.extras.sessionInfoVersion, '3');
    assert.equal(cfg.extras.version, 'v4', 'fluxo v4 do configurador da Meta (18/12/2026)');
    const parsed = signup.parseSessionInfo({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: GRASIELE_PNID, waba_id: '1850697478969543' } });
    assert.equal(parsed.finished, true);
    assert.equal(parsed.phoneNumberId, GRASIELE_PNID);
    const row = signup.sanitizeSessionEvent({
      event: 'FINISH', consultant_slug: 'grasiele', session_id: 'sess-1',
      session_info: { event: 'FINISH', data: { phone_number_id: GRASIELE_PNID, waba_id: '1850697478969543' } },
      detail: { code: 'SEGREDO', note: 'ok' },
    });
    assert.equal(row.phone_number_id, GRASIELE_PNID);
    assert.deepEqual(row.detail, { note: 'ok' }, 'code/credencial nunca entra no registro');
    console.log('ok 11 - embedded signup config + session logging seguro');
  }

  // 12) Regressão do adaptador oficial: extractItems e flag seguem iguais.
  {
    const event = waEvent([{ field: 'messages', value: { metadata: { phone_number_id: OFFICIAL_PNID }, contacts: [{ wa_id: CUSTOMER, profile: { name: 'Cli' } }], messages: [{ from: CUSTOMER, id: 'wamid.REG1', type: 'text', text: { body: 'oi' } }] } }]);
    const items = cloud.extractItems(event, { WHATSAPP_PHONE_NUMBER_ID: OFFICIAL_PNID });
    assert.equal(items.length, 1);
    assert.equal(items[0].phone, CUSTOMER);
    assert.equal(cloud.bridgeEnabled({}), false);
    console.log('ok 12 - regressão do adaptador oficial');
  }

  // 13) Lançamento do Embedded Signup: Master (profile role='admin') ou a
  // conta NOMEADA do Kauã (allowlist de um e-mail) — é a trava da página
  // de lançamento e da rota de config.
  {
    const { createSignupAdmin } = require('../lib/embedded-signup-admin.cjs');
    const ADMIN_ID = '4215da90-7c48-4c6b-bd96-af504c9557b5';
    const fakeIntegration = (userId, profile) => ({
      ApiError: class extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } },
      cfg: () => ({ url: 'https://fake.supabase.co', service: 'fake' }),
      authenticateHuman: async () => {
        if (!userId) throw new Error('sem token');
        return userId;
      },
      query: (table, filters) => table + '?' + new URLSearchParams(filters),
      rest: async () => (profile ? [profile] : []),
    });
    const req = { headers: { authorization: 'Bearer jwt-falso' } };
    const okAdmin = createSignupAdmin(fakeIntegration(ADMIN_ID, { id: ADMIN_ID, role: 'admin' }));
    assert.equal(await okAdmin.requireMasterAdmin(req), ADMIN_ID, 'admin do Master passa');
    const consultant = createSignupAdmin(fakeIntegration(GRASIELE_ID, { id: GRASIELE_ID, role: 'consultant' }));
    await assert.rejects(() => consultant.requireMasterAdmin(req), /forbidden/, 'consultora não lança cadastro');
    const semToken = createSignupAdmin(fakeIntegration(null, null));
    await assert.rejects(() => semToken.requireMasterAdmin({ headers: {} }), 'sem token não passa');
    // Conta nomeada do Kauã (Marketing, e-mail exato da allowlist) passa —
    // mesmo sem role admin; o e-mail é conferido sem caixa (case-insensitive).
    const KAUA_ID = '11111111-2222-4333-8444-555555555555';
    const kaua = createSignupAdmin(
      fakeIntegration(KAUA_ID, { id: KAUA_ID, role: 'marketing' }),
      { fetchUserEmail: async () => 'CasaBonitaMoveis.MKT@gmail.com' },
    );
    assert.equal(await kaua.requireMasterAdmin(req), KAUA_ID, 'conta nomeada do Kauã passa');
    // Outro e-mail qualquer (mesmo cargo Marketing) NÃO passa: a
    // allowlist é de um usuário nomeado, não do cargo.
    const outroMarketing = createSignupAdmin(
      fakeIntegration(KAUA_ID, { id: KAUA_ID, role: 'marketing' }),
      { fetchUserEmail: async () => 'outra.pessoa@casabonitamoveis.com.br' },
    );
    await assert.rejects(() => outroMarketing.requireMasterAdmin(req), /forbidden/, 'outro marketing não passa');
    // E a página de lançamento existe no pacote, com SDK + config via API.
    const page = fs.readFileSync(path.join(__dirname, '..', 'conectar-whatsapp-consultora.html'), 'utf8');
    assert.ok(page.includes('connect.facebook.net/en_US/sdk.js'), 'página carrega o SDK do Facebook');
    assert.ok(page.includes('/api/embedded-signup-config'), 'página busca a config na rota protegida');
    assert.ok(page.includes('/api/embedded-signup-session'), 'página registra os eventos da sessão');
    assert.ok(!page.includes('WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID'), 'página não embute config_id nem nome de env');
    assert.ok(page.includes('casabonitamoveis.mkt@gmail.com'), 'página reconhece a conta nomeada do Kauã');
    console.log('ok 13 - lançamento do signup restrito ao Master ou à conta nomeada do Kauã');
  }

  console.log('\nTODOS OS TESTES PASSARAM');
}

main().catch(error => {
  console.error('FALHOU:', error);
  process.exit(1);
});
