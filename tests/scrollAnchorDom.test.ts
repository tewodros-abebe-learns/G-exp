import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

/* jsdom has no layout engine, so this test fakes the geometry the real browser
 * would report. It covers the glue between the rendered preview and the anchor
 * maths: the DOM adapter must read document coordinates, skip empty blocks and
 * hand the matcher something it can resolve. */

const dom = new JSDOM('<!doctype html><body><div class="note-content-container"></div></body>', { url: 'https://uni-v3.example/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  getComputedStyle: window.getComputedStyle.bind(window),
});

const layout = (element: Element, top: number, height: number) => {
  (element as any).getBoundingClientRect = () => ({
    top, bottom: top + height, left: 0, right: 600, width: 600, height, x: 0, y: top, toJSON() {},
  });
};

const { anchorScrollTop, captureViewAnchor, previewBoxes } = await import('../src/lib/scrollAnchor');

test('preview blocks are read in document coordinates and empty ones are skipped', () => {
  const container = document.querySelector<HTMLElement>('.note-content-container')!;
  (window as any).scrollY = 1000;
  container.innerHTML = '<h2>A first heading</h2><div class="media-embed-wrapper" style="height:0"></div><p>Body copy that follows</p>';
  const [heading, , paragraph] = Array.from(container.children) as HTMLElement[];
  layout(heading, 100, 60);
  layout(paragraph, 160, 200);

  const boxes = previewBoxes(container);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].top, 1100);
  assert.equal(boxes[1].text, 'Body copy that follows');
});

test('an anchor taken from the preview lands on the same paragraph after a re-flow', () => {
  const before = [{ top: 0, height: 300, text: 'Normalisation of a matrix' }, { top: 300, height: 260, text: 'The rank nullity theorem' }];
  const anchor = captureViewAnchor(before, 320, 0.25)!;
  // The rendered heights change once images and math have loaded.
  const after = [{ top: 0, height: 120, text: 'Normalisation of a matrix' }, { top: 120, height: 640, text: 'The rank nullity theorem' }];
  assert.equal(anchorScrollTop(after, anchor, 5000), 140);
});
