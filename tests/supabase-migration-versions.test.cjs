const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

test('each Supabase migration has a unique version', () => {
  const migrations = join(__dirname, '..', 'supabase', 'migrations');
  const filesByVersion = new Map();

  for (const file of readdirSync(migrations).sort()) {
    const match = /^(\d+)_.+\.sql$/.exec(file);
    if (!match) continue;
    const version = match[1];
    const files = filesByVersion.get(version) ?? [];
    files.push(file);
    filesByVersion.set(version, files);
  }

  const duplicates = [...filesByVersion.values()].filter(files => files.length > 1);
  assert.equal(duplicates.length, 0,
    'Duplicate versions in supabase/migrations:\n' + duplicates.map(files => files.join(', ')).join('\n'));
});
