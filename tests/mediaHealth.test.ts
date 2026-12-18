import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyMediaReferences } from '../src/lib/mediaHealth';

const local = (ids: string[]) => async (id: string) => ids.includes(id);

test('a failed cloud lookup never reports images as missing', async () => {
  // This is the post-login false alarm: storage listing + media table both
  // failed, so nothing is known about the cloud copy.
  const verdict = await classifyMediaReferences({
    ids: ['media_a', 'media_b'],
    receipts: new Set(),
    pending: [],
    cloud: new Set(),
    cloudChecked: false,
    hasLocal: local([]),
  });
  assert.deepEqual(verdict.missing, []);
  assert.equal(verdict.unverified, true);
});

test('an image present only in this browser is repaired, not reported', async () => {
  const verdict = await classifyMediaReferences({
    ids: ['media_a'],
    receipts: new Set(),
    pending: [],
    cloud: new Set(),
    cloudChecked: true,
    hasLocal: local(['media_a']),
  });
  assert.deepEqual(verdict.missing, []);
  assert.deepEqual(verdict.needsUpload, ['media_a']);
});

test('pending uploads and receipts count as present', async () => {
  const verdict = await classifyMediaReferences({
    ids: ['media_a', 'media_b', 'media_c'],
    receipts: new Set(['media_a']),
    pending: ['media_b'],
    cloud: new Set(['media_c']),
    cloudChecked: true,
    hasLocal: local([]),
  });
  assert.deepEqual(verdict.missing, []);
  assert.deepEqual(verdict.needsUpload, []);
});

test('a genuinely absent image is still reported once the cloud answered', async () => {
  const verdict = await classifyMediaReferences({
    ids: ['media_gone', 'media_here'],
    receipts: new Set(),
    pending: [],
    cloud: new Set(['media_here']),
    cloudChecked: true,
    hasLocal: local([]),
  });
  assert.deepEqual(verdict.missing, ['media_gone']);
  assert.equal(verdict.unverified, false);
});

test('guest scope (local is the whole truth) never reports missing', async () => {
  const verdict = await classifyMediaReferences({
    ids: ['media_a', 'media_b'],
    receipts: new Set(),
    pending: [],
    cloud: new Set(),
    cloudChecked: true,
    hasLocal: local(['media_b']),
  });
  assert.deepEqual(verdict.missing, ['media_a']);
  assert.deepEqual(verdict.needsUpload, ['media_b']);
});
