import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQLiteJournal } from '../src/lib/server/local/storage.mjs';

test('disk restore publishes a private new database only after successful validation', t => {
  const folder = mkdtempSync(join(tmpdir(), 'lightnote-restore-synthetic-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const source = new SQLiteJournal(':memory:');
  source.importEntries({source:'synthetic',entries:[{id:'s1',text:'A fictional beach',created:12345}]});
  const snapshot = source.backup();
  source.close();
  const backup = join(folder, 'backup with spaces.json');
  writeFileSync(backup, JSON.stringify(snapshot));
  const target = join(folder, 'new journal.sqlite');
  const restore = (input, output) => spawnSync(process.execPath, ['scripts/restore-local.mjs', input, output], {encoding:'utf8'});
  assert.equal(restore(backup,target).status,0);
  assert.equal(statSync(target).mode & 0o777,0o600);
  const original = readFileSync(target);
  assert.notEqual(restore(backup,target).status,0);
  assert.deepEqual(readFileSync(target),original);
  const restored = new SQLiteJournal(target);
  assert.deepEqual(restored.backup().origins,snapshot.origins);
  assert.deepEqual(restored.backup().entries,snapshot.entries);
  assert.equal(restored.list('fictional beach').length,1);
  restored.close();
  assert.equal(readFileSync(backup,'utf8'),JSON.stringify(snapshot));

  const bad = join(folder,'invalid.json');
  snapshot.origins[0].entry_id='missing';
  writeFileSync(bad,JSON.stringify(snapshot));
  const badTarget = join(folder,'bad.sqlite');
  assert.notEqual(restore(bad,badTarget).status,0);
  assert.equal(existsSync(badTarget),false);
  writeFileSync(bad,'broken json');
  assert.notEqual(restore(bad,badTarget).status,0);
  assert.equal(existsSync(badTarget),false);
  assert.equal(readdirSync(folder).some(name=>name.startsWith('.lightnote-restore-')),false);

  const sidecar = join(folder,'sidecar.sqlite');
  writeFileSync(sidecar+'-wal','synthetic existing file');
  assert.notEqual(restore(backup,sidecar).status,0);
  assert.equal(existsSync(sidecar),false);
  assert.equal(readFileSync(sidecar+'-wal','utf8'),'synthetic existing file');
});
