export interface JournalEntry {
  id: string;
  title: string;
  text: string;
  created: number;
  updated: number;
  tags: string[];
  prompt: string;
}
export type EntryInput = Pick<JournalEntry, 'text'> & Partial<Omit<JournalEntry, 'text'>>;
export interface ImportBatch { source: string; filename?: string; entries: EntryInput[] }
export interface ImportResult { batchId: string; inserted: number; duplicates: number; conflicts: number }
export interface ImportBatchRecord {
  id: string; source: string; filename: string; imported_at: number;
  inserted: number; duplicates: number; conflicts: number;
}
export interface OriginRecord { source: string; external_id: string; batch_id: string; entry_id: string; raw: unknown }
export interface JournalBackup {
  format: 'lightnote-local'; version: 1; exportedAt: number;
  entries: JournalEntry[]; batches: ImportBatchRecord[]; origins: OriginRecord[];
}
/** Synchronous storage contract for this milestone; an asynchronous adapter will require an async API boundary. */
export interface JournalStorage {
  list(query?: string, limit?: number, offset?: number): JournalEntry[];
  get(id: string): JournalEntry | undefined;
  create(input: EntryInput): JournalEntry;
  update(id: string, patch: Partial<EntryInput>): JournalEntry;
  delete(id: string): boolean;
  importEntries(batch: ImportBatch): ImportResult;
  provenance(id: string): Omit<OriginRecord, 'entry_id'>[];
  backup(): JournalBackup;
  restore(snapshot: JournalBackup): { restored: number };
  close(): void;
}
