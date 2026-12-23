import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SQLiteJournal, InputError } from '../src/lib/server/local/storage.mjs';

function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'lightnote-synthetic-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const path=join(folder,'journal.sqlite');
  return path;
}
const e = {id:'synthetic-1',text:'Went walking by a fictional lake.',created:Date.UTC(2019,4,1,12,30,12,123),updated:Date.UTC(2019,4,2),tags:['walk'],prompt:'What happened?'};
test('CRUD persists across reopen; search tracks updates and deletes',t=>{
  const path=fixture(t); let db=new SQLiteJournal(path);
  const created=db.create(e); assert.equal(created.created,e.created);assert.equal(db.list('fictional lake').length,1);
  db.close(); db=new SQLiteJournal(path);assert.equal(db.get(created.id).text,e.text);
  db.update(created.id,{text:'A fictional mountain',title:'Adventure',tags:['hiking']});
  assert.equal(db.list('lake').length,0);assert.equal(db.list('Adventure hiking').length,1);
  assert.equal(db.list('"OR" *').length,0);assert.equal(db.list('*').length,0);
  assert.equal(db.delete(created.id),true);assert.equal(db.list('mountain').length,0);db.close();
  if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
});
test('imports preserve timestamps and provenance; same source and cross-source exact duplicates',t=>{
  const db=new SQLiteJournal(fixture(t));t.after(()=>db.close());
  assert.equal(db.importEntries({source:'Evernote',filename:'fiction.enex',entries:[e]}).inserted,1);
  assert.equal(db.importEntries({source:'evernote',entries:[e]}).duplicates,1);
  assert.equal(db.importEntries({source:'penzu',entries:[{...e,id:'penzu-2'}]}).duplicates,1);
  assert.equal(db.importEntries({source:'evernote',entries:[{...e,text:'Different text'}]}).conflicts,1);
  const [saved]=db.list();assert.equal(saved.updated,e.updated);assert.equal(db.provenance(saved.id).length,2);
  assert.deepEqual(db.provenance(saved.id)[0].raw,e);
  assert.equal(db.backup().batches.at(-1).source.length>0,true);
  db.delete(saved.id); assert.equal(db.backup().origins.length,0);
});
test('invalid batch leaves archive unchanged',t=>{
  const db=new SQLiteJournal(fixture(t));t.after(()=>db.close());
  assert.throws(()=>db.importEntries({source:'test',entries:[e,{...e,id:'bad',created:'yesterday'}]}),InputError);
  assert.equal(db.list().length,0);assert.equal(db.backup().batches.length,0);
});
test('backup restores original entries, FTS and provenance; nonempty and malformed restore rejected atomically',t=>{
  const db=new SQLiteJournal(fixture(t));const target=new SQLiteJournal(fixture(t));t.after(()=>{db.close();target.close()});
  db.importEntries({source:'lightnote',entries:[e]});db.create({text:'Second fictional entry'});
  const snapshot=JSON.parse(JSON.stringify(db.backup()));
  const bad=structuredClone(snapshot);bad.origins[0].entry_id='missing';
  assert.throws(()=>target.restore(bad));assert.equal(target.list().length,0);assert.equal(target.backup().batches.length,0);
  assert.equal(target.restore(snapshot).restored,2);
  assert.deepEqual(target.backup().entries,snapshot.entries);assert.deepEqual(target.backup().origins,snapshot.origins);
  assert.equal(target.list('lake').length,1);assert.throws(()=>target.restore(snapshot),InputError);
});
test('reject newer schema without modifying it',t=>{
  const path=fixture(t);const raw=new DatabaseSync(path);raw.exec('PRAGMA user_version=99');raw.close();
  assert.throws(()=>new SQLiteJournal(path),/newer/);
  const verify=new DatabaseSync(path);assert.equal(verify.prepare('PRAGMA user_version').get().user_version,99);verify.close();
});
