/** Storage backend: browser-first vault + optional Supabase cloud mirror.
 *
 *  - Local (always): IndexedDB vault (see localVault.ts) and the device-folder
 *    mirror (see deviceFolder.ts). Every save lands here first, so the editor
 *    never waits for the network and nothing is lost offline.
 *  - Cloud (signed in): Supabase Postgres rows for notes/folders and a private
 *    Supabase Storage bucket for images. Row ownership is enforced by RLS;
 *    writes go through atomic last-writer-wins RPCs.
 *  - Failed cloud writes are durably queued (IndexedDB outbox) and replayed by
 *    retryAccountSync(). A failed upload never blocks or corrupts a note.
 */
import { createClient, type SupabaseClient, type User as SupaUser } from '@supabase/supabase-js';
import { createWriteQueue, mergeVersions } from './cloudSync';
import { setCloudWarning } from './cloudStatus';
import { readMeta, writeMeta, readNotes, readFolders, upsertNote, writeNotes, writeFolders, subscribeVault, flushVaultWrites } from './localVault';
import { setDeviceScope, scheduleDeviceMirror } from './deviceFolder';
import { openDatabase, getAll, putOne, deleteKeys, type StoreSpec } from './idb';
import { canMoveFolder, collectFolderIds } from './folderGraph';
import { getMediaReferences } from './mediaPromotion';
import { classifyMediaReferences } from './mediaHealth';
import {
  getLocalMediaBlob, registerLocalBlob, sanitizeContentImages, setCloudMediaFetcher,
} from '../utils/mediaStore';
import { timestampMs, versionOf, scopeFor, GUEST_SCOPE, type Folder, type Note, type VaultUser } from './vaultTypes';

export type { Note, NoteSection, Folder, VaultUser } from './vaultTypes';
export const getTimestampMs = timestampMs;

/* --------------------------------------------------------------- config */

const ENV = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
const SUPABASE_URL = ENV.VITE_SUPABASE_URL || 'https://ntynmvzzeftwajmuzxrr.supabase.co';
// Public (publishable/anon) key: safe to ship — row ownership is enforced by
// Row Level Security and the storage bucket is private.
const SUPABASE_ANON_KEY = ENV.VITE_SUPABASE_ANON_KEY
  || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im50eW5tdnp6ZWZ0d2FqbXV6eHJyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc2MDAyNjEsImV4cCI6MjExMzE3NjI2MX0._VLYk0yUBMfEV3lIiVgCs1zgbIdk9cdwCI0Tkke8ghs';
const BUCKET = 'vault-media';

let client: SupabaseClient | null = null;
export const getSupabase = (): SupabaseClient => {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'uninote-auth',
        flowType: 'pkce',
      },
      global: { headers: { 'x-application-name': 'uni-note' } },
      db: { schema: 'public' },
    });
  }
  return client;
};

export const cloudEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let currentUser: VaultUser | null = null;
let recoveryPending = false;

const mapUser = (user: SupaUser | null | undefined): VaultUser | null => {
  if (!user) return null;
  return {
    uid: user.id,
    email: user.email ?? null,
    displayName: (user.user_metadata?.full_name as string | undefined) || user.email?.split('@')[0] || 'Account',
    photoURL: (user.user_metadata?.avatar_url as string | undefined) || null,
    isAnonymous: Boolean(user.is_anonymous),
  };
};

export const getAuthUser = (): VaultUser | null => currentUser;
export const consumeRecoveryMode = () => { const value = recoveryPending; recoveryPending = false; return value; };

export const withTimeout = <T>(promise: Promise<T>, ms = 15000, label = 'Operation'): Promise<T> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }).catch(error => { clearTimeout(timer); reject(error); });
  });
};

/* ----------------------------------------------------------------- auth */

const friendlyAuthError = (error: any): Error => {
  const message = String(error?.message || error || 'Sign-in failed');
  if (/invalid login credentials/i.test(message)) return Object.assign(new Error('Email or password is incorrect.'), { code: 'auth/invalid-credentials' });
  if (/already registered|already exists/i.test(message)) return Object.assign(new Error('That email already has an account. Sign in instead.'), { code: 'auth/email-in-use' });
  if (/email not confirmed/i.test(message)) return Object.assign(new Error('Confirm your email address, then sign in.'), { code: 'auth/email-unconfirmed' });
  if (/rate limit|too many/i.test(message)) return Object.assign(new Error('Too many attempts. Wait a minute and try again.'), { code: 'auth/rate-limit' });
  if (/password should be at least/i.test(message)) return Object.assign(new Error('Use at least 6 characters for the password.'), { code: 'auth/weak-password' });
  if (/network|fetch/i.test(message)) return Object.assign(new Error('Could not reach the cloud. Check your connection; local notes are unchanged.'), { code: 'auth/network' });
  return Object.assign(new Error(message), { code: 'auth/unknown' });
};

export const observeAuth = (callback: (user: VaultUser | null) => void, onError: (error: Error) => void) => {
  let disposed = false;
  const supabase = getSupabase();
  const emit = (session: { user?: SupaUser | null } | null) => {
    if (disposed) return;
    currentUser = mapUser(session?.user);
    callback(currentUser);
  };
  supabase.auth.getSession()
    .then(({ data, error }) => {
      if (error) onError(error);
      emit(data.session);
    })
    .catch(error => {
      onError(error instanceof Error ? error : new Error(String(error)));
      // Still deliver a state so the UI never stays stuck on its loading screen.
      currentUser = null;
      if (!disposed) callback(null);
    });
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') recoveryPending = true;
    if (event === 'SIGNED_OUT') { currentUser = null; if (!disposed) callback(null); return; }
    emit(session);
  });
  return () => { disposed = true; data.subscription.unsubscribe(); };
};

export async function signInWithPassword(email: string, password: string): Promise<VaultUser> {
  const { data, error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw friendlyAuthError(error);
  const user = mapUser(data.user);
  if (!user) throw new Error('Sign-in did not return an account.');
  currentUser = user;
  return user;
}

export async function signUpWithPassword(email: string, password: string, displayName?: string): Promise<{ user: VaultUser; needsConfirmation: boolean }> {
  const { data, error } = await getSupabase().auth.signUp({
    email: email.trim(),
    password,
    options: { data: { full_name: displayName?.trim() || email.split('@')[0] } },
  });
  if (error) throw friendlyAuthError(error);
  const user = mapUser(data.user);
  if (!user) throw new Error('Account creation did not return an account.');
  currentUser = data.session ? user : null;
  return { user, needsConfirmation: !data.session };
}

export async function sendPasswordReset(email: string): Promise<void> {
  const redirectTo = typeof location !== 'undefined' ? `${location.origin}/` : undefined;
  const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim(), { redirectTo });
  if (error) throw friendlyAuthError(error);
}

export async function updatePassword(password: string): Promise<void> {
  const { error } = await getSupabase().auth.updateUser({ password });
  if (error) throw friendlyAuthError(error);
}

/** Sign out. Never blocks on the network: if the server call fails (offline,
 *  flaky mobile data), the local session is cleared anyway so the user really
 *  is signed out on this device. Callers can rely on this not throwing. */
export const logout = async () => {
  const client = getSupabase();
  try {
    const { error } = await withTimeout(client.auth.signOut(), 5000, 'Sign out');
    if (!error) { currentUser = null; return; }
  } catch { /* fall through to the local sign-out */ }
  try { await withTimeout(client.auth.signOut({ scope: 'local' }) as any, 2500, 'Sign out'); } catch { /* ignore */ }
  try {
    // Drop any persisted Supabase session keys so a reload cannot resurrect it.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && /^sb-.*-auth-token/.test(key)) localStorage.removeItem(key);
    }
  } catch { /* storage blocked */ }
  currentUser = null;
};

/** Kept for compatibility with older call sites; email/password only now. */
export const registerUserDoc = async (_userId: string, _email: string, _displayName?: string, _photoURL?: string): Promise<boolean> => true;
export const preflightGoogleAuth = async (): Promise<boolean | undefined> => undefined;
export const googleAuthDiagnostic = () => ({ message: '', authSettingsUrl: 'https://supabase.com/dashboard' });
export const completeRedirectSignIn = async (): Promise<{ user: VaultUser | null; error: string | null }> => ({ user: currentUser, error: null });

const assertOwner = (uid: string) => {
  if (!uid || uid === 'guest_user') throw new Error('Sign in to sync with the cloud.');
  if (!currentUser || currentUser.uid !== uid) throw new Error('Account changed');
};

const isCloudScope = (uid: string) => Boolean(uid && uid !== 'guest_user' && uid !== GUEST_SCOPE);

/* ------------------------------------------------------- sync outbox (IDB) */

interface OutboxRecord { key: string; uid: string; kind: 'notes' | 'folders' | 'media'; id: string; data: any; stagedAt: number }
interface ConflictRecord { key: string; uid: string; kind: string; id: string; attempted: any; cloud: any; at: number }
const SYNC_STORES: StoreSpec[] = [
  { name: 'outbox', keyPath: 'key', indexes: [{ name: 'uid', keyPath: 'uid' }] },
  { name: 'conflicts', keyPath: 'key', indexes: [{ name: 'uid', keyPath: 'uid' }] },
];
let syncDb: Promise<IDBDatabase | null> | null = null;
const syncDatabase = () => {
  if (!syncDb) syncDb = openDatabase('uninote_sync_db', 1, SYNC_STORES).catch(() => null);
  return syncDb;
};

async function stageOutbox(uid: string, kind: OutboxRecord['kind'], id: string, data: any): Promise<void> {
  const db = await syncDatabase();
  if (!db) return;
  await putOne(db, 'outbox', { key: `${uid}|${kind}|${id}`, uid, kind, id, data, stagedAt: Date.now() } satisfies OutboxRecord);
}
async function settleOutbox(uid: string, kind: OutboxRecord['kind'], id: string): Promise<void> {
  const db = await syncDatabase();
  if (!db) return;
  await deleteKeys(db, 'outbox', [`${uid}|${kind}|${id}`]);
}
async function readOutbox(uid?: string): Promise<OutboxRecord[]> {
  const db = await syncDatabase();
  if (!db) return [];
  const records = await getAll<OutboxRecord>(db, 'outbox').catch(() => []);
  return uid ? records.filter(record => record.uid === uid) : records;
}
async function recordConflict(uid: string, kind: string, id: string, attempted: any, cloud: any): Promise<void> {
  try {
    const db = await syncDatabase();
    if (db) await putOne(db, 'conflicts', { key: `${uid}|${kind}|${id}`, uid, kind, id, attempted, cloud, at: Date.now() } satisfies ConflictRecord);
    const summary = JSON.stringify([{ kind, id, at: Date.now(), note: attempted?.title || attempted?.name || id }]);
    if (summary.length < 500_000) {
      const existing = localStorage.getItem(`uninote_conflicts_${uid}`);
      const parsed = existing ? JSON.parse(existing) : [];
      if (Array.isArray(parsed)) {
        parsed.push({ kind, id, at: Date.now(), attempted, cloud });
        localStorage.setItem(`uninote_conflicts_${uid}`, JSON.stringify(parsed.slice(-20)));
      }
    }
  } catch { /* conflict archive is best effort; the cloud copy is authoritative */ }
}

/* ------------------------------------------------------------- cloud I/O */

const NOTE_COLUMNS = 'id, folder_id, title, sections, created_at, updated_at, deleted_at';
const FOLDER_COLUMNS = 'id, name, parent_id, level, created_at, updated_at, deleted_at';

const rowToNote = (row: any): Note => ({
  id: row.id,
  folderId: row.folder_id || 'general',
  title: row.title || 'Untitled Note',
  sections: Array.isArray(row.sections) ? row.sections : [],
  createdAt: Number(row.created_at) || 0,
  updatedAt: Number(row.updated_at) || 0,
  ...(row.deleted_at ? { deletedAt: Number(row.deleted_at) } : {}),
  isLocalOnly: false,
  isImported: false,
});

const rowToFolder = (row: any): Folder => ({
  id: row.id,
  name: row.name || 'Untitled Folder',
  parentId: row.parent_id ?? null,
  level: Number(row.level) || 1,
  createdAt: Number(row.created_at) || 0,
  updatedAt: Number(row.updated_at) || 0,
  ...(row.deleted_at ? { deletedAt: Number(row.deleted_at) } : {}),
});

async function selectSince<T>(table: 'notes' | 'folders', uid: string, since: number): Promise<T[]> {
  const pageSize = 500;
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    let query = getSupabase()
      .from(table)
      .select(table === 'notes' ? NOTE_COLUMNS : FOLDER_COLUMNS)
      .eq('user_id', uid)
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (since > 0) query = query.gte('updated_at', since);
    const { data, error } = await withTimeout(query as any, 20000, `Load ${table}`) as any;
    if (error) throw error;
    const rows = (data || []) as any[];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

const cursorKey = (uid: string) => `cloud_cursor_${uid}`;
const readyKey = (uid: string) => `cloud_ready_${uid}`;

let pullInFlight: Promise<boolean> | null = null;
let pullInFlightUid = '';
let lastPullAt = 0;
const PULL_INTERVAL_MS = 15000;

/** Pull cloud changes into the local vault. Returns true when local data changed.
 *  Calls are deduplicated and throttled: navigating between folders must not
 *  re-download the vault every time, while a manual sync can force a pull. */
export async function pullVault(uid: string, options: { full?: boolean; force?: boolean } = {}): Promise<boolean> {
  if (!isCloudScope(uid) || !currentUser || currentUser.uid !== uid) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (pullInFlight && pullInFlightUid === uid) return pullInFlight;
  if (!options.force && !options.full && Date.now() - lastPullAt < PULL_INTERVAL_MS) return false;
  const task = pullVaultNow(uid, options).finally(() => {
    if (pullInFlight === task) { pullInFlight = null; pullInFlightUid = ''; }
  });
  pullInFlight = task;
  pullInFlightUid = uid;
  return task;
}

async function pullVaultNow(uid: string, options: { full?: boolean }): Promise<boolean> {
  const ready = readMeta(readyKey(uid)) === '1';
  const lastFull = Number(readMeta(`cloud_full_${uid}`) || 0);
  // A full pull at least once a day repairs any clock-skew or tombstone edge
  // cases between devices; incremental pulls overlap by five minutes.
  const full = options.full || !ready || Date.now() - lastFull > 24 * 60 * 60 * 1000;
  const since = full ? 0 : Math.max(0, Number(readMeta(cursorKey(uid)) || 0) - 5 * 60 * 1000);

  const [noteRows, folderRows] = await Promise.all([
    selectSince<any>('notes', uid, since),
    selectSince<any>('folders', uid, since),
  ]);
  const cloudNotes = noteRows.map(rowToNote);
  const cloudFolders = folderRows.map(rowToFolder);
  const localNotes = readNotes(uid);
  const localFolders = readFolders(uid);
  const mergedNotes = mergeVersions(localNotes, cloudNotes);
  const mergedFolders = mergeVersions(localFolders, cloudFolders);
  const changed = mergedNotes.length !== localNotes.length
    || mergedFolders.length !== localFolders.length
    || mergedNotes.some((note, index) => localNotes[index]?.id !== note.id || versionOf(localNotes[index]) !== versionOf(note));
  if (changed) {
    writeNotes(uid, mergedNotes);
    writeFolders(uid, mergedFolders);
  }
  const newest = Math.max(
    since,
    ...noteRows.map(row => Number(row.updated_at) || 0),
    ...folderRows.map(row => Number(row.updated_at) || 0),
  );
  if (Number.isFinite(newest)) writeMeta(cursorKey(uid), String(newest));
  writeMeta(readyKey(uid), '1');
  if (full) writeMeta(`cloud_full_${uid}`, String(Date.now()));
  lastPullAt = Date.now();
  return changed;
}

/** Newest cloud row wins; conflicts are archived rather than overwritten. */
async function pushNoteRow(uid: string, note: Note): Promise<Note> {
  const { data, error } = await withTimeout(getSupabase().rpc('push_note', {
    p_id: note.id,
    p_folder_id: note.folderId || 'general',
    p_title: (note.title || 'Untitled Note').slice(0, 300),
    p_sections: note.sections,
    p_created_at: note.createdAt || Date.now(),
    p_updated_at: versionOf(note),
    p_deleted_at: note.deletedAt ?? null,
  }) as unknown as Promise<{ data: any; error: any }>, 15000, 'Save note');
  if (error) throw error;
  const remote = rowToNote(Array.isArray(data) ? data[0] : data);
  if (remote.id && versionOf(remote) > versionOf(note)) {
    await recordConflict(uid, 'notes', note.id, note, remote);
    upsertNote(uid, remote);
    setCloudWarning('A newer cloud version of a note was kept. Your attempted edit is saved in the conflict backup.');
    return remote;
  }
  return note;
}

async function pushFolderRow(uid: string, folder: Folder): Promise<Folder> {
  const { data, error } = await withTimeout(getSupabase().rpc('push_folder', {
    p_id: folder.id,
    p_name: (folder.name || 'Untitled Folder').slice(0, 200),
    p_parent_id: folder.parentId || null,
    p_level: folder.level || 1,
    p_created_at: folder.createdAt || Date.now(),
    p_updated_at: versionOf(folder),
    p_deleted_at: folder.deletedAt ?? null,
  }) as unknown as Promise<{ data: any; error: any }>, 15000, 'Save folder');
  if (error) throw error;
  const remote = rowToFolder(Array.isArray(data) ? data[0] : data);
  if (remote.id && versionOf(remote) > versionOf(folder)) return remote;
  return folder;
}

/* ------------------------------------------------------------------ media */

const receiptsKey = (uid: string) => `uninote_media_receipts_${uid}`;
const readReceipts = (uid: string): Set<string> => {
  try {
    const parsed = JSON.parse(readMeta(receiptsKey(uid)) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id: unknown) => typeof id === 'string') : []);
  } catch { return new Set(); }
};
/** Ids already confirmed in the account's cloud vault (bounded cache). */
export const mediaReceipts = (uid: string): Set<string> => readReceipts(uid);
const addReceipt = (uid: string, id: string) => {
  const receipts = readReceipts(uid);
  receipts.add(id);
  // Bound the receipt list so a very large vault cannot exhaust localStorage;
  // the media table in Postgres remains the source of truth.
  const compact = [...receipts].slice(-4000);
  writeMeta(receiptsKey(uid), JSON.stringify(compact));
};
const mediaPath = (uid: string, id: string) => `${uid}/${id}`;

const uploadQueue = createWriteQueue();
function uploadMedia(uid: string, id: string): Promise<void> {
  return uploadQueue(`${uid}/${id}`, async () => {
    assertOwner(uid);
    const blob = await getLocalMediaBlob(id);
    if (!blob) throw new Error('Image is not stored on this device yet');
    const { error: uploadError } = await withTimeout(getSupabase().storage
      .from(BUCKET)
      .upload(mediaPath(uid, id), blob, { upsert: true, contentType: blob.type || 'application/octet-stream' }), 45000, 'Upload image');
    if (uploadError) throw uploadError;
    const { error: rowError } = await getSupabase().from('media').upsert({
      user_id: uid, id, filename: id, mime: blob.type || 'application/octet-stream', size: blob.size,
      storage_path: mediaPath(uid, id), updated_at: Date.now(),
    }, { onConflict: 'user_id,id' });
    if (rowError) throw rowError;
    addReceipt(uid, id);
    await settleOutbox(uid, 'media', id);
  });
}

/** Upload every referenced image that has no cloud copy yet. Time-boxed and
 *  non-fatal: a failing image leaves the note text safe and stays queued. */
async function ensureMediaUploaded(uid: string, note: Note): Promise<void> {
  const receipts = readReceipts(uid);
  const ids = [...new Set(note.sections.flatMap(section => getMediaReferences(section.content)))];
  const pending = ids.filter(id => !receipts.has(id));
  for (const id of pending) {
    try {
      await uploadMedia(uid, id);
    } catch (error) {
      await stageOutbox(uid, 'media', id, { id });
      console.warn('Image upload queued for retry:', id, error);
    }
  }
}

/** Replace embedded base64 with local media ids, then upload those ids. */
async function prepareNoteForCloud(uid: string, note: Note): Promise<Note> {
  const sections = await Promise.all(note.sections.map(async section => ({
    ...section,
    content: await sanitizeContentImages(section.content),
  })));
  const prepared = { ...note, sections };
  // Images upload in the background: the note text reaches the cloud in one
  // round-trip even when it references a dozen phone photos.
  void ensureMediaUploaded(uid, prepared).then(() => refreshMediaOutboxMeta(uid)).catch(() => undefined);
  return prepared;
}

setCloudMediaFetcher(async (id: string) => {
  const user = currentUser;
  if (!user) return null;
  return fetchVaultMediaFromCloud(user.uid, id);
});

export async function saveVaultMediaToCloud(uid: string, id: string, blob: Blob, _filename?: string): Promise<void> {
  assertOwner(uid);
  const existing = await getLocalMediaBlob(id);
  if (!existing) await registerLocalBlob(blob, _filename);
  await uploadQueue(`${uid}/${id}`, async () => {
    const { error } = await withTimeout(getSupabase().storage
      .from(BUCKET)
      .upload(mediaPath(uid, id), blob, { upsert: true, contentType: blob.type || 'application/octet-stream' }), 45000, 'Upload image');
    if (error) throw error;
    const { error: rowError } = await getSupabase().from('media').upsert({
      user_id: uid, id, filename: _filename || id, mime: blob.type || 'application/octet-stream', size: blob.size,
      storage_path: mediaPath(uid, id), updated_at: Date.now(),
    }, { onConflict: 'user_id,id' });
    if (rowError) throw rowError;
    addReceipt(uid, id);
  });
}

export async function fetchVaultMediaFromCloud(uid: string, id: string): Promise<Blob | null> {
  if (!uid || uid === 'guest_user') return null;
  try {
    const { data, error } = await getSupabase().storage.from(BUCKET).download(mediaPath(uid, id));
    if (error || !data) return null;
    return data;
  } catch {
    return null;
  }
}

/** Storage refuses (and phones struggle with) anything bigger than this. */
const MAX_MEDIA_BYTES = 40 * 1024 * 1024;

export const uploadImageFile = async (userId: string, file: File | Blob, filename?: string): Promise<string> => {
  if (file.size > MAX_MEDIA_BYTES) {
    throw new Error('That image is larger than 40 MB. Crop it or take a smaller photo.');
  }
  const id = await registerLocalBlob(file, filename);
  if (isCloudScope(userId)) {
    void uploadMedia(userId, id).catch(async () => { await stageOutbox(userId, 'media', id, { id }); await refreshMediaOutboxMeta(userId); });
  }
  return id;
};

export const pendingMediaUploads = (uid: string): string[] => {
  // Synchronous read is required by the UI; mirror the outbox ids in meta.
  try {
    const parsed = JSON.parse(readMeta(`media_outbox_${uid}`) || '[]');
    return Array.isArray(parsed) ? parsed.filter((id: unknown) => typeof id === 'string') : [];
  } catch { return []; }
};

async function refreshMediaOutboxMeta(uid: string): Promise<void> {
  const records = await readOutbox(uid);
  writeMeta(`media_outbox_${uid}`, JSON.stringify(records.filter(record => record.kind === 'media').map(record => record.id)));
}

/** Names of every object in the signed-in user's bucket (one request per page).
 *  `ok` is false when the listing could not be performed at all, so callers can
 *  avoid reporting images as missing on the strength of a failed request. */
async function listCloudMediaIds(uid: string): Promise<{ names: Set<string>; ok: boolean }> {
  const names = new Set<string>();
  let ok = true;
  let offset = 0;
  const pageSize = 100;
  for (;;) {
    const { data, error } = await getSupabase().storage.from(BUCKET).list(uid, { limit: pageSize, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error) { ok = false; break; }
    if (!Array.isArray(data) || !data.length) break;
    for (const item of data) {
      if (!item?.name) continue;
      names.add(item.name);
      // Objects may be stored with a file extension while the note references
      // the bare media id. Matching the stem avoids a false "image is missing"
      // without ever inventing an id that does not exist.
      const stem = item.name.replace(/\.[a-z0-9]{1,5}$/i, '');
      if (stem) names.add(stem);
    }
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return { names, ok };
}

/** Media rows in Postgres are the source of truth; used when the storage
 *  listing is unavailable or restricted. Returns null when it also fails. */
async function mediaRowsFor(uid: string, ids: string[]): Promise<Set<string> | null> {
  const found = new Set<string>();
  try {
    for (let index = 0; index < ids.length; index += 100) {
      const chunk = ids.slice(index, index + 100);
      const { data, error } = await withTimeout(
        getSupabase().from('media').select('id').eq('user_id', uid).in('id', chunk) as any,
        15000, 'Check images',
      ) as any;
      if (error) return null;
      for (const row of (data || []) as Array<{ id?: string }>) if (row.id) found.add(row.id);
    }
    return found;
  } catch {
    return null;
  }
}

export interface MediaHealth {
  ready: number;
  /** References that are definitely not in this browser and not in the cloud. */
  missing: string[];
  /** References still waiting to upload. */
  pending: string[];
  /** True when the cloud could not be checked, so `missing` is not conclusive. */
  unverified: boolean;
  /** Note titles that reference each missing image, for an actionable message. */
  missingTitles: string[];
}

let healthCache: { uid: string; signature: string; at: number; result: MediaHealth } | null = null;

/** Drop the cached image verdict so the next check re-reads the cloud
 *  (used right after a sync, so counts are never stale). */
export const invalidateMediaHealth = () => { healthCache = null; };

const hashIds = (ids: string[]): string => {
  let hash = 0;
  for (const id of [...ids].sort()) {
    for (let index = 0; index < id.length; index++) hash = (hash * 31 + id.charCodeAt(index)) | 0;
    hash = (hash * 31 + 7) | 0;
  }
  return (hash >>> 0).toString(36);
};

export async function checkMediaHealth(uid: string, notes: Note[]): Promise<MediaHealth> {
  const idToTitles = new Map<string, string[]>();
  for (const note of notes) {
    for (const section of note.sections) {
      for (const id of getMediaReferences(section.content)) {
        const titles = idToTitles.get(id) || [];
        if (!titles.includes(note.title) && titles.length < 3) titles.push(note.title);
        idToTitles.set(id, titles);
      }
    }
  }
  const ids = [...idToTitles.keys()];
  if (!ids.length) return { ready: 0, missing: [], pending: [], unverified: false, missingTitles: [] };
  // Signature the cache on the exact reference set: a count alone collides
  // between notes and would serve a stale verdict.
  const signature = `${uid}|${ids.length}|${hashIds(ids)}`;
  if (healthCache && healthCache.uid === uid && healthCache.signature === signature && Date.now() - healthCache.at < 30000) {
    return healthCache.result;
  }
  const receipts = readReceipts(uid);
  const pending = pendingMediaUploads(uid);

  // Two independent cloud checks: the storage listing and the media table. Only
  // when at least one of them actually succeeded do we dare call an image lost.
  let cloudChecked = false;
  let cloud = new Set<string>();
  if (isCloudScope(uid)) {
    const listing = await listCloudMediaIds(uid).catch(() => ({ names: new Set<string>(), ok: false }));
    if (listing.ok) { cloud = listing.names; cloudChecked = true; }
    const rows = await mediaRowsFor(uid, ids);
    if (rows) { for (const id of rows) cloud.add(id); cloudChecked = true; }
  } else {
    cloudChecked = true; // guest scope: local storage is the whole truth
  }

  // Local presence is authoritative for this browser, so a third and final
  // pass verifies anything the receipts/cloud could not vouch for. The verdict
  // itself lives in mediaHealth.ts, where the "never cry missing without a real
  // cloud answer" rule is unit-tested.
  const classification = await classifyMediaReferences({
    ids,
    receipts,
    pending,
    cloud,
    cloudChecked,
    hasLocal: async id => Boolean(await getLocalMediaBlob(id)),
  });
  for (const id of classification.needsUpload) {
    if (!isCloudScope(uid)) continue;
    // Present locally but never uploaded: queue it now (this is the repair pass).
    void uploadMedia(uid, id).catch(async () => { await stageOutbox(uid, 'media', id, { id }); await refreshMediaOutboxMeta(uid); });
  }
  const missing = classification.missing;
  const missingTitles = [...new Set(missing.flatMap(id => idToTitles.get(id) || []))].slice(0, 3);
  const result: MediaHealth = { ready: ids.length - missing.length, missing, pending, unverified: !cloudChecked, missingTitles };
  healthCache = { uid, signature, at: Date.now(), result };
  return result;
}

export async function retryMediaUploads(uid: string): Promise<void> {
  const records = (await readOutbox(uid)).filter(record => record.kind === 'media');
  for (const record of records) {
    try { await uploadMedia(uid, record.id); } catch { /* stay queued */ }
  }
  await refreshMediaOutboxMeta(uid);
}

/* --------------------------------------------------------- notes/folders */

const localFirst = async <T>(loadLocal: () => T[], loadCloud: () => Promise<boolean>, label: string, hasCache: () => boolean): Promise<T[]> => {
  if (!hasCache()) {
    try { await loadCloud(); } catch (error) { console.warn(`${label}: cloud load failed`, error); }
  } else {
    void loadCloud().catch(() => undefined);
  }
  return loadLocal();
};

export const getAllFolders = (userId: string): Promise<Folder[]> => {
  const scope = scopeFor(userId);
  return localFirst(
    () => readFolders(scope),
    () => pullVault(scope).then(() => false),
    'Folders',
    () => readFolders(scope).length > 0 || readMeta(readyKey(scope)) === '1',
  );
};

export const getAllNotes = (userId: string): Promise<Note[]> => {
  const scope = scopeFor(userId);
  return localFirst(
    () => readNotes(scope),
    () => pullVault(scope).then(() => false),
    'Notes',
    () => readNotes(scope).length > 0 || readMeta(readyKey(scope)) === '1',
  );
};

export const getNotes = async (userId: string, folderId: string): Promise<Note[]> => {
  const all = await getAllNotes(userId);
  return all.filter(note => note.folderId === folderId).sort((a, b) => timestampMs(a.createdAt) - timestampMs(b.createdAt));
};

export const createNote = async (userId: string, folderId: string, title: string, sections?: Note['sections']): Promise<Note> =>
  saveNoteDirect(userId, {
    id: `note_${crypto.randomUUID()}`,
    folderId: folderId || 'general',
    title,
    sections: sections?.length ? sections : [{ id: 's1', title: 'Introduction', content: '' }],
    createdAt: Date.now(),
  });

export const createFolder = async (userId: string, name: string, parentId: string | null, level: number): Promise<Folder> =>
  saveFolderDirect(userId, { id: `folder_${crypto.randomUUID()}`, name, parentId, level, createdAt: Date.now() });

export const saveNoteDirect = async (userId: string, note: Note): Promise<Note> => {
  const scope = scopeFor(userId);
  const current = readNotes(scope);
  const existing = current.find(item => item.id === note.id);
  const targetVersion = Math.max(Date.now(), versionOf(note) + 1, versionOf(existing || note) + 1);
  const data: Note = {
    ...note,
    title: (note.title || 'Untitled Note').slice(0, 300),
    updatedAt: targetVersion,
    isLocalOnly: false,
    isImported: false,
  };
  upsertNote(scope, data);
  await settleOutbox(scope, 'notes', data.id);
  if (!isCloudScope(scope) || !currentUser || currentUser.uid !== scope) return data;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    await stageOutbox(scope, 'notes', data.id, data);
    setCloudWarning('Saved on this device. Cloud sync will resume when you are back online.');
    return data;
  }
  try {
    const prepared = await prepareNoteForCloud(scope, data);
    return await pushNoteRow(scope, prepared);
  } catch (error) {
    await stageOutbox(scope, 'notes', data.id, data);
    setCloudWarning('Saved on this device and queued for the cloud. Use Retry cloud sync when connected.');
    console.warn('Cloud note save queued:', error);
    return data;
  }
};

export const saveFolderDirect = async (userId: string, folder: Folder): Promise<Folder> => {
  const scope = scopeFor(userId);
  const current = readFolders(scope);
  const existing = current.find(item => item.id === folder.id);
  const data: Folder = {
    ...folder,
    name: (folder.name?.trim() || 'Untitled Folder').slice(0, 200),
    parentId: folder.parentId || null,
    updatedAt: Math.max(Date.now(), versionOf(folder), versionOf(existing || folder) + 1),
  };
  const next = [...current.filter(item => item.id !== data.id), data];
  writeFolders(scope, next);
  await settleOutbox(scope, 'folders', data.id);
  if (!isCloudScope(scope) || !currentUser || currentUser.uid !== scope) return data;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('offline');
    return await pushFolderRow(scope, data);
  } catch {
    await stageOutbox(scope, 'folders', data.id, data);
    setCloudWarning('Folder saved on this device and queued for the cloud. Use Retry cloud sync when connected.');
    return data;
  }
};

export const renameFolder = async (userId: string, folderId: string, newName: string): Promise<void> => {
  const folder = readFolders(scopeFor(userId)).find(item => item.id === folderId);
  if (!folder) throw new Error('Folder not found');
  await saveFolderDirect(userId, { ...folder, name: newName });
};

export const moveFolder = async (userId: string, folderId: string, newParentId: string | null, newLevel: number): Promise<void> => {
  const folders = readFolders(scopeFor(userId));
  const folder = folders.find(item => item.id === folderId);
  if (!folder) throw new Error('Folder not found');
  if (!canMoveFolder(folders, folderId, newParentId)) throw new Error('Invalid folder move: cycle or missing parent');
  await saveFolderDirect(userId, { ...folder, parentId: newParentId, level: newLevel });
};

export const deleteFolderRecursive = async (userId: string, folderId: string): Promise<void> => {
  const scope = scopeFor(userId);
  const folders = readFolders(scope);
  const notes = readNotes(scope);
  const ids = collectFolderIds(folders, folderId);
  const now = Date.now();
  const deletedFolders = folders.filter(folder => ids.has(folder.id)).map(folder => ({ ...folder, updatedAt: Math.max(now, versionOf(folder) + 1), deletedAt: now }));
  const deletedNotes = notes.filter(note => ids.has(note.folderId)).map(note => ({ ...note, updatedAt: Math.max(now, versionOf(note) + 1), deletedAt: now }));
  writeFolders(scope, folders.filter(folder => !ids.has(folder.id)));
  writeNotes(scope, notes.filter(note => !ids.has(note.folderId)));
  if (!isCloudScope(scope) || !currentUser || currentUser.uid !== scope) return;
  await Promise.allSettled([
    ...deletedFolders.map(async folder => {
      try { await pushFolderRow(scope, folder); } catch { await stageOutbox(scope, 'folders', folder.id, folder); }
    }),
    ...deletedNotes.map(async note => {
      try { await pushNoteRow(scope, note); } catch { await stageOutbox(scope, 'notes', note.id, note); }
    }),
  ]);
};

export const updateNote = async (userId: string, noteId: string, data: Partial<Note>): Promise<void> => {
  const note = readNotes(scopeFor(userId)).find(item => item.id === noteId);
  if (!note) throw new Error('Note not found');
  await saveNoteDirect(userId, { ...note, ...data });
};

export const deleteNote = async (userId: string, noteId: string): Promise<void> => {
  const scope = scopeFor(userId);
  const current = readNotes(scope);
  const note = current.find(item => item.id === noteId);
  const tombstone: Note = {
    ...(note || { id: noteId, title: 'Deleted note', folderId: 'general', sections: [], createdAt: Date.now() }),
    updatedAt: Math.max(Date.now(), versionOf(note || { createdAt: 0 }) + 1),
    deletedAt: Date.now(),
  };
  writeNotes(scope, current.filter(item => item.id !== noteId));
  if (!isCloudScope(scope) || !currentUser || currentUser.uid !== scope) return;
  try { await pushNoteRow(scope, tombstone); } catch { await stageOutbox(scope, 'notes', noteId, tombstone); }
};

export const restoreDeletedNote = async (userId: string, note: Note): Promise<Note> => {
  const clean: Note = { ...note, updatedAt: Date.now(), isLocalOnly: false, isImported: false };
  delete clean.deletedAt;
  return saveNoteDirect(userId, clean);
};

export const getNote = async (userId: string, noteId: string): Promise<Note | null> =>
  readNotes(scopeFor(userId)).find(note => note.id === noteId) || null;

export const subscribeNotes = (userId: string, callback: (notes: Note[]) => void): (() => void) => {
  const scope = scopeFor(userId);
  let last = '';
  const push = () => {
    const serialized = JSON.stringify(readNotes(scope).map(note => [note.id, versionOf(note)]));
    if (serialized === last) return;
    last = serialized;
    callback(readNotes(scope));
  };
  push();
  return subscribeVault(push);
};

export const subscribeFolders = (userId: string, callback: (folders: Folder[]) => void): (() => void) => {
  const scope = scopeFor(userId);
  let last = '';
  const push = () => {
    const serialized = JSON.stringify(readFolders(scope).map(folder => [folder.id, versionOf(folder)]));
    if (serialized === last) return;
    last = serialized;
    callback(readFolders(scope));
  };
  push();
  return subscribeVault(push);
};


/* ------------------------------------------------------------------ retry */

/** Notes that were created or imported while local-only were historically kept
 *  out of the cloud on purpose, so they could vanish from another device (or
 *  after a cache clear) even though they were visible here. On every sign-in we
 *  push any still-flagged note, folders first, so nothing stays stranded. */
export async function pushFlaggedLocalNotes(uid: string): Promise<number> {
  if (!isCloudScope(uid) || !currentUser || currentUser.uid !== uid) return 0;
  const flagged = readNotes(uid).filter(note => (note.isImported || note.isLocalOnly) && !note.deletedAt);
  if (!flagged.length) return 0;
  const localFolders = readFolders(uid);
  const byId = new Map(localFolders.map(folder => [folder.id, folder]));
  const needed = new Map<string, Folder>();
  for (const note of flagged) {
    let cursor = note.folderId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const folder = byId.get(cursor);
      if (!folder) break;
      // Already pushed folders are absent from the flagged set; pushing a
      // known folder again is a harmless upsert, but skip it when possible.
      needed.set(folder.id, folder);
      cursor = folder.parentId || '';
    }
  }
  for (const folder of [...needed.values()].sort((a, b) => (a.level || 1) - (b.level || 1))) {
    try { await pushFolderRow(uid, folder); } catch { /* stays queued below */ }
  }
  let pushed = 0;
  for (let index = 0; index < flagged.length; index += 6) {
    await Promise.allSettled(flagged.slice(index, index + 6).map(async note => {
      const clean: Note = { ...note, isLocalOnly: false, isImported: false };
      try {
        const prepared = await prepareNoteForCloud(uid, clean);
        const remote = await pushNoteRow(uid, prepared);
        if (currentUser?.uid === uid) upsertNote(uid, { ...clean, updatedAt: versionOf(remote) || clean.updatedAt });
        pushed++;
      } catch {
        // Queue it: the note is still safe locally and retryAccountSync replays.
        await stageOutbox(uid, 'notes', note.id, clean).catch(() => undefined);
      }
    }));
  }
  if (pushed) emitCloudChange(uid);
  return pushed;
}

export async function retryAccountSync(uid: string): Promise<void> {
  if (!isCloudScope(uid)) { setCloudWarning(null); return; }
  assertOwner(uid);
  const records = await readOutbox(uid);
  for (const record of records) {
    try {
      if (record.kind === 'media') await uploadMedia(uid, record.id);
      else if (record.kind === 'notes') {
        const prepared = await prepareNoteForCloud(uid, record.data as Note);
        const remote = await pushNoteRow(uid, prepared);
        if (versionOf(remote) > versionOf(record.data)) upsertNote(uid, remote);
        await settleOutbox(uid, 'notes', record.id);
      } else {
        await pushFolderRow(uid, record.data as Folder);
        await settleOutbox(uid, 'folders', record.id);
      }
    } catch (error) {
      console.warn('Outbox item still pending:', record.key, error);
    }
  }
  // Images come last: note text is the irreplaceable data, and on a slow link
  // a dozen photos must never hold the notes back.
  await retryMediaUploads(uid).catch(() => undefined);
  await refreshMediaOutboxMeta(uid);
  const changed = await pullVault(uid, { force: true }).catch(() => false);
  if (changed) emitCloudChange(uid);
  const remaining = await readOutbox(uid);
  if (!remaining.length) setCloudWarning(null);
  else setCloudWarning(`${remaining.length} change(s) still pending. Use Retry cloud sync when connected.`);
}

export async function syncNow(uid: string): Promise<void> {
  await retryAccountSync(uid);
  await flushVaultWrites();
}

/* ------------------------------------------------------- change signalling */

const cloudChangeListeners = new Set<(uid: string) => void>();
export const subscribeCloudChanges = (listener: (uid: string) => void) => {
  cloudChangeListeners.add(listener);
  return () => { cloudChangeListeners.delete(listener); };
};
function emitCloudChange(uid: string) {
  cloudChangeListeners.forEach(listener => { try { listener(uid); } catch { /* noop */ } });
}

/** Called by App when the active account changes: mirrors that scope. */
export function setActiveAccount(user: VaultUser | null): void {
  setDeviceScope(user?.uid || GUEST_SCOPE);
  if (user) {
    void refreshMediaOutboxMeta(user.uid).catch(() => undefined);
    void pullVault(user.uid, { force: true }).then(changed => { if (changed) emitCloudChange(user.uid); }).catch(() => undefined);
  }
  scheduleDeviceMirror(user?.uid || GUEST_SCOPE, 0);
}

export const pendingCloudChanges = async (uid: string): Promise<number> => (await readOutbox(uid)).length;
