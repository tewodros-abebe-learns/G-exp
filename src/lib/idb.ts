/** Small, dependency-free IndexedDB helpers shared by the vault, the device
 *  folder mirror and the sync outbox. IndexedDB is used instead of
 *  localStorage because notes with images routinely exceed the ~5 MB
 *  localStorage quota by an order of magnitude. */

export interface StoreSpec {
  name: string;
  keyPath: string;
  indexes?: { name: string; keyPath: string | string[]; unique?: boolean }[];
}

export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

export function openDatabase(name: string, version: number, stores: StoreSpec[]): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser'));
      return;
    }
    let blocked = false;
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const spec of stores) {
        const store = db.objectStoreNames.contains(spec.name)
          ? request.transaction!.objectStore(spec.name)
          : db.createObjectStore(spec.name, { keyPath: spec.keyPath });
        for (const index of spec.indexes || []) {
          if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, { unique: Boolean(index.unique) });
          }
        }
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error(`Cannot open ${name}`));
    request.onblocked = () => {
      if (blocked) return;
      blocked = true;
      // Another tab is holding an older version open; it closes on
      // `versionchange`, so give it a moment instead of failing the user.
      setTimeout(() => reject(new Error(`${name} upgrade is blocked by another tab`)), 4000);
    };
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
  });
}

export async function putAll<T>(db: IDBDatabase, storeName: string, records: T[]): Promise<void> {
  if (!records.length) return;
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const record of records) store.put(record);
  await transactionDone(tx);
}

export async function putOne<T>(db: IDBDatabase, storeName: string, record: T): Promise<void> {
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(record);
  await transactionDone(tx);
}

export async function deleteKeys(db: IDBDatabase, storeName: string, keys: IDBValidKey[]): Promise<void> {
  if (!keys.length) return;
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const key of keys) store.delete(key);
  await transactionDone(tx);
}

export async function getAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  const tx = db.transaction(storeName, 'readonly');
  return requestResult(tx.objectStore(storeName).getAll()) as Promise<T[]>;
}

export async function getOne<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const tx = db.transaction(storeName, 'readonly');
  return requestResult(tx.objectStore(storeName).get(key)) as Promise<T | undefined>;
}

export async function count(db: IDBDatabase, storeName: string): Promise<number> {
  const tx = db.transaction(storeName, 'readonly');
  return requestResult(tx.objectStore(storeName).count());
}

/** Ask the browser to keep this origin's storage (`persist`), so that notes
 *  and images are not evicted when the device runs low on space. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number }> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    return { usage: estimate?.usage || 0, quota: estimate?.quota || 0 };
  } catch {
    return { usage: 0, quota: 0 };
  }
}
