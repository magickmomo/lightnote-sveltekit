// Local-only SQLite repository. No Svelte or cloud dependencies.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

export class InputError extends Error {}
const fail = (message) => { throw new InputError(message); };
const hash = (value) => createHash('sha256').update(value).digest('hex');
const fingerprint = (e) => hash(JSON.stringify([e.created, e.text]));
const DATE_LIMIT = 8640000000000000;
const MAX_TEXT = 2_000_000;
const MAX_BATCH = 20_000;
function str(v, name, max = 500) {
  if (typeof v !== 'string' || v.length > max) fail('Invalid ' + name);
  return v;
}
function timestamp(v, name) {
  if (!Number.isSafeInteger(v) || Math.abs(v) > DATE_LIMIT) fail('Invalid ' + name + '; expected epoch milliseconds');
  return v;
}
function json(v) {
  const s = JSON.stringify(v ?? null);
  if (s === undefined || s.length > 4_000_000) fail('Invalid or oversized metadata');
  return s;
}
function entry(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('Invalid entry');
  const text = str(v.text, 'entry text', MAX_TEXT);
  if (!text.trim()) fail('Entry text cannot be empty');
  const created = timestamp(v.created, 'creation date');
  const updated = timestamp(v.updated ?? created, 'update date');
  const tags = v.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 200) fail('Invalid tags');
  const cleanTags = [...new Set(tags.map(t => str(t, 'tag', 200).trim()).filter(Boolean))];
  return { text, created, updated, title: str(v.title ?? '', 'title'), tags: cleanTags, prompt: str(v.prompt ?? '', 'prompt', MAX_TEXT) };
}
const migrations = [
  `CREATE TABLE entries (
    id TEXT PRIMARY KEY, text TEXT NOT NULL, title TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, tags TEXT NOT NULL CHECK(json_valid(tags)),
    prompt TEXT NOT NULL, fingerprint TEXT NOT NULL
  );
  CREATE INDEX entries_created ON entries(created DESC);
  CREATE INDEX entries_fingerprint ON entries(fingerprint);
  CREATE TABLE import_batches (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, filename TEXT NOT NULL,
    imported_at INTEGER NOT NULL, inserted INTEGER NOT NULL, duplicates INTEGER NOT NULL, conflicts INTEGER NOT NULL
  );
  CREATE TABLE entry_origins (
    source TEXT NOT NULL, external_id TEXT NOT NULL, entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    batch_id TEXT NOT NULL REFERENCES import_batches(id), raw TEXT NOT NULL CHECK(json_valid(raw)),
    PRIMARY KEY(source, external_id)
  );
  CREATE VIRTUAL TABLE entries_fts USING fts5(title, text, tags, content='entries', content_rowid='rowid');
  CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN
    INSERT INTO entries_fts(rowid,title,text,tags) VALUES(new.rowid,new.title,new.text,new.tags);
  END;
  CREATE TRIGGER entries_ad AFTER DELETE ON entries BEGIN
    INSERT INTO entries_fts(entries_fts,rowid,title,text,tags) VALUES('delete',old.rowid,old.title,old.text,old.tags);
  END;
  CREATE TRIGGER entries_au AFTER UPDATE ON entries BEGIN
    INSERT INTO entries_fts(entries_fts,rowid,title,text,tags) VALUES('delete',old.rowid,old.title,old.text,old.tags);
    INSERT INTO entries_fts(rowid,title,text,tags) VALUES(new.rowid,new.title,new.text,new.tags);
  END;`
];
const decode = (r) => r && ({ id:r.id, text:r.text, title:r.title, created:r.created, updated:r.updated, tags:JSON.parse(r.tags), prompt:r.prompt });

/** SQLite implementation of the journal storage contract. */
export class SQLiteJournal {
  constructor(path) {
    if (process.versions.node.split('.')[0] < 24) throw new Error('Node.js 24 or newer required');
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive:true, mode:0o700 });
      // Precreate with private permissions, including when the parent already exists.
      try { closeSync(openSync(path, 'wx', 0o600)); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.transaction(() => {
        let version = this.db.prepare('PRAGMA user_version').get().user_version;
        if (version > migrations.length) throw new Error('Database version is newer than this application');
        for (; version < migrations.length; version++) {
          this.db.exec(migrations[version]);
          this.db.exec('PRAGMA user_version=' + (version + 1));
        }
      });
    } catch (e) { this.db.close(); throw e; }
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
  insert(id, e) {
    this.db.prepare('INSERT INTO entries(id,text,title,created,updated,tags,prompt,fingerprint) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,e.text,e.title,e.created,e.updated,JSON.stringify(e.tags),e.prompt,fingerprint(e));
  }
  create(input) {
    const now = Date.now();
    const e = entry({...input, created:input?.created ?? now, updated:now});
    const id = randomUUID();
    this.insert(id,e);
    return this.get(id);
  }
  get(id) {
    return decode(this.db.prepare('SELECT * FROM entries WHERE id=?').get(str(id,'id')));
  }
  update(id, patch) {
    return this.transaction(() => {
      const old = this.get(id);
      if (!old) fail('Entry not found');
      const e = entry({...old,...patch,updated:Date.now()});
      this.db.prepare('UPDATE entries SET text=?,title=?,created=?,updated=?,tags=?,prompt=?,fingerprint=? WHERE id=?')
        .run(e.text,e.title,e.created,e.updated,JSON.stringify(e.tags),e.prompt,fingerprint(e),id);
      return this.get(id);
    });
  }
  delete(id) {
    return this.db.prepare('DELETE FROM entries WHERE id=?').run(str(id,'id')).changes === 1;
  }
  list(query='', limit=100, offset=0) {
    str(query,'search query',500);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isSafeInteger(offset) || offset < 0) fail('Invalid pagination');
    // Treat user input as quoted literal tokens, not FTS query syntax.
    const terms = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
    if (query.trim() && !terms.length) return [];
    if (terms.length) {
      const match = terms.map(t => '"' + t + '"').join(' AND ');
      return this.db.prepare('SELECT e.* FROM entries_fts JOIN entries e ON e.rowid=entries_fts.rowid WHERE entries_fts MATCH ? ORDER BY e.created DESC,e.id LIMIT ? OFFSET ?')
        .all(match,limit,offset).map(decode);
    }
    return this.db.prepare('SELECT * FROM entries ORDER BY created DESC,id LIMIT ? OFFSET ?').all(limit,offset).map(decode);
  }
  importEntries({source,filename='',entries}) {
    source = str(source,'source',200).trim().toLowerCase();
    if (!source) fail('Source is required');
    filename = str(filename,'filename',1000);
    if (!Array.isArray(entries) || entries.length > MAX_BATCH) fail('Invalid import batch');
    // Validate the entire batch before touching storage, retaining unmodified input.
    const rows = entries.map(raw => {
      const e = entry(raw);
      const key = raw.id == null || raw.id === '' ? 'hash:' + fingerprint(e) : 'id:' + str(raw.id,'external id',1000);
      return {e,key,raw:json(raw)};
    });
    return this.transaction(() => {
      const batchId = randomUUID();
      this.db.prepare('INSERT INTO import_batches VALUES(?,?,?,?,0,0,0)').run(batchId,source,filename,Date.now());
      let inserted=0, duplicates=0, conflicts=0;
      for (const {e,key,raw} of rows) {
        const previous = this.db.prepare('SELECT raw FROM entry_origins WHERE source=? AND external_id=?').get(source,key);
        if (previous) {
          // An external ID with altered text/date is not silently overwritten.
          if (fingerprint(entry(JSON.parse(previous.raw))) !== fingerprint(e)) conflicts++;
          else duplicates++;
          continue;
        }
        const match = this.db.prepare('SELECT id FROM entries WHERE fingerprint=? AND created=? AND text=? ORDER BY id LIMIT 1')
          .get(fingerprint(e),e.created,e.text);
        const id = match?.id ?? randomUUID();
        if (!match) { this.insert(id,e); inserted++; } else duplicates++;
        this.db.prepare('INSERT INTO entry_origins VALUES(?,?,?,?,?)').run(source,key,id,batchId,raw);
      }
      this.db.prepare('UPDATE import_batches SET inserted=?,duplicates=?,conflicts=? WHERE id=?').run(inserted,duplicates,conflicts,batchId);
      return {batchId,inserted,duplicates,conflicts};
    });
  }
  provenance(id) {
    return this.db.prepare('SELECT source,external_id,batch_id,raw FROM entry_origins WHERE entry_id=? ORDER BY source,external_id')
      .all(str(id,'id')).map(r => ({...r,raw:JSON.parse(r.raw)}));
  }
  backup() {
    // One read transaction gives a consistent logical snapshot even with another writer.
    return this.transaction(() => ({
      format:'lightnote-local', version:1, exportedAt:Date.now(),
      entries:this.db.prepare('SELECT * FROM entries ORDER BY id').all().map(decode),
      batches:this.db.prepare('SELECT * FROM import_batches ORDER BY id').all(),
      origins:this.db.prepare('SELECT * FROM entry_origins ORDER BY source,external_id').all()
        .map(r=>({...r,raw:JSON.parse(r.raw)}))
    }));
  }
  restore(snapshot) {
    if (!snapshot || snapshot.format !== 'lightnote-local' || snapshot.version !== 1 ||
        !Array.isArray(snapshot.entries) || !Array.isArray(snapshot.batches) || !Array.isArray(snapshot.origins)) fail('Unsupported backup format');
    return this.transaction(() => {
      if (this.db.prepare('SELECT (SELECT count(*) FROM entries)+(SELECT count(*) FROM import_batches)+(SELECT count(*) FROM entry_origins) AS n').get().n)
        fail('Restore requires an empty archive. Use a new database file.');
      for (const raw of snapshot.entries) this.insert(str(raw.id,'id'),entry(raw));
      for (const b of snapshot.batches) {
        if (!Number.isSafeInteger(b.inserted) || b.inserted<0 || !Number.isSafeInteger(b.duplicates) || b.duplicates<0 || !Number.isSafeInteger(b.conflicts) || b.conflicts<0) fail('Invalid batch counts');
        this.db.prepare('INSERT INTO import_batches VALUES(?,?,?,?,?,?,?)').run(
          str(b.id,'batch id'),str(b.source,'source',200),str(b.filename,'filename',1000),
          timestamp(b.imported_at,'import date'),b.inserted,b.duplicates,b.conflicts);
      }
      for (const o of snapshot.origins) {
        entry(o.raw);
        this.db.prepare('INSERT INTO entry_origins VALUES(?,?,?,?,?)').run(
          str(o.source,'source',200),str(o.external_id,'external id',1200),
          str(o.entry_id,'entry id'),str(o.batch_id,'batch id'),json(o.raw));
      }
      return {restored:snapshot.entries.length};
    });
  }
}
