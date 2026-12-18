import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anchorScrollTop, anchorWordsForOffset, captureViewAnchor, findAnchorBox, normalizeWords,
  plainTextForMatching, sourceOffsetForAnchor, splitSourceBlocks, type ScrollAnchor, type ViewBox,
} from '../src/lib/scrollAnchor';

const box = (top: number, height: number, text: string): ViewBox => ({ top, height, text });

test('normalisation ignores case, accents and punctuation but keeps every script', () => {
  assert.deepEqual(normalizeWords('Café — Schrödinger’s 2nd'), ['cafe', 'schrodinger', 's', '2nd']);
  assert.deepEqual(normalizeWords('እና 3 ቁጥር'), ['እና', '3', 'ቁጥር']);
  assert.deepEqual(normalizeWords('   '), []);
});

test('math and media markers do not take part in text matching', () => {
  const plain = plainTextForMatching('The state vector $\\frac{5}{9}\\pi$ lives in a space\n\n![shot](media_1.png) @@center:medium@@');
  assert.equal(plain.includes('frac'), false);
  assert.equal(plain.includes('@@'), false);
  assert.equal(plain.includes('media_1'), false);
  assert.match(plain, /state vector/);
});

test('the anchor is the block at the top of the viewport, with its offset inside that block', () => {
  const boxes = [
    box(0, 200, 'Introduction to quantum mechanics and its postulates'),
    box(200, 400, 'The time dependent Schrodinger equation governs evolution'),
    box(600, 200, 'Probability density and the Born rule'),
  ];
  const anchor = captureViewAnchor(boxes, 260, 0.3)!;
  assert.equal(anchor.words[0], 'the');
  assert.equal(anchor.offset, 60);
  assert.equal(anchor.progress, 0.3);
});

test('a block with no words (an image or an equation) borrows the following words', () => {
  const anchor = captureViewAnchor([box(0, 200, ''), box(200, 100, 'Eigenvalues and diagonalisation')], 0, 0)!;
  assert.deepEqual(anchor.words, ['eigenvalues', 'and', 'diagonalisation']);
});

test('the same content re-flowed to a different height restores the same place', () => {
  const before = [box(0, 300, 'Spectral decomposition of a matrix'), box(300, 500, 'Worked example two by two')];
  const anchor = captureViewAnchor(before, 340, 0.2)!;
  // Same text, but the first block is now much shorter and the page scrolled.
  const after = [box(0, 100, 'Spectral decomposition of a matrix'), box(100, 900, 'Worked example two by two')];
  const target = anchorScrollTop(after, anchor, 4000);
  assert.equal(target, 100 + 40);
});

test('an anchor found mid-block does not apply an offset from a different block', () => {
  const boxes = [box(0, 100, 'Preface'), box(100, 300, 'Somewhere the reader stopped between these words here')];
  const anchor: ScrollAnchor = { words: ['between', 'these', 'words', 'here'], offset: 120, progress: 0.5 };
  assert.deepEqual(findAnchorBox(boxes, anchor), { index: 1, atStart: false });
  assert.equal(anchorScrollTop(boxes, anchor, 5000), 100);
});

test('without a text match the reader still lands near the same relative position', () => {
  const boxes = [box(0, 500, 'Completely different content')];
  const anchor: ScrollAnchor = { words: ['nothing', 'in', 'common', 'here'], offset: 10, progress: 0.25 };
  assert.equal(anchorScrollTop(boxes, anchor, 2000), 500);
});

test('restoring is clamped so it can never scroll past the end of a shorter document', () => {
  const boxes = [box(0, 500, 'Short document with words')];
  const anchor: ScrollAnchor = { words: ['short', 'document', 'with', 'words'], offset: 300, progress: 0.9 };
  assert.equal(anchorScrollTop(boxes, anchor, 120), 120);
});

test('source blocks keep their character ranges and skip the blank lines between them', () => {
  const markdown = '# Title\n\nFirst paragraph here.\n\n\nSecond paragraph here.';
  const blocks = splitSourceBlocks(markdown);
  assert.deepEqual(blocks.map(block => markdown.slice(block.start, block.end)), ['# Title', 'First paragraph here.', 'Second paragraph here.']);
});

test('a preview anchor maps back to the paragraph that contains it in the source', () => {
  const markdown = 'Intro line\n\nNormalisation of a matrix $A$ follows\n\nThe rank nullity theorem holds';
  const anchor: ScrollAnchor = { words: ['normalisation', 'of', 'a', 'matrix'], offset: 24, progress: 0.4 };
  const offset = sourceOffsetForAnchor(markdown, anchor);
  assert.equal(offset, markdown.indexOf('Normalisation'));
  assert.deepEqual(anchorWordsForOffset(markdown, offset).slice(0, 4), ['normalisation', 'of', 'a', 'matrix']);
});

test('anchor words skip equations so an equation-only paragraph still resolves by its neighbours', () => {
  const markdown = 'Text before\n\n$$\\frac{5}{9}\\pi$$\n\nText after';
  const words = anchorWordsForOffset(markdown, markdown.indexOf('$$'));
  assert.deepEqual(words.slice(0, 2), ['text', 'after']);
});

test('repeated passages resolve to the copy nearest the reader, not the first one', () => {
  const boxes = [
    box(0, 100, 'Worked example of a diagonal matrix'),
    box(100, 400, 'Filler text that separates the two examples'),
    box(500, 100, 'Worked example of a diagonal matrix'),
    box(600, 400, 'Closing remarks after the examples'),
  ];
  const anchor: ScrollAnchor = { words: ['worked', 'example', 'of', 'a'], offset: 0, progress: 0.8 };
  assert.equal(anchorScrollTop(boxes, anchor, 5000), 500);

  const markdown = 'Worked example of a diagonal matrix\n\nFiller that separates them\n\nWorked example of a diagonal matrix\n\nClosing remarks';
  const offset = sourceOffsetForAnchor(markdown, anchor);
  assert.equal(offset, markdown.lastIndexOf('Worked example'));
});
