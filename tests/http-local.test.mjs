import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SQLiteJournal } from '../src/lib/server/local/storage.mjs';
const origin='http://127.0.0.1:4174';
test('production local HTTP API, persistence and same-origin restrictions', async t=>{
  const folder=mkdtempSync(join(tmpdir(),'lightnote-http-synthetic-'));
  let path=join(folder,'journal.sqlite');
  let child;
  const stop=async()=>{
    if(!child || child.exitCode!==null)return;
    const done=new Promise(r=>child.once('exit',r));child.kill();await done;
  };
  t.after(async()=>{await stop();rmSync(folder,{recursive:true,force:true});});
  async function start(){
    child=spawn(process.execPath,['build-local/index.js'],{env:{...process.env,HOST:'127.0.0.1',PORT:'4174',ORIGIN:origin,LIGHTNOTE_LOCAL:'1',LIGHTNOTE_DB:path,BODY_SIZE_LIMIT:'64M'},stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)throw new Error('Local server failed to start: '+output);
      if(output.includes('Listening on'))return;
      await new Promise(r=>setTimeout(r,50));
    }
    throw new Error('Local server startup timeout');
  }
  const api=(body,headers={})=>fetch(origin+'/api/journal',{method:'POST',headers:{origin,'content-type':'application/json','x-lightnote-local':'1',...headers},body:JSON.stringify(body)});
  await start();
  const page=await fetch(origin);assert.equal(page.status,200);assert.match(await page.text(),/Local archive/);
  assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
  assert.equal((await fetch(origin+'/login')).status,404);
  assert.equal((await api({action:'list'},{origin:'https://example.com'})).status,403);
  assert.equal((await api({action:'list'},{'x-lightnote-local':'0'})).status,403);
  const badHost=await new Promise((resolve,reject)=>{
    const req=request(origin+'/api/journal',{method:'POST',headers:{host:'example.com',origin,'content-type':'application/json','x-lightnote-local':'1'}},res=>{res.resume();resolve(res.statusCode)});
    req.on('error',reject);req.end(JSON.stringify({action:'list'}));
  });
  assert.equal(badHost,403);
  const create=await api({action:'create',entry:{text:'Synthetic HTTP entry',created:12345}});
  assert.equal(create.status,201);const saved=await create.json();assert.equal(saved.created,12345);
  await stop();await start();
  const list=await api({action:'list',query:'synthetic'});assert.equal(list.status,200);assert.equal(list.headers.get('cache-control'),'no-store');
  assert.equal((await list.json())[0].id,saved.id);
  assert.equal((await api({action:'delete',id:saved.id})).status,200);
  assert.deepEqual(await (await api({action:'list'})).json(),[]);
  if (process.env.CHROMIUM_PATH) {
    const {chromium}=await import('playwright');
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    try {
      const page=await browser.newPage({acceptDownloads:true});
      const external=[];page.on('request',r=>{if(!r.url().startsWith(origin))external.push(r.url())});
      await page.goto(origin);
      // Wait for onMount to initialize the editor and finish the initial fetch.
      await page.waitForFunction(()=>document.querySelector('input[type=datetime-local]')?.value && !document.querySelector('main button')?.disabled);
      await page.getByLabel('Title').fill('Synthetic browser title');
      await page.getByLabel('Entry',{exact:true}).fill('Synthetic browser entry.');
      await page.getByRole('button',{name:'Save entry'}).click();
      await page.getByText('Saved locally.',{exact:true}).waitFor();
      await page.reload();
      await page.getByRole('button',{name:/Synthetic browser title/}).waitFor();
      await page.getByLabel('JSON file').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([{id:'sample',text:'Synthetic imported entry',created:12345}]))});
      await page.getByRole('button',{name:'Import entries'}).click();
      await page.getByText(/Imported 1/).waitFor();
      await page.getByRole('button',{name:'Import entries'}).click();
      await page.getByText(/duplicates 1/).waitFor();
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'Back up'}).click();
      assert.match((await download).suggestedFilename(),/lightnote-backup/);
      assert.deepEqual(external,[]);
    } finally {await browser.close();}
  }
  // Imports retain both normalized entries and raw provenance, so a valid
  // smaller import can yield a backup over the browser and HTTP limits.
  const synthetic=Array.from({length:3500},(_,i)=>({
    id:'large-'+i,created:1700000000000+i,text:'Synthetic archival text '+('x'.repeat(9950)),
    title:'Archive item '+i,tags:['synthetic-large']
  }));
  synthetic[3499].text+=' uniquearchivemarker';
  const importRequest={action:'import',batch:{source:'synthetic-large',filename:'fixture.json',entries:synthetic}};
  assert.ok(Buffer.byteLength(JSON.stringify(importRequest))<60*1024*1024);
  const imported=await api(importRequest);
  assert.equal(imported.status,200);
  assert.equal((await imported.json()).inserted,3500);
  const backupResponse=await api({action:'backup'});
  assert.equal(backupResponse.status,200);
  const snapshot=await backupResponse.json();
  const backupText=JSON.stringify(snapshot,null,2);
  const backupPath=join(folder,'large-backup.json');
  writeFileSync(backupPath,backupText,{mode:0o600});
  assert.ok(statSync(backupPath).size>64*1024*1024);
  t.diagnostic('Synthetic backup bytes: '+statSync(backupPath).size);
  if(process.env.CHROMIUM_PATH){
    const {chromium}=await import('playwright');
    const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    try{
      const page=await browser.newPage({acceptDownloads:true});
      const external=[];page.on('request',r=>{if(!r.url().startsWith(origin))external.push(r.url())});
      await page.goto(origin);
      // Wait for onMount to initialize the editor and finish the initial fetch.
      await page.waitForFunction(()=>document.querySelector('input[type=datetime-local]')?.value && !document.querySelector('main button')?.disabled);
      const downloaded=page.waitForEvent('download');
      await page.getByRole('button',{name:'Back up'}).click();
      await (await downloaded).saveAs(backupPath);
      assert.ok(statSync(backupPath).size>64*1024*1024);
      await page.getByText(/Backup downloaded. For this large backup/).waitFor();
      await page.getByLabel('JSON file').setInputFiles(backupPath);
      await page.getByRole('button',{name:'Restore backup'}).click();
      await page.getByText(/This backup exceeds the browser limit/).waitFor();
      assert.deepEqual(external,[]);
    }finally{await browser.close();}
  }
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const expected=[snapshot.entries,snapshot.batches,snapshot.origins].map(digest);
  await stop();
  const targetPath=join(folder,'large-restored.sqlite');
  const result=spawnSync(process.execPath,['scripts/restore-local.mjs',backupPath,targetPath],{encoding:'utf8',timeout:120000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Restored \d+ entries/);
  const restored=new SQLiteJournal(targetPath);
  try{
    const actual=restored.backup();
    assert.deepEqual([actual.entries,actual.batches,actual.origins].map(digest),expected);
    assert.equal(restored.list('uniquearchivemarker').length,1);
  }finally{restored.close();}
  path=targetPath;
  await start();
  const searched=await api({action:'list',query:'uniquearchivemarker'});
  assert.equal(searched.status,200);
  const [match]=await searched.json();
  assert.equal(match.title,'Archive item 3499');
  const provenance=await api({action:'provenance',id:match.id});
  assert.equal(provenance.status,200);
  assert.equal((await provenance.json())[0].raw.id,'large-3499');

});
