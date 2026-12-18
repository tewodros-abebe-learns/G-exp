/* Uni.note parity gates — the inline editor inside the reading view, the preference
 * modal features (zoom, storage meter, fullscreen, exports) and the landing rule.
 * Runs against the real index.html under jsdom: no network, no browser.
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

/* ---------- 1. the URL always lands on Home ---------- */
ev("opening the app lands on Home, with no saved view overriding it", () => W(`(() => {
  return document.getElementById('view-home').hidden === false
    && document.getElementById('view-read').hidden === true;
})()`));
ev("no stored view preference can pin the boot screen any more", async () => {
  const raw = await readFile(FILE, "utf8");
  return raw.indexOf('homeview') === -1 || 'still reads/writes a view preference';
});
ev("the Google explainer sentence is gone and the button stays hidden while off", () => W(`(() => {
  return document.getElementById('cloud-google') === null || document.getElementById('cloud-google').hidden === true;
})()`));
ev("no jargon sentence about CLOUD.md remains in the shipped file", async () => {
  const raw = await readFile(FILE, "utf8");
  return raw.indexOf('is not switched on yet') === -1 && raw.indexOf('one-time step in CLOUD.md') === -1;
});
ev("the sign-in copy drops every developer instruction", async () => {
  const raw = await readFile(FILE, "utf8");
  return ['one-time, free setup in CLOUD.md', 'open the Supabase dashboard and press Resume',
          'Check that the vendor/ folder is deployed', 'Cloud library did not load.',
          'your data lives in your own Supabase project']
    .every(bad => raw.indexOf(bad) === -1);
});
ev("a disabled Google provider yields plain words, not a setup guide", () => W(`(() => {
  const msg = friendlyAuthError({ message: "For this operation, the provider is not enabled" });
  return msg.indexOf('CLOUD.md') === -1 && msg.indexOf('email and password') !== -1;
})()`));
ev("paused cloud storage reports safety, not a dashboard task", () => W(`(() => {
  setCloudStatus('asleep');
  const label = document.getElementById('cloud-state').textContent;
  setCloudStatus('off');
  return label.indexOf('dashboard') === -1 && label.indexOf('paused') !== -1
    && label.indexOf('safe in this browser') !== -1;
})()`));
ev("the dependency error speaks to a reader, and keeps detail in the console", async () => {
  const raw = await readFile(FILE, "utf8");
  return raw.indexOf('Part of the app did not load. Refresh the page') !== -1
    && raw.indexOf('console.error("Required library failed to load') !== -1;
});

/* ---------- 2. the inline editor inside the reading view ---------- */
ev("the reading view carries Uni.note's short toolbar, with the rest in pop-ups", () => W(`(() => {
  /* ten controls on the bar; the size, alignment, colour, photo, video and
     formula controls all still exist, one pop-up deep */
  const bar = ['re-undo','re-redo','re-insert','re-layout','re-bold','re-italic',
               're-underline','re-highlight','re-raw','re-save'];
  const surfaces = ['re-input','re-preview','re-file'];
  const pops = ['re-insert-pop','re-format-pop','re-color-pop','re-youtube-pop','media-pop','trash-pop'];
  const inside = ['re-image','re-youtube','re-math','re-s','re-m','re-l','re-left','re-center','re-right'];
  return bar.concat(surfaces, pops, inside).every(id => !!document.getElementById(id))
    && document.querySelectorAll('#read-edit .re-toolbar button').length === 10
    && document.querySelectorAll('#read-edit .re-toolbar > button').length === 0;
})()`));
ev("the toolbar is one short row of labelled groups: no control appears twice", () => W(`(() => {
  const bar = document.querySelector('#read-edit .re-toolbar');
  if (!bar) return false;
  const groups = Array.from(bar.querySelectorAll(':scope > .re-group'));
  /* every button lives in a named group, and every group is named */
  const named = groups.filter(g => g.getAttribute('role') === 'group' && g.getAttribute('aria-label'));
  const loose = Array.from(bar.children).filter(el =>
    el.tagName === 'BUTTON' || (el.tagName !== 'SPAN' && !el.classList.contains('re-group')));
  return bar.querySelectorAll('button').length === 10
    && groups.length === 5 && named.length === 5 && loose.length === 0
    && groups.map(g => g.getAttribute('aria-label')).join('|') ===
       'Undo and redo|Insert and place media|Format the selected words|Where you are in the note|View and save'
    && bar.querySelectorAll('#re-s, #re-m, #re-l, #re-left, #re-center, #re-right, #re-math, #re-image, #re-youtube').length === 0;
})()`));
ev("Edit opens the writing surface with the note's text and hides the reading page", () => W(`(() => {
  showEditor(); createNote();
  curNote.content = '# Draft' + String.fromCharCode(10) + String.fromCharCode(10) + 'First line.';
  openRead(); document.getElementById('btn-read-edit').click();
  return document.getElementById('read-edit').hidden === false
    && document.getElementById('read-scroll').hidden === true
    && document.getElementById('re-input').value === curNote.content;
})()`));
ev("Save commits to the note and to the desk, then refreshes the reading page", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input');
  ta.value = '# Rewritten' + String.fromCharCode(10) + String.fromCharCode(10) + 'Saved from Read.';
  document.getElementById('re-save').click();
  return curNote.content.indexOf('Saved from Read.') !== -1
    && document.getElementById('editor').value.indexOf('Saved from Read.') !== -1
    && document.getElementById('read-page').textContent.indexOf('Rewritten') !== -1;
})()`));
ev("undo and redo walk the edit history", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input');
  ta.value = 'one'; reSnapshot();
  ta.value = 'two'; reSnapshot();
  reUndo(); const afterUndo = ta.value;
  reRedo(); const afterRedo = ta.value;
  return afterUndo === 'one' && afterRedo === 'two';
})()`));
ev("underline and formula wrap the selection; highlight goes through its colour pop-up", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input');
  ta.value = 'alpha beta gamma';
  ta.selectionStart = 6; ta.selectionEnd = 10;
  document.getElementById('re-underline').click();
  const u = ta.value.indexOf('<u>beta</u>') !== -1;
  ta.selectionStart = ta.selectionEnd = 0;
  document.getElementById('re-math').click();
  const m = ta.value.indexOf('$') === 0;
  ta.selectionStart = ta.selectionEnd = ta.value.length;
  document.getElementById('re-highlight').click();
  const popped = document.getElementById('re-color-pop').hasAttribute('open')
    && document.querySelectorAll('#re-swatches [data-hl]').length >= 6;
  document.getElementById('re-color-ok').click();
  const h = ta.value.indexOf('<mark style="background:#fde047">') !== -1
    && document.getElementById('re-color-pop').hasAttribute('open') === false;
  return u && m && popped && h;
})()`));
ev("a highlight colour can be taken back out again", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input');
  ta.value = 'alpha <mark style="background:#fde047">beta</mark> gamma';
  ta.selectionStart = 0; ta.selectionEnd = ta.value.length;
  document.getElementById('re-highlight').click();
  document.getElementById('re-color-none').click();
  return ta.value === 'alpha beta gamma' && ta.value.indexOf('<mark') === -1;
})()`));
ev("S / M / L change the editor size and persist", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  document.getElementById('re-l').click();
  const big = document.getElementById('re-input').style.fontSize === '22px' && READ_PREFS.editSize === 'l';
  document.getElementById('re-s').click();
  const small = document.getElementById('re-input').style.fontSize === '15px';
  const back = normalizeReadPrefs(JSON.parse(lsGet(READ_KEY))).editSize;
  saveReadPrefs({ editSize: 'm' });
  return big && small && back === 's';
})()`));
ev("the three align buttons set the reading page alignment and persist", () => W(`(() => {
  openRead();
  document.getElementById('btn-read-edit').click();
  document.getElementById('re-center').click();
  const c = document.getElementById('read-page').style.textAlign === 'center'
    && document.getElementById('re-center').getAttribute('aria-pressed') === 'true';
  document.getElementById('re-left').click();
  const l = document.getElementById('read-page').style.textAlign === 'left';
  saveReadPrefs({ align: 'left' });
  return c && l;
})()`));
ev("the video pop-up validates live, then inserts one marker line", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input'); ta.value = ''; ta.selectionStart = ta.selectionEnd = 0;
  document.getElementById('re-youtube').click();
  const popped = document.getElementById('re-youtube-pop').hasAttribute('open');
  const u = document.getElementById('yt-url'), ok = document.getElementById('yt-insert'),
        hint = document.getElementById('yt-hint');
  const type = v => { u.value = v; u.dispatchEvent(new Event('input', { bubbles: true })); };
  type('https://example.com/watch?v=x');
  const refused = u.getAttribute('aria-invalid') === 'true' && ok.disabled === true && ta.value === ''
    && hint.className.indexOf('bad') !== -1;
  type('dQw4w9WgXcQ');
  const accepted = u.getAttribute('aria-invalid') === 'false' && ok.disabled === false
    && hint.className.indexOf('good') !== -1
    && document.getElementById('yt-thumb').hidden === false
    && document.getElementById('yt-thumb-img').src.indexOf('img.youtube.com/vi/dQw4w9WgXcQ') !== -1;
  ok.click();
  const inserted = ta.value.indexOf('[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@center:medium@@') === 0
    && document.getElementById('re-youtube-pop').hasAttribute('open') === false;
  return popped && refused && accepted && inserted;
})()`));
ev("the video pop-up writes the size and alignment it was given", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input'); ta.value = ''; ta.selectionStart = ta.selectionEnd = 0;
  document.getElementById('re-youtube').click();
  const u = document.getElementById('yt-url');
  u.value = 'https://youtu.be/dQw4w9WgXcQ?t=1m30s';
  u.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#yt-sizes [data-yt-size="large"]').click();
  document.querySelector('#yt-aligns [data-yt-align="right"]').click();
  document.getElementById('yt-insert').click();
  return ta.value.indexOf('[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s) @@right:large@@') === 0
    && document.getElementById('yt-chips').textContent.indexOf('90s') !== -1;
})()`));
ev("a Shorts link and an /embed/ link are accepted by the same pop-up", () => W(`(() => {
  document.getElementById('re-youtube').click();
  const u = document.getElementById('yt-url'), ok = document.getElementById('yt-insert');
  const type = v => { u.value = v; u.dispatchEvent(new Event('input', { bubbles: true })); };
  type('https://www.youtube.com/shorts/dQw4w9WgXcQ');
  const shorts = ok.disabled === false;
  type('https://www.youtube.com/embed/dQw4w9WgXcQ');
  const embedded = ok.disabled === false;
  type('https://www.youtube.com/playlist?list=PLabc123');
  const playlist = ok.disabled === true;
  document.getElementById('yt-cancel').click();
  return shorts && embedded && playlist
    && document.getElementById('re-youtube-pop').hasAttribute('open') === false;
})()`));
ev("Raw Markdown toggles to a rendered preview and back", () => W(`(() => {
  openRead(); document.getElementById('btn-read-edit').click();
  const ta = document.getElementById('re-input');
  ta.value = '# Heading here';
  document.getElementById('re-raw').click();
  const previewed = ta.hidden === true && document.getElementById('re-preview').hidden === false
    && document.getElementById('re-preview').querySelector('h1') !== null;
  document.getElementById('re-raw').click();
  const rawAgain = ta.hidden === false && document.getElementById('re-preview').hidden === true;
  return previewed && rawAgain;
})()`));
ev("the image control offers a real file picker", () => W(`(() => {
  const f = document.getElementById('re-file');
  return f.type === 'file' && f.accept.indexOf('image/') !== -1 && !!f.getAttribute('aria-label');
})()`));

/* ---------- 3. the preference modal, at Uni.note parity ---------- */
ev("the font cards show Uni.note's sample line and description", () => W(`(() => {
  openRead(); applyReadPrefs();
  const cards = document.querySelectorAll('#pf-fonts [data-font-id]');
  const first = cards[0];
  return cards.length === 5
    && first.textContent.indexOf('The quick brown fox jumps over the lazy dog') !== -1
    && first.textContent.indexOf('clean and modern') !== -1;
})()`));
ev("zoom is clamped, persisted and applied to the page", () => W(`(() => {
  const a = normalizeReadPrefs({ zoom: 999 }).zoom, b = normalizeReadPrefs({ zoom: 3 }).zoom;
  openRead();
  saveReadPrefs({ zoom: 140 });
  const applied = document.getElementById('read-page').style.zoom !== ''
    && document.getElementById('pf-zoom-val').textContent === '140%';
  saveReadPrefs({ zoom: 100 });
  return a === 160 && b === 70 && applied;
})()`));
ev("the storage meter reports a size against the 5 MB budget", () => W(`(() => {
  openRead(); applyReadPrefs();
  const el = document.getElementById('pf-usage-val');
  const before = el.textContent;
  lsSet('cs-studio:__meter_probe', new Array(60000).join('x'));
  refreshUsageMeter();
  const grew = el.textContent;
  const w = document.getElementById('pf-usage-bar').style.width;
  localStorage.removeItem(nsKey('cs-studio:__meter_probe'));
  refreshUsageMeter();
  const shaped = before.slice(-7) === ' / 5 MB' && /(B|KB|MB)/.test(before);
  return shaped && grew !== before && parseFloat(w) > 0 && el.textContent === before;
})()`));
ev("fullscreen toggles without throwing where the API is missing", () => W(`(() => {
  let ok = true;
  try { toggleFullscreen(); toggleFullscreen(); } catch (e) { ok = 'threw: ' + e.message; }
  return ok === true;
})()`));
ev("vault export writes a JSON archive of every note and folder", async () => {
  const started = W(`(() => {
    const grabbed = [];
    const orig = URL.createObjectURL;
    URL.createObjectURL = function(b){ grabbed.push(b); return 'blob:test'; };
    const ok = exportVault();
    URL.createObjectURL = orig;
    window.__vaultBlob = grabbed[0] || null;
    return ok === true && grabbed.length === 1;
  })()`);
  if (started !== true) return 'blob capture failed: ' + JSON.stringify(started);
  const parsed = JSON.parse(await W("window.__vaultBlob").text());
  const inStore = W("NOTES_STORE.notes.map(n => n.id).sort().join(',')");
  const inVault = parsed.notes.map(n => n.id).sort().join(',');
  return parsed.kind === 'vault' && Array.isArray(parsed.folders)
    && parsed.notes.length >= 1 && inVault === inStore;
});
ev("per-note exports produce .md and .json", () => W(`(() => {
  openRead();
  window.__names = [];
  const orig = URL.createObjectURL;
  URL.createObjectURL = function(b){ return 'blob:test'; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(){ window.__names.push(this.download); };
  const a = exportNoteMd(), b = exportNoteJson();
  HTMLAnchorElement.prototype.click = click;
  URL.createObjectURL = orig;
  return a === true && b === true && window.__names[0].endsWith('.md') && window.__names[1].endsWith('.json');
})()`));
ev("the preference panel offers fullscreen, one export door, an import door and the studio door", () => W(`(() => {
  return ['pf-fullscreen','pf-export','pf-import','pf-desk'].every(id => !!document.getElementById(id));
})()`));
ev("Full edit in the preference panel returns to the design studio", () => W(`(() => {
  openRead();
  document.getElementById('pf-desk').click();
  return document.getElementById('view-read').hidden === true
    && document.getElementById('view-home').hidden === true;
})()`));

/* ---------- 4. nothing regressed ---------- */
ev("the desk still opens, edits and renders after the parity work", () => W(`(() => {
  showEditor(); createNote();
  const NL = String.fromCharCode(10);
  const ta = document.getElementById('editor');
  ta.value = ['# Still works', '', 'Body **text** here.'].join(NL);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  const node = renderMarkdown(ta.value, []);
  const html = node.nodeType ? node.innerHTML : String(node);
  return html.indexOf('<h1') !== -1 && html.indexOf('<strong>') !== -1;
})()`));
ev("reading preferences still round-trip with the new fields", () => W(`(() => {
  const keep = JSON.stringify(READ_PREFS);
  saveReadPrefs({ zoom: 120, align: 'right', editSize: 'l' });
  const back = normalizeReadPrefs(JSON.parse(lsGet(READ_KEY)));
  const ok = back.zoom === 120 && back.align === 'right' && back.editSize === 'l';
  saveReadPrefs(JSON.parse(keep));
  return ok;
})()`));

await runGates();
const lines = out;
clearTimeout(killer);
console.log(lines.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0 ? `\nUNI PARITY CLEAN — all ${ran} checks passed` : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
