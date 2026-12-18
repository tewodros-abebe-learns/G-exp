/* Final-polish gates — the wider page-margin range, paper/text hex colours and the
 * decluttered copy. Runs against the real index.html under jsdom: no network, no browser.
 *
 * Usage: node tools/tests/test_unimerge_jsdom.mjs [path-to-index.html]
 */
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

async function loadJsdom(){
  for (const c of [process.env.JSDOM_PATH, "jsdom", "/tmp/jsd/node_modules/jsdom/lib/api.js"].filter(Boolean)){
    try { return await import(c); } catch(_){}
  }
  throw new Error("jsdom not found — run: cd tools/tests && npm install");
}
const { JSDOM, VirtualConsole } = await loadJsdom();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const FILE = process.argv[2] || path.join(ROOT, "index.html");
const NOISE = [/getClientRects/, /Not implemented/, /Could not parse CSS/, /imagesReady|paginate|renderNow/, /document\.fonts/,
               /Could not load iframe|youtube-nocookie/];
const errors = [];
const vc = new VirtualConsole();
const rec = (k) => (...a) => {
  const m = a.map(x => (x && x.stack) ? x.stack : String(x && x.message ? x.message : x)).join(" ");
  if (!NOISE.some(re => re.test(m))) errors.push(k + ": " + m.slice(0, 200));
};
vc.on("jsdomError", rec("jsdomError")); vc.on("error", rec("console.error")); vc.on("warn", () => {});

const dom = await JSDOM.fromFile(FILE, {
  runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
  virtualConsole: vc, url: "http://localhost:8000/",
});
const { window } = dom;
const killer = setTimeout(() => { console.log("TIMEOUT"); process.exit(2); }, 40000);
await new Promise(r => window.document.readyState === "complete" ? r() : window.addEventListener("load", r, { once: true }));
await new Promise(r => setTimeout(r, 1500));

window.URL.createObjectURL = () => "blob:fake";
window.URL.revokeObjectURL = () => {};
window.confirm = () => true;         // askConfirm falls back to this without showModal
window.eval("window.askConfirm = function(m){ return Promise.resolve(true); };");  // jsdom never fires dialog close

const W = c => window.eval(c);
let fails = 0, ran = 0; const out = [];
/* Gates are queued and awaited one at a time. Running them concurrently would let
   one gate's createNote() land inside another gate's before/after snapshot. */
const queue = [];
function ev(label, fn){ queue.push([label, fn]); }
async function runGates(){
  for (const [label, fn] of queue){
    let v, err = null;
    try { v = await fn(); } catch (e) { err = e; v = false; }
    const pass = v === true; if (!pass) fails++; ran++;
    out.push(`${pass ? "ok  " : "FAIL"}  ${label}${err ? "  -> " + err.message : (pass ? "" : `  -> got ${JSON.stringify(v)}`)}`);
  }
}
const tick = (ms = 40) => new Promise(r => setTimeout(r, ms));
/* the app debounces editor->note writes and confirms through its own dialog */
const settle = (ms = 700) => new Promise(r => setTimeout(r, ms));
/* ---------- 1. page margin: a much wider range ---------- */
ev("the margin slider spans 0-30mm in half-millimetre steps", () => W(`(() => {
  const el = document.getElementById('opt-margin');
  return el.min === '0' && el.max === '30' && el.step === '0.5';
})()`));
ev("normalizeSettings accepts the whole new range and clamps outside it", () => W(`(() => {
  const a = normalizeSettings({ margin: 0 }).margin, b = normalizeSettings({ margin: 30 }).margin,
        c = normalizeSettings({ margin: 12.5 }).margin, d = normalizeSettings({ margin: 99 }).margin,
        e = normalizeSettings({ margin: -4 }).margin, f = normalizeSettings({ margin: 'nonsense' }).margin;
  /* a nonsense margin falls back to the default, which is the clean page's 20mm */
  return a === 0 && b === 30 && c === 12.5 && d === 30 && e === 0 && f === 20;
})()`));
ev("margin reaches the sheet as --margin-mm at both extremes", () => W(`(() => {
  const keep = S.margin;
  setSettings({ margin: 0 }, false);
  const lo = document.documentElement.style.getPropertyValue('--margin-mm').trim();
  setSettings({ margin: 30 }, false);
  const hi = document.documentElement.style.getPropertyValue('--margin-mm').trim();
  const label = document.getElementById('val-margin').textContent;
  setSettings({ margin: keep }, false);
  return lo === '0' && hi === '30' && label === '30mm';
})()`));
ev("the sheet still builds with a zero margin and with a 30mm margin", () => W(`(() => {
  const keep = S.margin;
  let ok = true;
  [0, 30].forEach(m => {
    try { setSettings({ margin: m }, true); } catch (e) { ok = 'threw at ' + m + ': ' + e.message; }
  });
  setSettings({ margin: keep }, true);
  return ok === true && !!document.getElementById('pages');
})()`));

/* ---------- 2. paper and text colour, separately, by hex code ---------- */
ev("paper and text each have their own hex field, picker and swatches", () => W(`(() => {
  return ['opt-sheetbg-hex','opt-sheetink-hex','opt-sheetbg-custom','opt-sheetink-custom','sw-sheetbg','sw-sheetink']
    .every(id => !!document.getElementById(id));
})()`));
ev("hexColor accepts #rgb, #rrggbb, bare hex and rejects nonsense", () => W(`(() => {
  return hexColor('#FFF', 'x') === '#ffffff' && hexColor('ff00aa', 'x') === '#ff00aa'
    && hexColor('  #1F3A5F ', 'x') === '#1f3a5f' && hexColor('zzz', 'x') === 'x'
    && hexColor('', 'x') === 'x' && hexColor(null, 'x') === 'x' && hexColor('#12345', 'x') === 'x';
})()`));
ev("text colour defaults to Uni.note's ink and normalizes like paper does", () => W(`(() => {
  const d = normalizeSettings({}), a = normalizeSettings({ sheetInk: '#ABC' }), b = normalizeSettings({ sheetInk: 'nope' });
  return d.sheetInk === '#1f1f1f' && a.sheetInk === '#aabbcc' && b.sheetInk === '#1f1f1f';
})()`));
ev("paper and text colours are independent settings", () => W(`(() => {
  const keepBg = S.sheetBg, keepInk = S.sheetInk;
  setSettings({ sheetBg: '#fff6e9' }, false);
  const inkUnmoved = S.sheetInk === keepInk;
  setSettings({ sheetInk: '#1f3a5f' }, false);
  const bgUnmoved = S.sheetBg === '#fff6e9';
  const bgVar = document.documentElement.style.getPropertyValue('--sheet-bg').trim();
  const inkVar = document.documentElement.style.getPropertyValue('--sheet-ink').trim();
  setSettings({ sheetBg: keepBg, sheetInk: keepInk }, false);
  return inkUnmoved && bgUnmoved && bgVar === '#fff6e9' && inkVar === '#1f3a5f';
})()`));
ev("the page rule reads the text colour from the token, not a literal", async () => {
  const raw = (await readFile(FILE, "utf8")).replace(/\s+/g, "");
  return raw.indexOf('background:var(--sheet-bg);color:var(--sheet-ink,#000)') !== -1
    && raw.indexOf('--sheet-ink:#000000;') !== -1;
});
ev("typing a hex code into the paper field recolours the sheet", () => W(`(() => {
  const box = document.getElementById('opt-sheetbg-hex');
  const keep = S.sheetBg;
  box.value = '#FDF0CD'; box.dispatchEvent(new Event('input', { bubbles: true }));
  const applied = S.sheetBg === '#fdf0cd'
    && document.documentElement.style.getPropertyValue('--sheet-bg').trim() === '#fdf0cd'
    && document.getElementById('val-sheetbg').textContent === '#FDF0CD';
  setSettings({ sheetBg: keep }, false);
  return applied;
})()`));
ev("typing a hex code into the text field recolours the text", () => W(`(() => {
  const box = document.getElementById('opt-sheetink-hex');
  const keep = S.sheetInk;
  box.value = '1f3a5f'; box.dispatchEvent(new Event('input', { bubbles: true }));
  const applied = S.sheetInk === '#1f3a5f'
    && document.documentElement.style.getPropertyValue('--sheet-ink').trim() === '#1f3a5f'
    && document.getElementById('val-sheetink').textContent === '#1F3A5F';
  setSettings({ sheetInk: keep }, false);
  return applied;
})()`));
ev("a half-typed hex code is refused, flagged and never committed", () => W(`(() => {
  const keepBg = S.sheetBg, keepInk = S.sheetInk;
  const bg = document.getElementById('opt-sheetbg-hex'), ink = document.getElementById('opt-sheetink-hex');
  bg.value = '#12'; bg.dispatchEvent(new Event('input', { bubbles: true }));
  ink.value = 'zzzzzz'; ink.dispatchEvent(new Event('input', { bubbles: true }));
  const refused = S.sheetBg === keepBg && S.sheetInk === keepInk
    && bg.getAttribute('aria-invalid') === 'true' && ink.getAttribute('aria-invalid') === 'true';
  /* an unrelated settings change re-runs the sync: it must not erase what is being typed */
  setSettings({ margin: 12 }, false);
  const survived = bg.value === '#12' && ink.value === 'zzzzzz'
    && bg.getAttribute('aria-invalid') === 'true' && ink.getAttribute('aria-invalid') === 'true';
  setSettings({ margin: 10 }, false);
  bg.dispatchEvent(new Event('blur', { bubbles: true }));
  ink.dispatchEvent(new Event('blur', { bubbles: true }));
  const restored = bg.value === keepBg.toUpperCase() && ink.value === keepInk.toUpperCase()
    && !bg.hasAttribute('aria-invalid') && !ink.hasAttribute('aria-invalid');
  return (refused && survived && restored) || ('refused=' + refused + ' survived=' + survived + ' restored=' + restored);
})()`));
ev("the text swatches and picker work and track the choice", () => W(`(() => {
  const keep = S.sheetInk;
  document.querySelector('#sw-sheetink .swatch[data-value="#1f3a5f"]').click();
  const viaSwatch = S.sheetInk === '#1f3a5f'
    && document.querySelector('#sw-sheetink .swatch[data-value="#1f3a5f"]').getAttribute('aria-pressed') === 'true'
    && document.querySelector('#sw-sheetink .swatch[data-value="#000000"]').getAttribute('aria-pressed') === 'false';
  const pick = document.getElementById('opt-sheetink-custom');
  pick.value = '#6b3f22'; pick.dispatchEvent(new Event('input', { bubbles: true }));
  const viaPicker = S.sheetInk === '#6b3f22' && document.getElementById('opt-sheetink-hex').value === '#6B3F22';
  setSettings({ sheetInk: keep }, false);
  return viaSwatch && viaPicker;
})()`));
ev("both colours survive a settings round-trip", () => W(`(() => {
  const keepBg = S.sheetBg, keepInk = S.sheetInk;
  setSettings({ sheetBg: '#eef3ec', sheetInk: '#171310' }, false);
  const back = normalizeSettings(JSON.parse(lsGet(LS_SETTINGS)));
  setSettings({ sheetBg: keepBg, sheetInk: keepInk }, false);
  return back.sheetBg === '#eef3ec' && back.sheetInk === '#171310';
})()`));
ev("the exported PDF still reads the paper colour from the token", () => W(`(() => {
  const keep = S.sheetBg;
  setSettings({ sheetBg: '#edf1f6' }, false);
  const v = getComputedStyle(document.documentElement).getPropertyValue('--sheet-bg').trim();
  setSettings({ sheetBg: keep }, false);
  return v === '#edf1f6';
})()`));

/* ---------- 3. the platform is decluttered ---------- */
ev("no placeholder text survives anywhere in the app", async () => {
  const raw = await readFile(FILE, "utf8");
  return raw.indexOf('placeholder=') === -1 || 'still has a placeholder';
});
ev("no hint paragraphs, hero copy or preference prose survive", async () => {
  const raw = await readFile(FILE, "utf8");
  const gone = ['field-hint', 'hero-eyebrow', 'hero-blurb', 'pf-hint'];
  const left = gone.filter(g => raw.indexOf(g) !== -1);
  return left.length === 0 || 'still present: ' + left.join(', ');
});
ev("status copy is terse", () => W(`(() => {
  return document.getElementById('save-state').textContent.trim() === 'Saved in this browser'
    && document.getElementById('net-state').textContent.trim() === 'Offline';
})()`));
ev("no control carries a tooltip that just repeats its accessible name", async () => {
  const raw = await readFile(FILE, "utf8");
  const dupes = raw.match(/title="([^"]{3,60})"[^>]*aria-label="\1"|aria-label="([^"]{3,60})"[^>]*title="\2"/g) || [];
  return dupes.length === 0 || dupes.length + ' duplicate(s) left';
});
ev("every input, textarea and select still has an accessible name", () => W(`(() => {
  const bad = [];
  document.querySelectorAll('input, textarea, select').forEach(el => {
    if (el.type === 'hidden') return;
    const id = el.id;
    const labelled = !!el.getAttribute('aria-label') || !!el.getAttribute('aria-labelledby')
      || (id && !!document.querySelector('label[for="' + id + '"]'))
      || !!el.closest('label');
    if (!labelled) bad.push(el.id || el.className || el.type);
  });
  return bad.length === 0 || 'unlabelled: ' + bad.join(', ');
})()`));
ev("icon-only buttons kept their accessible names", () => W(`(() => {
  const bad = [];
  document.querySelectorAll('button.icon-only, button.rbtn.icon, button.row-del').forEach(b => {
    if (!b.getAttribute('aria-label') && !b.textContent.trim()) bad.push(b.id || b.className);
  });
  return bad.length === 0 || 'nameless: ' + bad.join(', ');
})()`));
ev("the folder dialog still names itself after losing its helper line", () => W(`(() => {
  openFolderDlg('create', '');
  const titled = document.getElementById('folderdlg-title').textContent === 'New folder';
  const named = !!document.getElementById('folder-name').getAttribute('aria-label');
  openFolderDlg('rename', createFolder('Temp'));
  const renamed = document.getElementById('folderdlg-title').textContent === 'Rename folder';
  homeState().folders.forEach(f => deleteFolder(f.id));
  return titled && named && renamed;
})()`));

/* ---------- 4. nothing regressed ---------- */
ev("the desk still renders markdown into pages after the polish", () => W(`(() => {
  showEditor(); createNote();
  const NL = String.fromCharCode(10);
  const ta = document.getElementById('editor');
  ta.value = ['# Polish check', '', 'Body **text** and $E=mc^2$'].join(NL);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  const node = renderMarkdown(ta.value, []);
  const html = node.nodeType ? node.innerHTML : String(node);
  return html.indexOf('<h1') !== -1 && html.indexOf('<strong>') !== -1;
})()`));
ev("settings that were saved before this change still load", () => W(`(() => {
  const legacy = JSON.stringify({ margin: 12, sheetBg: '#FFF6E9', font: 6.5, cols: 3 });
  const s = normalizeSettings(JSON.parse(legacy));
  /* the saved values survive; the colour the old blob never stored is the new default */
  return s.margin === 12 && s.sheetBg === '#fff6e9' && s.sheetInk === '#1f1f1f' && s.cols === 3;
})()`));

/* ---------------- the inspector's sticky head must hide what scrolls past -- */
ev("the inspector head is opaque and its group labels stick below it", async () => {
  const raw = (await readFile(FILE, "utf8")).replace(/\s+/g, " ");
  const head = raw.indexOf(".inspector-head{ position:sticky;top:0;");
  const headRule = head === -1 ? "" : raw.slice(head, raw.indexOf("}", head));
  const sum = raw.indexOf(".design-section>summary{");
  const sumRule = sum === -1 ? "" : raw.slice(sum, raw.indexOf("}", sum));
  const opaqueHead = headRule.indexOf("background:var(--panel-2)") !== -1
    && headRule.indexOf("backdrop-filter") === -1 && headRule.indexOf("rgba(") === -1;
  const sticksBelow = sumRule.indexOf("position:sticky;top:var(--insp-head-h,0px)") !== -1
    && sumRule.indexOf("background:var(--panel-2)") !== -1;
  return (opaqueHead && sticksBelow) || JSON.stringify({ headRule, sumRule });
});
ev("opening or closing a group re-measures the sticky offset", () => W(`(() => {
  document.documentElement.style.setProperty('--insp-head-h', '777px');
  const det = document.querySelector('#controls .design-section');
  det.dispatchEvent(new Event('toggle'));
  const measured = document.documentElement.style.getPropertyValue('--insp-head-h').trim();
  /* jsdom has no layout, so the head measures 0px; the gate is that the stale
     sentinel is gone, i.e. the capture-phase toggle listener really re-measured */
  const resized = (function(){
    document.documentElement.style.setProperty('--insp-head-h', '777px');
    window.dispatchEvent(new Event('resize'));
    return document.documentElement.style.getPropertyValue('--insp-head-h').trim();
  })();
  return measured === '0px' && resized === '0px';
})()`));

await runGates();
const lines = out;
clearTimeout(killer);
console.log(lines.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0 ? `\nPOLISH CLEAN — all ${ran} checks passed` : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
