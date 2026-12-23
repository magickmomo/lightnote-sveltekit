// Restore an exported logical backup directly from disk, with no HTTP upload.
// The target must be a new file; a successful, closed SQLite database is
// published atomically without replacing any existing archive.
import { readFileSync, mkdirSync, mkdtempSync, linkSync, rmSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SQLiteJournal, InputError } from '../src/lib/server/local/storage.mjs';

function exists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

let temporaryDirectory;
let archive;
try {
  const [backupArg, targetArg, ...extra] = process.argv.slice(2);
  if (!backupArg || !targetArg || extra.length || targetArg === ':memory:')
    throw new InputError('Usage: npm run local:restore -- <backup.json> <new-journal.sqlite>');
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new InputError('Lightnote local requires Node.js 24+.');

  const source = resolve(backupArg);
  const target = resolve(targetArg);
  const ensureUnused = () => {
    if ([target, target + '-wal', target + '-shm', target + '-journal'].some(exists))
      throw new InputError('Restore requires a new database path with no existing database or SQLite sidecar files.');
  };
  ensureUnused();

  let snapshot;
  try { snapshot = JSON.parse(readFileSync(source, 'utf8')); }
  catch { throw new InputError('Cannot read backup file or invalid JSON.'); }

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  temporaryDirectory = mkdtempSync(join(dirname(target), '.lightnote-restore-'));
  const stagedPath = join(temporaryDirectory, 'journal.sqlite');
  archive = new SQLiteJournal(stagedPath);
  const result = archive.restore(snapshot);
  // SQLite must checkpoint and close before linking only the database file.
  archive.close();
  archive = undefined;
  if (['-wal', '-shm', '-journal'].some(suffix => exists(stagedPath + suffix)))
    throw new InputError('Could not finish the SQLite restore safely.');
  ensureUnused();
  // linkSync is atomic and fails with EEXIST instead of overwriting target.
  linkSync(stagedPath, target);
  console.log(`Restored ${result.restored} entries into a new local database.`);
} catch (error) {
  console.error(error instanceof InputError ? error.message :
    'Local restore failed; no existing database was overwritten.');
  process.exitCode = 1;
} finally {
  if (archive) archive.close();
  if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
}
