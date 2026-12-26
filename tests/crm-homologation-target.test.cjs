'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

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
  for (const flag of ['BRIDGE_WHATSAPP_ENABLED', 'BRIDGE_WHATSAPP_CLOUD_ENABLED']) {
    if (previewEnv[flag] === 'true') problems.push('Desative ' + flag + ' na prévia de homologação.');
  }
  // O despachante de filas aceita estas credenciais mesmo com as pontes desativadas.
  for (const key of ['BRIDGE_DISPATCH_SECRET', 'CRON_SECRET']) {
    if (previewEnv[key]) problems.push('Remova ' + key + ' da prévia de homologação.');
  }
  return problems;
}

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
