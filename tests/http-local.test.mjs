import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const origin='http://127.0.0.1:4174';
test('production local HTTP API, persistence and same-origin restrictions', async t=>{
  const folder=mkdtempSync(join(tmpdir(),'lightnote-http-synthetic-'));
  const path=join(folder,'journal.sqlite');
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
});
