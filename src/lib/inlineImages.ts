/** One-time migration of images embedded as base64 inside stored notes.
 *
 *  Older builds could persist `data:image/...` straight in note text. Those
 *  blobs belong in the media vault (IndexedDB) so notes stay small enough to
 *  sync quickly, mirror to a phone folder and export. The migration is
 *  idempotent, per scope, and never deletes the original note if a blob write
 *  fails (sanitizeContentImages commits the blob before replacing the text).
 */
import { sanitizeContentImages } from '../utils/mediaStore';
import { listVaultScopes, readMeta, readNotes, writeMeta, writeNotes } from './localVault';
import type { Note } from './vaultTypes';

async function migrateScope(scope: string): Promise<void> {
  if (readMeta(`inline_images_${scope}`) === '1') return;
  const notes = readNotes(scope);
  const affected = notes.filter(note => note.sections.some(section => section.content.includes('data:image/')));
  if (affected.length) {
    const updated = new Map<string, Note>();
    for (const note of affected) {
      try {
        const sections = await Promise.all(note.sections.map(async section => ({
          ...section,
          content: await sanitizeContentImages(section.content),
        })));
        updated.set(note.id, { ...note, sections });
      } catch {
        return; // Try again on the next launch; nothing was lost.
      }
    }
    writeNotes(scope, notes.map(note => updated.get(note.id) || note));
  }
  writeMeta(`inline_images_${scope}`, '1');
}

export async function migrateInlineImages(): Promise<void> {
  for (const scope of listVaultScopes()) {
    await migrateScope(scope).catch(() => undefined);
  }
}
