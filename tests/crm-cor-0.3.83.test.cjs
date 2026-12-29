const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// F4 — passe de cor no CRM web (0.3.83, arquitetura §4.5). Suíte estática.
const piloto = fs.readFileSync(path.join(__dirname, '../crm-piloto.html'), 'utf8');
const master = fs.readFileSync(path.join(__dirname, '../crm-master.html'), 'utf8');
const rule = (source, selectorStart) => {
  const start = source.indexOf(selectorStart);
  assert.ok(start >= 0, 'regra presente: ' + selectorStart);
  const end = source.indexOf('}', start);
  return source.slice(start, end + 1);
};

test('F4.1: #copilot-top usa var(--brand) e não background var(--cb-red)', () => {
  const r = rule(piloto, '#copilot-top{');
  assert.match(r, /background:var\(--brand\)/);
  assert.doesNotMatch(r, /background:var\(--cb-red\)/);
});

test('F4.2: #daily-phrase sem var(--cb-red)', () => {
  const start = piloto.indexOf('#daily-phrase{');
  const chunk = piloto.slice(start, piloto.indexOf('.daily-phrase-text{', start));
  assert.doesNotMatch(chunk, /var\(--cb-red\)/);
  assert.match(chunk, /var\(--brand\)/);
});

test('F4.3: [aria-current="date"] sem vermelho nos dois arquivos, em verde', () => {
  for (const [name, source] of [['piloto', piloto], ['master', master]]) {
    const rules = [...source.matchAll(/button\[aria-current="date"\]\{[^}]*\}/g)].map(m => m[0]);
    assert.ok(rules.length >= 1, name);
    for (const r of rules) assert.doesNotMatch(r, /var\(--cb-red\)|var\(--red\)/, name + ': ' + r);
    assert.ok(rules.some(r => r.includes('#E6EEDC')), name + ': regra verde presente');
  }
});

test('F4.4: Master sem os tokens do dourado decorativo', () => {
  for (const token of ['--bronze', '--gold-strong', '--bronze-soft', '#C9A86A', '#A07C2C'])
    assert.ok(!master.includes(token), 'token ausente: ' + token);
});

test('F4.5: Master mantém --gold:#486247 (o verde mal-nomeado NÃO é removido)', () => {
  assert.ok(master.includes('--gold:#486247'));
  assert.ok(!master.includes('--bronze'), 'a armadilha é o bronze, não o --gold');
});

test('F4.6: selos de estado nomeados continuam presentes nos dois arquivos', () => {
  assert.match(rule(piloto, '.day-next.is-overdue{'), /var\(--cb-red\)/);
  assert.ok(master.includes('.mktm-kpi.late'), 'Master: .mktm-kpi.late presente');
  assert.match(master, /\.mktm-kpi\.late[^{]*\{[^}]*var\(--red\)/);
});
