// Explicit local-only launcher. Never expose the unauthenticated archive to a LAN.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { homedir, platform } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const action = process.argv[2];
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('Lightnote local requires Node.js 24+.');
  process.exit(1);
}
if (!['dev','build','start'].includes(action)) process.exit(1);
const defaultDir = platform() === 'darwin' ? resolve(homedir(),'Library/Application Support/Lightnote') : resolve(homedir(),'.local/share/lightnote');
const env = {...process.env, LIGHTNOTE_LOCAL:'1', HOST:'127.0.0.1', PORT:'4174', ORIGIN:'http://127.0.0.1:4174',
  LIGHTNOTE_DB:resolve(process.env.LIGHTNOTE_DB || resolve(defaultDir,'journal.sqlite')), BODY_SIZE_LIMIT:'64M'};
const args = action === 'start' ? ['build-local/index.js'] :
  ['node_modules/vite/bin/vite.js', action, ...(action === 'dev' ? ['--host','127.0.0.1','--port','4174','--strictPort'] : [])];
const child = spawn(process.execPath,args,{cwd:root,env,stdio:'inherit'});
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>child.kill(signal));
child.on('exit',(code)=>process.exit(code ?? 1));
