/** Browser-local vault: the primary, always-available store for notes,
 *  folders and tombstones.
 *
 *  Design goals (these are the fixes for the previous localStorage/Firestore
 *  limits):
 *   - No 5 MB quota: notes live in IndexedDB, one record per note, so saving a
 *     note rewrites only that note — not the whole vault (localStorage did the
 *     latter on every keystroke save and silently failed once large images
 *     pushed the JSON past quota).
 *   - Synchronous reads for the UI: the vault is hydrated once at boot into a
 *     memory mirror, then reads are instant regardless of vault size.
 *   - Durable writes: every change is queued to IndexedDB immediately and can
 *     be flushed on demand or on page hide.
 *   - One-time migration from the old `uninote_*` localStorage keys.
 */
import { openDatabase, getAll, deleteKeys, putAll, requestPersistentStorage, type StoreSpec } from './idb';
import { createWriteQueue } from './cloudSync';
import { reportStorageFailure } from './localPersistence';
import { scheduleDeviceMirror } from './deviceFolder';
import { DEMO_FOLDERS, DEMO_NOTES } from '../demoSeed';
import { GUEST_SCOPE, scopeFor, versionOf, type Folder, type Note, type VaultScope } from './vaultTypes';

const DB_NAME = 'uninote_vault_db';
const DB_VERSION = 1;
const NOTES = 'notes';
const FOLDERS = 'folders';
const META = 'meta';

const STORES: StoreSpec[] = [
  { name: NOTES, keyPath: 'pk', indexes: [{ name: 'scope', keyPath: 'scope' }] },
  { name: FOLDERS, keyPath: 'pk', indexes: [{ name: 'scope', keyPath: 'scope' }] },
  { name: META, keyPath: 'key' },
];

interface NoteRecord { pk: string; scope: string; id: string; updatedAt: number; data: Note }
interface FolderRecord { pk: string; scope: string; id: string; updatedAt: number; data: Folder }
interface Snapshot { notes: Note[]; folders: Folder[] }

const memory = new Map<string, Snapshot>();
const listeners = new Set<() => void>();
const persistQueue = createWriteQueue();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let hydration: Promise<void> | null = null;
let pendingWrites = 0;
let persistentRequested = false;

const pk = (scope: string, id: string) => `${scope}|${id}`;
const snapshotOf = (scope: string): Snapshot => memory.get(scope) || { notes: [], folders: [] };

function emit() { listeners.forEach(listener => { try { listener(); } catch { /* never break a write */ } }); }

export const subscribeVault = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const getVaultRevision = () => revision;
let revision = 0;

function database(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = openDatabase(DB_NAME, DB_VERSION, STORES).catch(error => {
      console.warn('Local vault unavailable (falling back to memory + localStorage):', error);
      reportStorageFailure('This browser refused its local database (private mode or blocked storage). Notes are kept in this tab and mirrored to the old storage keys; export a backup.');
      return null;
    });
  }
  return dbPromise;
}

/* ------------------------------------------------------------------ reads */

export const readNotes = (scopeOrUser?: string | null): Note[] => snapshotOf(scopeFor(scopeOrUser)).notes.slice();
export const readFolders = (scopeOrUser?: string | null): Folder[] => snapshotOf(scopeFor(scopeOrUser)).folders.slice();

export const listVaultScopes = (): string[] => [...memory.keys()];

export const countNotes = (scopeOrUser?: string | null): number => snapshotOf(scopeOrUser ? scopeFor(scopeOrUser) : GUEST_SCOPE).notes.length;

export function readMeta(key: string): string | null {
  try { return localStorage.getItem(`uninote_meta_${key}`); } catch { return null; }
}
export function writeMeta(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(`uninote_meta_${key}`);
    else localStorage.setItem(`uninote_meta_${key}`, value);
  } catch { /* meta is only an optimisation; its loss never loses notes */ }
}

/* ----------------------------------------------------------------- writes */

function fallbackWrite(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch {
    reportStorageFailure('Browser storage is full. Export a backup and free some space; the latest changes are kept in this tab.');
  }
}

function applySnapshot(scope: string, kind: 'notes' | 'folders', items: any[]): void {
  const current = snapshotOf(scope);
  const next: Snapshot = kind === 'notes'
    ? { notes: items as Note[], folders: current.folders }
    : { notes: current.notes, folders: items as Folder[] };
  memory.set(scope, next);
  revision++;
  emit();
  scheduleDeviceMirror(scope);
}

function queuePersist(scope: string, kind: 'notes' | 'folders', previous: any[], next: any[]): void {
  const previousById = new Map<string, any>(previous.map(item => [item.id, item]));
  const puts: any[] = [];
  for (const item of next) {
    const old = previousById.get(item.id);
    previousById.delete(item.id);
    if (old === item) continue;
    if (old && versionOf(old) === versionOf(item)) {
      // Same version but possibly different payload (e.g. a storage upgrade):
      // compare cheaply by reference first, then by JSON for the single item.
      try { if (JSON.stringify(old) === JSON.stringify(item)) continue; } catch { /* write anyway */ }
    }
    puts.push({
      pk: pk(scope, item.id), scope, id: item.id, updatedAt: versionOf(item),
      data: kind === 'notes' ? stripRuntimeFields(item) : item,
    });
  }
  const removals = [...previousById.keys()].map(id => pk(scope, id));

  pendingWrites++;
  void persistQueue(`${scope}/${kind}`, async () => {
    const db = await database();
    if (!db) {
      const legacyKey = kind === 'notes'
        ? (scope === GUEST_SCOPE ? 'uninote_guest_notes' : `uninote_notes_${scope}`)
        : (scope === GUEST_SCOPE ? 'uninote_guest_folders' : `uninote_folders_${scope}`);
      fallbackWrite(legacyKey, JSON.stringify(next));
      return;
    }
    if (puts.length) await putAll(db, kind, puts);
    if (removals.length) await deleteKeys(db, kind, removals);
  }).catch(error => {
    console.error('Vault write failed:', error);
    reportStorageFailure('A note could not be written to the browser database. It is still in this tab — export a backup before closing.');
  }).finally(() => {
    pendingWrites--;
    if (pendingWrites === 0) emit();
  });
}

/** Runtime-only flags cannot be stored meaningfully (IndexedDB would keep
 *  them, but they describe a pending cloud state, not content). */
function stripRuntimeFields(note: Note): Note {
  const { ...rest } = note;
  return rest;
}

export function writeNotes(scopeOrUser: string | null | undefined, notes: Note[]): boolean {
  const scope = scopeFor(scopeOrUser);
  const previous = snapshotOf(scope).notes;
  applySnapshot(scope, 'notes', notes);
  queuePersist(scope, 'notes', previous, notes);
  return true;
}

export function writeFolders(scopeOrUser: string | null | undefined, folders: Folder[]): boolean {
  const scope = scopeFor(scopeOrUser);
  const previous = snapshotOf(scope).folders;
  applySnapshot(scope, 'folders', folders);
  queuePersist(scope, 'folders', previous, folders);
  return true;
}

/** Upsert one note without rebuilding the whole array identity. */
export function upsertNote(scopeOrUser: string | null | undefined, note: Note): void {
  const scope = scopeFor(scopeOrUser);
  const current = snapshotOf(scope).notes;
  const index = current.findIndex(item => item.id === note.id);
  const next = index >= 0 ? current.map((item, i) => (i === index ? note : item)) : [note, ...current];
  writeNotes(scope, next);
}

/** Permanently remove a note record (used by "delete forever" + imports). */
export function removeNote(scopeOrUser: string | null | undefined, id: string): void {
  const scope = scopeFor(scopeOrUser);
  writeNotes(scope, snapshotOf(scope).notes.filter(note => note.id !== id));
}

export async function flushVaultWrites(): Promise<void> {
  // The queue exposes no drain; enqueueing a no-op waits for everything ahead.
  await persistQueue('flush', async () => undefined);
  while (pendingWrites > 0) await new Promise(resolve => setTimeout(resolve, 20));
}

export const vaultPendingWrites = () => pendingWrites;

/* -------------------------------------------------------------- hydration */

interface LegacyData { notes: Note[]; folders: Folder[] }

function migrateLegacyLocalStorage(): Map<string, LegacyData> {
  const migrated = new Map<string, LegacyData>();
  if (readMeta('legacy_migrated') === '1') return migrated;
  const scopeForLegacyKey = (key: string, prefix: string): string | null => {
    if (key === `${prefix}guest_notes` || key === `${prefix}guest_folders`) return GUEST_SCOPE;
    const match = key.match(new RegExp(`^${prefix}(?:notes|folders)_(.+)$`));
    return match ? match[1] : null;
  };
  const readArray = (key: string): any[] | null => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
  };
  const noteSources: { scope: string; items: any[] }[] = [];
  const folderSources: { scope: string; items: any[] }[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    const scope = scopeForLegacyKey(key, 'uninote_');
    if (!scope) continue;
    const isNotes = key.includes('notes');
    const items = readArray(key);
    if (!items) continue;
    (isNotes ? noteSources : folderSources).push({ scope, items });
  }
  for (const source of noteSources) {
    const entry = migrated.get(source.scope) || { notes: [], folders: [] };
    entry.notes = source.items as Note[];
    migrated.set(source.scope, entry);
  }
  for (const source of folderSources) {
    const entry = migrated.get(source.scope) || { notes: [], folders: [] };
    entry.folders = source.items as Folder[];
    migrated.set(source.scope, entry);
  }
  return migrated;
}

function seedGuestVault(): void {
  if (readMeta('guest_seeded') === '1') return;
  writeMeta('guest_seeded', '1');
  writeFolders(GUEST_SCOPE, DEMO_FOLDERS);
  writeNotes(GUEST_SCOPE, DEMO_NOTES);
}

/** Hydrate every scope once at boot so the synchronous UI reads work. */
export function hydrateLocalVault(): Promise<void> {
  if (hydration) return hydration;
  hydration = (async () => {
    if (!persistentRequested) {
      persistentRequested = true;
      void requestPersistentStorage();
    }
    const db = await database();
    const legacy = migrateLegacyLocalStorage();

    let readFailed = false;
    if (db) {
      try {
        const [noteRecords, folderRecords] = await Promise.all([
          getAll<NoteRecord>(db, NOTES),
          getAll<FolderRecord>(db, FOLDERS),
        ]);
        for (const record of noteRecords) {
          const entry = memory.get(record.scope) || { notes: [], folders: [] };
          entry.notes.push(record.data);
          memory.set(record.scope, entry);
        }
        for (const record of folderRecords) {
          const entry = memory.get(record.scope) || { notes: [], folders: [] };
          entry.folders.push(record.data);
          memory.set(record.scope, entry);
        }
      } catch (error) {
        // Treat the vault as unknown, not empty: seeding demo notes or merging
        // legacy keys now would mix invented content into real notes that are
        // still on disk, and every read would look like the notes were gone.
        readFailed = true;
        console.warn('Could not read the local vault:', error);
        reportStorageFailure('This browser could not read its saved notes just now. Nothing was deleted — reload the page before editing.');
      }
    }

    // Merge any legacy localStorage data that is not in IndexedDB yet.
    for (const [scope, data] of legacy) {
      if (readFailed) break;
      const existing = snapshotOf(scope);
      if (existing.notes.length || existing.folders.length) continue;
      if (data.notes.length || data.folders.length) {
        writeNotes(scope, data.notes);
        writeFolders(scope, data.folders);
      }
    }

    if (!readFailed && !snapshotOf(GUEST_SCOPE).notes.length && !snapshotOf(GUEST_SCOPE).folders.length) seedGuestVault();
    if (!readFailed && legacy.size && readMeta('legacy_migrated') !== '1') {
      await flushVaultWrites();
      // The values are now in IndexedDB; drop the quota-hungry copies.
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && /^uninote_(guest_)?(notes|folders)/.test(key)) localStorage.removeItem(key);
        }
      } catch { /* nothing to clean */ }
      writeMeta('legacy_migrated', '1');
    }
    revision++;
    emit();
    await flushVaultWrites();
  })();
  return hydration;
}
