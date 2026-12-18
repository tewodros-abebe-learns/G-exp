import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitVaultImport, planVaultImport } from '../src/lib/vaultBackup';
import { rewriteMediaReferences } from '../src/lib/mediaPromotion';
import type { Folder, Note } from '../src/lib/vaultTypes';

const folder = (id: string, parentId: string | null = null, level = 0): Folder => ({ id, name: id, parentId, level, createdAt: 1 });

const note = (id: string, folderId: string) => ({
  id, title: id, folderId, createdAt: 1, updatedAt: 1,
  sections: [{ id: 's1', title: 'Main', content: 'Body' }],
}) as Note;

let counter = 0;
const makeId = () => `id${++counter}`;

const backup = () => ({
  format: 'uninote-vault', version: 2, exportedAt: 1,
  folders: [
    { id: 'srcRoot', name: 'Algorithms', parentId: null, createdAt: 1, updatedAt: 1, notes: [{ id: 'n1', title: 'Dijkstra', content: 'Body one', createdAt: 1 }] },
    { id: 'srcChild', name: 'Shortest Path', parentId: 'srcRoot', createdAt: 1, updatedAt: 1, notes: [{ id: 'n2', title: 'A*', content: 'Body two', createdAt: 1 }] },
  ],
  notes: [] as any[],
});

test('importing a backup places the whole tree inside the folder the reader is in', () => {
  counter = 0;
  const existing = [folder('mine', null, 0)];
  const plan = planVaultImport(backup(), 'mine', makeId);
  const result = commitVaultImport({ plan, existingFolders: existing, existingNotes: [], destinationId: 'mine', now: 10 });

  const importedRoot = result.folders.find(f => f.name === 'Algorithms')!;
  const importedChild = result.folders.find(f => f.name === 'Shortest Path')!;
  assert.equal(importedRoot.parentId, 'mine');
  assert.equal(importedRoot.level, 1);
  assert.equal(importedChild.parentId, importedRoot.id);
  assert.equal(importedChild.level, 2);
  assert.equal(result.notes.length, 2);
  assert.equal(result.notes.find(n => n.title === 'Dijkstra')!.folderId, importedRoot.id);
  assert.equal(result.notes.find(n => n.title === 'A*')!.folderId, importedChild.id);
  assert.equal(result.destinationId, 'mine');
});

test('notes whose folder is not part of the backup land in the reader folder, never orphaned', () => {
  counter = 0;
  const existing = [folder('mine', null, 0)];
  const plan = planVaultImport([{ id: 'x', title: 'Loose', content: 'text', folderId: 'gone_folder' }], 'mine', makeId);
  const result = commitVaultImport({ plan, existingFolders: existing, existingNotes: [], destinationId: 'mine' });

  assert.equal(result.notes.length, 1);
  assert.equal(result.notes[0].folderId, 'mine');
  const ids = new Set(result.folders.map(f => f.id));
  for (const item of result.notes) assert.ok(ids.has(item.folderId), `note ${item.title} points at a missing folder`);
});

test('importing at the root keeps the backup tree at the top level', () => {
  counter = 0;
  const existing = [folder('rootA', null, 0)];
  const plan = planVaultImport(backup(), 'rootA', makeId);
  const result = commitVaultImport({ plan, existingFolders: existing, existingNotes: [], destinationId: null });

  const importedRoot = result.folders.find(f => f.name === 'Algorithms')!;
  assert.equal(importedRoot.parentId, null);
  assert.equal(importedRoot.level, 0);
});

test('a stale destination is ignored and notes still reach an existing folder', () => {
  counter = 0;
  const existing = [folder('rootA', null, 0)];
  const plan = planVaultImport([{ title: 'Loose note', content: 'text' }], 'deleted_folder', makeId);
  const result = commitVaultImport({ plan, existingFolders: existing, existingNotes: [], destinationId: 'deleted_folder' });

  assert.equal(result.notes[0].folderId, 'rootA');
  assert.equal(result.destinationId, 'rootA');
});

test('an empty vault gets a real folder instead of notes pointing nowhere', () => {
  counter = 0;
  const plan = planVaultImport([{ title: 'First note', content: 'text' }], 'missing', makeId);
  const result = commitVaultImport({ plan, existingFolders: [], existingNotes: [], destinationId: null });

  assert.equal(result.folders.length, 1);
  assert.equal(result.folders[0].name, 'Imported Notes');
  assert.equal(result.notes[0].folderId, result.folders[0].id);
  assert.ok(Number.isFinite(result.folders[0].updatedAt));
});

test('existing notes and folders are preserved in their original order', () => {
  counter = 0;
  const existing = [folder('rootA', null, 0), folder('child', 'rootA', 1)];
  const existingNotes = [note('keep1', 'rootA'), note('keep2', 'child')];
  const plan = planVaultImport([{ title: 'New', content: 'text' }], 'rootA', makeId);
  const result = commitVaultImport({ plan, existingFolders: existing, existingNotes, destinationId: 'rootA' });

  assert.deepEqual(result.folders.slice(0, 2).map(f => f.id), ['rootA', 'child']);
  assert.deepEqual(result.notes.map(n => n.id).slice(1), ['keep1', 'keep2']);
  assert.equal(result.notes[0].title, 'New');
});

test('imported media references are rewritten even when glued to markup', () => {
  const map = new Map([['media_a', 'media_new_a'], ['media_b', 'media_new_b']]);
  const html = '<img src="media_a"> and ![x](media_b) plus (media_c) here';
  assert.equal(
    rewriteMediaReferences(html, map),
    '<img src="media_new_a"> and ![x](media_new_b) plus (media_c) here',
  );
});

test('rewriting leaves unknown media ids untouched', () => {
  const html = 'text media_keep ![y](media_keep) end';
  assert.equal(rewriteMediaReferences(html, new Map()), html);
});
