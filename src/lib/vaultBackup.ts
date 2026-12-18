import type { Note, Folder } from './vaultTypes';
import { getMediaReferences } from './mediaPromotion';
import { dataUrlToBlob } from '../utils/mediaStore';
export interface VaultBackup { format: 'uninote-vault'; version: 2; exportedAt: number; notes: Note[]; folders: Folder[]; media: Record<string, string>; missingMedia?: string[] }
export interface ImportPlan { notes: Note[]; folders: Folder[]; media: Record<string, string> }
const object = (value: any) => value && typeof value === 'object' && !Array.isArray(value);
const string = (value: any, fallback: string) => typeof value === 'string' ? value : fallback;
const timestamp = (value: any, fallback: number): number => {
  if (value == null) return fallback;
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (object(value) && typeof value.seconds === 'number' && Number.isFinite(value.seconds)
    && (value.nanoseconds == null || (Number.isInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1e9))) {
    return value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
  }
  throw new Error('Invalid backup timestamp');
};
/** Validate the entire document before committing any notes. Every source identity is remapped. */
export function planVaultImport(input: unknown, destination: string, makeId: () => string = () => crypto.randomUUID(), now = Date.now()): ImportPlan {
  const notes: any[] = []; const folders: any[] = []; const media: Record<string, string> = {};
  const addNote = (note: any, folderId?: string) => { if (notes.length >= 2000) throw new Error('Backup exceeds 2,000 notes'); if (!object(note)) throw new Error('Invalid note record'); notes.push({ ...note, folderId: folderId ?? note.folderId }); };
  const addFolders = (items: any[], parentId?: string, depth = 0) => {
    if (depth > 50) throw new Error('Folder nesting exceeds 50 levels');
    for (const folder of items) {
      if (folders.length >= 2000) throw new Error('Backup exceeds 2,000 folders');
      if (!object(folder) || folder.id != null && typeof folder.id !== 'string' || folder.parentId != null && typeof folder.parentId !== 'string') throw new Error('Invalid folder record');
      const id = string(folder.id, `source_folder_${folders.length}`);
      folders.push({ ...folder, id, parentId: parentId ?? folder.parentId ?? null });
      if (folder.notes != null) { if (!Array.isArray(folder.notes)) throw new Error('Invalid folder notes'); folder.notes.forEach((note: any) => addNote(note, id)); }
      const children = folder.folders ?? folder.children;
      if (children != null) { if (!Array.isArray(children)) throw new Error('Invalid subfolders'); addFolders(children, id, depth + 1); }
    }
  };
  if (Array.isArray(input)) input.forEach(note => addNote(note));
  else if (object(input)) {
    const data = input as any;
    if (data.version != null && data.format === 'uninote-vault' && data.version !== 2) throw new Error('Unsupported backup version');
    if (data.notes != null || data.folders != null) {
      if (data.notes != null && !Array.isArray(data.notes) || data.folders != null && !Array.isArray(data.folders)) throw new Error('Invalid vault collections');
      (data.notes || []).forEach((note: any) => addNote(note)); addFolders(data.folders || []);
    } else addNote(data);
    if (data.media != null) {
      if (!object(data.media)) throw new Error('Invalid media archive');
      for (const [id, value] of Object.entries(data.media)) {
        if (!/^media_[a-zA-Z0-9._-]+$/.test(id) || typeof value !== 'string') throw new Error('Invalid media archive entry');
        const blob = dataUrlToBlob(value);
        if (blob.size > 25 * 1024 * 1024) throw new Error('Archived image exceeds 25 MB');
        media[id] = value;
      }
    }
  } else throw new Error('Expected a note, note array or vault backup');
  if (notes.length > 2000 || folders.length > 2000) throw new Error('Backup exceeds 2,000 notes or folders');
  if (!notes.length && !folders.length) throw new Error('Backup is empty');
  const folderMap = new Map<string, string>(); const sourceFolders = new Map<string, any>();
  for (const folder of folders) {
    if (folderMap.has(folder.id)) throw new Error('Duplicate folder ID');
    folderMap.set(folder.id, `folder_${makeId()}`); sourceFolders.set(folder.id, folder);
  }
  const importedFolders = folders.map(folder => {
    let parent = folder.parentId; let level = 0; const visited = new Set<string>([folder.id]);
    while (parent && sourceFolders.has(parent)) {
      if (visited.has(parent)) throw new Error('Backup contains a folder cycle');
      visited.add(parent); level++; parent = sourceFolders.get(parent).parentId;
    }
    return { id: folderMap.get(folder.id)!, name: string(folder.name, 'Imported Folder').slice(0, 200), parentId: folderMap.get(folder.parentId) || null, level, createdAt: timestamp(folder.createdAt, now), updatedAt: timestamp(folder.updatedAt, now) };
  });
  const noteIds = new Set<string>();
  const importedNotes = notes.map(note => {
    if (note.id != null) { if (typeof note.id !== 'string' || noteIds.has(note.id)) throw new Error('Invalid or duplicate note ID'); noteIds.add(note.id); }
    const sections = note.sections ?? note.sectionsArray ?? (typeof note.content === 'string' ? [{ title: 'Introduction', content: note.content }] : null);
    if (!Array.isArray(sections) || !sections.length || sections.length > 500) throw new Error('Each note must contain 1–500 sections');
    const sectionIds = new Set<string>();
    return { id: `note_${makeId()}`, folderId: folderMap.get(note.folderId) || destination, title: string(note.title ?? note.name, 'Imported Note').slice(0, 300), createdAt: timestamp(note.createdAt, now), updatedAt: timestamp(note.updatedAt, now), isImported: true, isLocalOnly: true,
      sections: sections.map((section: any, index: number) => {
        if (!object(section) || typeof section.content !== 'string') throw new Error('Invalid section content');
        const id = string(section.id, `s_${index}`); if (sectionIds.has(id)) throw new Error('Duplicate section ID'); sectionIds.add(id);
        return { id, title: string(section.title, `Section ${index + 1}`), content: section.content };
      }) } as Note;
  });
  return { notes: importedNotes, folders: importedFolders, media };
}
export async function createVaultBackup(
  notes: Note[],
  folders: Folder[],
  readBlob: (id: string) => Promise<Blob | null>,
  options: { allowMissing?: boolean } = {},
): Promise<VaultBackup> {
  const media: Record<string, string> = {};
  const missingMedia: string[] = [];
  let bytes = new TextEncoder().encode(JSON.stringify({ notes, folders })).length;
  for (const id of new Set(notes.flatMap(note => note.sections.flatMap(section => getMediaReferences(section.content))))) {
    const blob = await readBlob(id);
    if (!blob) {
      // A single dead reference must not make the whole vault unexportable, but
      // silently dropping it would produce a backup that looks complete when it
      // is not. Default behaviour stays strict; callers may opt in to a partial
      // export and surface exactly which images were left out.
      if (!options.allowMissing) throw new Error(`Cannot export missing image ${id}; restore it before backing up.`);
      missingMedia.push(id);
      continue;
    }
    bytes += Math.ceil(blob.size / 3) * 4 + id.length + blob.type.length + 64;
    if (bytes > 50 * 1024 * 1024 - 1024) throw new Error('Portable backup exceeds 50 MB. Export fewer notes or individual sections instead.');
    media[id] = await blobDataUrl(blob);
  }
  return {
    format: 'uninote-vault', version: 2, exportedAt: Date.now(),
    notes: structuredClone(notes), folders: structuredClone(folders), media,
    ...(missingMedia.length ? { missingMedia } : {}),
  };
}
export async function blobDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer()); let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${blob.type};base64,${btoa(binary)}`;
}
export function backupMarkdown(backup: VaultBackup): string {
  return backup.notes.map(note => `# ${note.title}\n\n` + note.sections.map(section => `## ${section.title}\n\n${section.content.replace(/(^|[\s(])(media_[a-zA-Z0-9._-]+)(?=[\s)"']|$)/gm, (_, prefix, id) => prefix + (backup.media[id] || id))}`).join('\n\n')).join('\n\n---\n\n');
}
export function downloadFile(content: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type })); const link = document.createElement('a');
  link.href = url; link.download = filename.replace(/[\\/:*?"<>|]/g, '_'); link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ import */

export interface ImportCommitInput {
  plan: ImportPlan;
  existingFolders: Folder[];
  existingNotes: Note[];
  /** Folder the reader is currently inside; imported items are placed there. */
  destinationId?: string | null;
  now?: number;
}

export interface ImportCommit {
  folders: Folder[];
  notes: Note[];
  /** Folder the imported notes ended up in, so the UI can navigate there. */
  destinationId: string | null;
}

/**
 * Merge an import plan into the vault.
 *
 * Importing used to be ambiguous: notes carrying their own folder ids landed in
 * freshly remapped folders while the folder the reader had created and opened
 * stayed empty, and notes whose folder was not part of the backup could end up
 * unreachable. Here the destination folder the reader is inside always wins:
 * top-level imported folders are nested under it, notes with an unknown folder
 * go into it, and every returned note is guaranteed to point at a folder that
 * exists in the returned folder list.
 */
export function commitVaultImport({ plan, existingFolders, existingNotes, destinationId, now = Date.now() }: ImportCommitInput): ImportCommit {
  const known = new Set(existingFolders.map(folder => folder.id));
  const destination = destinationId && known.has(destinationId) ? destinationId : null;

  const folders: Folder[] = plan.folders.map(folder => ({
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId && plan.folders.some(candidate => candidate.id === folder.parentId)
      ? folder.parentId
      : (destination ?? (folder.parentId && known.has(folder.parentId) ? folder.parentId : null)),
    level: 0,
    createdAt: folder.createdAt ?? now,
    updatedAt: folder.updatedAt ?? folder.createdAt ?? now,
  }));

  // Levels drive indentation and folder limits: recompute them from the merged
  // tree instead of trusting numbers from another vault.
  const levelOf = new Map<string, number>(existingFolders.map(folder => [folder.id, folder.level || 0]));
  const pending = new Map(folders.map(folder => [folder.id, folder]));
  for (let pass = 0; pass < 60 && pending.size; pass += 1) {
    for (const [id, folder] of [...pending]) {
      if (folder.parentId && pending.has(folder.parentId)) continue;
      const parentLevel = folder.parentId ? levelOf.get(folder.parentId) : undefined;
      folder.level = folder.parentId ? (parentLevel ?? 0) + 1 : 0;
      levelOf.set(id, folder.level);
      pending.delete(id);
    }
    if (pending.size === 0) break;
  }
  for (const folder of pending.values()) { folder.parentId = destination; folder.level = destination ? (levelOf.get(destination) ?? 0) + 1 : 0; levelOf.set(folder.id, folder.level); }

  const mergedFolders = [...existingFolders, ...folders];
  const folderIds = new Set(mergedFolders.map(folder => folder.id));
  const fallbackRoot = mergedFolders.find(folder => !folder.parentId)?.id ?? null;

  let notesFolder = destination ?? fallbackRoot;
  const planNotes = plan.notes.map(note => ({ ...note }));
  const needsFallback = planNotes.some(note => !note.folderId || !folderIds.has(note.folderId));
  if (!notesFolder && needsFallback) {
    const created: Folder = { id: `folder_${Math.random().toString(36).slice(2)}_${now}`, name: 'Imported Notes', parentId: null, level: 0, createdAt: now, updatedAt: now };
    mergedFolders.push(created);
    folderIds.add(created.id);
    notesFolder = created.id;
  }

  for (const note of planNotes) {
    if (!note.folderId || !folderIds.has(note.folderId)) note.folderId = notesFolder || destination || '';
    note.updatedAt = note.updatedAt ?? now;
  }

  return { folders: mergedFolders, notes: [...planNotes, ...existingNotes], destinationId: notesFolder };
}
