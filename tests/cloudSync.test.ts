import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWriteQueue, mergeVersions, authTransitionGuard, timestampMs } from '../src/lib/cloudSync';
import { promoteMediaContent } from '../src/lib/mediaPromotion';

test('per-note lanes serialize rapid writes while different notes/accounts remain independent', async () => {
  const enqueue = createWriteQueue();
  const seen: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const a = enqueue('alice/note', async () => { seen.push('a start'); await gate; seen.push('a end'); });
  const b = enqueue('alice/note', async () => { seen.push('b'); });
  await enqueue('bob/note', async () => { seen.push('bob'); });
  await enqueue('alice/other', async () => { seen.push('other'); });
  assert.deepEqual(seen, ['a start', 'bob', 'other']);
  release();
  await Promise.all([a, b]);
  assert.deepEqual(seen.slice(-2), ['a end', 'b']);
});

test('a rejected write does not poison its lane', async () => {
  const enqueue = createWriteQueue();
  await assert.rejects(enqueue('n', async () => { throw new Error('Offline'); }));
  assert.equal(await enqueue('n', async () => 'recovered'), 'recovered');
});

test('a caller giving up waiting does not release the underlying write lane', async () => {
  const enqueue = createWriteQueue();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let secondStarted = false;
  const first = enqueue('n', () => gate);
  assert.equal(await Promise.race([first.then(() => 'done'), Promise.resolve('UI timeout')]), 'UI timeout');
  const second = enqueue('n', async () => { secondStarted = true; });
  await Promise.resolve();
  assert.equal(secondStarted, false);
  release();
  await second;
  assert.equal(secondStarted, true);
});

test('timestamp merge prefers newer data and cloud ties; tombstones remain terminal', () => {
  assert.equal(mergeVersions([{ id: 'a', updatedAt: 5, title: 'local' }], [{ id: 'a', updatedAt: 5, title: 'cloud' }])[0].title, 'cloud');
  assert.equal(mergeVersions([{ id: 'a', updatedAt: 6 }], [{ id: 'a', updatedAt: 5 }])[0].updatedAt, 6);
  assert.deepEqual(mergeVersions([{ id: 'a', updatedAt: 100 }], [{ id: 'a', updatedAt: 1, deletedAt: 1 }]), []);
  assert.deepEqual(mergeVersions([{ id: 'a', updatedAt: 1, deletedAt: 1 }], [{ id: 'a', updatedAt: 200 }]), []);
  assert.equal(timestampMs({ seconds: 2, nanoseconds: 500000000 }), 2500);
});

test('same-UID auth callbacks do not invalidate navigation; account switches invalidate async work', () => {
  const guard = authTransitionGuard();
  const alice = guard.change('alice')!;
  assert.equal(guard.change('alice'), null);
  assert.equal(alice(), true);
  const bob = guard.change('bob')!;
  assert.equal(alice(), false);
  assert.equal(bob(), true);
  guard.change(null);
  assert.equal(bob(), false);
  guard.invalidate();
});

test('cloud promotion replaces complete tokens only, deduplicates and preserves surrounding markup', async () => {
  const seen: string[] = [];
  const input = 'Before\n![a](media_x.png) @@left:small@@\n![b](media_x.png)\n![c](media_x.png.more)\nAfter $E=mc^2$';
  const output = await promoteMediaContent(input, async id => { seen.push(id); return `https://example.com/${id}`; });
  assert.equal(seen.length, 2);
  assert.equal(output, input.replace(/media_x.png.more/g, 'https://example.com/media_x.png.more').replace(/(?<!example.com\/)media_x.png(?!\.more)/g, 'https://example.com/media_x.png'));
});

test('failed or insecure media promotion rejects instead of publishing broken references', async () => {
  await assert.rejects(promoteMediaContent('![a](media_a.png)', async () => { throw new Error('Storage denied'); }));
  await assert.rejects(promoteMediaContent('![a](media_a.png)', async () => 'http://unsafe.example/a.png'));
});

test('already promoted absolute image URLs are never promoted again or nested inside themselves', async () => {
  const content = '![a](https://example.supabase.co/storage/v1/object/public/vault-media/u/media_hash.png)\n![b](https://example.com/media_hash.png)\n![c](https://example.com/?image=media_hash.png)';
  let uploads = 0;
  assert.equal(await promoteMediaContent(content, async () => { uploads++; return 'https://example.com/new'; }), content);
  assert.equal(uploads, 0);
});
