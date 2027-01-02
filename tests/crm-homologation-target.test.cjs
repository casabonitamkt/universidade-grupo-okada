'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const projectUrlPattern = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/;
const productionHost = 'mjtphztvjnfjlhtxtwjz.supabase.co';
const browserFiles = [
  'crm-master.html',
  'crm-piloto.html',
  'assets/crm-access.js',
  'assets/crm-access-ui.js',
  'extensions/copiloto-whatsapp/config.js',
  'extensions/copiloto-whatsapp/manifest.json',
];

function checkSupabaseHosts(files, expectedHost) {
  const problems = [];
  for (const [file, content] of files) {
    const source = content.replaceAll('\\.', '.');
    const matches = source.match(/(?<![a-z0-9.-])(?:[a-z0-9-]+\.)+supabase\.co(?![a-z0-9.-])/gi);
    const hosts = new Set(matches?.map(host => host.toLowerCase()));
    if (!hosts.delete(expectedHost)) problems.push(file + ' não referencia ' + expectedHost);
    if (hosts.size) problems.push(file + ' ainda referencia ' + [...hosts].sort().join(', '));
  }
  return problems;
}

function checkHomologationTarget(files, expectedHost, backendUrl, previewEnv = {}) {
  if (expectedHost === productionHost) return ['O projeto de produção não pode ser o destino da homologação.'];
  const problems = checkSupabaseHosts(files, expectedHost);
  if (!backendUrl) {
    problems.push('Informe SUPABASE_URL das APIs da prévia.');
  } else if (!projectUrlPattern.test(backendUrl) || new URL(backendUrl).hostname !== expectedHost) {
    problems.push('SUPABASE_URL das APIs deve apontar para ' + expectedHost + '.');
  }
  const automaticMessagingFlags = [
    'BRIDGE_WHATSAPP_ENABLED', 'BRIDGE_WHATSAPP_CLOUD_ENABLED', 'BRIDGE_COLLECTION_RESUME_ENABLED',
  ];
  for (const flag of automaticMessagingFlags) {
    if (previewEnv[flag] === 'true') problems.push('Desative ' + flag + ' na prévia de homologação.');
  }
  // O despachante de filas aceita estas credenciais mesmo com as pontes desativadas.
  for (const key of ['BRIDGE_DISPATCH_SECRET', 'CRON_SECRET']) {
    if (previewEnv[key]) problems.push('Remova ' + key + ' da prévia de homologação.');
  }
  return problems;
}

const productionCrmOrigins = [
  'https://universidade-grupo-okada.vercel.app',
  'https://universidade.lojacasabonitamoveis.com.br',
];

function checkCopilotCrmOrigin(expectedOrigin, { manifest, panelHtml, panelJs }) {
  const url = URL.canParse(expectedOrigin) ? new URL(expectedOrigin) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
      expectedOrigin.replace(/\/$/, '') !== url.origin) {
    return ['Informe a origem HTTPS exata da prévia do CRM.'];
  }
  if (productionCrmOrigins.includes(url.origin)) {
    return ['A origem de produção não pode ser o CRM da homologação.'];
  }

  const crmPage = url.origin + '/crm-piloto.html';
  const problems = [];
  if (!manifest.host_permissions?.includes(url.origin + '/*')) {
    problems.push('O manifesto do Copiloto não permite a origem exata da prévia.');
  }
  const crmScripts = manifest.content_scripts?.filter(script => script.js.includes('active-crm.js')) ?? [];
  if (!crmScripts.some(script => script.matches.includes(crmPage))) {
    problems.push('O manifesto não carrega active-crm.js no Piloto da prévia.');
  }

  // Execute apenas a seleção de script, sem carregar o painel nem efetuar requisições.
  const route = panelJs.match(/^function connectionScript\([^)]*\)\{[\s\S]*?^}/m)?.[0];
  if (!route || vm.runInNewContext(route + '\nconnectionScript(crmPage);', { URL, crmPage }, { timeout: 1000 }) !== 'active-crm.js') {
    problems.push('O painel não acompanha a conversa aberta no Piloto da prévia.');
  }
  const crmLink = panelHtml.match(/<a\b[^>]*\bhref=(["'])([^"']+)\1[^>]*>\s*Abrir CRM\s*<\/a>/i)?.[2];
  if (crmLink !== crmPage) {
    problems.push('O atalho Abrir CRM precisa apontar para o Piloto da prévia.');
  }
  return problems;
}

function copilotCrmFixture(origin) {
  const page = origin + '/crm-piloto.html';
  const host = new URL(origin).hostname;
  return {
    manifest: {
      host_permissions: [origin + '/*'],
      content_scripts: [{ matches: [page], js: ['active-crm.js'] }],
    },
    panelHtml: '<a href="' + page + '">Abrir CRM</a>',
    panelJs: `function connectionScript(tabUrl){
  const url=new URL(tabUrl);
  if(url.protocol==='https:'&&url.hostname===${JSON.stringify(host)}&&url.pathname==='/crm-piloto.html')return 'active-crm.js';
}`,
  };
}

test('a origem do CRM da homologação precisa coincidir nos quatro pontos do Copiloto', () => {
  const origin = 'https://crm-previa-ficticia.vercel.app';
  const other = 'https://crm-outra-previa-ficticia.vercel.app';
  const expected = copilotCrmFixture(origin);
  const stale = copilotCrmFixture(other);
  assert.deepEqual(checkCopilotCrmOrigin(origin, expected), []);
  assert.deepEqual(checkCopilotCrmOrigin(origin, stale), [
    'O manifesto do Copiloto não permite a origem exata da prévia.',
    'O manifesto não carrega active-crm.js no Piloto da prévia.',
    'O painel não acompanha a conversa aberta no Piloto da prévia.',
    'O atalho Abrir CRM precisa apontar para o Piloto da prévia.',
  ]);
  assert.deepEqual(checkCopilotCrmOrigin(origin, { ...expected, panelHtml: stale.panelHtml }), [
    'O atalho Abrir CRM precisa apontar para o Piloto da prévia.',
  ]);
});

test('a verificação da origem rejeita produção e não aceita permissão para qualquer prévia', () => {
  const origin = 'https://crm-previa-ficticia.vercel.app';
  const expected = copilotCrmFixture(origin);
  assert.deepEqual(checkCopilotCrmOrigin(productionCrmOrigins[0], expected), [
    'A origem de produção não pode ser o CRM da homologação.',
  ]);
  assert.deepEqual(checkCopilotCrmOrigin(origin + '/crm-piloto.html', expected), [
    'Informe a origem HTTPS exata da prévia do CRM.',
  ]);
  assert.deepEqual(checkCopilotCrmOrigin(origin, {
    ...expected,
    manifest: { ...expected.manifest, host_permissions: ['https://*.vercel.app/*'] },
  }), ['O manifesto do Copiloto não permite a origem exata da prévia.']);
});

test('todos os pontos de acesso do navegador podem usar o mesmo projeto isolado', () => {
  const host = 'crm-isolado.supabase.co';
  const files = browserFiles.map(file => [file, 'https://' + host + '/']);
  files[3][1] = String.raw`const allowed = /crm-isolado\.supabase\.co/;`;
  assert.deepEqual(checkSupabaseHosts(files, host), []);
});

test('trocar o projeto nas páginas ainda deixa referências antigas no acesso e na extensão', () => {
  const isolated = 'crm-isolado.supabase.co';
  const published = 'crm-publicado.supabase.co';
  const files = [
    ['crm-master.html', 'https://' + isolated],
    ['crm-piloto.html', 'https://' + isolated],
    ['assets/crm-access.js', 'https://' + published],
    ['assets/crm-access-ui.js', String.raw`const allowed = /crm-isolado\.supabase\.co|crm-publicado\.supabase\.co/;`],
    ['extensions/copiloto-whatsapp/config.js', 'https://' + isolated],
    ['extensions/copiloto-whatsapp/manifest.json', JSON.stringify({host_permissions: ['https://' + published + '/*']})],
  ];
  assert.deepEqual(checkSupabaseHosts(files, isolated), [
    'assets/crm-access.js não referencia ' + isolated,
    'assets/crm-access.js ainda referencia ' + published,
    'assets/crm-access-ui.js ainda referencia ' + published,
    'extensions/copiloto-whatsapp/manifest.json não referencia ' + isolated,
    'extensions/copiloto-whatsapp/manifest.json ainda referencia ' + published,
  ]);
});

test('a prévia com navegador isolado exige que as APIs usem o mesmo projeto', () => {
  const host = 'crm-isolado.supabase.co';
  const files = browserFiles.map(file => [file, 'https://' + host]);
  assert.deepEqual(checkHomologationTarget(files, host, 'https://' + host + '/'), []);
  assert.deepEqual(checkHomologationTarget(files, host), ['Informe SUPABASE_URL das APIs da prévia.']);
  for (const url of ['https://' + productionHost, 'https://' + host + '/rest/v1', 'http://' + host]) {
    assert.deepEqual(checkHomologationTarget(files, host, url), [
      'SUPABASE_URL das APIs deve apontar para ' + host + '.',
    ]);
  }
});

test('a homologação rejeita o alvo de produção mesmo quando navegador e API concordam', () => {
  const url = 'https://' + productionHost;
  const files = browserFiles.map(file => [file, url]);
  assert.deepEqual(checkHomologationTarget(files, productionHost, url), [
    'O projeto de produção não pode ser o destino da homologação.',
  ]);
});

test('a homologação recusa uma ponte que pode responder automaticamente mesmo com Supabase isolado', () => {
  const host = 'crm-isolado.supabase.co';
  const url = 'https://' + host;
  const files = browserFiles.map(file => [file, url]);
  const bridges = ['BRIDGE_WHATSAPP_ENABLED', 'BRIDGE_WHATSAPP_CLOUD_ENABLED'];
  for (const flag of bridges) {
    assert.deepEqual(checkHomologationTarget(files, host, url, { [flag]: 'true' }), [
      'Desative ' + flag + ' na prévia de homologação.',
    ]);
    assert.deepEqual(checkHomologationTarget(files, host, url, { [flag]: 'false' }), []);
  }
});

test('a homologação recusa a retomada da coleta mesmo com as pontes desativadas', () => {
  const host = 'crm-isolado.supabase.co';
  const url = 'https://' + host;
  const files = browserFiles.map(file => [file, url]);
  const env = { BRIDGE_WHATSAPP_ENABLED: 'false', BRIDGE_WHATSAPP_CLOUD_ENABLED: 'false' };
  assert.deepEqual(checkHomologationTarget(files, host, url, env), []);
  assert.deepEqual(checkHomologationTarget(files, host, url, { ...env, BRIDGE_COLLECTION_RESUME_ENABLED: 'false' }), []);
  assert.deepEqual(checkHomologationTarget(files, host, url, { ...env, BRIDGE_COLLECTION_RESUME_ENABLED: 'true' }), [
    'Desative BRIDGE_COLLECTION_RESUME_ENABLED na prévia de homologação.',
  ]);
});

test('a homologação recusa credenciais que permitem despachar uma fila mesmo com as pontes desativadas', () => {
  const host = 'crm-isolado.supabase.co';
  const url = 'https://' + host;
  const files = browserFiles.map(file => [file, url]);
  const env = { BRIDGE_WHATSAPP_ENABLED: 'false', BRIDGE_WHATSAPP_CLOUD_ENABLED: 'false' };
  for (const key of ['BRIDGE_DISPATCH_SECRET', 'CRON_SECRET']) {
    const problems = checkHomologationTarget(files, host, url, { ...env, [key]: 'credencial-ficticia' });
    assert.deepEqual(problems, ['Remova ' + key + ' da prévia de homologação.']);
    assert.deepEqual(checkHomologationTarget(files, host, url, { ...env, [key]: '' }), []);
  }
});

// Check a preview checkout against the official isolated URL in
// CRM_HOMOLOGATION_SUPABASE_URL, the preview API's SUPABASE_URL and
// the automatic reply flags and dispatcher credentials of that preview. This makes no requests.
if (process.env.CRM_HOMOLOGATION_SUPABASE_URL) {
  test('a prévia usa o Supabase isolado e mantém as respostas automáticas desativadas', () => {
    const expected = process.env.CRM_HOMOLOGATION_SUPABASE_URL;
    assert.ok(projectUrlPattern.test(expected), 'Informe a URL oficial do projeto Supabase isolado.');
    const files = browserFiles.map(file => [file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8')]);
    const problems = checkHomologationTarget(files, new URL(expected).hostname, process.env.SUPABASE_URL, process.env);
    assert.equal(problems.length, 0, problems.join('\n'));
  });
}

// Optional check for the exact HTTPS origin of a dedicated CRM preview.
if (process.env.CRM_HOMOLOGATION_CRM_URL) {
  test('o Copiloto acompanha a conversa na origem dedicada do CRM', () => {
    const folder = path.join(__dirname, '..', 'extensions', 'copiloto-whatsapp');
    const read = file => fs.readFileSync(path.join(folder, file), 'utf8');
    const problems = checkCopilotCrmOrigin(process.env.CRM_HOMOLOGATION_CRM_URL, {
      manifest: JSON.parse(read('manifest.json')),
      panelHtml: read('panel.html'),
      panelJs: read('panel.js'),
    });
    assert.deepEqual(problems, [], problems.join('\n'));
  });
}
