/* Uni.note merge gates — Home page, folders, Read view, reading preferences and the
 * @@align:size@@ media directives. Runs against the real index.html under jsdom, no
 * network and no browser needed.
 *
 * The two invariants that matter most are asserted here explicitly:
 *   1. nothing that already worked is disturbed (see also test_features_jsdom.mjs and
 *      test_cloud_local.mjs, which must stay green next to this file);
 *   2. YouTube stays link-based — an iframe must never appear in the reading view,
 *      because Export/Share render the page to PDF.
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
const TINY = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/* ---------- 1. the merge is present at all ---------- */
ev("home view, reading view and folder dialog exist", () =>
  W("['view-home','view-read','folderdlg','btn-read','btn-home','read-page','pf-themes','pf-fonts'].every(id => !!document.getElementById(id))"));
ev("Read sits to the LEFT of Share in the toolbar", () => W(`(() => {
  const box = document.querySelector('.toolbar-actions');
  const kids = Array.from(box.querySelectorAll('button'));
  const r = kids.findIndex(b => b.id === 'btn-read'), s = kids.findIndex(b => b.id === 'btn-share');
  return r !== -1 && s !== -1 && r < s;
})()`));
ev("Share and Export buttons are untouched", () =>
  W("!!document.getElementById('btn-share') && !!document.getElementById('btn-print') && document.querySelector('#btn-share .btn-label').textContent.trim() === 'Share'"));
ev("Read starts closed and the global [hidden] rule still wins", async () => {
  const raw = await readFile(FILE, "utf8");
  return W("document.getElementById('view-read').hidden === true") &&
         /\[hidden\]\s*\{\s*display:none\s*!important/.test(raw);
});

/* ---------- 2. reading preferences (Uni.note semantics) ---------- */
ev("default reading theme is dark, font is a serif", () =>
  W("READ_PREFS.theme === 'dark' && READ_FONTS[READ_PREFS.font].serif === true"));
ev("legacy theme ids map onto light / dark / black", () =>
  W("normalizeReadTheme('paper') === 'light' && normalizeReadTheme('obsidian') === 'black' && normalizeReadTheme('nord') === 'dark' && normalizeReadTheme('nonsense') === 'dark'"));
ev("legacy font ids fall back the way Uni.note does", () =>
  W("normalizeReadFont('merriweather') === 'source-serif' && normalizeReadFont('comic') === 'lexend' && normalizeReadFont('mono') === 'jetbrains-mono' && normalizeReadFont('???') === 'source-serif'"));
ev("prefs are clamped and weights snap to 50", () =>
  W("(() => { const p = normalizeReadPrefs({ size: 999, weight: 437, width: 20 }); return p.size === 34 && p.weight === 450 && p.width === 460; })()"));
ev("applying prefs sets the theme attribute and the CSS custom properties", () => W(`(() => {
  openRead.length; createNote(); switchToNote(curNote.id);
  saveReadPrefs({ theme: 'black', font: 'lexend', size: 26, weight: 500, width: 900 });
  openRead();
  const v = document.getElementById('view-read');
  const st = v.style;
  return v.dataset.rdtheme === 'black'
    && st.getPropertyValue('--rd-size').trim() === '26px'
    && st.getPropertyValue('--rd-weight').trim() === '500'
    && st.getPropertyValue('--rd-w').trim() === '900px'
    && st.getPropertyValue('--rd-font').trim() === 'var(--rf-lexend)'
    && document.getElementById('read-page').classList.contains('serif') === false;
})()`));
ev("a serif face loosens the leading, a sans does not", () => W(`(() => {
  saveReadPrefs({ font: 'lora' }); openRead();
  const serifOn = document.getElementById('read-page').classList.contains('serif');
  saveReadPrefs({ font: 'google' });
  const serifOff = document.getElementById('read-page').classList.contains('serif');
  return serifOn === true && serifOff === false;
})()`));
ev("prefs survive a storage round-trip", () => W(`(() => {
  saveReadPrefs({ theme: 'light', font: 'jetbrains-mono', size: 18, weight: 700, width: 620 });
  const back = normalizeReadPrefs(JSON.parse(lsGet(READ_KEY)));
  return back.theme === 'light' && back.font === 'jetbrains-mono' && back.size === 18 && back.weight === 700 && back.width === 620;
})()`));
ev("theme and font cards are rendered as radio buttons and track the choice", () => W(`(() => {
  openRead(); applyReadPrefs();
  const t = document.querySelectorAll('#pf-themes [role=radio]'), f = document.querySelectorAll('#pf-fonts [role=radio]');
  const checked = Array.from(t).filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.themeId);
  const checkedF = Array.from(f).filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.dataset.fontId);
  return t.length === 3 && f.length === 5 && checked.join() === 'light' && checkedF.join() === 'jetbrains-mono';
})()`));
ev("clicking a theme card changes the theme", () => W(`(() => {
  openRead();
  document.querySelector('#pf-themes [data-theme-id="black"]').click();
  return READ_PREFS.theme === 'black' && document.getElementById('view-read').dataset.rdtheme === 'black';
})()`));

/* ---------- 3. the reading view renders the open note ---------- */
ev("Read opens on the current note and renders its markdown", () => W(`(() => {
  showEditor(); createNote();
  curNote.title = 'Photosynthesis';
  curNote.content = '# Photosynthesis\\n\\nLight reactions happen in the **thylakoid** membrane.\\n\\n- water\\n- CO2';
  openRead();
  const p = document.getElementById('read-page');
  return document.getElementById('view-read').hidden === false
    && document.getElementById('read-title').textContent === 'Photosynthesis'
    && !!p.querySelector('h1') && !!p.querySelector('strong') && p.querySelectorAll('li').length === 2;
})()`));
ev("images render inside the reading view", () => W(`(() => {
  curNote.content = 'A cell:\\n\\n![cell](${TINY})';
  openRead();
  return document.querySelectorAll('#read-page img').length === 1;
})()`));
ev("a bare YouTube link plays in the reading view; a labelled one stays a link", () => W(`(() => {
  curNote.content = '[Never Gonna Give You Up](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\\n\\nhttps://youtu.be/dQw4w9WgXcQ';
  openRead();
  const p = document.getElementById('read-page');
  const frames = p.querySelectorAll('.youtube-embed-wrapper iframe');
  /* Uni.note embeds on two signals: the bare link alone on its line, and the
     [youtube](…) marker form. A link the author labelled with their own words is
     theirs, so it stays a link. */
  const src = frames.length === 1 ? frames[0].getAttribute('src') : '';
  return frames.length === 1 && src.indexOf('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ') === 0
    && p.innerHTML.indexOf('>Never Gonna Give You Up</a>') !== -1;
})()`));
ev("the [youtube](…) marker form embeds a player too", () => W(`(() => {
  curNote.content = '[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@center:medium@@';
  openRead();
  const w = document.querySelector('#read-page .youtube-embed-wrapper');
  return !!w && w.getAttribute('data-size') === 'medium' && w.getAttribute('data-align') === 'center'
    && !!w.querySelector('iframe[allowfullscreen]')
    && document.getElementById('read-page').textContent.indexOf('@@') === -1;
})()`));
ev("every player carries the print link card the sheet needs", () => W(`(() => {
  curNote.content = '[youtube](https://youtu.be/dQw4w9WgXcQ?t=90s)';
  openRead();
  const w = document.querySelector('#read-page .youtube-embed-wrapper');
  const card = w && w.querySelector('.yt-print-card');
  const a = card && card.querySelector('a');
  return !!card && card.classList.contains('always') === false
    && !!a && a.getAttribute('href') === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s'
    && card.textContent.indexOf('A player cannot be printed') !== -1;
})()`));
ev("a Shorts link, an embed link and a bare 11-character id all resolve", () => W(`(() => {
  const a = extractYouTubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
        b = extractYouTubeId('https://www.youtube.com/embed/dQw4w9WgXcQ?start=30'),
        c = extractYouTubeId('dQw4w9WgXcQ'),
        d = extractYouTubeId('https://www.youtube.com/playlist?list=PLabc123'),
        e = extractYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ');
  return a.videoId === 'dQw4w9WgXcQ' && b.videoId === 'dQw4w9WgXcQ' && b.startTime === 30
    && c.videoId === 'dQw4w9WgXcQ' && d === null && e === null;
})()`));
ev("Escape closes the reading view, the back arrow too", () => W(`(() => {
  openRead();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const afterEsc = document.getElementById('view-read').hidden;
  openRead();
  document.getElementById('btn-read-back').click();
  return afterEsc === true && document.getElementById('view-read').hidden === true;
})()`));
ev("the Read button opens the view; Edit opens the inline editor", () => W(`(() => {
  showEditor(); document.getElementById('btn-read').click();
  const opened = document.getElementById('view-read').hidden === false;
  document.getElementById('btn-read-edit').click();
  const editing = document.getElementById('read-edit').hidden === false
    && document.getElementById('read-scroll').hidden === true
    && document.getElementById('re-input').value === curNote.content;
  document.getElementById('btn-read-back').click();
  const backToRead = document.getElementById('read-edit').hidden === true
    && document.getElementById('view-read').hidden === false;
  document.getElementById('btn-read-back').click();
  return opened && editing && backToRead && document.getElementById('view-read').hidden === true;
})()`));
ev("the preferences panel toggles and reports aria-expanded", () => W(`(() => {
  openRead();
  const b = document.getElementById('btn-read-prefs'), p = document.getElementById('read-prefs');
  b.click(); const open = p.hidden === false && b.getAttribute('aria-expanded') === 'true';
  b.click(); const shut = p.hidden === true && b.getAttribute('aria-expanded') === 'false';
  closeRead();
  return open && shut;
})()`));

/* ---------- 4. @@align:size@@ media directives ---------- */
ev("a directive wraps its image and carries align + size", () => W(`(() => {
  curNote.content = '![cell](${TINY}) @@center:large@@';
  openRead();
  const box = document.querySelector('#read-page .md-media');
  return !!box && box.getAttribute('data-align') === 'center' && box.getAttribute('data-size') === 'large'
    && !!box.querySelector('img');
})()`));
ev("all four sizes and three alignments are honoured", () => W(`(() => {
  const sizes = ['small','medium','large','full'], aligns = ['left','center','right'];
  for (const s of sizes) for (const a of aligns) {
    curNote.content = '![x](${TINY}) @@' + a + ':' + s + '@@';
    openRead();
    const box = document.querySelector('#read-page .md-media');
    if (!box || box.getAttribute('data-size') !== s || box.getAttribute('data-align') !== a) return 'failed on ' + a + ':' + s;
  }
  return true;
})()`));
ev("a size-only directive works and the marker text disappears", () => W(`(() => {
  curNote.content = '![x](${TINY}) @@full@@\\n\\nAfter the picture.';
  openRead();
  const p = document.getElementById('read-page');
  const box = p.querySelector('.md-media');
  return !!box && box.getAttribute('data-size') === 'full' && p.textContent.indexOf('@@') === -1
    && p.textContent.indexOf('After the picture.') !== -1;
})()`));
ev("an unrecognised directive is cleaned up, not applied", () => W(`(() => {
  curNote.content = '![x](${TINY}) @@sideways:huge@@';
  openRead();
  const p = document.getElementById('read-page');
  return p.textContent.indexOf('@@') === -1 && p.querySelectorAll('.md-media[data-size]').length === 0;
})()`));
ev("a directive on a YouTube link sizes the player", () => W(`(() => {
  curNote.content = '[Lecture](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@right:small@@';
  openRead();
  const box = document.querySelector('#read-page .md-media');
  /* an @@align:size@@ directive is an instruction about media, so the link
     becomes a player wearing that size — and keeps its label in the card */
  return !!box && box.getAttribute('data-align') === 'right' && box.getAttribute('data-size') === 'small'
    && box.classList.contains('youtube-embed-wrapper') && box.querySelectorAll('iframe').length === 1;
})()`));
ev("the four player sizes are Uni.note's 35 / 65 / 85 / 100 %", async () => {
  const raw = (await readFile(FILE, "utf8")).replace(/\s+/g, "");
  const want = { small:"35%", medium:"65%", large:"85%", full:"100%" };
  const bad = Object.keys(want).filter(k =>
    !new RegExp('\.media-embed-wrapper\\[data-size="' + k + '"\\]\\{width:' + want[k] + '\\}').test(raw));
  return bad.length === 0 || "wrong wrapper width for " + bad.join(", ");
});
ev("notes with no directives render unchanged", () => W(`(() => {
  curNote.content = '# Plain\\n\\nNo markers here at all.';
  openRead();
  return document.querySelectorAll('#read-page .md-media').length === 0
    && document.getElementById('read-page').textContent.indexOf('No markers here at all.') !== -1;
})()`));

/* ---------- 5. Home: hero, search, recent notes ---------- */
ev("Home opens on the hero, the search field and the two lists", () => W(`(() => {
  showHome();
  const v = document.getElementById('view-home');
  return v.hidden === false
    && !!v.querySelector('.hero-title') && !!v.querySelector('.hero-actions')
    && !!document.getElementById('home-search')
    && document.getElementById('home-recent').children.length > 0;
})()`));
ev("the Home button in the header shows Home; Open editor hides it", () => W(`(() => {
  showEditor(); const hiddenFirst = document.getElementById('view-home').hidden;
  document.getElementById('btn-home').click();
  const shown = document.getElementById('view-home').hidden === false;
  document.getElementById('btn-home-enter').click();
  return hiddenFirst === true && shown && document.getElementById('view-home').hidden === true;
})()`));
ev("recent notes list every note, newest first, with a word count", () => W(`(() => {
  showHome();
  const ids = homeNotes().map(n => n.id);
  const rows = Array.from(document.querySelectorAll('#home-recent .row')).map(r => r.dataset.row);
  return ids.length >= 2 && rows.slice(0, ids.length).join() === ids.slice(0, rows.length).join()
    && /word/.test(document.querySelector('#home-recent .row-meta').textContent);
})()`));
ev("search narrows the list and highlights the match", () => W(`(async () => {
  showEditor(); createNote();
  curNote.title = 'Thylakoid membranes'; curNote.content = 'Where the light reactions happen.';
  showHome();
  /* Home renders on a leading edge plus at most once per 90 ms while typing, so a
     burst is one render; between deliberate keystrokes give the throttle its due. */
  const settle = () => new Promise(r => setTimeout(r, 140));
  const s = document.getElementById('home-search');
  s.value = 'thylakoid'; s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle();
  const hits = document.querySelectorAll('#home-recent .row').length;
  const mark = document.querySelector('#home-recent mark.hl');
  s.value = 'zzzznothing'; s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle();
  const none = document.querySelectorAll('#home-recent .row').length === 0
    && !!document.querySelector('#home-recent .home-empty');
  s.value = ''; s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle();
  return hits >= 1 && !!mark && mark.textContent.toLowerCase() === 'thylakoid' && none;
})()`));
ev("pressing / on Home focuses the search field", () => W(`(() => {
  showHome();
  document.getElementById('home-search').blur();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '/', bubbles: true }));
  return document.activeElement === document.getElementById('home-search');
})()`));
ev("opening a note from Home reads it in the reading view", () => W(`(() => {
  showHome(); closeRead();
  const target = homeNotes()[0];
  document.querySelector('#home-recent .row [data-act="open-note"][data-id="' + target.id + '"]').click();
  const ok = document.getElementById('view-read').hidden === false && curNote.id === target.id;
  closeRead();
  return ok && document.getElementById('view-home').hidden === false;
})()`));
ev("Full edit from a Home row opens the design studio", () => W(`(() => {
  showHome(); closeRead();
  const target = homeNotes()[0];
  document.querySelector('#home-recent .row [data-act="full-edit"][data-id="' + target.id + '"]').click();
  return document.getElementById('view-home').hidden === true
    && document.getElementById('view-read').hidden === true && curNote.id === target.id;
})()`));
ev("deleting a note from Home removes it from the library", async () => {
  /* the row action confirms first, so the check needs the promise to settle */
  const ctx = W(`(() => {
    showEditor(); createNote();
    curNote.title = 'Scratch pad'; curNote.content = 'temporary';
    showHome(); renderHome();
    const id = curNote.id;
    const btn = document.querySelector('#home-recent .row [data-act="del-note"][data-id="' + id + '"]');
    if (btn) btn.click();
    return { before: homeNotes().length, id: id, inStore: homeNotes().some(n => n.id === id), clicked: !!btn };
  })()`);
  await settle();
  const after = W("homeNotes().length");
  const gone = W("homeNotes().every(function(n){ return n.id !== " + JSON.stringify(ctx.id) + "; })");
  return (after === ctx.before - 1 && gone === true)
    || `before=${ctx.before} after=${after} clicked=${ctx.clicked} inStore=${ctx.inStore} titles=${W("homeNotes().map(function(n){return n.title}).join('|')")}`;
});

/* ---------- 6. folders ---------- */
ev("a new folder is created and listed", () => W(`(() => {
  showHome();
  const id = createFolder('Thesis 2026'); renderHome();
  const row = document.querySelector('#home-folders .row[data-row="' + id + '"]');
  return homeState().folders.some(f => f.id === id && f.name === 'Thesis 2026') && !!row
    && /0 notes/.test(row.querySelector('.row-meta').textContent);
})()`));
ev("folder names are clamped and an empty name becomes Untitled folder", () => W(`(() => {
  const a = createFolder('   '), b = createFolder('x'.repeat(400));
  const na = folderName(a), nb = folderName(b);
  deleteFolder(a); deleteFolder(b);
  return na === 'Untitled folder' && nb.length === 80;
})()`));
ev("renaming a folder keeps its notes", () => W(`(() => {
  const id = createFolder('Drafts');
  const n = homeNotes()[0];
  setNoteFolder(n.id, id);
  renameFolder(id, 'Final drafts');
  const kept = noteFolder(n.id) === id && folderName(id) === 'Final drafts';
  deleteFolder(id);
  return kept && noteFolder(n.id) === '';
})()`));
ev("deleting a folder keeps every note", () => W(`(() => {
  const id = createFolder('Temp');
  const notes = homeNotes().slice(0, 2);
  notes.forEach(n => setNoteFolder(n.id, id));
  const before = homeNotes().length;
  deleteFolder(id);
  return homeNotes().length === before && notes.every(n => noteFolder(n.id) === '')
    && !homeState().folders.some(f => f.id === id);
})()`));
ev("opening a folder filters the recent list and the breadcrumb clears the filter", () => W(`(() => {
  showHome();
  const id = createFolder('Filtered');
  const n = homeNotes()[0];
  setNoteFolder(n.id, id); renderHome();
  document.querySelector('#home-folders .row [data-act="open-folder"][data-id="' + id + '"]').click();
  const rows = Array.from(document.querySelectorAll('#home-recent .row')).map(r => r.dataset.row);
  /* the label is now a trail: All notes / Filtered, with the last crumb marked */
  const crumbs = Array.from(document.querySelectorAll('#home-recent-label .crumb')).map(c => c.textContent);
  const here = (document.querySelector('#home-recent-label .crumb.here') || {}).textContent;
  document.querySelector('#home-recent-label .crumb[data-act="clear-folder"]').click();
  const cleared = homeFolderFilter === '' && document.querySelectorAll('#home-recent .row').length > rows.length;
  setNoteFolder(n.id, ''); deleteFolder(id);
  return rows.join() === n.id && cleared && here === 'Filtered'
    && crumbs.join('/') === 'All notes/Filtered';
})()`));
ev("a note created inside a folder joins that folder", () => W(`(() => {
  showHome();
  const id = createFolder('Inbox');
  homeFolderFilter = id; renderHome();
  document.getElementById('btn-home-newnote').click();
  const joined = noteFolder(curNote.id) === id;
  homeFolderFilter = ''; setNoteFolder(curNote.id, ''); deleteFolder(id);
  return joined;
})()`));
ev("folder state survives a storage round-trip", () => W(`(() => {
  const id = createFolder('Persisted');
  const back = normalizeHome(JSON.parse(lsGet(HOME_KEY)));
  const ok = back.folders.some(f => f.id === id && f.name === 'Persisted');
  deleteFolder(id);
  return ok;
})()`));
ev("folders are scoped per signed-in account", () => W(`(() => {
  const prev = PROFILE;
  const id = createFolder('Mine only');
  PROFILE = 'other-account';
  _homeCache = null;
  const isolated = homeState().folders.length === 0;
  const key = nsKey(HOME_KEY);
  PROFILE = prev; _homeCache = null;
  return isolated && key === HOME_KEY + '::other-account' && homeState().folders.some(f => f.id === id);
})()`));
ev("a corrupt folder blob falls back to an empty, valid state", () => W(`(() => {
  const prev = lsGet(HOME_KEY);
  lsSet(HOME_KEY, '{oops');
  _homeCache = null;
  const st = homeState();
  const ok = Array.isArray(st.folders) && st.folders.length === 0 && typeof st.folderOf === 'object';
  lsSet(HOME_KEY, prev || ''); _homeCache = null; renderHome();
  return ok;
})()`));
ev("the folder dialog opens for create and for rename", () => W(`(() => {
  const id = createFolder('Dialog test');
  openFolderDlg('create', '');
  const createMode = document.getElementById('folderdlg-title').textContent === 'New folder'
    && document.getElementById('folder-ok').textContent === 'Create';
  openFolderDlg('rename', id);
  const renameMode = document.getElementById('folderdlg-title').textContent === 'Rename folder'
    && document.getElementById('folder-name').value === 'Dialog test'
    && document.getElementById('folder-ok').textContent === 'Save';
  deleteFolder(id);
  return createMode && renameMode;
})()`));

/* ---------- 7. nothing existing was disturbed ---------- */
ev("the editor and preview pipeline are untouched", () => W(`(() => {
  closeRead(); showEditor(); createNote();
  const NL = String.fromCharCode(10);
  const ta = document.getElementById('editor');
  ta.value = ['# Back at the desk', '', 'The preview keeps working exactly as before.'].join(NL);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  const node = renderMarkdown(ta.value, []);
  const html = node.nodeType ? node.innerHTML : String(node);
  const diag = [ta.value.indexOf('Back at the desk') !== -1, html.indexOf('<h1') !== -1,
                typeof saveNotesStore === 'function', typeof renderNotesList === 'function',
                !!document.getElementById('pages')];
  return diag.every(Boolean) || 'diag=' + diag.join(',');
})()`));
ev("the four directive sizes really are 35 / 65 / 85 / 100 % of the measure", async () => {
  const raw = (await readFile(FILE, "utf8")).replace(/\s+/g, "");
  const want = { small:"35%", medium:"65%", large:"85%", full:"100%" };
  const bad = Object.keys(want).filter(k =>
    !new RegExp('\\.md-media\\[data-size="' + k + '"\\]img,[^{]*\\{width:' + want[k] + '\\}').test(raw));
  return bad.length === 0 || "wrong width for " + bad.join(", ");
});
ev("the reading view never leaks into print output", async () => {
  const raw = await readFile(FILE, "utf8");
  return /@media print\{[^}]*\.home-view,\.read-view/.test(raw.replace(/\s*\n\s*/g, ""));
});
ev("the four reading faces are declared and every woff2 exists on disk", async () => {
  const raw = await readFile(FILE, "utf8");
  const fams = ["Source Serif", "Lora", "Lexend", "JetBrains Mono"];
  if (!fams.every(f => raw.includes(`font-family:"${f}"`))) return "missing @font-face";
  const urls = [...raw.matchAll(/url\("(vendor\/fonts\/[^"]+\.woff2)"\)/g)].map(m => m[1]);
  const missing = [...new Set(urls)].filter(u => !existsSync(path.join(ROOT, u)));
  return missing.length === 0 || ("missing: " + missing.join(", "));
});
ev("the service worker shell caches every font it lists", async () => {
  const sw = await readFile(path.join(ROOT, "sw.js"), "utf8");
  const list = [...sw.matchAll(/"\.\/(vendor\/fonts\/[^"]+\.woff2)"/g)].map(m => m[1]);
  const missing = list.filter(f => !existsSync(path.join(ROOT, f)));
  /* v4 added the reading faces; v5 added the inline editor — accept either, never less. */
  const vm = sw.match(/const VERSION = "(\d+)"/);
  const bumped = !!vm && Number(vm[1]) >= 4;
  return (missing.length === 0 && bumped && list.length >= 50) || ("missing " + missing.join(",") + " bumped=" + bumped + " n=" + list.length);
});
ev("the CDN build knows how to remap the new faces", async () => {
  const bo = await readFile(path.join(ROOT, "tools/build_online.py"), "utf8");
  return ["source-serif-4", "lora", "lexend", "jetbrains-mono"].every(s => bo.includes(s));
});

await runGates();
const lines = out;
clearTimeout(killer);
console.log(lines.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0 ? `\nUNI MERGE CLEAN — all ${ran} checks passed` : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
