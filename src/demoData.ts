/** Compatibility layer for the UI's synchronous vault reads.
 *
 *  The actual persistence lives in lib/localVault.ts (IndexedDB + memory
 *  mirror + device-folder mirror). These helpers keep their old names so the
 *  editor code stays unchanged, but they no longer touch localStorage.
 */
import { DEMO_FOLDERS, DEMO_NOTES } from './demoSeed';
import { readFolders, readNotes, writeFolders, writeNotes, hydrateLocalVault } from './lib/localVault';
import { GUEST_SCOPE } from './lib/vaultTypes';
import type { Folder, Note } from './lib/vaultTypes';

export { DEMO_FOLDERS, DEMO_NOTES };

export const loadGuestFolders = (userId?: string): Folder[] => readFolders(userId || GUEST_SCOPE);
export const saveGuestFolders = (folders: Folder[], userId?: string): boolean => writeFolders(userId || GUEST_SCOPE, folders);
export const loadGuestNotes = (userId?: string): Note[] => readNotes(userId || GUEST_SCOPE);
export const saveGuestNotes = (notes: Note[], userId?: string): boolean => writeNotes(userId || GUEST_SCOPE, notes);

/** Wipe the local (guest) vault demo content and re-seed the examples. */
export const resetGuestDemoData = () => {
  writeFolders(GUEST_SCOPE, DEMO_FOLDERS);
  writeNotes(GUEST_SCOPE, DEMO_NOTES);
};

export const isDemoNoteModified = (note: Note): boolean => {
  if (!note.id.startsWith('demo_')) return true;
  const original = DEMO_NOTES.find(d => d.id === note.id);
  if (!original) return true;
  if (note.title !== original.title) return true;
  if (note.sections.length !== original.sections.length) return true;
  for (let i = 0; i < note.sections.length; i++) {
    if (note.sections[i].title !== original.sections[i]?.title) return true;
    if (note.sections[i].content !== original.sections[i]?.content) return true;
  }
  return false;
};

export const isDemoFolderModified = (folder: Folder): boolean => {
  if (!folder.id.startsWith('demo_')) return true;
  const original = DEMO_FOLDERS.find(d => d.id === folder.id);
  if (!original) return true;
  if (folder.name !== original.name) return true;
  if (folder.parentId !== original.parentId) return true;
  return false;
};

export { hydrateLocalVault };
