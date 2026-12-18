import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { readLocalValue, writeLocalValue, getStorageWarning, retryPendingWrites } from '../src/lib/localPersistence';

/* localStorage double: can be flipped to quota-exceeded on demand. */
const disk = new Map<string, string>();
let full = false;
let removals = 0;
Object.assign(globalThis, {
  localStorage: {
    get length() { return disk.size; },
    key: (index: number) => [...disk.keys()][index] ?? null,
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException('Full', 'QuotaExceededError');
      disk.set(key, value);
    },
    removeItem: (key: string) => { removals++; disk.delete(key); },
  },
});

// Data written by the previous (localStorage) release, before the vault boots.
const legacyNote = { id: 'legacy_note', folderId: 'legacy_folder', title: 'Legacy note', createdAt: 1, sections: [{ id: 's1', title: 'One', content: 'kept' }] };
const legacyFolder = { id: 'legacy_folder', name: 'Legacy', parentId: null, level: 1, createdAt: 1 };
disk.set('uninote_guest_notes', JSON.stringify([legacyNote]));
disk.set('uninote_guest_folders', JSON.stringify([legacyFolder]));

const vault = await import('../src/lib/localVault');
await vault.hydrateLocalVault();

test('quota failures retain disk data and complete in-memory edits; retry recovers all', () => {
  removals = 0; // vault hydration already cleaned up the migrated legacy keys
  writeLocalValue('uninote_media_cache', 'legacy-media-do-not-delete');
  writeLocalValue('test', 'old-disk');
  full = true;
  assert.equal(writeLocalValue('test', 'complete-new-data'), false);
  assert.equal(disk.get('test'), 'old-disk');
  assert.equal(readLocalValue('test'), 'complete-new-data');
  assert.match(getStorageWarning() || '', /Export a backup/);
  assert.equal(removals, 0);
  assert.equal(disk.get('uninote_media_cache'), 'legacy-media-do-not-delete');
  full = false;
  assert.equal(retryPendingWrites(), true);
  assert.equal(disk.get('test'), 'complete-new-data');
  assert.equal(getStorageWarning(), null);
});

test('legacy localStorage notes migrate into IndexedDB instead of being lost', () => {
  const notes = vault.readNotes();
  assert.deepEqual(notes.map(note => note.id), ['legacy_note']);
  assert.equal(vault.readFolders()[0].name, 'Legacy');
  // Demo content must not be appended on top of a real, non-empty vault.
  assert.equal(notes.some(note => note.id.startsWith('demo_')), false);
});

test('notes larger than the old ~5 MB localStorage quota persist and read back intact', async () => {
  const bigContent = 'x'.repeat(6 * 1024 * 1024);
  const note = {
    id: 'big_note', folderId: 'legacy_folder', title: 'Big note', createdAt: 2,
    sections: [{ id: 's1', title: 'Long', content: bigContent }],
  };
  assert.equal(vault.writeNotes(undefined, [legacyNote, note]), true);
  await vault.flushVaultWrites();
  assert.equal(vault.readNotes().find(item => item.id === 'big_note')!.sections[0].content.length, bigContent.length);

  // And it is really on disk (IndexedDB), not only in the memory mirror.
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('uninote_vault_db');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const records = await new Promise<any[]>((resolve, reject) => {
    const request = db.transaction('notes', 'readonly').objectStore('notes').getAll();
    request.onsuccess = () => resolve(request.result as any[]);
    request.onerror = () => reject(request.error);
  });
  db.close();
  assert.ok(records.some(record => record.id === 'big_note' && record.data.sections[0].content.length === bigContent.length));
});

test('account scopes are fully isolated from the guest vault', async () => {
  vault.writeNotes('account-a', [{ id: 'a_note', folderId: 'general', title: 'A', createdAt: 3, sections: [] }]);
  vault.writeNotes('account-b', [{ id: 'b_note', folderId: 'general', title: 'B', createdAt: 4, sections: [] }]);
  await vault.flushVaultWrites();
  assert.deepEqual(vault.readNotes('account-a').map(note => note.id), ['a_note']);
  assert.deepEqual(vault.readNotes('account-b').map(note => note.id), ['b_note']);
  assert.equal(vault.readNotes().some(note => note.id === 'a_note'), false);
});

test('removed notes are deleted from IndexedDB, not just hidden', async () => {
  vault.writeNotes(undefined, [legacyNote]);
  await vault.flushVaultWrites();
  assert.deepEqual(vault.readNotes().map(note => note.id), ['legacy_note']);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('uninote_vault_db');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const records = await new Promise<any[]>((resolve, reject) => {
    const request = db.transaction('notes', 'readonly').objectStore('notes').getAll();
    request.onsuccess = () => resolve(request.result as any[]);
    request.onerror = () => reject(request.error);
  });
  db.close();
  assert.equal(records.some(record => record.id === 'big_note'), false);
  assert.equal(records.filter(record => record.scope === 'guest').length, 1);
});

test('an empty vault requested by the user is not re-seeded with demo notes', async () => {
  vault.writeNotes(undefined, []);
  await vault.flushVaultWrites();
  assert.deepEqual(vault.readNotes(), []);
});
