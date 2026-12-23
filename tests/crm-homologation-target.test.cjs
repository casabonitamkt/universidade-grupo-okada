'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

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

// To check a preview checkout, set CRM_HOMOLOGATION_SUPABASE_URL to
// the official URL of its isolated project. The check makes no requests.
if (process.env.CRM_HOMOLOGATION_SUPABASE_URL) {
  test('o código da prévia aponta apenas para o Supabase de homologação', () => {
    const expected = process.env.CRM_HOMOLOGATION_SUPABASE_URL;
    assert.match(expected, /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/);
    const files = browserFiles.map(file => [file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8')]);
    const problems = checkSupabaseHosts(files, new URL(expected).hostname);
    assert.equal(problems.length, 0, problems.join('\n'));
  });
}
