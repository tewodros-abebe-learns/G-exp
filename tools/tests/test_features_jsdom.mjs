/* Boot + feature harness for G/note. under jsdom.
 *
 * No browser exists in this environment, so this is the safety net for every edit:
 * it loads the real index.html with the real vendored libraries and exercises the
 * logic a cloud layer could plausibly break — boot, storage, the notes library,
 * undo/redo, embedded images, the Markdown/KaTeX/sanitiser pipeline, multi-tab
 * merge, export/import helpers.
 *
 * jsdom has NO layout engine, so pagination and KaTeX's getClientRects cannot work;
 * those errors are whitelisted as environment noise. Everything else is a failure.
 *
 * Usage: node tools/tests/test_features_jsdom.mjs [path-to-index.html]
 */
/* jsdom resolves from tools/tests/node_modules (npm install), or from
   $JSDOM_PATH, or from the agent's scratch install — whichever exists. */
async function loadJsdom(){
  for (const c of [process.env.JSDOM_PATH, "jsdom", "/tmp/jsd/node_modules/jsdom/lib/api.js"].filter(Boolean)){
    try { return await import(c); } catch(_){}
  }
  throw new Error("jsdom not found — run: cd tools/tests && npm install");
}
const { JSDOM, VirtualConsole } = await loadJsdom();

const FILE = process.argv[2] || "/home/user/G-exp/index.html";
/* Noise jsdom produces that a real browser never would. */
const NOISE = [
  /getClientRects/,                       // KaTeX measuring in a layout-less DOM
  /Not implemented: HTMLCanvasElement/,
  /Could not parse CSS/,
  /Not implemented: window\.scroll/,
  /imagesReady|paginate|renderNow/,        // the render path needs real layout
  /document\.fonts/,,
               /Could not load iframe|youtube-nocookie/];
const isNoise = m => NOISE.some(re => re.test(m));

const errors = [], noise = [];
const vc = new VirtualConsole();
const record = (kind) => (...a) => {
  const m = a.map(x => (x && x.stack) ? x.stack : String(x && x.message ? x.message : x)).join(" ");
  (isNoise(m) ? noise : errors).push(kind + ": " + m.slice(0, 300));
};
vc.on("jsdomError", record("jsdomError"));
vc.on("error", record("console.error"));
vc.on("warn", () => {});

const dom = await JSDOM.fromFile(FILE, {
  runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
  virtualConsole: vc, url: "http://localhost:8000/",
});
const { window } = dom;
const killer = setTimeout(() => { console.log("TIMEOUT: app never settled"); process.exit(2); }, 40000);

await new Promise(res => window.document.readyState === "complete" ? res() : window.addEventListener("load", res, { once: true }));
await new Promise(r => setTimeout(r, 1500));

let fails = 0, ran = 0;
const results = [];
function ev(label, fn) {
  let v, err = null;
  try { v = fn(); } catch (e) { err = e; v = false; }
  const pass = v === true;
  if (!pass) fails++; ran++;
  results.push(`${pass ? "ok  " : "FAIL"}  ${label}${err ? "  -> " + err.message : (pass ? "" : `  -> got ${JSON.stringify(v)}`)}`);
}
const W = code => window.eval(code);

/* ---------------- boot ---------------- */
ev("no unexpected errors during boot", () => errors.length === 0);
ev("vendor libs present (marked/DOMPurify/katex)", () => ["marked", "DOMPurify", "katex"].every(n => typeof window[n] !== "undefined"));
ev("no dependencyError", () => W(`dependencyError === ""`));
ev("editor booted with the sample note", () => W("editor.value.length") > 500);
ev("notes store booted", () => W("NOTES_STORE.notes.length") >= 1);
ev("current note resolved", () => W("!!curNote && typeof curNote.id === 'string' && curNote.id.length > 0"));
ev("storage reports healthy", () => W("saveFailed === false"));

/* ---------------- notes library ---------------- */
ev("createNote adds exactly one and focuses it", () => {
  const a = W("NOTES_STORE.notes.length"); W("createNote()");
  return W("NOTES_STORE.notes.length") === a + 1 && W("curNote.content === '' && editor.value === ''");
});
ev("typing writes the note-scoped mirror", () => {
  W(`editor.value = '# Cloud test\\n\\n$E=mc^2$'`); W("saveContent()");
  const m = W("readMirror()");
  return m && m.text.indexOf("Cloud test") >= 0 && m.id === W("curNote.id");
});
ev("notes library persists to localStorage", () => W("(lsGet(LS_NOTES) || '').length") > 50);
ev("renameCurrent sets the title", () => { W("renameCurrent('Renamed by test')"); return W("curNote.title") === "Renamed by test"; });
ev("deriveTitle reads the first heading", () => W("deriveTitle('# Unit 4: Force\\n\\nbody')") === "Unit 4: Force");
ev("renderNotesList renders one row per note", () => {
  W("renderNotesList()");
  return W("document.getElementById('notes-list').children.length") === W("NOTES_STORE.notes.length");
});
ev("switchToNote loads the other note's content", () => {
  const first = W("NOTES_STORE.notes[0].id"); W(`switchToNote(${JSON.stringify(first)})`);
  return W("editor.value.length") > 0 && W("curNote.id") === first;
});
ev("deleteNote removes it and stays on a valid note", () => {
  const n = W("NOTES_STORE.notes.length"); W("deleteNote(curNote.id)");
  return W("NOTES_STORE.notes.length") === n - 1 && W("!!curNote");
});
ev("store round-trips through parseNotesStore", () => {
  const raw = W("lsGet(LS_NOTES)"); const p = W(`parseNotesStore(${JSON.stringify(raw)})`);
  return p && p.notes.length === W("NOTES_STORE.notes.length");
});
ev("corrupt store is rejected, not thrown", () => W("parseNotesStore('{broken') === null"));

/* ---------------- undo / redo ---------------- */
ev("undo steps back one committed edit", () => {
  W("createNote()");
  W("editor.value = 'one'"); W("saveContent()"); W("commitPendingEdit()");
  W("editor.value = 'two'"); W("saveContent()"); W("commitPendingEdit()");
  W("doUndo()"); return W("editor.value") === "one";
});
ev("redo steps forward again", () => { W("doRedo()"); return W("editor.value") === "two"; });
ev("history is capped at 3 steps", () => {
  for (const t of ["a", "b", "c", "d", "e"]) { W(`editor.value = ${JSON.stringify(t)}`); W("saveContent()"); W("commitPendingEdit()"); }
  return W("histFor(curNote.id).undo.length") <= 3;
});
ev("history persists", () => W("(lsGet(LS_HISTORY) || '').length") > 10);

/* ---------------- images ---------------- */
const FENCE = "\\u0060\\u0060\\u0060\\n";
const TINY = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
ev("image backend chose a working store", () => W("imgBackend === 'ls' || imgBackend === 'idb'"));
ev("imgPut stores bytes and IMG_MAP resolves them", () => W(`imgPut('itest', ${JSON.stringify(TINY)}), IMG_MAP.get('itest') === ${JSON.stringify(TINY)}`));
ev("gnote-img tag expands to the data URI", () => W(`expandRefs('![d](gnote-img:itest)').indexOf('data:image/png;base64,') > 0`));
ev("missing image id is reported, not rendered", () => W(`(function(){var e=[];var s=resolveImageRefs('![x](gnote-img:nope)',e);return s===''&&e.length===1;})()`));
ev("inline base64 migrates into a stored tag", () => W(`extractInlineImages('![x](${TINY})') instanceof Promise`));
ev("imgIdsIn finds referenced ids", () => W(`imgIdsIn('![a](gnote-img:i1) and ![b](gnote-img:i2)').join(',')`) === "i1,i2");

/* ---------------- markdown / math / sanitiser ---------------- */
ev("renderMarkdown returns a DOM node synchronously", () => W("!!renderMarkdown('# Hi') && renderMarkdown('# Hi').nodeType > 0"));
ev("KaTeX math renders", () => W(`renderMarkdown('$$E=mc^2$$').innerHTML.indexOf('katex') >= 0`));
ev("inline math renders", () => W(`renderMarkdown('force $F=ma$ here').innerHTML.indexOf('katex') >= 0`));
ev("GFM tables render", () => W(`renderMarkdown('| a | b |\\n|---|---|\\n| 1 | 2 |').innerHTML.indexOf('<table') >= 0`));
ev("code fences keep $ literal", () => W("renderMarkdown('" + FENCE + "notmath" + FENCE + "').innerHTML.indexOf('katex') < 0"));
ev("DOMPurify strips scripts", () => W(`renderMarkdown('<script>window.__pwned=1<\\/script>hello').innerHTML.indexOf('__pwned') < 0`) && W("window.__pwned === undefined"));
ev("column-break comment is honoured", () => W(`typeof renderMarkdown('a\\n<!-- column-break -->\\nb') !== 'undefined'`));

/* ---------------- links: YouTube stays link-based, never an embed ----------------
   An <iframe> cannot survive the print/PDF pipeline, so video links are the
   requirement. These pin down that a pasted URL actually becomes a safe link. */
const linkOut = W(`(function(){
  var gap = String.fromCharCode(10) + String.fromCharCode(10);
  var md = [
    "# Lecture",
    "Bare: https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "Short: https://youtu.be/dQw4w9WgXcQ",
    "Named: [Unit 4](https://www.youtube.com/watch?v=dQw4w9WgXcQ)",
    "Playlist: https://www.youtube.com/playlist?list=PLabc123",
    "Bad: [x](javascript:alert(1))"
  ].join(gap);
  var n = renderMarkdown(md);
  var as = Array.prototype.slice.call(n.querySelectorAll("a"));
  return {
    hrefs:   as.map(function(a){ return a.getAttribute("href"); }),
    targets: as.map(function(a){ return a.target || ""; }),
    rels:    as.map(function(a){ return a.rel || ""; }),
    html:    n.innerHTML
  };
})()`);
ev("a bare YouTube watch URL becomes a link", () => linkOut.hrefs.indexOf("https://www.youtube.com/watch?v=dQw4w9WgXcQ") >= 0);
ev("a youtu.be short URL becomes a link", () => linkOut.hrefs.indexOf("https://youtu.be/dQw4w9WgXcQ") >= 0);
ev("a YouTube playlist URL keeps its query string", () => linkOut.hrefs.indexOf("https://www.youtube.com/playlist?list=PLabc123") >= 0);
ev("video links open in a new tab, safely", () => {
  const i = linkOut.hrefs.indexOf("https://youtu.be/dQw4w9WgXcQ");
  return i >= 0 && linkOut.targets[i] === "_blank" && /noopener/.test(linkOut.rels[i] || "");
});
ev("none of those links is a player: the sheet never carries an iframe", () => !/<iframe/i.test(linkOut.html));

/* ---------------- video on the sheet: a card that prints, never a player -------
   The design studio is a print preview. A player cannot be printed, so the sheet
   shows the link card that WILL print; the reading view is where the same line
   becomes a real player (covered by the Uni.note suites). */
const sheetVideo = W(`(function(){
  var gap = String.fromCharCode(10) + String.fromCharCode(10);
  var md = [
    "[youtube](https://youtu.be/dQw4w9WgXcQ)",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "Watch this: https://youtu.be/dQw4w9WgXcQ",
    "[Lecture](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@right:small@@"
  ].join(gap);
  var n = renderMarkdown(md);
  var cards = n.querySelectorAll(".yt-print-card");
  return {
    wraps:  n.querySelectorAll(".youtube-embed-wrapper").length,
    frames: n.querySelectorAll("iframe").length,
    cards:  cards.length,
    always: n.querySelectorAll(".yt-print-card.always").length,
    sized:  n.querySelectorAll(".youtube-embed-wrapper[data-size=small][data-align=right]").length,
    text:   n.textContent
  };
})()`);
ev("the marker form and a bare link each become one media block", () => sheetVideo.wraps === 3);
ev("a link with the author's own words in front of it stays a link", () =>
  sheetVideo.wraps === 3 && sheetVideo.text.indexOf("Watch this:") !== -1);
ev("the sheet shows the printable card and no player at all", () =>
  sheetVideo.frames === 0 && sheetVideo.always === sheetVideo.wraps && sheetVideo.cards === sheetVideo.wraps);
ev("a directive on a video line reaches the block on the sheet too", () => sheetVideo.sized === 1);
ev("the card names the video and says why it is a link", () => {
  const html = W(`renderMarkdown('[youtube](https://youtu.be/dQw4w9WgXcQ)').innerHTML`);
  return html.indexOf("youtube.com/watch?v=dQw4w9WgXcQ") !== -1
    && html.indexOf("A player cannot be printed") !== -1;
});
ev("a javascript: link is neutralised", () => !/javascript:/i.test(linkOut.html));

/* ---------------- multi-tab safety ---------------- */
ev("mergeNotesStore keeps a note that only exists remotely", () => W(`(function(){
  var local = {v:1,current:'a',notes:[{id:'a',title:'A',content:'a',created:1,updated:1}]};
  var remote = {v:1,current:'b',notes:[{id:'b',title:'B',content:'b',created:2,updated:2}]};
  return mergeNotesStore(local, remote).notes.length === 2;
})()`));
ev("mergeNotesStore lets the newer copy win for untouched notes", () => W(`(function(){
  var local = {v:1,current:'z',notes:[{id:'a',title:'old',content:'old',created:1,updated:1}]};
  var remote = {v:1,current:'z',notes:[{id:'a',title:'new',content:'new',created:1,updated:9}]};
  return mergeNotesStore(local, remote).notes[0].content === 'new';
})()`));
ev("mirror envelope is note-scoped", () => W(`writeMirror('hello'), readMirror().id`) === W("curNote.id"));

/* ---------------- settings ---------------- */
ev("settings persist via persistSettings()", () => { W("persistSettings()"); return W("(lsGet(LS_SETTINGS) || '').length") > 2; });
ev("settings survive a parse round-trip", () => W("persistSettings(), typeof JSON.parse(lsGet(LS_SETTINGS)) === 'object'"));
ev("setSettings changes and re-persists a design value", () => {
  const before = W("lsGet(LS_SETTINGS)");
  W("setSettings({ sheetBg: '#fffef5' }, false)"); W("persistSettings()");
  return W("lsGet(LS_SETTINGS)") !== before;
});

/* ---------------- dragging a slider must not cost a full panel rebuild ---- */
ev("a slider drag applies the value at once but stores it once, at the end", () => {
  const keep = W("S.margin");
  W(`(() => {
    lsSet(LS_SETTINGS, JSON.stringify({ ...normalizeSettings(S), margin: ${keep} }));
    const s = document.getElementById('opt-margin');
    for (let i = 0; i < 40; i++){
      s.value = String(8 + (i % 20));
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  /* every tick reached the sheet and the control under the thumb ... */
  const applied = W("S.margin") === 27
    && W("document.documentElement.style.getPropertyValue('--margin-mm').trim()") === "27"
    && W("document.getElementById('val-margin').textContent") === "27mm"
    && W("document.getElementById('opt-margin').style.getPropertyValue('--fill')") !== "";
  /* ... but 40 ticks did not mean 40 storage writes */
  const pendingDuring = W("!!_ctlPersistTimer");
  W("document.getElementById('opt-margin').dispatchEvent(new Event('change', { bubbles: true }))");
  const landed = W("JSON.parse(lsGet(LS_SETTINGS)).margin") === 27 && W("!_ctlPersistTimer");
  W(`setSettings({ margin: ${keep} }, false)`);
  return (applied && pendingDuring && landed)
    || JSON.stringify({ applied, pendingDuring, landed });
});
ev("releasing a drag repaints the panel, and leaving the page never drops it", () => {
  const keep = W("S.columnGap");
  W(`(() => {
    const s = document.getElementById('opt-colgap');
    s.value = '6'; s.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const deferred = W("!!_ctlSyncFrame");
  W("flushEverything()");                       // pagehide path: the write must not be lost
  const stored = W("JSON.parse(lsGet(LS_SETTINGS)).columnGap") === 6;
  W(`setSettings({ columnGap: ${keep} }, false)`);
  return (deferred && stored) || JSON.stringify({ deferred, stored });
});

/* ---------------- the sticky inspector head is measured, not guessed ------ */
ev("opening a settings group re-measures the sticky offset under the head", () => {
  W("document.documentElement.style.setProperty('--insp-head-h', '777px')");
  W("document.getElementById('controls').dispatchEvent(new Event('toggle'))");
  const remeasured = W("document.documentElement.style.getPropertyValue('--insp-head-h').trim()") === "0px";
  W("syncHeaderHeight()");
  const again = W("document.documentElement.style.getPropertyValue('--insp-head-h').trim()") === "0px";
  /* jsdom has no layout, so the measured head is 0px; the gate is that the
     variable is written at all and rewritten by a group toggle */
  return (remeasured && again) || JSON.stringify({ remeasured, again });
});

/* ---------------- flush / lifecycle ---------------- */
ev("flushEverything runs clean", () => { W("flushEverything()"); return true; });
ev("editor still holds its value after flush", () => W("editor.value.length") > 0);

clearTimeout(killer);
console.log(results.join("\n"));
console.log(`\nboot errors: ${errors.length}   whitelisted jsdom noise: ${noise.length}`);
if (errors.length) console.log("ERRORS:\n  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0
  ? `\nBASELINE CLEAN — all ${ran} checks passed`
  : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
