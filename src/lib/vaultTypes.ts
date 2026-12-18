/** Shared vault types. These used to live in firebase.ts; storage is now
 *  browser-first (IndexedDB + a folder on the device) with Supabase as the
 *  optional encrypted-at-rest cloud mirror. */
export interface NoteSection { id: string; title: string; content: string }

export interface Note {
  id: string;
  folderId: string;
  title: string;
  sections: NoteSection[];
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number;
  isLocalOnly?: boolean;
  isImported?: boolean;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  level: number;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number;
}

/** Minimal user shape consumed by the UI (Supabase user mapped onto it). */
export interface VaultUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isAnonymous: boolean;
}

export const timestampMs = (value: any): number => {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.seconds === 'number') return value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
  return Date.parse(value) || 0;
};

export const versionOf = (item: { updatedAt?: any; createdAt?: any }): number =>
  timestampMs(item?.updatedAt ?? item?.createdAt ?? 0);

export type VaultScope = string;
export const GUEST_SCOPE: VaultScope = 'guest';
export const scopeFor = (userId?: string | null): VaultScope => (userId ? userId : GUEST_SCOPE);
