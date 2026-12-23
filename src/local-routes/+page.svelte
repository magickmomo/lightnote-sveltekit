<script>
  import { onMount } from 'svelte';
  let entries = [], selected = null, title = '', text = '', date = '', tags = '', query = '', status = '', busy = false, offset=0;
  let file, source='lightnote', provenance=[];
  const limit=50;
  const maxBrowserFileBytes=60*1024*1024;
  const restoreCommand='npm run local:restore -- "<backup.json>" "<new-journal.sqlite>"';
  function localDate(ms) { const d=new Date(ms); return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16); }
  function newEntry() { selected=null; title=''; text=''; date=localDate(Date.now()); tags=''; provenance=[]; }
  async function api(action, data={}) {
    const r=await fetch('/api/journal',{method:'POST',headers:{'content-type':'application/json','x-lightnote-local':'1'},body:JSON.stringify({action,...data})});
    const result=await r.json(); if (!r.ok) throw new Error(result.error || 'Request failed'); return result;
  }
  async function run(fn) {
    if(busy) return; busy=true; status='';
    try{await fn();}catch(e){status=e instanceof Error ? e.message : 'Operation failed';}finally{busy=false;}
  }
  async function refresh(){entries=await api('list',{query,limit,offset});}
  function choose(e) {
    selected=e; title=e.title; text=e.text; date=localDate(e.created); tags=e.tags.join(', '); provenance=[];
    run(async()=>{provenance=await api('provenance',{id:e.id});});
  }
  function save(){run(async()=>{
    const value={title,text,created: selected && date===localDate(selected.created) ? selected.created : new Date(date).getTime(),tags:tags.split(',').map(t=>t.trim()).filter(Boolean)};
    const result=await api(selected?'update':'create',{id:selected?.id,entry:value});
    selected=result; offset=0; await refresh(); status='Saved locally.';
  });}
  function remove(){if(!selected || !confirm('Delete this entry and its imported source copy?'))return;
    run(async()=>{await api('delete',{id:selected.id});newEntry(); offset=0;await refresh();status='Entry deleted.';});}
  function download(data,filename){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return blob.size;}
  function backup(){run(async()=>{const size=download(await api('backup'),'lightnote-backup-'+new Date().toISOString().slice(0,10)+'.json');status=size>maxBrowserFileBytes?'Backup downloaded. For this large backup, use the local restore command below. Keep it somewhere private.':'Backup downloaded. Keep it somewhere private.';});}
  function importFile(restore=false){run(async()=>{
    if(!file)throw new Error('Choose a JSON file first.');
    if(file.size>maxBrowserFileBytes)throw new Error(restore ? 'This backup exceeds the browser limit. Use the local restore command below.' : 'File exceeds the 60 MiB import limit. Split it into smaller imports.');
    const data=JSON.parse(await file.text());
    const result=restore?await api('restore',{backup:data}):await api('import',{batch:{source,filename:file.name,entries:data}});
    offset=0;await refresh();status=restore?('Restored '+result.restored+' entries.'):('Imported '+result.inserted+'; duplicates '+result.duplicates+'; conflicting IDs '+result.conflicts+'.');
  });}
  onMount(()=>{newEntry();run(refresh);});
</script>

<svelte:head><title>Lightnote — Local archive</title></svelte:head>
<main>
  <header><div><h1>Lightnote</h1><p>Local archive · SQLite · AI off</p></div><button onclick={backup} disabled={busy}>Back up</button></header>
  <section class="workspace">
    <aside>
      <div class="row"><input aria-label="Search journal" placeholder="Search your journal" bind:value={query} onkeydown={e=>{if(e.key==='Enter'){offset=0;run(refresh);}}}/><button onclick={()=>{offset=0;run(refresh)}} disabled={busy}>Search</button></div>
      <button class="primary" onclick={newEntry} disabled={busy}>New entry</button>
      {#each entries as e (e.id)}
        <button class="entry" class:active={selected?.id===e.id} onclick={()=>choose(e)} disabled={busy}><small>{new Date(e.created).toLocaleString()}</small><strong>{e.title||e.text.slice(0,90)}</strong><span>{e.text.slice(0,160)}</span></button>
      {:else}<p>No matching entries.</p>{/each}
      <div class="row"><button disabled={busy||offset===0} onclick={()=>{offset=Math.max(0,offset-limit);run(refresh)}}>Previous</button><button disabled={busy||entries.length<limit} onclick={()=>{offset+=limit;run(refresh)}}>Next</button></div>
    </aside>
    <article>
      <label>Title<input bind:value={title} placeholder="Untitled"/></label>
      <label>Date and time<input type="datetime-local" bind:value={date}/></label>
      <label>Entry<textarea bind:value={text} placeholder="What's on your mind?" rows="14"></textarea></label>
      <label>Tags<input bind:value={tags} placeholder="Comma-separated tags"/></label>
      <div class="row"><button class="primary" onclick={save} disabled={busy||!text.trim()||!date}>Save entry</button>{#if selected}<button onclick={remove} disabled={busy}>Delete</button>{/if}</div>
      {#if provenance.length}<p>Imported from {provenance.map(p=>p.source).join(', ')}</p>{/if}
    </article>
  </section>
  <section class="imports">
    <h2>Import or restore</h2>
    <p>Import a Lightnote JSON export or a normalized array of entries. Restore a backup into a new, empty database only.</p>
    <p>Browser files are limited to 60 MiB. For a larger backup, stop Lightnote and run this command with your backup and a new database path:</p>
    <code>{restoreCommand}</code>
    <p>Then restart with <code>LIGHTNOTE_DB</code> set to that new database path. See LOCAL_STORAGE.md for an example.</p>
    <label>Source name<input bind:value={source}/></label>
    <label>JSON file<input type="file" accept=".json,application/json" onchange={e=>file=e.currentTarget.files?.[0]}/></label>
    <div class="row"><button onclick={()=>importFile()} disabled={busy||!file}>Import entries</button><button onclick={()=>importFile(true)} disabled={busy||!file}>Restore backup</button></div>
  </section>
  <p role="status" aria-live="polite">{busy?'Working…':status}</p>
</main>
<style>
  :global(body){margin:0;background:#17191c;color:#e7e4dd;font:15px system-ui,sans-serif;color-scheme:dark}
  main{max-width:1080px;margin:auto;padding:28px} header,.row{display:flex;align-items:center;gap:10px;justify-content:space-between}h1{font-size:30px;font-weight:600;letter-spacing:-1px;margin:0}p,small,span{color:#a6a9ac}h2{font-size:19px;margin:0}
  .workspace{display:grid;grid-template-columns:minmax(230px,1fr) 2fr;gap:24px;align-items:start}aside,article,.imports{background:#22252a;border:1px solid #363a40;border-radius:14px;padding:18px;display:grid;gap:12px}.imports{margin-top:24px}
  button,input,textarea{font:inherit;color:inherit;border:1px solid #494e54;border-radius:8px;padding:10px;background:#292d32}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}.primary{background:#d0c2a4;color:#181a1d;border-color:#d0c2a4;font-weight:600}.entry{text-align:left;display:grid;gap:5px;overflow:hidden}.entry.active{border-color:#d0c2a4}.entry span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.row input{min-width:0;width:100%}label{display:grid;gap:6px;color:#c9c9c8}textarea{resize:vertical;line-height:1.65}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid #d0c2a4}
  p[role="status"]{min-height:1.5em;overflow-wrap:anywhere}.imports code{overflow-wrap:anywhere}
  @media(max-width:700px){main{padding:15px}.workspace{grid-template-columns:1fr}}
</style>
