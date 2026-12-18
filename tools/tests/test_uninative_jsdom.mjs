/* Uni.note-native gates — the design system (one theme, three variants, no warm
 * palette left), the media layer (a real player, a printable card, resize and
 * alignment written back into the markdown), the pop-up editor, the robustness
 * layer (Recently deleted, storage retries, write lanes, validated moves) and the
 * account-scoped state sync.
 *
 * Runs against the real index.html under jsdom: no network, no browser.
 * Usage: node tools/tests/test_uninative_jsdom.mjs [path-to-index.html]
 */
import { readFile } from "node:fs/promises";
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
const NOISE = [/getClientRects/, /Not implemented/, /Could not parse CSS/, /imagesReady|paginate|renderNow/,
               /document\.fonts/, /Autosave unavailable|Browser storage is unavailable|storage has room/];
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
window.confirm = () => true;
window.eval("window.askConfirm = function(m){ return Promise.resolve(true); };");    // jsdom never fires dialog close
window.eval("window.homeConfirm = function(m){ return Promise.resolve(true); };");

const W = c => window.eval(c);
/* Every page-side gate returns plain data; the assertion stays here in node, so a
   failure prints the values instead of a bare "false". */
const J = c => JSON.parse(W(`JSON.stringify((function(){ ${c} })())`));
let fails = 0, ran = 0; const out = [];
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
const settle = (ms = 700) => new Promise(r => setTimeout(r, ms));
const RAW = await readFile(FILE, "utf8");
const FLAT = RAW.replace(/\s+/g, " ");
const CSS = RAW.slice(RAW.indexOf("<style>"), RAW.indexOf("</style>"));
const TINY = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/* =================================================================== *
 * 1. Uni.note's design system: one theme, three variants, no brown left
 * =================================================================== */
ev("the palette is Uni.note's, token by token", () => {
  const need = ["--bg-main", "--bg-surface", "--bg-hover", "--text-main", "--text-muted", "--text-dim",
                "--border-subtle", "--accent", "--on-accent", "--accent-glow", "--radius-pill", "--radius-card"];
  const light = ["#f8f9fa", "#ffffff", "#eef1f4", "#1f1f1f", "#444746", "#5f6368", "#dadce0", "#1a73e8"];
  const dark = ["#131314", "#1e1f20", "#28292a", "#e3e3e3", "#c4c7c5", "#9aa0a6", "#3c4043", "#8ab4f8", "#07111b"];
  const black = ["#000000", "#0a0a0a", "#171717", "#f2f2f2", "#262626"];
  const missing = need.filter(v => CSS.indexOf(v + ":") === -1)
    .concat(light.filter(h => CSS.indexOf(h) === -1).map(h => "light " + h))
    .concat(dark.filter(h => CSS.indexOf(h) === -1).map(h => "dark " + h))
    .concat(black.filter(h => CSS.indexOf(h) === -1).map(h => "black " + h));
  return missing.length === 0 || "missing: " + missing.join(", ");
});
ev("the warm mustard-and-cream scheme is gone from the whole file", () => {
  const warm = ["#f7b955", "#ffc761", "#eda93b", "#f5a623", "#e08a00", "#bd7200", "#f9c65c", "#ffd98a",
                "#fff3df", "#fffdf8", "#fdf3e0", "#fdeecb", "#fffaf2", "#f0e3cd", "#e2cfb0", "#d3ba8d",
                "#171310", "#2a241e", "#46403a", "#14110c", "#f1e7d6", "#1e1a14", "#241f18", "#2e271d",
                "#7a5a10", "#7a5a12", "#6b4a12", "#f6e6bf", "#e3c98d", "#e0cba3", "#dfc79c", "#fce3ae",
                "#fff6e6", "#f0e0c4", "#d8bd8a", "#f7ead2", "#f3e7cf", "#e7d7b8", "#211a12", "#ffe9bd",
                "#e39a1c", "#ffe1a8", "#c4b294", "#fdf0d5", "#a52a2a", "#8d2118", "#c0392b", "#a3281c"];
  const left = warm.filter(h => RAW.toLowerCase().indexOf(h) !== -1);
  return left.length === 0 || "still present: " + left.join(", ");
});
ev("no component carries its own dark-theme fork any more", () => {
  const forks = CSS.match(/\[data-theme="(?:dark|black)"\]\s+[.#a-z]/gi) || [];
  return forks.length === 0 || forks.length + " component fork(s) left";
});
ev("exactly three themes exist: light in :root, plus dark and full dark", () => {
  const blocks = (CSS.match(/:root\[data-theme="(?:dark|black)"\]\{/g) || []).length;
  return (blocks === 2 && /:root\{/.test(CSS) && CSS.indexOf("color-scheme:light") !== -1
    && CSS.indexOf("color-scheme:dark") !== -1) || "blocks=" + blocks;
});
ev("the app opens in Uni.note's own default theme, dark", () => {
  const r = J(`return { app: APP_THEME, root: document.documentElement.dataset.theme, prefs: READ_PREFS.theme };`);
  return (r.app === "dark" && r.root === "dark" && r.prefs === "dark") || JSON.stringify(r);
});
ev("the browser chrome colour follows the theme", () => {
  const r = J(`
    const meta = document.getElementById('meta-theme-color');
    const at = t => { saveReadPrefs({ theme: t }); return meta.getAttribute('content'); };
    const out = { dark: at('dark'), light: at('light'), black: at('black') };
    saveReadPrefs({ theme: 'dark' });
    return out;`);
  return (r.dark === "#131314" && r.light === "#f8f9fa" && r.black === "#000000") || JSON.stringify(r);
});
ev("one theme setting recolours the chrome, the desk and the reading view", () => {
  const r = J(`
    const snap = () => ({ root: document.documentElement.dataset.theme,
                          read: document.getElementById('view-read').dataset.rdtheme,
                          desk: S.uiTheme,
                          pressed: document.getElementById('btn-theme').getAttribute('aria-pressed') });
    saveReadPrefs({ theme: 'black' }); const black = snap();
    saveReadPrefs({ theme: 'light' }); const light = snap();
    saveReadPrefs({ theme: 'dark' });
    return { black, light, back: document.documentElement.dataset.theme };`);
  const ok = r.black.root === "black" && r.black.read === "black" && r.black.desk === "dark" && r.black.pressed === "true"
    && r.light.root === "light" && r.light.read === "light" && r.light.desk === "light" && r.light.pressed === "false"
    && r.back === "dark";
  return ok || JSON.stringify(r);
});
ev("the header button walks light, dark and full dark in order", () => {
  const r = J(`
    saveReadPrefs({ theme: 'light' });
    const seen = [APP_THEME];
    const btn = document.getElementById('btn-theme');
    for (let i = 0; i < 4; i++){ btn.click(); seen.push(APP_THEME); }
    saveReadPrefs({ theme: 'dark' });
    return seen;`);
  return r.join(">") === "light>dark>black>light>dark" || r.join(">");
});
ev("the reading surfaces read the same tokens as the chrome", () => {
  const need = ["--rd-bg:var(--bg-main)", "--rd-ink:var(--text-main)", "--rd-card:var(--bg-surface)",
                "--rd-accent:var(--accent)", "--rd-line:var(--border-subtle)"];
  const missing = need.filter(v => CSS.indexOf(v) === -1);
  return missing.length === 0 || "reading view still hard-codes: " + missing.join(", ");
});

/* =================================================================== *
 * 2. The clean sheet is the default; the GPAI cheat sheet is a preset
 * =================================================================== */
ev("a new note opens on Uni.note's clean page, not the dense cheat sheet", () => {
  const r = J(`const d = defaultSettings;
    return { cols: d.cols, lh: d.lineHeight, rules: d.rules, justify: d.justify,
             bg: d.sheetBg, ink: d.sheetInk, margin: d.margin, hyphens: d.hyphens };`);
  const ok = r.cols === 1 && r.lh === 1.7 && r.rules === false && r.justify === false
    && r.bg === "#ffffff" && r.ink === "#1f1f1f" && r.margin === 20 && r.hyphens === false;
  return ok || JSON.stringify(r);
});
ev("the clean look and the GPAI sheet are both one tap away", () => {
  const r = J(`return Array.from(document.querySelectorAll('.preset-chip')).map(c => c.dataset.preset + '=' + c.textContent.trim());`);
  return (r.indexOf("uni=Clean") !== -1 && r.indexOf("gpai=Paper") !== -1) || r.join(",");
});
ev("the Paper preset still builds the three-column cheat sheet", () => {
  const r = J(`
    const keep = JSON.stringify(S);
    document.querySelector('.preset-chip[data-preset="gpai"]').click();
    const dense = { cols: S.cols, rules: S.rules, justify: S.justify, font: S.font, gap: S.columnGap };
    document.querySelector('.preset-chip[data-preset="uni"]').click();
    const clean = { cols: S.cols, rules: S.rules, justify: S.justify, lh: S.lineHeight };
    setSettings(JSON.parse(keep), false);
    return { dense, clean };`);
  const ok = r.dense.cols === 3 && r.dense.rules === true && r.dense.justify === true && r.dense.font === 6.5
    && r.clean.cols === 1 && r.clean.rules === false && r.clean.justify === false && r.clean.lh === 1.7;
  return ok || JSON.stringify(r);
});
ev("the clean page's numbers are all inside the desk's own ranges", () => {
  /* jsdom cannot measure text, so pagination always reports its own limitation
     here; what can be proven is that the clean preset is legal everywhere. */
  const r = J(`const d = defaultSettings, n = normalizeSettings(d);
    return { font: n.font, lh: n.lineHeight, gap: n.columnGap, margin: n.margin, cols: n.cols,
             sliderFont: document.getElementById('opt-font').max,
             sliderLine: document.getElementById('opt-line').max,
             sliderGap: document.getElementById('opt-colgap').min };`);
  const ok = r.font === 11 && r.lh === 1.7 && r.gap === 0 && r.margin === 20 && r.cols === 1
    && Number(r.sliderFont) >= 11 && Number(r.sliderLine) >= 1.7 && Number(r.sliderGap) === 0;
  return ok || JSON.stringify(r);
});
ev("the markdown pipeline still renders the clean default's content", async () => {
  W(`showEditor()`);
  W(`editor.value = '# Title' + String.fromCharCode(10,10) + 'Some body text for the clean sheet.';
     editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await settle(800);
  const r = J(`return { saved: curNote.content.indexOf('clean sheet') !== -1,
                        html: renderMarkdown(editor.value).querySelector('h1') !== null,
                        stored: JSON.parse(lsGet(nsKey(LS_NOTES))).notes.some(n => n.id === curNote.id) };`);
  return (r.saved && r.html && r.stored) || JSON.stringify(r);
});

/* =================================================================== *
 * 3. Video: a real player in the app, a link card on paper
 * =================================================================== */
ev("a video line becomes a player with a gear and a print card", () => {
  W(`showEditor(); createNote()`);
  const r = J(`
    curNote.content = '[youtube](https://youtu.be/dQw4w9WgXcQ) @@center:medium@@';
    openRead();
    const w = document.querySelector('#read-page .youtube-embed-wrapper');
    const f = w && w.querySelector('iframe');
    return { wrap: !!w, type: w && w.getAttribute('data-media-type'),
             size: w && w.getAttribute('data-size'), align: w && w.getAttribute('data-align'),
             src: f && f.getAttribute('src'), gear: !!(w && w.querySelector('.media-adjust-trigger[data-media-gear]')),
             card: !!(w && w.querySelector('.yt-print-card')),
             markers: (document.getElementById('read-page').textContent.match(/@@/g) || []).length };`);
  const ok = r.wrap && r.type === "video" && r.size === "medium" && r.align === "center"
    && String(r.src).indexOf("youtube-nocookie.com/embed/dQw4w9WgXcQ") !== -1 && r.gear && r.card && r.markers === 0;
  return ok || JSON.stringify(r);
});
ev("the player is privacy-enhanced, lazy, and allowed to go fullscreen", () => {
  const r = J(`
    curNote.content = '[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ)';
    openRead();
    const f = document.querySelector('#read-page .youtube-embed-wrapper iframe');
    return { src: f.getAttribute('src'), allow: f.getAttribute('allow'),
             fs: f.hasAttribute('allowfullscreen'), lazy: f.getAttribute('loading'),
             policy: f.getAttribute('referrerpolicy'), title: f.getAttribute('title') };`);
  const ok = r.src.indexOf("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ") === 0
    && r.allow.indexOf("picture-in-picture") !== -1 && r.allow.indexOf("encrypted-media") !== -1
    && r.fs && r.lazy === "lazy" && r.policy === "strict-origin-when-cross-origin" && !!r.title;
  return ok || JSON.stringify(r);
});
ev("a start time in the link reaches both the player and the card", () => {
  const r = J(`
    curNote.content = '[youtube](https://youtu.be/dQw4w9WgXcQ?t=2m5s)';
    openRead();
    const w = document.querySelector('#read-page .youtube-embed-wrapper');
    return { src: w.querySelector('iframe').getAttribute('src'),
             href: w.querySelector('.yt-print-url').getAttribute('href'),
             said: w.querySelector('.yt-print-card').textContent };`);
  const ok = r.src.indexOf("start=125") !== -1 && r.href.indexOf("t=125s") !== -1
    && r.said.indexOf("Opens at 125 seconds") !== -1;
  return ok || JSON.stringify(r);
});
ev("the printed sheet hides the player and prints the card instead", () => {
  const flat = RAW.replace(/\s+/g, "");
  const ok = flat.indexOf(".youtube-embed-wrapperiframe{display:none!important}") !== -1
    && flat.indexOf(".yt-print-card{display:block") !== -1
    && flat.indexOf(".media-adjust-trigger{display:none!important}") !== -1
    && flat.indexOf(".yt-print-card{display:none}") !== -1;
  return ok || "print rules missing";
});
ev("video links are parsed exactly the way Uni.note parses them", () => {
  const r = J(`
    const g = v => { const x = extractYouTubeId(v); return x ? x.videoId + '@' + x.startTime : null; };
    return { watch: g('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
             mobile: g('https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=90'),
             short: g('youtu.be/dQw4w9WgXcQ'),
             shorts: g('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
             embed: g('https://www.youtube.com/embed/dQw4w9WgXcQ?start=1h2m3s'),
             bare: g('dQw4w9WgXcQ'),
             playlist: g('https://www.youtube.com/playlist?list=PLabc'),
             channel: g('https://www.youtube.com/@somechannel'),
             other: g('https://vimeo.com/12345'),
             ten: g('short12345'),
             empty: g('') };`);
  const ok = r.watch === "dQw4w9WgXcQ@0" && r.mobile === "dQw4w9WgXcQ@90" && r.short === "dQw4w9WgXcQ@0"
    && r.shorts === "dQw4w9WgXcQ@0" && r.embed === "dQw4w9WgXcQ@3723" && r.bare === "dQw4w9WgXcQ@0"
    && r.playlist === null && r.channel === null && r.other === null && r.ten === null && r.empty === null;
  return ok || JSON.stringify(r);
});

/* =================================================================== *
 * 4. Resize and align: photos and videos, written back into the note
 * =================================================================== */
ev("tapping a player's gear opens the size pop-up on that player", () => {
  const r = J(`
    curNote.content = '[youtube](https://youtu.be/dQw4w9WgXcQ) @@center:medium@@';
    openRead();
    const w = document.querySelector('#read-page .youtube-embed-wrapper');
    w.querySelector('.media-adjust-trigger').click();
    return { open: document.getElementById('media-pop').hasAttribute('open'),
             target: MEDIA_TARGET === w,
             selected: w.classList.contains('active-media-selected'),
             size: document.querySelector('#mp-sizes [data-mp-size="medium"]').getAttribute('aria-checked'),
             align: document.querySelector('#mp-aligns [data-mp-align="center"]').getAttribute('aria-checked'),
             said: document.getElementById('media-pop-sub').textContent };`);
  const ok = r.open && r.target && r.selected && r.size === "true" && r.align === "true"
    && r.said.indexOf("video player") !== -1;
  return ok || JSON.stringify(r);
});
ev("resizing a player rewrites its marker in the note and saves it", () => {
  const r = J(`
    showEditor(); createNote();
    editor.value = '# Lecture' + String.fromCharCode(10,10) + '[youtube](https://youtu.be/dQw4w9WgXcQ) @@center:medium@@';
    saveNotesStore(); openRead();
    document.querySelector('#read-page .youtube-embed-wrapper .media-adjust-trigger').click();
    document.querySelector('#mp-sizes [data-mp-size="large"]').click();
    document.querySelector('#mp-aligns [data-mp-align="right"]').click();
    const w = document.querySelector('#read-page .youtube-embed-wrapper');
    const saved = JSON.parse(lsGet(nsKey(LS_NOTES))).notes.find(n => n.id === curNote.id);
    return { size: w && w.getAttribute('data-size'), align: w && w.getAttribute('data-align'),
             text: curNote.content, persisted: saved && saved.content, desk: editor.value,
             markers: (curNote.content.match(/@@/g) || []).length };`);
  const ok = r.size === "large" && r.align === "right" && r.text.indexOf("@@right:large@@") !== -1
    && r.markers === 2 && String(r.persisted).indexOf("@@right:large@@") !== -1
    && String(r.desk).indexOf("@@right:large@@") !== -1
    && r.text.indexOf("@@center:medium@@") === -1;
  return ok || JSON.stringify(r);
});
ev("a photo gets the same wrapper, gear and write-back as a player", () => {
  const r = J(`
    showEditor(); createNote();
    editor.value = 'Before' + String.fromCharCode(10,10) + '![cell](${TINY}) @@center:small@@' + String.fromCharCode(10,10) + 'After';
    saveNotesStore(); openRead();
    const w = document.querySelector('#read-page .media-embed-wrapper');
    const isImage = w.getAttribute('data-media-type') === 'image' && !!w.querySelector('img');
    w.querySelector('.media-adjust-trigger').click();
    document.querySelector('#mp-sizes [data-mp-size="full"]').click();
    const now = document.querySelector('#read-page .media-embed-wrapper');
    return { isImage, size: now.getAttribute('data-size'), text: curNote.content,
             kept: { before: curNote.content.indexOf('Before') !== -1, after: curNote.content.indexOf('After') !== -1 } };`);
  const ok = r.isImage && r.size === "full" && r.text.indexOf("@@center:full@@") !== -1
    && r.kept.before && r.kept.after && r.text.indexOf("@@center:small@@") === -1;
  return ok || JSON.stringify(r);
});
ev("a photo with no directive still gets a gear, and keeps its natural width", () => {
  const r = J(`
    curNote.content = '![plain](${TINY})';
    openRead();
    const w = document.querySelector('#read-page .media-embed-wrapper');
    return { wrapped: !!w, gear: !!(w && w.querySelector('.media-adjust-trigger')),
             noSize: !!w && !w.hasAttribute('data-size'), type: w && w.getAttribute('data-media-type') };`);
  return (r.wrapped && r.gear && r.noSize && r.type === "image") || JSON.stringify(r);
});
ev("the Layout pop-up drives whichever media the cursor is on", () => {
  const r = J(`
    showEditor(); createNote();
    editor.value = '![a](${TINY}) @@center:medium@@';
    saveNotesStore(); openRead(); document.getElementById('btn-read-edit').click();
    const ta = document.getElementById('re-input');
    ta.value = curNote.content; ta.selectionStart = 3; ta.selectionEnd = 3;
    document.getElementById('re-layout').click();
    const opened = document.getElementById('re-format-pop').hasAttribute('open');
    document.querySelector('#fmt-sizes [data-media-size="small"]').click();
    const badge = document.getElementById('re-media-badge');
    return { opened, written: ta.value, badge: badge.textContent, shown: badge.hidden === false };`);
  const ok = r.opened && r.written.indexOf("@@center:small@@") !== -1 && r.badge.indexOf("Photo") !== -1 && r.shown;
  return ok || JSON.stringify(r);
});
ev("the desk's sheet never grows player controls of its own", () => {
  const r = J(`
    closeRead(); showEditor();
    const n = renderMarkdown('[youtube](https://youtu.be/dQw4w9WgXcQ) @@center:medium@@');
    return { gears: n.querySelectorAll('.media-adjust-trigger').length,
             frames: n.querySelectorAll('iframe').length,
             cards: n.querySelectorAll('.yt-print-card.always').length };`);
  return (r.gears === 0 && r.frames === 0 && r.cards === 1) || JSON.stringify(r);
});

/* =================================================================== *
 * 5. Pop-ups: the toolbar's secondary controls, and how they close
 * =================================================================== */
ev("every secondary control lives behind a pop-up", () => {
  const r = J(`return Array.from(document.querySelectorAll('dialog.pop')).map(d => d.id);`);
  const need = ["re-insert-pop", "re-format-pop", "re-color-pop", "re-youtube-pop", "media-pop", "trash-pop"];
  const missing = need.filter(id => r.indexOf(id) === -1);
  return missing.length === 0 || "missing: " + missing.join(", ");
});
ev("a pop-up closes on its X and on Escape, and the reading view stays open", () => {
  const r = J(`
    openRead();
    popOpen('re-insert-pop');
    const opened = document.getElementById('re-insert-pop').hasAttribute('open');
    document.querySelector('#re-insert-pop [data-pop-close]').click();
    const xClosed = !document.getElementById('re-insert-pop').hasAttribute('open');
    document.getElementById('re-insert').click();
    const expanded = document.getElementById('re-insert').getAttribute('aria-expanded');
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { opened, xClosed, expanded,
             escClosed: !document.getElementById('re-insert-pop').hasAttribute('open'),
             collapsed: document.getElementById('re-insert').getAttribute('aria-expanded'),
             stillReading: document.getElementById('view-read').hidden === false };`);
  const ok = r.opened && r.xClosed && r.expanded === "true" && r.escClosed && r.collapsed === "false" && r.stillReading;
  return ok || JSON.stringify(r);
});
ev("Escape with no pop-up open still closes the reading view", () => {
  const r = J(`
    openRead();
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { closed: document.getElementById('view-read').hidden === true, pops: document.querySelectorAll('dialog.pop[open]').length };`);
  return (r.closed && r.pops === 0) || JSON.stringify(r);
});
ev("the Insert pop-up is the door to photos, videos and formulas", () => {
  const r = J(`
    openRead(); document.getElementById('btn-read-edit').click();
    document.getElementById('re-insert').click();
    const opened = document.getElementById('re-insert-pop').hasAttribute('open');
    const items = Array.from(document.querySelectorAll('#re-insert-pop .pop-item')).map(b => b.id);
    document.getElementById('re-math').click();
    const ta = document.getElementById('re-input');
    return { opened, items, closedAfter: !document.getElementById('re-insert-pop').hasAttribute('open'),
             wrapped: ta.value.indexOf('$') !== -1 };`);
  const ok = r.opened && r.items.join(",") === "re-image,re-youtube,re-math" && r.closedAfter && r.wrapped;
  return ok || JSON.stringify(r);
});
ev("the Insert pop-up's video item writes a real link into the note", () => {
  const r = J(`
    openRead(); document.getElementById('btn-read-edit').click();
    const ta = document.getElementById('re-input');
    ta.value = 'Before' + String.fromCharCode(10,10) + 'After';
    ta.selectionStart = ta.selectionEnd = 7;
    document.getElementById('re-insert').click();
    document.getElementById('re-youtube').click();
    const opened = document.getElementById('re-youtube-pop').hasAttribute('open');
    document.getElementById('yt-url').value = 'https://youtu.be/dQw4w9WgXcQ';
    const info = ytValidate();
    /* the size and alignment choices are radiogroup chips, not <input>s */
    const big = document.querySelector('#yt-sizes [data-yt-size="large"]');
    if (big) big.click();
    insertYouTubeFromPop();
    return { opened, recognised: !!(info && info.videoId === 'dQw4w9WgXcQ'),
             hadSizes: !!big, picked: big && big.getAttribute('aria-checked'), text: ta.value,
             closedAfter: !document.getElementById('re-youtube-pop').hasAttribute('open') };`);
  const ok = r.opened && r.recognised && r.hadSizes && r.picked === "true" && r.closedAfter
    && r.text.indexOf("[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ) @@center:large@@") !== -1
    && r.text.indexOf("Before") === 0 && r.text.indexOf("After") !== -1;
  return ok || JSON.stringify(r);
});
ev("the toolbar itself is eight controls, and none of them is a size or align button", () => {
  const r = J(`
    const bar = document.querySelector('#read-edit .re-toolbar');
    return { buttons: bar.querySelectorAll('button').length,
             moved: bar.querySelectorAll('#re-s,#re-m,#re-l,#re-left,#re-center,#re-right,#re-math,#re-image,#re-youtube').length,
             pops: bar.querySelectorAll('[data-pop-for]').length };`);
  return (r.buttons === 8 && r.moved === 0 && r.pops === 3) || JSON.stringify(r);
});

/* =================================================================== *
 * 6. Deleting is reversible: Recently deleted, 30 days, per account
 * =================================================================== */
ev("deleting a note keeps it in Recently deleted, with its folder", () => {
  const r = J(`
    showEditor(); createNote();
    /* the desk's textarea is the store's source for the open note, so a gate that
       wants content in the store has to put it there the way a reader would */
    editor.value = 'words to lose';
    curNote.title = 'Doomed';
    const id = curNote.id, fid = createFolder('Bin');
    setNoteFolder(id, fid); saveNotesStore();
    deleteNote(id);
    const hit = listTrash().find(e => e.note.id === id);
    window.__tid = id; window.__tfid = fid;
    return { gone: !NOTES_STORE.notes.some(n => n.id === id), kept: !!hit,
             folder: hit && hit.folder === fid, title: hit && hit.note.title,
             content: hit && hit.note.content, count: listTrash().length };`);
  const ok = r.gone && r.kept && r.folder && r.title === "Doomed" && r.content === "words to lose";
  return ok || JSON.stringify(r);
});
ev("putting a note back restores its text, its folder and its place in the library", () => {
  const r = J(`
    const back = restoreFromTrash(window.__tid);
    return { ok: !!back, sameId: !!back && back.id === window.__tid,
             inStore: NOTES_STORE.notes.some(n => n.id === window.__tid),
             folder: noteFolder(window.__tid), trashLeft: listTrash().some(e => e.note.id === window.__tid),
             persisted: JSON.parse(lsGet(nsKey(LS_NOTES))).notes.some(n => n.id === window.__tid),
             title: (NOTES_STORE.notes.find(n => n.id === window.__tid) || {}).title };`);
  const ok = r.ok && r.sameId && r.inStore && r.folder && !r.trashLeft && r.persisted && r.title === "Doomed";
  return ok || JSON.stringify(r);
});
ev("the same note cannot sit in Recently deleted twice", () => {
  const r = J(`
    const n = { id: 'dup1', title: 'Twice', content: 'x', created: Date.now(), updated: Date.now() };
    addToTrash(n, ''); addToTrash(n, '');
    const both = listTrash().filter(e => e.note.id === 'dup1').length;
    removeFromTrash('dup1');
    return { both, left: listTrash().filter(e => e.note.id === 'dup1').length };`);
  return (r.both === 1 && r.left === 0) || JSON.stringify(r);
});
ev("entries older than 30 days are dropped, and the trash belongs to the account", () => {
  const r = J(`
    const now = Date.now();
    const kept = normalizeTrash([
      { note: { id: 'old', title: 'Old', content: '' }, deletedAt: now - 31 * 86400000 },
      { note: { id: 'new', title: 'New', content: '' }, deletedAt: now - 29 * 86400000 },
      { note: null }, { junk: true }
    ]);
    return { kept: kept.map(e => e.note.id), scoped: ACCOUNT_SCOPED.has(TRASH_KEY),
             days: TRASH_RETENTION_MS / 86400000 };`);
  return (r.kept.join(",") === "new" && r.scoped && r.days === 30) || JSON.stringify(r);
});
ev("Recently deleted opens from Home and can put a note back", () => {
  const r = J(`
    addToTrash({ id: 'home1', title: 'From Home', content: 'body', created: Date.now(), updated: Date.now() }, '');
    openTrashPop();
    const open = document.getElementById('trash-pop').hasAttribute('open');
    const rows = document.querySelectorAll('#trash-list [data-trash-restore]').length;
    document.querySelector('#trash-list [data-trash-restore]').click();
    return { open, rows, restored: NOTES_STORE.notes.some(x => x.id === 'home1'),
             left: listTrash().some(e => e.note.id === 'home1'),
             rowsAfter: document.querySelectorAll('#trash-list [data-trash-restore]').length,
             button: !!document.getElementById('btn-home-trash') };`);
  const ok = r.open && r.rows === 1 && r.restored && !r.left && r.rowsAfter === 0 && r.button;
  return ok || JSON.stringify(r);
});
ev("Home's delete promise says 30 days, not 'cannot be undone'", () => {
  /* "cannot be undone" is still true — but only for the forever button in the
     Recently deleted pop-up, never for an ordinary delete from Home */
  const ok = FLAT.indexOf("\"? It stays in Recently deleted for 30 days.") !== -1
    && FLAT.indexOf("\"? This cannot be undone.") === -1
    && FLAT.indexOf("Delete this note forever? This cannot be undone.") !== -1;
  return ok || "delete copy not updated";
});

/* =================================================================== *
 * 7. Writing to this browser cannot silently lose work
 * =================================================================== */
ev("lsSet still answers with a boolean, synchronously", () => {
  const r = J(`const ok = lsSet('probe:sync', 'v'); return { type: typeof ok, ok, read: lsGet('probe:sync') };`);
  return (r.type === "boolean" && r.ok === true && r.read === "v") || JSON.stringify(r);
});
ev("a write that cannot land is kept in memory, reported, and retried later", () => {
  const r = J(`
    const proto = window.Storage.prototype, real = proto.setItem;
    proto.setItem = function(){ const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    let warned = '';
    subscribeStorageWarnings(m => { warned = m; });
    const first = writeLocalValue('probe:pending', 'kept in memory');
    const pending = hasPendingLocalWrites();
    const listed = listLocalKeys().some(k => k.indexOf('probe:pending') !== -1);
    proto.setItem = real;
    const landed = retryPendingWrites();
    return { first, pending, listed, landed, warned: warned.indexOf('Export a backup') !== -1,
             cleared: hasPendingLocalWrites() === false,
             onDisk: localStorage.getItem(nsKey('probe:pending')) };`);
  const ok = r.first === false && r.pending === true && r.listed === true && r.landed === 1
    && r.warned && r.cleared && r.onDisk === "kept in memory";
  return ok || JSON.stringify(r);
});
ev("the save pill tells the truth when storage is full, and recovers", () => {
  const r = J(`
    const proto = window.Storage.prototype, real = proto.setItem;
    proto.setItem = function(){ const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    lsSet('probe:state', 'x', true);
    const bad = { label: document.getElementById('save-state').textContent,
                  dot: document.getElementById('save-dot').classList.contains('bad') };
    proto.setItem = real;
    lsSet('probe:state', 'x', true);
    return { bad, back: document.getElementById('save-state').textContent,
             dotBack: document.getElementById('save-dot').classList.contains('bad') };`);
  const ok = r.bad.label.indexOf("NOT saved") !== -1 && r.bad.dot === true
    && r.back.indexOf("Saved in this browser") !== -1 && r.dotBack === false;
  return ok || JSON.stringify(r);
});
ev("one lane per key: writes stay in order and a failure never wedges the lane", async () => {
  W(`window.__lane = [];
     enqueueWrite('lane:a', () => new Promise(r => setTimeout(() => { window.__lane.push('first'); r(true); }, 40)));
     enqueueWrite('lane:a', () => { window.__lane.push('second'); return Promise.reject(new Error('nope')); }).catch(() => {});
     enqueueWrite('lane:a', () => { window.__lane.push('third'); return true; });
     enqueueWrite('lane:b', () => { window.__lane.push('other'); return true; });`);
  await tick(300);
  const lane = J(`return window.__lane;`);
  /* lane a keeps its order even though one task rejected; lane b runs independently */
  const a = lane.filter(x => x !== "other");
  const ok = a.join(">") === "first>second>third" && lane.indexOf("other") !== -1;
  return ok || lane.join(">");
});
ev("a note push goes through its own lane too", () =>
  FLAT.indexOf('enqueueWrite("note:" + id, () => pushNote(n))') !== -1 || "cloud push is not lane-serialised");
ev("a tab holding unwritten changes warns before it closes", () =>
  (RAW.indexOf('window.addEventListener("beforeunload"') !== -1
   && RAW.indexOf("if (!hasPendingLocalWrites()) return;") !== -1) || "no closing guard");

/* =================================================================== *
 * 8. Folders, moves and opens are validated; state follows the account
 * =================================================================== */
ev("filing a note refuses an unknown folder and an unknown note", () => {
  const r = J(`
    showEditor(); createNote();
    const id = curNote.id, fid = createFolder('Real');
    const good = setNoteFolder(id, fid);
    const badFolder = setNoteFolder(id, 'nope');
    const badNote = setNoteFolder('ghost', fid);
    const unfiled = setNoteFolder(id, '');
    return { good, folderWas: good === true, badFolder, badNote, unfiled, now: noteFolder(id) };`);
  const ok = r.good === true && r.badFolder === false && r.badNote === false && r.unfiled === true && r.now === "";
  return ok || JSON.stringify(r);
});
ev("merging folder state from two devices keeps both sides", () => {
  const r = J(`
    const local = { folders: [{ id: 'a', name: 'Local A', order: 0 }], folderOf: { n1: 'a' }, updated: 5 };
    const cloud = { folders: [{ id: 'b', name: 'Cloud B', order: 0 }, { id: 'a', name: 'Renamed A', order: 1 }],
                    folderOf: { n2: 'b', n3: 'ghost' }, updated: 9 };
    const m = mergeHomeState(local, cloud);
    return { ids: m.folders.map(f => f.id).sort().join(','),
             name: m.folders.find(f => f.id === 'a').name,
             n1: m.folderOf.n1, n2: m.folderOf.n2, dangling: 'n3' in m.folderOf, updated: m.updated };`);
  const ok = r.ids === "a,b" && r.name === "Renamed A" && r.n1 === "a" && r.n2 === "b"
    && r.dangling === false && r.updated === 9;
  return ok || JSON.stringify(r);
});
/* ---- contrast and theme-blind colour: computed, not eyeballed ---- */
function cssBlocks(){
  const css = RAW.slice(RAW.indexOf("<style>") + 7, RAW.indexOf("</style>"));
  const grab = (sel) => {
    const i = css.indexOf(sel); if (i < 0) return null;
    const j = css.indexOf("{", i); let k = j, d = 0;
    for (; k < css.length; k++){ if (css[k] === "{") d++; else if (css[k] === "}"){ d--; if (!d) break; } }
    return css.slice(j + 1, k);
  };
  const toks = (body) => Object.fromEntries([...(body || "").matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
  return { light: toks(grab(":root{")), dark: toks(grab(':root[data-theme="dark"]')), black: toks(grab(':root[data-theme="black"]')) };
}
function contrast(a, b){
  const hex = (h) => { h = h.replace("#", ""); if (h.length === 3) h = h.split("").map(c => c + c).join("");
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
  const lum = (c) => { const f = c.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const [x, y] = [lum(hex(a)), lum(hex(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function resolve(theme, name, toks, depth = 0){
  const v = toks[theme] && toks[theme][name];
  if (!v || depth > 6) return null;
  const alias = /^var\((--[a-z0-9-]+)/.exec(v);
  if (alias) return resolve(theme, alias[1], toks, depth + 1);
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim()) ? v.trim() : null;
}
ev("every theme's text, accent and message colours clear WCAG AA on their own surfaces", () => {
  const toks = cssBlocks();
  const PAIRS = [["text-main","bg-main",4.5],["text-main","bg-surface",4.5],["text-main","bg-hover",4.5],
    ["text-muted","bg-surface",4.5],["text-muted","bg-hover",4.5],["text-dim","bg-surface",4.5],
    ["text-dim","bg-hover",4.5],["text-faint","bg-surface",4.5],["text-faint","bg-main",4.5],
    ["on-accent","accent",4.5],["accent","bg-surface",3],["danger","bg-surface",4.5],
    ["danger-text","bg-surface",4.5],["on-danger","danger",4.5],["ok","bg-surface",4.5],
    ["toast-ink","toast-bg",7]];
  const bad = [];
  for (const theme of ["light","dark","black"])
    for (const [fg, bg, need] of PAIRS){
      const a = resolve(theme, "--" + fg, toks), b = resolve(theme, "--" + bg, toks);
      if (!a || !b){ bad.push(`${theme}: --${fg}/--${bg} unresolved`); continue; }
      const r = contrast(a, b);
      if (r < need) bad.push(`${theme}: --${fg} ${a} on --${bg} ${b} = ${r.toFixed(2)} (need ${need})`);
    }
  return bad.length === 0 || bad.join(" | ");
});
ev("no component paints its own colour any more — surfaces read tokens", () => {
  const css = RAW.slice(RAW.indexOf("<style>") + 7, RAW.indexOf("</style>"));
  /* walk the stylesheet rule by rule so a literal is always judged against the
     selector that actually owns it */
  const rules = [];
  const walk = (text, dropping) => {
    let i = 0;
    while (i < text.length){
      const j = text.indexOf("{", i);
      if (j < 0) break;
      let k = j, d = 0;
      for (; k < text.length; k++){ if (text[k] === "{") d++; else if (text[k] === "}"){ d--; if (!d) break; } }
      const sel = text.slice(i, j).replace(/\s+/g, " ").trim();
      const body = text.slice(j + 1, k);
      if (dropping(sel)) { /* skip: print CSS and the token blocks themselves */ }
      else if (body.indexOf("{") >= 0) walk(body, dropping);
      else rules.push([sel, body]);
      i = k + 1;
    }
  };
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  walk(noComments, sel => sel.includes("@media print") || sel.includes(":root"));
  /* rules whose literals ARE the content: the paper sheet, the theme preview
     chips, the video letterbox, the colour wheel, a play glyph on a thumbnail */
  const ALLOW = [".sheet", ".page", ".pagefoot", ".overflow-note", ".pf-swatch", ".yt-print-card",
                 ".youtube-embed-wrapper", ".swatch", ".pop-play", ".math-error", "html,body"];
  const offenders = [];
  for (const [sel, body] of rules){
    if (ALLOW.some(a => sel.includes(a))) continue;
    for (const m of body.matchAll(/(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\))/g)){
      const c = m[1];
      const nums = (c.match(/\d+/g) || []).map(Number);
      const luma = c.startsWith("#")
        ? (() => { let h = c.slice(1); if (h.length === 3) h = h.split("").map(x => x + x).join("");
            const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
            return (r*299 + g*587 + b*114) / 1000; })()
        : (nums[0]*299 + nums[1]*587 + nums[2]*114) / 1000;
      const warm = nums.length >= 3 && nums[0] > nums[1] && nums[1] >= nums[2] && (nums[0] - nums[2]) >= 25;
      const plain = ["#000", "#000000", "#fff", "#ffffff"].includes(c);
      if (plain || warm || luma > 200) offenders.push(`${sel.slice(-44)} ⇒ ${c}`);
    }
  }
  return offenders.length === 0 || offenders.slice(0, 8).join(" | ");
});
ev("a newer filing on this device is not undone by an older cloud copy", () => {
  const r = J(`
    const shape = (n1, updated) => ({ folders: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
                                      folderOf: { n1: n1 }, updated: updated });
    const localWins = mergeHomeState(shape("b", 20), shape("a", 5));
    const cloudWins = mergeHomeState(shape("a", 5), shape("b", 20));
    return { a: localWins.folderOf.n1, b: cloudWins.folderOf.n1, stamp: localWins.updated };`);
  return (r.a === "b" && r.b === "b" && r.stamp === 20) || JSON.stringify(r);
});
ev("folder and preference state is written to the account's own state table", () =>
  (FLAT.indexOf('SB.from("app_state")') !== -1
   && FLAT.indexOf('upsert({ key: r.key, value: r.value, updated: r.updated }, { onConflict: "key" })') !== -1
   && FLAT.indexOf("await statePull();") !== -1 && FLAT.indexOf("await statePush();") !== -1)
  || "state sync is not wired");
ev("changing a folder or a reading preference stamps and queues a state push", () => {
  const r = J(`
    const homeBefore = HOME_UPDATED, readBefore = READ_UPDATED;
    createFolder('Pushed');
    saveReadPrefs({ size: 22 });
    return { homeMoved: HOME_UPDATED > homeBefore, readMoved: READ_UPDATED > readBefore,
             prefsAreScoped: ACCOUNT_SCOPED.has(READ_KEY) };`);
  return (r.homeMoved && r.readMoved && r.prefsAreScoped) || JSON.stringify(r);
});
ev("opening a note that no longer exists cannot leave a blank editor behind", () => {
  const r = J(`
    showEditor(); createNote();
    const id = curNote.id;
    deleteNote(id);
    switchToNote(id);
    return { stillHasNote: !!curNote && NOTES_STORE.notes.some(n => n.id === curNote.id),
             trashed: listTrash().some(e => e.note.id === id),
             editorMatches: editor.value === String(curNote.content || '') };`);
  return (r.stillHasNote && r.trashed && r.editorMatches) || JSON.stringify(r);
});
ev("Home tells the reader when a tapped note has gone", () =>
  FLAT.indexOf("That note is not here any more. It may have been deleted on another device.") !== -1
  || "no plain-words fallback");

/* =================================================================== *
 * 9. Nothing regressed in the surfaces this change touched
 * =================================================================== */
ev("the desk still boots, saves and re-renders after all of this", async () => {
  W(`showEditor(); createNote()`);
  W(`editor.value = '# After' + String.fromCharCode(10,10) + 'Everything still works.';
     editor.dispatchEvent(new Event('input', { bubbles: true }));`);
  await settle(900);
  const r = J(`return { saved: curNote.content.indexOf('Everything still works.') !== -1,
                        outline: renderMarkdown(editor.value).textContent.indexOf('Everything still works.') !== -1,
                        stored: JSON.parse(lsGet(nsKey(LS_NOTES))).notes.some(n => n.id === curNote.id),
                        title: curNote.title };`);
  return (r.saved && r.outline && r.stored) || JSON.stringify(r);
});
ev("the reading view still renders a note with a photo, a video and math", () => {
  const r = J(`
    curNote.content = '# Mixed' + String.fromCharCode(10,10) + '![cell](${TINY}) @@center:large@@' + String.fromCharCode(10,10)
      + '[youtube](https://youtu.be/dQw4w9WgXcQ) @@right:small@@' + String.fromCharCode(10,10) + 'Force $F=ma$ here.';
    openRead();
    const p = document.getElementById('read-page');
    return { img: p.querySelectorAll('.media-embed-wrapper img').length,
             frames: p.querySelectorAll('.youtube-embed-wrapper iframe').length,
             math: p.innerHTML.indexOf('katex') !== -1,
             markers: (p.textContent.match(/@@/g) || []).length,
             sized: p.querySelectorAll('.media-embed-wrapper[data-size="small"][data-align="right"]').length,
             gears: p.querySelectorAll('.media-adjust-trigger').length };`);
  const ok = r.img === 1 && r.frames === 1 && r.math && r.markers === 0 && r.sized === 1 && r.gears === 2;
  return ok || JSON.stringify(r);
});

await runGates();
clearTimeout(killer);
console.log(out.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0
  ? `\nUNI NATIVE CLEAN — all ${ran} checks passed`
  : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
