/** Local 30-day trash for deleted notes.
 *
 *  Backed by IndexedDB (like the vault) so a deleted note that contains a lot
 *  of text or image references can still be restored. The previous version
 *  kept the whole trash in localStorage, where a couple of large notes made
 *  deletion fail with a quota error.
 */
import type { Note } from './vaultTypes';
import { openDatabase, getAll, putOne, deleteKeys, type StoreSpec } from './idb';
import { createWriteQueue } from './cloudSync';
import { reportStorageFailure } from './localPersistence';

export interface TrashEntry { note: Note; deletedAt: number }
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DB_NAME = 'uninote_trash_db';
const STORE = 'trash';
const STORES: StoreSpec[] = [{ name: STORE, keyPath: 'key' }];

interface TrashRecord extends TrashEntry { key: string; scope: string; id: string }

const memory = new Map<string, TrashEntry[]>();
const queue = createWriteQueue();
let db: Promise<IDBDatabase | null> | null = null;
let hydration: Promise<void> | null = null;

const scopeOf = (uid?: string | null) => uid || 'guest';
const key = (uid: string | null | undefined, id: string) => `${scopeOf(uid)}|${id}`;

const database = () => {
  if (!db) db = openDatabase(DB_NAME, 1, STORES).catch(() => null);
  return db;
};

/** Load the trash once at boot. Falls back to the old localStorage JSON. */
export function hydrateTrash(): Promise<void> {
  if (hydration) return hydration;
  hydration = (async () => {
    const handle = await database();
    if (handle) {
      const records = await getAll<TrashRecord>(handle, STORE).catch(() => []);
      for (const record of records) {
        const list = memory.get(record.scope) || [];
        list.push({ note: record.note, deletedAt: record.deletedAt });
        memory.set(record.scope, list);
      }
    }
    // One-time migration from the old localStorage trash (per account).
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const storageKey = localStorage.key(i);
        if (!storageKey?.startsWith('uninote_trash_')) continue;
        const scope = storageKey.slice('uninote_trash_'.length);
        const parsed = JSON.parse(localStorage.getItem(storageKey) || '[]');
        if (!Array.isArray(parsed)) continue;
        for (const entry of parsed) {
          if (entry?.note?.id && typeof entry.deletedAt === 'number' && !(memory.get(scope) || []).some(item => item.note.id === entry.note.id)) {
            addToTrash(scope === 'guest' ? null : scope, entry.note, entry.deletedAt);
          }
        }
        localStorage.removeItem(storageKey);
      }
    } catch { /* an unreadable legacy entry is not worth blocking startup */ }
  })();
  return hydration;
}

/** Every trash entry in this browser, across all accounts and Guest. */
export function listAllTrash(now = Date.now()): TrashEntry[] {
  const out: TrashEntry[] = [];
  for (const scope of memory.keys()) {
    for (const entry of listTrash(scope === 'guest' ? null : scope, now)) out.push(entry);
  }
  return out;
}

export function listTrash(uid?: string | null, now = Date.now()): TrashEntry[] {
  const scope = scopeOf(uid);
  const entries = memory.get(scope) || [];
  const fresh = entries.filter(entry => entry && typeof entry.deletedAt === 'number' && now - entry.deletedAt < RETENTION_MS && entry.note && typeof entry.note.id === 'string');
  const expired = entries.filter(entry => !fresh.includes(entry));
  if (expired.length) {
    memory.set(scope, fresh);
    void queue(`${scope}/prune`, async () => {
      const handle = await database();
      if (handle) await deleteKeys(handle, STORE, expired.map(entry => key(uid, entry.note.id)));
    }).catch(() => undefined);
  }
  return fresh.map(entry => ({ note: entry.note, deletedAt: entry.deletedAt }));
}

function persist(uid: string | null | undefined, entry: TrashEntry | null, id?: string): void {
  const scope = scopeOf(uid);
  void queue(`${scope}/${id || entry?.note.id}`, async () => {
    const handle = await database();
    if (!handle) return;
    if (entry) await putOne(handle, STORE, { key: key(uid, entry.note.id), scope, id: entry.note.id, ...entry } satisfies TrashRecord);
    else if (id) await deleteKeys(handle, STORE, [key(uid, id)]);
  }).catch(error => {
    console.error('Trash write failed:', error);
    reportStorageFailure('A deleted note could not be written to the trash. It is still recoverable from a backup.');
  });
}

export function addToTrash(uid: string | null | undefined, note: Note, now = Date.now()): boolean {
  const scope = scopeOf(uid);
  const entries = (memory.get(scope) || []).filter(entry => entry.note.id !== note.id);
  const entry = { note: structuredClone(note), deletedAt: now };
  memory.set(scope, [entry, ...entries]);
  persist(uid, entry);
  return true;
}

export function removeFromTrash(uid: string | null | undefined, noteId: string, now = Date.now()): TrashEntry[] {
  const scope = scopeOf(uid);
  const entries = listTrash(uid, now).filter(entry => entry.note.id !== noteId);
  memory.set(scope, entries);
  persist(uid, null, noteId);
  return entries;
}

/** Take an entry out of the trash for restoration (caller re-saves the note). */
export function takeFromTrash(uid: string | null | undefined, noteId: string, now = Date.now()): TrashEntry | null {
  const scope = scopeOf(uid);
  const entries = listTrash(uid, now);
  const entry = entries.find(item => item.note.id === noteId) || null;
  if (entry) {
    memory.set(scope, entries.filter(item => item.note.id !== noteId));
    persist(uid, null, noteId);
  }
  return entry;
}
