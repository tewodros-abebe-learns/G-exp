/** Device-folder storage: mirrors the local vault into a folder the user
 *  picks on the phone (File System Access API) or into the browser's private
 *  origin filesystem (OPFS) when the platform has no folder picker.
 *
 *  Every note is written as a small JSON file and every image as a binary
 *  file, so the vault is a normal folder the user can back up, copy to a PC
 *  or restore from — no proprietary database, no size limit tied to a single
 *  JSON blob.
 */
import { openDatabase, getOne, putOne, deleteKeys, type StoreSpec } from './idb';
import { getLocalMediaBlob, registerLocalBlob } from '../utils/mediaStore';
import { getMediaReferences } from './mediaPromotion';
import type { Folder, Note } from './vaultTypes';
import { versionOf } from './vaultTypes';

const DB_NAME = 'uninote_device_db';
const HANDLES = 'handles';
const STORES: StoreSpec[] = [{ name: HANDLES, keyPath: 'key' }];

export type DeviceMode = 'folder' | 'opfs' | null;
export type DevicePermission = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface DeviceState {
  mode: DeviceMode;
  name: string;
  permission: DevicePermission;
  syncing: boolean;
  lastSync: number | null;
  files: number;
  bytes: number;
  error: string | null;
  supported: { folderPicker: boolean; opfs: boolean };
}

export interface DeviceBackupInfo {
  scope: string;
  label: string;
  exportedAt: number;
  noteCount: number;
  folderCount: number;
}

type ScopeSnapshot = { notes: Note[]; folders: Folder[] };

const listeners = new Set<() => void>();
let source: ((scope: string) => ScopeSnapshot) | null = null;
let activeScope = 'guest';
let state: DeviceState = {
  mode: null,
  name: '',
  permission: 'prompt',
  syncing: false,
  lastSync: null,
  files: 0,
  bytes: 0,
  error: null,
  supported: { folderPicker: supportsFolderPicker(), opfs: supportsOpfs() },
};

const mediaMirrored = new Map<string, Set<string>>();
const writtenStamps = new Map<string, Map<string, string>>();
let existingNoteCount = -1;
const noteFileNames = new Map<string, Map<string, string>>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncRunning: Promise<void> | null = null;
let syncAgain = false;
let lastPruneAt = 0;

const emit = () => listeners.forEach(listener => { try { listener(); } catch { /* noop */ } });

export const subscribeDeviceStorage = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const getDeviceState = (): DeviceState => ({ ...state, supported: { ...state.supported } });

export function supportsFolderPicker(): boolean {
  return typeof window !== 'undefined' && typeof (window as any).showDirectoryPicker === 'function';
}

export function supportsOpfs(): boolean {
  return typeof navigator !== 'undefined' && typeof (navigator as any).storage?.getDirectory === 'function';
}

export function registerVaultSource(reader: (scope: string) => ScopeSnapshot): void {
  source = reader;
}

export function setDeviceScope(scope: string): void {
  if (activeScope === scope) return;
  activeScope = scope;
  mediaMirrored.delete(scope);
  noteFileNames.delete(scope);
  scheduleDeviceMirror(scope, 0);
}

const scopeDirName = (scope: string) => (scope === 'guest' ? 'local-vault' : `account-${scope.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`);

async function handleDatabase(): Promise<IDBDatabase | null> {
  try { return await openDatabase(DB_NAME, 1, STORES); } catch { return null; }
}

interface StoredHandle { key: string; kind: 'folder' | 'opfs'; name: string; handle: FileSystemDirectoryHandle }

async function storeHandle(record: StoredHandle | null): Promise<void> {
  const db = await handleDatabase();
  if (!db) return;
  if (record) await putOne(db, HANDLES, record);
  else await deleteKeys(db, HANDLES, ['vault']);
}

async function readHandle(): Promise<StoredHandle | undefined> {
  const db = await handleDatabase();
  if (!db) return undefined;
  return getOne<StoredHandle>(db, HANDLES, 'vault');
}

async function resolveRoot(): Promise<FileSystemDirectoryHandle | null> {
  const stored = await readHandle();
  if (!stored) return null;
  if (stored.kind === 'opfs') {
    if (!supportsOpfs()) return null;
    return (navigator as any).storage.getDirectory();
  }
  return stored.handle;
}

async function permissionOf(handle: FileSystemDirectoryHandle, mode: 'readwrite' | 'read'): Promise<DevicePermission> {
  const api = handle as any;
  if (typeof api.queryPermission !== 'function') return 'granted';
  return api.queryPermission({ mode });
}

/** Turn on the private on-device copy automatically when the platform has no
 *  folder picker (Android/iOS browsers): the reader asked for notes that truly
 *  live on the phone, so this must not depend on finding a hidden button. */
async function autoEnablePrivateStorage(): Promise<boolean> {
  if (!supportsOpfs() || readMetaOnce('uninote_device_optout') === '1') return false;
  try {
    const root: FileSystemDirectoryHandle = await (navigator as any).storage.getDirectory();
    await storeHandle({ key: 'vault', kind: 'opfs', name: 'This phone', handle: root });
    state = { ...state, mode: 'opfs', name: 'This phone', permission: 'granted', error: null };
    emit();
    return true;
  } catch { return false; }
}

function readMetaOnce(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

/** Load persisted device-folder state at boot (never prompts the user). */
export async function initDeviceStorage(): Promise<void> {
  let stored = await readHandle();
  if (!stored) {
    const enabled = await autoEnablePrivateStorage();
    if (!enabled) { emit(); return; }
    stored = await readHandle();
    if (!stored) { emit(); return; }
  }
  state.mode = stored.kind;
  state.name = stored.name;
  state.permission = stored.kind === 'opfs' ? 'granted' : await permissionOf(stored.handle, 'readwrite');
  state.lastSync = Number(localStorage.getItem('uninote_device_last_sync') || 0) || null;
  emit();
  if (state.permission === 'granted') void syncDeviceVault();
}

/** Let the user pick a folder on the device. Must run inside a user gesture. */
export async function chooseDeviceFolder(): Promise<DeviceState> {
  if (!supportsFolderPicker()) {
    throw new Error('This browser cannot open a system folder picker. Use "Device storage (private)" instead — your notes are still stored as files on the device.');
  }
  const handle: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
    id: 'uninote-vault',
    mode: 'readwrite',
    startIn: 'documents',
  });
  state = { ...state, mode: 'folder', name: handle.name, permission: await permissionOf(handle, 'readwrite'), error: null };
  try { localStorage.removeItem('uninote_device_optout'); } catch { /* optional */ }
  await storeHandle({ key: 'vault', kind: 'folder', name: handle.name, handle });
  emit();
  await syncDeviceVault();
  return getDeviceState();
}

/** Fallback for Android/iOS: the browser's private, persistent origin folder. */
export async function usePrivateDeviceStorage(): Promise<DeviceState> {
  if (!supportsOpfs()) throw new Error('This browser has no persistent device storage. Export backups instead.');
  const root: FileSystemDirectoryHandle = await (navigator as any).storage.getDirectory();
  state = { ...state, mode: 'opfs', name: 'This phone', permission: 'granted', error: null };
  try { localStorage.removeItem('uninote_device_optout'); } catch { /* optional */ }
  await storeHandle({ key: 'vault', kind: 'opfs', name: state.name, handle: root });
  emit();
  await syncDeviceVault();
  return getDeviceState();
}

export async function reconnectDeviceFolder(): Promise<DeviceState> {
  const stored = await readHandle();
  if (!stored) return getDeviceState();
  if (stored.kind === 'folder') {
    const api = stored.handle as any;
    if (typeof api.requestPermission === 'function') {
      const permission = await api.requestPermission({ mode: 'readwrite' });
      state = { ...state, permission };
    }
  } else {
    state = { ...state, permission: 'granted' };
  }
  emit();
  if (state.permission === 'granted') await syncDeviceVault();
  return getDeviceState();
}

export async function disconnectDeviceFolder(): Promise<void> {
  try { localStorage.setItem('uninote_device_optout', '1'); } catch { /* optional */ }
  await storeHandle(null);
  mediaMirrored.clear();
  noteFileNames.clear();
  state = { ...state, mode: null, name: '', permission: 'prompt', lastSync: null, files: 0, bytes: 0, error: null };
  emit();
}

async function scopedDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const stored = await readHandle();
  const root = await resolveRoot();
  if (!stored || !root) return null;
  const label = stored.kind === 'folder' ? 'Uni.Note' : 'UniNote';
  const backup = await root.getDirectoryHandle(label, { create: true });
  return backup.getDirectoryHandle(scopeDirName(activeScope), { create: true });
}

const safeName = (title: string) => (title || 'Untitled').replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Untitled';

async function writeFile(dir: FileSystemDirectoryHandle, name: string, contents: Blob | string): Promise<void> {
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await (file as any).createWritable();
  try {
    await writable.write(contents as any);
  } finally {
    await writable.close();
  }
}

async function listNames(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  const iterator = (dir as any).keys?.();
  if (!iterator) return names;
  for await (const name of iterator) names.push(String(name));
  return names;
}

export function scheduleDeviceMirror(_scope?: string, delay = 1200): void {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncTimer = null; void syncDeviceVault(); }, delay);
}

/** Write the active vault to the device folder. Safe to call repeatedly. */
export function syncDeviceVault(): Promise<void> {
  if (syncRunning) { syncAgain = true; return syncRunning; }
  syncRunning = (async () => {
    const stored = await readHandle();
    if (!stored || !source) return;
    if (stored.kind === 'folder' && state.permission !== 'granted') {
      state = { ...state, permission: await permissionOf(stored.handle, 'readwrite') };
      emit();
      if (state.permission !== 'granted') return;
    }
    state = { ...state, syncing: true, error: null };
    emit();
    let files = 0;
    let bytes = 0;
    try {
      const dir = await scopedDirectory();
      if (!dir) throw new Error('The chosen folder is no longer available. Choose it again from Account & Settings.');
      const snapshot = source(activeScope);
      const notesDir = await dir.getDirectoryHandle('notes', { create: true });
      const mediaDir = await dir.getDirectoryHandle('media', { create: true });

      // Notes: one readable JSON file each, pruned when a note is deleted.
      const expected = new Map<string, string>();
      const mapping = noteFileNames.get(activeScope) || new Map<string, string>();
      for (const note of snapshot.notes) {
        const fileName = `${safeName(note.title)}__${note.id}.json`;
        expected.set(note.id, fileName);
        const previousName = mapping.get(note.id);
        // Only rewrite files whose content actually changed: with thousands of
        // notes a keystroke must not rewrite the whole folder.
        const stamp = `${versionOf(note)}|${note.title}`;
        if (previousName === fileName && writtenStamps.get(activeScope)?.get(note.id) === stamp) {
          files++; continue;
        }
        const payload = JSON.stringify({ format: 'uninote-note', version: 1, note }, null, 2);
        await writeFile(notesDir, fileName, new Blob([payload], { type: 'application/json' }));
        let stamps = writtenStamps.get(activeScope);
        if (!stamps) { stamps = new Map(); writtenStamps.set(activeScope, stamps); }
        stamps.set(note.id, stamp);
        files++; bytes += payload.length;
      }
      const stamps = writtenStamps.get(activeScope);
      if (stamps) for (const id of [...stamps.keys()]) if (!expected.has(id)) stamps.delete(id);
      mapping.clear();
      expected.forEach((fileName, id) => mapping.set(id, fileName));
      noteFileNames.set(activeScope, mapping);
      const shouldPrune = Date.now() - lastPruneAt > 30000 || existingNoteCount !== expected.size;
      if (shouldPrune) {
        const expectedNames = new Set(expected.values());
        const existing = await listNames(notesDir);
        for (const name of existing) {
          if (!name.endsWith('.json')) continue;
          if (!expectedNames.has(name)) {
            try { await (notesDir as any).removeEntry(name); } catch { /* keep */ }
          }
        }
        existingNoteCount = expected.size;
        lastPruneAt = Date.now();
      }

      // Media: content-addressed filenames, written once per device session.
      const seen = mediaMirrored.get(activeScope) || new Set<string>();
      const referenced = new Set(snapshot.notes.flatMap(note => note.sections.flatMap(section => getMediaReferences(section.content))));
      for (const id of referenced) {
        if (seen.has(id)) continue;
        try {
          const blob = await getLocalMediaBlob(id);
          if (!blob) continue;
          await writeFile(mediaDir, id, blob);
          seen.add(id);
          files++; bytes += blob.size;
        } catch (error) {
          console.warn('Could not mirror image to the device folder:', id, error);
        }
      }
      mediaMirrored.set(activeScope, seen);
      if (shouldPrune) {
        const mediaNames = await listNames(mediaDir);
        for (const name of mediaNames) {
          if (!referenced.has(name)) {
            try { await (mediaDir as any).removeEntry(name); } catch { /* keep */ }
          }
        }
      }

      // Manifest last: a valid manifest means the note files were written.
      const manifest = {
        format: 'uninote-device-vault',
        version: 1,
        scope: activeScope,
        exportedAt: Date.now(),
        noteCount: snapshot.notes.length,
        folderCount: snapshot.folders.length,
        folders: snapshot.folders,
        notes: snapshot.notes.map(note => ({
          id: note.id,
          title: note.title,
          folderId: note.folderId,
          updatedAt: versionOf(note),
          file: `notes/${expected.get(note.id)}`,
        })),
      };
      const manifestText = JSON.stringify(manifest, null, 2);
      await writeFile(dir, 'vault.json', new Blob([manifestText], { type: 'application/json' }));
      files++; bytes += manifestText.length;

      state = { ...state, lastSync: Date.now(), files, bytes, error: null, permission: 'granted' };
      try { localStorage.setItem('uninote_device_last_sync', String(state.lastSync)); } catch { /* optional */ }
    } catch (error: any) {
      state = { ...state, error: error?.message || 'The device folder could not be written.' };
    } finally {
      state = { ...state, syncing: false };
      emit();
      syncRunning = null;
      if (syncAgain) { syncAgain = false; void syncDeviceVault(); }
    }
  })();
  return syncRunning;
}

/* ---------------------------------------------------------------- restore */

async function listScopeDirs(): Promise<{ scope: string; dir: FileSystemDirectoryHandle }[]> {
  const stored = await readHandle();
  const root = await resolveRoot();
  if (!stored || !root) return [];
  const label = stored.kind === 'folder' ? 'Uni.Note' : 'UniNote';
  let backup: FileSystemDirectoryHandle;
  try { backup = await root.getDirectoryHandle(label, { create: false }); } catch { return []; }
  const out: { scope: string; dir: FileSystemDirectoryHandle }[] = [];
  const entries = (backup as any).entries?.();
  if (!entries) return out;
  for await (const [name, handle] of entries) {
    if (handle.kind !== 'directory') continue;
    out.push({ scope: String(name), dir: handle as FileSystemDirectoryHandle });
  }
  return out;
}

export async function listDeviceBackups(): Promise<DeviceBackupInfo[]> {
  const dirs = await listScopeDirs();
  const out: DeviceBackupInfo[] = [];
  for (const { scope, dir } of dirs) {
    try {
      const manifestFile = await dir.getFileHandle('vault.json');
      const manifest = JSON.parse(await (await manifestFile.getFile()).text());
      if (manifest?.format !== 'uninote-device-vault') continue;
      out.push({
        scope,
        label: scope === 'local-vault' ? 'Local vault (this device)' : `Account ${scope.replace(/^account-/, '')}`,
        exportedAt: Number(manifest.exportedAt) || 0,
        noteCount: Number(manifest.noteCount) || 0,
        folderCount: Number(manifest.folderCount) || 0,
      });
    } catch { /* not a vault folder */ }
  }
  return out;
}

export interface DeviceRestore { notes: Note[]; folders: Folder[]; mediaIds: string[] }

export async function readDeviceBackup(scopeDir: string): Promise<DeviceRestore> {
  const dirs = await listScopeDirs();
  const target = dirs.find(entry => entry.scope === scopeDir);
  if (!target) throw new Error('That backup folder could not be found. Re-select the folder first.');
  const manifestFile = await target.dir.getFileHandle('vault.json');
  const manifest = JSON.parse(await (await manifestFile.getFile()).text());
  if (manifest?.format !== 'uninote-device-vault') throw new Error('This folder is not a Uni.Note backup.');
  const notesDir = await target.dir.getDirectoryHandle('notes');
  const notes: Note[] = [];
  for (const entry of manifest.notes || []) {
    try {
      const fileName = String(entry.file || '').split('/').pop();
      if (!fileName) continue;
      const file = await notesDir.getFileHandle(fileName);
      const parsed = JSON.parse(await (await file.getFile()).text());
      if (parsed?.note?.id && Array.isArray(parsed.note.sections)) notes.push(parsed.note as Note);
    } catch { /* skip one damaged note, keep the rest */ }
  }
  const mediaIds: string[] = [];
  try {
    const mediaDir = await target.dir.getDirectoryHandle('media');
    // Names only: images are read one at a time while restoring, so a vault
    // with hundreds of photos never has to fit in memory at once.
    mediaIds.push(...await listNames(mediaDir));
  } catch { /* backups without media are still restorable */ }
  return { notes, folders: Array.isArray(manifest.folders) ? manifest.folders : [], mediaIds };
}

/** Re-import the images referenced by a device backup, one file at a time. */
export async function restoreDeviceMedia(scopeDir: string, ids: string[]): Promise<number> {
  const dirs = await listScopeDirs();
  const target = dirs.find(entry => entry.scope === scopeDir);
  if (!target || !ids.length) return 0;
  let mediaDir: FileSystemDirectoryHandle;
  try { mediaDir = await target.dir.getDirectoryHandle('media'); } catch { return 0; }
  let restored = 0;
  for (const id of ids) {
    try {
      const file = await mediaDir.getFileHandle(id);
      const blob = await file.getFile();
      if (blob.size > 0 && blob.size <= 25 * 1024 * 1024) { await registerLocalBlob(blob); restored++; }
    } catch { /* skip unreadable image */ }
  }
  return restored;
}
