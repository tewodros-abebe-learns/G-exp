/**
 * Keeps the reader's place when switching between preview and editing.
 *
 * The preview and the editor are two very different DOM trees: paragraph
 * heights change, images load, math is taller than the raw LaTeX. Restoring the
 * raw `window.scrollY` (or, worse, a scroll value saved minutes ago) pushed the
 * reader to the top of the note. Instead we anchor on *content*:
 *
 *   1. remember the words of the block at the top of the viewport plus how far
 *      into that block the reader was,
 *   2. after the switch, find the block with those words in the other view and
 *      put it back at the same place,
 *   3. if the words cannot be found (a block that is nothing but an image or an
 *      equation), fall back to the relative position in the document so the
 *      reader still lands near where they were instead of at the top.
 *
 * Everything that needs layout is isolated in the small DOM adapters at the
 * bottom; the matching logic is pure and unit-tested.
 */

export interface ViewBox {
  /** Document-space top edge (px). */
  top: number;
  /** Height (px). */
  height: number;
  /** Raw text of the block; matching normalises it. */
  text: string;
}

export interface ScrollAnchor {
  /** Normalised leading words of the block the reader was looking at. */
  words: string[];
  /** Distance from the block's top edge to the top of the viewport (px). */
  offset: number;
  /** Fallback: 0..1 progress through the scrollable document. */
  progress: number;
}

/** How many words identify an anchor. */
const ANCHOR_WORDS = 8;
/** How many leading words must agree before we trust a match. */
const MATCH_WORDS = 4;

const WORD_RE = /[\p{L}\p{N}]+/gu;

export function normalizeWords(input: string): string[] {
  if (!input) return [];
  const plain = input.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return plain.match(WORD_RE) || [];
}

const MATH_PATTERN = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\\begin\{[^}]*\}[\s\S]*?\\end\{[^}]*\}|\$[^$\n]*?\$/g;
const MEDIA_MARKER = /@@(?:left|center|right)[:-](?:small|medium|large|full)@@/gi;

/** Markdown/LaTeX stripped down to the words a reader would recognise, so the
 *  source (`$\\frac{5}{9}\\pi$`) and the rendered DOM (glyphs) can be compared. */
export function plainTextForMatching(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(MEDIA_MARKER, ' ')
    .replace(MATH_PATTERN, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#~|]+/g, ' ');
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** The block the reader is looking at, identified by its leading words. */
export function captureViewAnchor(boxes: ViewBox[], viewportTop: number, progress: number): ScrollAnchor | null {
  if (!boxes.length) return null;
  let index = boxes.findIndex(box => box.top + box.height > viewportTop + 2);
  if (index < 0) index = boxes.length - 1;

  // A block made of one image (or one equation) has no words; borrow the words
  // of the following blocks so the anchor still identifies a place.
  const words: string[] = [];
  for (let i = index; i < boxes.length && words.length < ANCHOR_WORDS; i += 1) {
    words.push(...normalizeWords(boxes[i].text));
  }

  const box = boxes[index];
  return {
    words: words.slice(0, ANCHOR_WORDS),
    offset: clamp(viewportTop - box.top, 0, Math.max(0, box.height - 2)),
    progress: clamp(progress, 0, 1),
  };
}

/** Index of `target` inside `candidate`, or -1. */
function indexOfWords(candidate: string[], target: string[], need: number): number {
  if (need <= 0 || candidate.length < need) return -1;
  for (let i = 0; i + need <= candidate.length; i += 1) {
    let matched = true;
    for (let j = 0; j < need; j += 1) {
      if (candidate[i + j] !== target[j]) { matched = false; break; }
    }
    if (matched) return i;
  }
  return -1;
}

export function findAnchorBox(boxes: ViewBox[], anchor: ScrollAnchor): { index: number; atStart: boolean } | null {
  const target = anchor.words.slice(0, 6);
  const need = Math.min(MATCH_WORDS, target.length);
  if (need < 2) return null;
  let fallback: { index: number; atStart: boolean } | null = null;
  for (let i = 0; i < boxes.length; i += 1) {
    const at = indexOfWords(normalizeWords(boxes[i].text), target, need);
    if (at === 0) return { index: i, atStart: true };
    if (at > 0 && !fallback) fallback = { index: i, atStart: false };
  }
  return fallback;
}

/** Document scrollTop that puts the anchored content back where the reader had it.
 *
 *  Repeated passages ("Worked example" appears five times) are the norm in
 *  notes, so among all blocks sharing the anchor's words we pick the one whose
 *  relative position is closest to where the reader was, not simply the first. */
export function anchorScrollTop(boxes: ViewBox[], anchor: ScrollAnchor, maxScroll: number): number {
  const target = anchor.words.slice(0, 6);
  const need = Math.min(MATCH_WORDS, target.length);
  if (need >= 2 && boxes.length) {
    const last = boxes[boxes.length - 1];
    const contentHeight = Math.max(1, last.top + last.height);
    let bestTop = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const box of boxes) {
      const at = indexOfWords(normalizeWords(box.text), target, need);
      if (at < 0) continue;
      const top = box.top + (at === 0 ? anchor.offset : 0);
      const score = Math.abs(top / contentHeight - anchor.progress);
      if (score < bestScore) { bestScore = score; bestTop = top; }
    }
    if (bestTop >= 0) return clamp(bestTop, 0, maxScroll);
  }
  return clamp(anchor.progress * maxScroll, 0, maxScroll);
}

/* ---------------------------------------------------------------- source */

export interface SourceBlock {
  /** Character offset of the block's first character. */
  start: number;
  /** Character offset one past the block's last character. */
  end: number;
  text: string;
}

/** Paragraph-level blocks of a markdown document, with their character ranges. */
export function splitSourceBlocks(markdown: string): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  const boundary = /\n[ \t]*\n+/g;
  const push = (from: number, to: number) => {
    let start = from;
    let end = to;
    while (start < end && /\s/.test(markdown[start])) start += 1;
    while (end > start && /\s/.test(markdown[end - 1])) end -= 1;
    if (end > start) blocks.push({ start, end, text: markdown.slice(start, end) });
  };
  let start = 0;
  let match: RegExpExecArray | null = boundary.exec(markdown);
  while (match) {
    push(start, match.index);
    start = match.index + match[0].length;
    match = boundary.exec(markdown);
  }
  push(start, markdown.length);
  return blocks;
}

export function blockIndexAtOffset(blocks: SourceBlock[], offset: number): number {
  for (let i = 0; i < blocks.length; i += 1) {
    if (offset < blocks[i].end) return i;
  }
  return Math.max(0, blocks.length - 1);
}

/** Character offset of the source block that best matches the anchor. Repeated
 *  passages are disambiguated by their relative position in the document. */
export function sourceOffsetForAnchor(markdown: string, anchor: ScrollAnchor): number {
  const target = anchor.words.slice(0, 6);
  const need = Math.min(MATCH_WORDS, target.length);
  if (need < 2) return -1;
  const length = Math.max(1, markdown.length);
  let bestOffset = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const block of splitSourceBlocks(markdown)) {
    if (indexOfWords(normalizeWords(plainTextForMatching(block.text)), target, need) !== 0) continue;
    const score = Math.abs(block.start / length - anchor.progress);
    if (score < bestScore) { bestScore = score; bestOffset = block.start; }
  }
  return bestOffset;
}

/** Words that identify the source block starting at `offset`. */
export function anchorWordsForOffset(markdown: string, offset: number): string[] {
  const blocks = splitSourceBlocks(markdown);
  if (!blocks.length) return [];
  const index = blockIndexAtOffset(blocks, Math.max(0, offset));
  const words: string[] = [];
  for (let i = index; i < blocks.length && words.length < ANCHOR_WORDS; i += 1) {
    words.push(...normalizeWords(plainTextForMatching(blocks[i].text)));
  }
  return words.slice(0, ANCHOR_WORDS);
}

/* ------------------------------------------------------------ DOM adapter */

const canMeasure = () => typeof document !== 'undefined' && typeof window !== 'undefined';

/** A hidden copy of the editor textarea with identical metrics. */
function makeMirror(target: HTMLTextAreaElement): HTMLDivElement {
  const style = window.getComputedStyle(target);
  const mirror = document.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  Object.assign(mirror.style, {
    position: 'absolute',
    top: '0',
    left: '-10000px',
    visibility: 'hidden',
    pointerEvents: 'none',
    boxSizing: 'border-box',
    width: `${target.clientWidth || target.offsetWidth}px`,
    height: 'auto',
    overflow: 'hidden',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
    border: '0',
    margin: '0',
    paddingTop: style.paddingTop,
    paddingRight: style.paddingRight,
    paddingBottom: style.paddingBottom,
    paddingLeft: style.paddingLeft,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontStyle: style.fontStyle,
    fontWeight: style.fontWeight,
    letterSpacing: style.letterSpacing,
    lineHeight: style.lineHeight,
    textTransform: style.textTransform,
    tabSize: style.tabSize,
  });
  document.body.appendChild(mirror);
  return mirror;
}

/** Distance from the textarea's border-box top to the caret line of `offset`. */
export function textareaYForOffset(textarea: HTMLTextAreaElement | null, offset: number): number {
  if (!textarea || !canMeasure()) return 0;
  const value = textarea.value || '';
  const target = Math.max(0, Math.min(offset, value.length));
  let mirror: HTMLDivElement | null = null;
  try {
    mirror = makeMirror(textarea);
    mirror.textContent = value.slice(0, target);
    const marker = document.createElement('span');
    marker.textContent = '\u200b';
    mirror.appendChild(marker);
    const borderTop = parseFloat(window.getComputedStyle(textarea).borderTopWidth) || 0;
    return Math.max(0, marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top + borderTop);
  } catch {
    return 0;
  } finally {
    mirror?.remove();
  }
}

/** Character offset of the line at `y` (px from the textarea's border-box top). */
export function textareaOffsetForY(textarea: HTMLTextAreaElement | null, y: number): number {
  if (!textarea || !canMeasure()) return 0;
  const value = textarea.value || '';
  if (!value) return 0;
  const lineHeight = (() => {
    const style = window.getComputedStyle(textarea);
    const parsed = parseFloat(style.lineHeight);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    return (parseFloat(style.fontSize) || 16) * 1.4;
  })();
  const guess = Math.round((Math.max(0, y) / Math.max(1, lineHeight)) * 60);
  let low = 0;
  let high = Math.min(value.length, Math.max(guess, 120));
  let answer = 0;
  // Grow the search window until it brackets the position.
  while (high < value.length && textareaYForOffset(textarea, high) < Math.max(0, y)) {
    low = high;
    high = Math.min(value.length, high * 2);
  }
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (textareaYForOffset(textarea, mid) <= Math.max(0, y)) { answer = mid; low = mid + 1; }
    else high = mid - 1;
  }
  return answer;
}

/** Top-level rendered blocks of the preview (document coordinates). */
export function previewBoxes(container: HTMLElement | null): ViewBox[] {
  if (!container || !canMeasure()) return [];
  const boxes: ViewBox[] = [];
  for (const element of Array.from(container.children) as HTMLElement[]) {
    const rect = element.getBoundingClientRect();
    if (!rect.height) continue;
    boxes.push({ top: rect.top + window.scrollY, height: rect.height, text: element.textContent || '' });
  }
  return boxes;
}
