# Local SQLite milestone (experimental)

## Run on your Mac

Requires Node.js 24+ (built-in `node:sqlite`, including FTS5). Install Node from
nodejs.org or your preferred version manager, then:

```sh
git checkout local-sqlite-milestone
npm ci
npm run local:build
npm run local:start
```

Open **http://127.0.0.1:4174** (not localhost). Stop with Ctrl+C. For development:
`npm run local:dev`. Local mode uses a separate SvelteKit route tree and the
Node adapter; the existing Vercel/cloud application remains the default for
`npm run dev` and `npm run build`. It does not initialize legacy Supabase
auth, load cloud settings or import the LLM module. No account or API keys
are required. No cloud data is migrated automatically.

The default file on macOS is
`~/Library/Application Support/Lightnote/journal.sqlite`
(Linux: `~/.local/share/lightnote/journal.sqlite`). Use an absolute path to
override it:

```sh
LIGHTNOTE_DB="$HOME/Lightnote-test/journal.sqlite" npm run local:start
```

The launcher binds to 127.0.0.1 only, refuses an occupied development port,
and the API checks Host, Origin and a custom header. Do not expose this
unauthenticated single-user app through a reverse proxy, tunnel or LAN.
This protects against normal cross-origin browser requests, not malicious
software running as you. Database creation uses mode 0600 and creates new
directories with mode 0700. **SQLite and downloaded backups are not encrypted**;
enable FileVault and store backup files securely. Be careful with cloud-synced
folders. No journaling data should be committed to Git.

## Storage contract

`SQLiteJournal` in `src/lib/server/local/storage.mjs` implements list/search,
get/create/update/delete, importEntries, provenance, backup and restore.
The API uses that contract, not SQL in the UI. Future storage adapters can
implement the same operations; sync/auth are not implemented. The schema
is versioned via PRAGMA user_version, migrated transactionally and rejects
newer versions. WAL, FULL synchronous, foreign keys and FTS5 triggers
provide durable writes, referential integrity and indexed search.

The local UI is intentionally minimal: editor, date, tags, search with
pagination, and JSON import/export. The existing polished editor, analytics,
settings and cloud UI are not ported yet. Local mode has no AI functionality.
The existing cloud routes still retain their old AI functionality when run
separately; do not use those routes to process private journals during testing.

## Import format

The first importer accepts an array from Lightnote's JSON export (or equivalent
normalized data). Use a stable source name for repeated exports from the same
account/library. Every entry requires exact original text and an integer epoch
millisecond creation date. Optional fields: id (string), updated, title, tags
(array of strings), prompt. For example (synthetic):

```json
[
  {
    "id": "example-1",
    "text": "A fictional walk by a lake.",
    "created": 1556712000000,
    "updated": 1556712000000,
    "tags": ["walk"]
  }
]
```

Original entry JSON is retained separately as provenance, including fields
not shown by the new UI. The transaction either imports the whole valid batch
or rolls back; no local or remote original file is deleted. Matching source +
external ID is a duplicate; if its text/date has changed, it is counted as a
conflict and never overwrites the saved entry. If no external ID exists, a
content/date fingerprint becomes its identity. Exact same text and creation
timestamp across sources share one entry, retaining both source records.
Different timestamps or text are intentionally distinct. Editing an entry
does not change the preserved source JSON. Deleting an entry removes its
source records too; importing its original archive again can recreate it.

Batch reports include counts for new entries, duplicates and conflicts.
Conflict resolution UI, import preview, timezone inference, original export
file retention, attachment handling and format-specific adapters (ENEX,
Apple Journal, Apple Notes, Google Docs, Penzu, DailyBean) are future work.
The input cap is 20,000 entries per batch, 2 million characters per text,
60 MiB per UI import file, and 64 MiB per production API request. Large archives
need splitting before importing. No data from other apps was read in testing.

## Back up and restore

Use **Back up** to download versioned JSON containing entries, import batch
history and source records in a single consistent snapshot. Protect this file:
it contains the original personal text and metadata. Backup does not include
attachments or AI data other than legacy fields embedded in original imported
JSON. Backups are manual; automatic scheduling is not yet implemented.

Restore only into an empty, separate SQLite database. Stop the app, choose
a new path (see example above), start it and use **Restore backup** for
backups up to 60 MiB. Larger backups are valid and must be restored directly
from disk, bypassing the browser and HTTP size limits. Stop Lightnote, then
from the repository directory run (replace both paths with your own):

```sh
npm run local:restore -- "$HOME/Downloads/lightnote-backup.json" "$HOME/Lightnote-restored/journal.sqlite"
LIGHTNOTE_DB="$HOME/Lightnote-restored/journal.sqlite" npm run local:start
```

The command requires a **new, nonexistent** destination path (not an empty
existing file). It creates a private staging database beside the destination,
validates and restores transactionally, closes SQLite, then publishes the
result without replacing any existing database. It never contacts the cloud
or modifies the source backup. Invalid backups leave no new archive at the
destination. The direct restore reads the backup into memory; very large
archives still require sufficient RAM and disk space. Verify the restored
archive and keep the original backup and database until satisfied.
Do not copy the SQLite file while the process is running without accounting
for its WAL; use the logical backup instead. A delete is not secure erasure
of SQLite pages, backups or source files.

## Validation

```sh
npm run test:local       # synthetic SQLite storage tests
npm run test:local:http  # production build + loopback HTTP smoke test
```

HTTP smoke test requires port 4174 to be free. The large-backup test imports
thousands of synthetic entries, downloads a backup exceeding the browser/API
caps, restores it directly, and checks data, provenance and search. Tests create
and clean up
temporary databases; no credentials, Supabase or actual journal data used.
The new branch is excluded from automatic Vercel deployment; do not merge
or deploy it yet. Test on your own Mac with synthetic files before entrusting
real journals to this experimental version.

Optional browser interaction coverage: set `CHROMIUM_PATH` to an installed
Chromium executable and run `npm run test:local:http`. This additionally tests
the editor, reload, import, duplicate detection, both small and large backup
downloads, the large-restore guidance, and observes browser requests for
off-origin traffic. Verified in Linux headless Chromium; macOS validation is
still pending.
