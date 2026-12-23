import { json } from '@sveltejs/kit';
import { SQLiteJournal, InputError } from '$lib/server/local/storage.mjs';
import { env } from '$env/dynamic/private';

/** @type {import('$lib/server/local/contract').JournalStorage | undefined} */
let archive;
const origin = 'http://127.0.0.1:4174';
const response = (data,status=200) => json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
/** @type {import('./$types').RequestHandler} */
export async function POST({request,url}) {
  // No cross-origin access, even via DNS rebinding or HTML form posts.
  if (url.origin !== origin || request.headers.get('host') !== '127.0.0.1:4174' ||
      request.headers.get('origin') !== origin || request.headers.get('x-lightnote-local') !== '1' ||
      !request.headers.get('content-type')?.startsWith('application/json'))
    return response({error:'Local requests only'},403);
  if (env.LIGHTNOTE_LOCAL !== '1' || !env.LIGHTNOTE_DB) return response({error:'Use the local launcher'},503);
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object') return response({error:'Invalid request'},400);
    archive ??= new SQLiteJournal(env.LIGHTNOTE_DB);
    switch(body.action) {
      case 'list': return response(archive.list(body.query ?? '',body.limit ?? 100,body.offset ?? 0));
      case 'create': return response(archive.create(body.entry),201);
      case 'update': return response(archive.update(body.id,body.entry));
      case 'delete': return response({deleted:archive.delete(body.id)});
      case 'provenance': return response(archive.provenance(body.id));
      case 'import': return response(archive.importEntries(body.batch));
      case 'backup': return response(archive.backup());
      case 'restore': return response(archive.restore(body.backup));
      default: return response({error:'Unknown action'},400);
    }
  } catch(e) {
    if (e instanceof InputError || e instanceof SyntaxError) return response({error:e instanceof InputError ? e.message : 'Invalid JSON'},400);
    // Never log SQL, request bodies, journal fragments or raw SQLite errors.
    return response({error:'Local archive operation failed; no partial import or restore was committed'},500);
  }
}
