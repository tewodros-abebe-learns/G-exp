import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectOrphanMedia, totalBytes, MEDIA_GRACE_MS } from '../src/lib/mediaCleanup';

const DAY = 24 * 60 * 60 * 1000;
const now = 1_800_000_000_000;

test('images referenced by any note are never collected', () => {
  const candidates = [
    { id: 'media_a', createdAt: now - 30 * DAY, size: 10 },
    { id: 'media_b', createdAt: now - 30 * DAY, size: 20 },
  ];
  const orphans = selectOrphanMedia(candidates, ['media_a'], now);
  assert.deepEqual(orphans.map(item => item.id), ['media_b']);
});

test('recently stored images are kept even when nothing references them yet', () => {
  const candidates = [{ id: 'media_new', createdAt: now - 60 * 1000, size: 5 }];
  assert.deepEqual(selectOrphanMedia(candidates, [], now), []);
});

test('records without a creation time are left alone', () => {
  const candidates = [{ id: 'media_legacy', createdAt: 0, size: 5 }];
  assert.deepEqual(selectOrphanMedia(candidates, [], now), []);
});

test('the grace period is honoured exactly at the boundary', () => {
  const candidate = [{ id: 'media_edge', createdAt: now - MEDIA_GRACE_MS, size: 1 }];
  assert.deepEqual(selectOrphanMedia(candidate, [], now), []);
  const older = [{ id: 'media_edge', createdAt: now - MEDIA_GRACE_MS - 1, size: 1 }];
  assert.equal(selectOrphanMedia(older, [], now).length, 1);
});

test('freed bytes are reported for the toast', () => {
  const orphans = selectOrphanMedia([
    { id: 'media_x', createdAt: now - 20 * DAY, size: 2048 },
    { id: 'media_y', createdAt: now - 20 * DAY, size: 1024 },
  ], [], now);
  assert.equal(totalBytes(orphans), 3072);
});

test('trash references passed in are preserved', () => {
  const candidates = [{ id: 'media_trashed', createdAt: now - 40 * DAY, size: 9 }];
  assert.deepEqual(selectOrphanMedia(candidates, ['media_trashed'], now), []);
});
