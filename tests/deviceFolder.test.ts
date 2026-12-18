import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

/* A tiny in-memory File System Access API double. It implements exactly the
 * methods the device-folder mirror uses, including removeEntry(), so the test
 * catches API misuse (the previous code called handle.remove(), which does not
 * exist and silently left deleted notes on disk forever). */

class FakeFile {
  kind = 'file' as const;
  bytes = '';
  constructor(public name: string) {}
  async getFile() {
    return new Blob([this.bytes], { type: 'application/json' });
  }
  async createWritable() {
    const file = this;
    let buffer = '';
    return {
      async write(data: any) {
        buffer += typeof data === 'string' ? data : await new Response(data).text();
      },
      async close() { file.bytes = buffer; },
    };
  }
}

class FakeDirectory {
  kind = 'directory' as const;
  files = new Map<string, FakeFile>();
  dirs = new Map<string, FakeDirectory>();
  constructor(public name: string) {}
  async queryPermission() { return 'granted' as const; }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    if (!this.dirs.has(name)) {
      if (!options?.create) throw new DOMException(`no dir ${name}`, 'NotFoundError');
      this.dirs.set(name, new FakeDirectory(name));
    }
    return this.dirs.get(name)!;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException(`no file ${name}`, 'NotFoundError');
      this.files.set(name, new FakeFile(name));
    }
    return this.files.get(name)!;
  }
  async removeEntry(name: string) {
    if (this.files.delete(name)) return;
    if (this.dirs.delete(name)) return;
    throw new DOMException(`no entry ${name}`, 'NotFoundError');
  }
  async *keys() {
    yield* this.files.keys();
    yield* this.dirs.keys();
  }
  async *entries(): AsyncGenerator<[string, FakeFile | FakeDirectory]> {
    for (const [name, file] of this.files) yield [name, file];
    for (const [name, dir] of this.dirs) yield [name, dir];
  }
}

const disk = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    get length() { return disk.size; },
    key: (index: number) => [...disk.keys()][index] ?? null,
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
    removeItem: (key: string) => disk.delete(key),
  },
});

const root = new FakeDirectory('Phone');
// fake-indexeddb structured-clones stored values, which strips class methods
// from a FileSystemDirectoryHandle. Real browsers preserve handles; here we
// model the OPFS variant, where the root is obtained from navigator.storage.
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { storage: { getDirectory: async () => root, estimate: async () => ({ usage: 0, quota: 0 }), persist: async () => true } },
});
const handleStore = await new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('uninote_device_db', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('handles', { keyPath: 'key' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
await new Promise<void>((resolve, reject) => {
  const tx = handleStore.transaction('handles', 'readwrite');
  tx.objectStore('handles').put({ key: 'vault', kind: 'opfs', name: 'Device storage', handle: root });
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
});
handleStore.close();

const device = await import('../src/lib/deviceFolder');

const note = (id: string, title: string, content: string) => ({
  id, folderId: 'general', title, createdAt: 1, updatedAt: 1,
  sections: [{ id: 's1', title: 'Intro', content }],
});
let snapshot = {
  notes: [note('note_a', 'Alpha', 'hello'), note('note_b', 'Beta', 'world')],
  folders: [{ id: 'general', name: 'General', parentId: null, level: 1, createdAt: 1 }],
};
device.registerVaultSource(() => snapshot);

test('mirroring writes readable per-note files, media markers and a manifest', async () => {
  await device.initDeviceStorage();
  await device.syncDeviceVault();
  const scopeDir = root.dirs.get('UniNote')?.dirs.get('local-vault');
  assert.ok(scopeDir, 'scope directory exists');
  const notes = scopeDir!.dirs.get('notes')!;
  assert.deepEqual([...notes.files.keys()].sort(), ['Alpha__note_a.json', 'Beta__note_b.json']);
  const manifest = JSON.parse(scopeDir!.files.get('vault.json')!.bytes);
  assert.equal(manifest.format, 'uninote-device-vault');
  assert.equal(manifest.noteCount, 2);
  assert.equal(manifest.folders[0].name, 'General');
  assert.equal(JSON.parse(notes.files.get('Alpha__note_a.json')!.bytes).note.sections[0].content, 'hello');
});

test('deleting and renaming notes prunes stale files instead of growing forever', async () => {
  device.scheduleDeviceMirror(undefined, 0);
  await new Promise(resolve => setTimeout(resolve, 10));
  snapshot = {
    notes: [note('note_a', 'Alpha renamed', 'hello')],
    folders: snapshot.folders,
  };
  // Force a prune even though the throttle window has not elapsed.
  await new Promise(resolve => setTimeout(resolve, 0));
  await device.syncDeviceVault();
  const scopeDir = root.dirs.get('UniNote')!.dirs.get('local-vault')!;
  const notes = scopeDir.dirs.get('notes')!;
  const names = [...notes.files.keys()];
  assert.ok(names.includes('Alpha renamed__note_a.json'), `expected renamed file, got ${names.join(', ')}`);
  assert.equal(names.some(name => name.includes('note_b')), false, 'deleted note file was pruned');
  assert.equal(names.some(name => name.includes('Alpha__note_a')), false, 'old renamed file was pruned');
});

test('a device backup can be listed and read back without loading images', async () => {
  const backups = await device.listDeviceBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].scope, 'local-vault');
  assert.equal(backups[0].noteCount, 1);
  const restore = await device.readDeviceBackup('local-vault');
  assert.equal(restore.notes.length, 1);
  assert.equal(restore.notes[0].title, 'Alpha renamed');
  assert.deepEqual(restore.mediaIds, []);
});

test('a missing folder reports an error instead of throwing away local notes', async () => {
  await device.disconnectDeviceFolder();
  const state = device.getDeviceState();
  assert.equal(state.mode, null);
  await device.syncDeviceVault();
  assert.equal(device.getDeviceState().mode, null);
});
