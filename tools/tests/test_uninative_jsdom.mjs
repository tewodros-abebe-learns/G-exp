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
const NOISE = [/getClientRects/, /Not implemented/, /Could not parse CSS/, /imagesReady|paginate|renderNow/,
               /document\.fonts/, /Autosave unavailable|Browser storage is unavailable|storage has room/,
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
ev("the toolbar is ten controls in named groups, and none is a size or align button", () => {
  const r = J(`
    const bar = document.querySelector('#read-edit .re-toolbar');
    const groups = Array.from(bar.querySelectorAll(':scope > .re-group'));
    return { buttons: bar.querySelectorAll('button').length,
             moved: bar.querySelectorAll('#re-s,#re-m,#re-l,#re-left,#re-center,#re-right,#re-math,#re-image,#re-youtube').length,
             pops: bar.querySelectorAll('[data-pop-for]').length,
             groups: groups.length,
             named: groups.filter(g => g.getAttribute('role') === 'group' && g.getAttribute('aria-label')).length,
             loose: Array.from(bar.children).filter(el => el.tagName === 'BUTTON').length,
             stats: ['re-stat-section','re-stat-words'].filter(id => !!document.getElementById(id)).length };`);
  return (r.buttons === 10 && r.moved === 0 && r.pops === 3 && r.groups === 5 && r.named === 5
          && r.loose === 0 && r.stats === 2) || JSON.stringify(r);
});

ev("the toolbar says which section is open and how long the note takes to read", () => {
  const r = J(`
    showEditor(); createNote(); curNote.title = 'Counted';
    const N = String.fromCharCode(10);
    const words = [];
    for (let i = 0; i < 400; i++) words.push('word' + i);
    curNote.content = '# Alpha' + N + N + words.join(' ') + N + N + '# Beta' + N + N + 'Tail.';
    document.getElementById('editor').value = curNote.content;
    saveNotesStore(); openRead();
    /* give the page geometry so "where the reader is" is the first block, and
       the editor therefore opens on the first section */
    const sc = document.getElementById('read-scroll'), page = document.getElementById('read-page');
    sc.getBoundingClientRect = function(){ return { top:0, height:600, bottom:600, left:0, right:800, width:800 }; };
    Array.from(page.children).forEach(function(el, i){
      const docTop = i * 200;
      el.getBoundingClientRect = function(){ return { top: docTop - sc.scrollTop, height:180,
        bottom: docTop - sc.scrollTop + 180, left:0, right:800, width:800 }; };
    });
    sc.scrollTop = 0;
    document.getElementById('btn-read-edit').click();
    const duringEdit = { section: document.getElementById('re-stat-section').textContent,
                         words: document.getElementById('re-stat-words').textContent,
                         strong: document.getElementById('re-stat-section').classList.contains('strong') };
    const ta = document.getElementById('re-input');
    ta.value = 'Tiny note.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const afterType = document.getElementById('re-stat-words').textContent;
    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const whenEmpty = document.getElementById('re-stat-words').textContent;
    ta.value = curNote.content;
    closeReadEdit();
    return { duringEdit, afterType, whenEmpty };`);
  const ok = r.duringEdit.section === 'Alpha' && r.duringEdit.strong === true
    && /^40\d words · 3 min read$/.test(r.duringEdit.words)
    && r.afterType === '2 words · 1 min read'
    /* an empty note is still "1 min", never "0 min": a reader is never told
       there is nothing to read while they are looking at the page */
    && r.whenEmpty === '0 words · 1 min read';
  return ok || JSON.stringify(r);
});

ev("bold and italic wrap the selection the way underline already did", () => {
  const r = J(`
    showEditor(); createNote(); curNote.content = 'plain words here';
    document.getElementById('editor').value = curNote.content;
    saveNotesStore(); openRead();
    document.getElementById('btn-read-edit').click();
    const ta = document.getElementById('re-input');
    ta.setSelectionRange(0, 5);
    document.getElementById('re-bold').click();
    const bold = ta.value;
    ta.setSelectionRange(bold.length - 10, bold.length - 5);
    document.getElementById('re-italic').click();
    return { bold, both: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd };`);
  const ok = r.bold === '**plain** words here' && r.both === '**plain** *words* here'
    && r.selEnd - r.selStart === 5;
  return ok || JSON.stringify(r);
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
/* =================================================================== *
 * 9. Reading, editing and previewing stay on the same segment
 * =================================================================== */
const NL = "String.fromCharCode(10)";
/* jsdom has no layout, so the gates stub the rectangles a real browser would give
   and then assert on the arithmetic the app does with them. */
const GEO = `(function(){
  var sc = document.getElementById('read-scroll');
  sc.getBoundingClientRect = function(){ return { top:0, height:600, bottom:600, left:0, right:800, width:800 }; };
  Array.from(document.getElementById('read-page').children).forEach(function(el, i){
    var docTop = i * 200;
    el.getBoundingClientRect = function(){ return { top: docTop - sc.scrollTop, height:180,
      bottom: docTop - sc.scrollTop + 180, left:0, right:800, width:800 }; };
  });
})()`;
const LONG_NOTE = `showEditor(); createNote();
  editor.value = ['# One','','alpha','','## Two','','beta','','## Three','','gamma','','## Four','','delta'].join(${NL});
  saveNotesStore(); openRead();`;

ev("the markdown is cut into the blocks a reader would recognise", () => {
  const r = J(`
    const FENCE = String.fromCharCode(96,96,96);
    const md = ['# Title','','First paragraph','still the first','','$$','E=mc^2','$$','','![cell](gnote-img:abc) @@center:small@@','',FENCE+'js','let a = 1;','','let b = 2;',FENCE,'','Last line'].join(${NL});
    const bs = mdBlocks(md);
    const at = blockAtOffset(bs, md.indexOf('Last line') + 2);
    const items = [{top:0,height:180,start:0},{top:200,height:180,start:20},{top:400,height:180,start:40},{top:600,height:180,start:60}];
    return { count: bs.length, exact: bs.every(b => md.slice(b.start, b.end) === b.text),
             fenceIsOne: bs.filter(b => b.text.indexOf('let a') !== -1 && b.text.indexOf('let b') !== -1).length,
             latexIsOne: bs.filter(b => b.text.indexOf('E=mc^2') !== -1).length,
             mediaIsOwn: bs.filter(b => b.text.indexOf('![cell]') === 0).length,
             atText: at && at.text, pastEnd: blockAtOffset(bs, 99999) === bs[bs.length-1],
             pick: [pickAnchor(items,0), pickAnchor(items,400), pickAnchor(items,9999)].map(x => x && x.start),
             pickEmpty: pickAnchor([], 10) };`);
  const ok = r.count === 6 && r.exact && r.fenceIsOne === 1 && r.latexIsOne === 1 && r.mediaIsOwn === 1
    && r.atText === "Last line" && r.pastEnd && r.pick.join(",") === "0,40,60" && r.pickEmpty === null;
  return ok || JSON.stringify(r);
});
ev("every block in the reading view knows the source span it came from", async () => {
  W(LONG_NOTE);
  await settle(500);
  const r = J(`
    const page = document.getElementById('read-page');
    const kids = Array.from(page.children);
    const bs = mdBlocks(editor.value);
    return { kids: kids.length, blocks: bs.length,
             stamped: kids.filter(el => el.getAttribute('data-blk-start') != null).length,
             starts: kids.map(el => el.getAttribute('data-blk-start')),
             expected: bs.map(b => String(b.start)),
             ends: kids.map(el => el.getAttribute('data-blk-end')) };`);
  const ok = r.stamped === r.kids && r.kids > 0 && r.starts.join(",") === r.expected.join(",");
  return ok || JSON.stringify(r);
});
ev("reading the same note keeps your place, and a different note starts at the top", async () => {
  W(LONG_NOTE); await settle(450); W(GEO);
  const r = J(`
    const sc = document.getElementById('read-scroll');
    sc.scrollTop = 400;
    const anchor = anchorOffsetOf(sc, document.getElementById('read-page'));
    const bs = mdBlocks(editor.value);
    renderRead();
    const same = sc.scrollTop;
    createNote(); editor.value = 'A different note'; saveNotesStore(); openRead();
    return { anchor, expectedAnchor: bs[2].start, sameNote: same, otherNote: sc.scrollTop,
             navTracksNote: READ_NAV.note === curNote.id };`);
  const ok = r.anchor === r.expectedAnchor && r.sameNote === 400 && r.otherNote === 0 && r.navTracksNote;
  return ok || JSON.stringify(r);
});
ev("opening the editor lands the caret on the segment you were reading", async () => {
  W(LONG_NOTE); await settle(450); W(GEO);
  const r = J(`
    const sc = document.getElementById('read-scroll');
    sc.scrollTop = 400;
    openReadEdit();
    const ta = document.getElementById('re-input');
    const bs = mdBlocks(editor.value);
    return { caret: ta.selectionStart, anchor: RE_ANCHOR, expected: bs[2].start,
             atCaret: ta.value.slice(ta.selectionStart, ta.selectionStart + 6),
             open: !document.getElementById('read-edit').hidden, text: ta.value === editor.value };`);
  const ok = r.caret === r.expected && r.anchor === r.expected && r.atCaret === "## Two" && r.open && r.text;
  return ok || JSON.stringify(r);
});
ev("leaving the editor returns the page to the segment you were editing", async () => {
  const r = J(`
    const ta = document.getElementById('re-input');
    const bs = mdBlocks(ta.value);
    ta.setSelectionRange(bs[3].start, bs[3].start);
    closeReadEdit();
    const keep = READ_NAV.keep;
    const sc = document.getElementById('read-scroll');
    renderRead();
    return { keep, expected: bs[3].start, scrolledTo: sc.scrollTop, consumed: READ_NAV.keep === null,
             pageVisible: !sc.hidden, editorHidden: document.getElementById('read-edit').hidden };`);
  const ok = r.keep === r.expected && r.scrolledTo === 394 && r.consumed && r.pageVisible && r.editorHidden;
  return ok || JSON.stringify(r);
});
ev("raw markdown and its preview hold the same segment in both directions", async () => {
  W(LONG_NOTE); await settle(400);
  W(`openReadEdit()`);
  const r = J(`
    const ta = document.getElementById('re-input'), pv = document.getElementById('re-preview');
    const bs = mdBlocks(ta.value);
    ta.setSelectionRange(bs[3].start, bs[3].start);
    setRawMode(false);
    /* the nodes exist now, so give them the geometry a browser would report and
       land the preview on the caret's block the way the app does */
    pv.getBoundingClientRect = function(){ return { top:0, height:600, bottom:600, left:0, right:800, width:800 }; };
    Array.from(pv.children).forEach(function(el, i){
      var docTop = i * 200;
      el.getBoundingClientRect = function(){ return { top: docTop - pv.scrollTop, height:180,
        bottom: docTop - pv.scrollTop + 180, left:0, right:800, width:800 }; };
    });
    const stamped = Array.from(pv.children).filter(el => el.getAttribute('data-blk-start') != null).length;
    const landed = scrollToOffset(pv, pv, bs[3].start);
    const previewScroll = pv.scrollTop;
    const shownPreview = !pv.hidden && ta.hidden;
    setRawMode(true);
    return { stamped, landed, previewScroll, shownPreview, caretBack: ta.selectionStart,
             expected: bs[3].start, shownRaw: !ta.hidden && pv.hidden };`);
  const ok = r.stamped > 0 && r.landed && r.previewScroll === 594 && r.shownPreview
    && r.caretBack === r.expected && r.shownRaw;
  return ok || JSON.stringify(r);
});
ev("changing a reading preference does not slide the reader somewhere else", async () => {
  W(LONG_NOTE); await settle(450); W(GEO);
  const r = J(`
    const sc = document.getElementById('read-scroll');
    sc.scrollTop = 400;
    const before = anchorOffsetOf(sc, document.getElementById('read-page'));
    saveReadPrefs({ size: 26 });
    return { before, after: anchorOffsetOf(sc, document.getElementById('read-page')),
             stillOnPage: !sc.hidden, size: READ_PREFS.size };`);
  const ok = r.before === r.after && r.stillOnPage && r.size === 26;
  return ok || JSON.stringify(r);
});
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

/* =================================================================== *
 * 8. Sections: derived from the headings, never stored beside them
 * =================================================================== */
const JA = async c => JSON.parse(await W(`(async function(){ ${c} })().then(r => JSON.stringify(r))`));
const SECMD = `(function(){
  var N = String.fromCharCode(10);
  return ['Preamble before any heading.', '', '# Alpha', '', 'Body of alpha.', '', '## Inside alpha', '',
          'Deeper text.', '', '# Beta', '', String.fromCharCode(96,96,96) + 'js', '# not a heading',
          'const x = 1;', String.fromCharCode(96,96,96), '', 'Tail of beta.', ''].join(N);
})()`;

ev("sections come from the headings: H1 when the note has H1s, H2 when it does not", () => {
  const r = J(`
    const md = ${SECMD};
    const h1 = parseSections(md, 'Untitled');
    const noH1 = parseSections(md.split(String.fromCharCode(10)).filter(l => !/^#\\s/.test(l)).join(String.fromCharCode(10)), 'Untitled');
    const flat = parseSections('just text' + String.fromCharCode(10,10) + 'more', 'My Note');
    return { level: h1[0].level, count: h1.length, titles: h1.map(s => s.text),
             spans: h1.map(s => s.start + '-' + s.end),
             headingsPerSection: h1.map(s => s.headings.map(h => h.text)),
             noH1Level: noH1[0].level, noH1Count: noH1.length, noH1Titles: noH1.map(s => s.text),
             flatLevel: flat[0].level, flatCount: flat.length, flatTitle: flat[0].text,
             flatSpan: flat[0].start + '-' + flat[0].end };`);
  const ok = r.level === 1 && r.count === 3 && r.titles.join('|') === 'Untitled|Alpha|Beta'
    && r.spans[0] === '0-30' && Number(r.spans[2].split('-')[1]) > Number(r.spans[1].split('-')[1])
    && r.headingsPerSection[0].length === 0
    && r.headingsPerSection[1].join(',') === 'Alpha,Inside alpha'
    && r.headingsPerSection[2].join(',') === 'Beta'
    && r.noH1Level === 2 && r.noH1Count === 2 && r.noH1Titles.join('|') === 'Untitled|Inside alpha'
    && r.flatLevel === 0 && r.flatCount === 1 && r.flatTitle === 'My Note' && r.flatSpan === '0-15';
  return ok || JSON.stringify(r);
});

ev("a heading inside a code fence never splits a section", () => {
  const r = J(`
    const md = ${SECMD};
    const hs = mdHeadings(md);
    const secs = parseSections(md, 'Untitled');
    return { headings: hs.map(h => h.level + ':' + h.text), sections: secs.length,
             fenceInsideBeta: secs[2].end - secs[2].start };`);
  const ok = r.headings.join('|') === '1:Alpha|2:Inside alpha|1:Beta' && r.sections === 3 && r.fenceInsideBeta > 40;
  return ok || JSON.stringify(r);
});

ev("the section spans slice the note back together without losing a character", () => {
  const r = J(`
    const md = ${SECMD};
    const secs = parseSections(md, 'Untitled');
    const joined = secs.map(s => md.slice(s.start, s.end)).join('');
    return { exact: joined === md, contiguous: secs.every((s, i) => i === 0 || s.start === secs[i - 1].end),
             coversAll: secs[0].start === 0 && secs[secs.length - 1].end === md.length };`);
  const ok = r.exact && r.contiguous && r.coversAll;
  return ok || JSON.stringify(r);
});

ev("the reading view offers a section switcher, a position badge and an outline", () => {
  const r = J(`
    createNote(); curNote.title = 'Sectioned';
    document.getElementById('editor').value = ${SECMD};
    saveNotesStore(); openRead();
    const sel = document.getElementById('rd-section'), pos = document.getElementById('rd-pos');
    const wrap = document.getElementById('rd-section-wrap'), out = document.getElementById('read-outline');
    return { options: Array.from(sel.options).map(o => o.textContent),
             badge: pos.textContent, wrapShown: !wrap.hidden, badgeShown: !pos.hidden,
             outClosed: out.hidden === true, expanded: document.getElementById('btn-read-outline').getAttribute('aria-expanded'),
             outCount: document.getElementById('rd-out-count').textContent,
             outBtns: Array.from(document.querySelectorAll('.rd-out-btn')).map(b => b.dataset.lv + ':' + b.textContent),
             stored: READ_SECTIONS.length, level: SECTION_LEVEL };`);
  const ok = r.options.join('|') === 'Sectioned|Alpha|Beta' && r.badge === '1 / 3'
    && r.wrapShown && r.badgeShown && r.outClosed && r.expanded === 'false'
    && r.outCount === '3 headings' && r.outBtns.join('|') === '1:Alpha|2:Inside alpha|1:Beta'
    && r.stored === 3 && r.level === 1;
  return ok || JSON.stringify(r);
});

ev("a note with no split headings hides the switcher instead of showing 1 of 1", () => {
  const r = J(`
    createNote(); curNote.title = 'Flat note';
    document.getElementById('editor').value = 'no headings at all';
    saveNotesStore(); openRead();
    return { wrapHidden: document.getElementById('rd-section-wrap').hidden,
             badgeHidden: document.getElementById('rd-pos').hidden,
             sections: READ_SECTIONS.length,
             outlineStillThere: document.querySelectorAll('.rd-out-empty').length };`);
  const ok = r.wrapHidden && r.badgeHidden && r.sections === 1 && r.outlineStillThere === 1;
  return ok || JSON.stringify(r);
});

const STUB = `
  const sc = document.getElementById('read-scroll'), page = document.getElementById('read-page');
  sc.hidden = false;
  sc.getBoundingClientRect = function(){ return { top:0, height:600, bottom:600, left:0, right:800, width:800 }; };
  Array.from(page.children).forEach(function(el, i){
    const docTop = i * 200;
    el.getBoundingClientRect = function(){ return { top: docTop - sc.scrollTop, height:180,
      bottom: docTop - sc.scrollTop + 180, left:0, right:800, width:800 }; };
  });`;

ev("the outline opens, jumps to the heading and marks it as the one you are on", () => {
  const r = J(`
    createNote(); curNote.title = 'Sectioned';
    document.getElementById('editor').value = ${SECMD};
    saveNotesStore(); openRead();
    document.getElementById('btn-read-outline').click();
    ${STUB}
    const opened = !document.getElementById('read-outline').hidden
      && document.getElementById('btn-read-outline').getAttribute('aria-expanded') === 'true';
    const btns = document.querySelectorAll('.rd-out-btn');
    btns[2].click();
    const cur = Array.from(document.querySelectorAll('.rd-out-btn'))
      .filter(b => b.getAttribute('aria-current') === 'true').map(b => b.textContent);
    return { opened, scrollTop: sc.scrollTop, index: SECTION_INDEX,
             badge: document.getElementById('rd-pos').textContent,
             select: document.getElementById('rd-section').value, current: cur };`);
  const ok = r.opened && r.scrollTop === 994 && r.index === 2 && r.badge === '3 / 3'
    && r.select === '2' && r.current.join('|') === 'Beta';
  return ok || JSON.stringify(r);
});

ev("the section switcher moves the reader to that section's heading", () => {
  const r = J(`
    createNote(); curNote.title = 'Sectioned';
    document.getElementById('editor').value = ${SECMD};
    saveNotesStore(); openRead();
    ${STUB}
    const sel = document.getElementById('rd-section');
    sel.value = '2';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const at = sc.scrollTop;
    sel.value = '0';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return { index: SECTION_INDEX, downTo: at, backTo: sc.scrollTop,
             badge: document.getElementById('rd-pos').textContent,
             blockStart: READ_SECTIONS[2].blockStart };`);
  const ok = r.downTo === 994 && r.backTo === 0 && r.badge === '1 / 3';
  return ok || JSON.stringify(r);
});

ev("the switcher follows the reader as they scroll", () => {
  const r = J(`
    createNote(); curNote.title = 'Sectioned';
    document.getElementById('editor').value = ${SECMD};
    saveNotesStore(); openRead();
    ${STUB}
    sc.scrollTop = 1000; readScrollSpy();
    const late = { index: SECTION_INDEX, badge: document.getElementById('rd-pos').textContent };
    sc.scrollTop = 0; readScrollSpy();
    return { late, early: { index: SECTION_INDEX, badge: document.getElementById('rd-pos').textContent } };`);
  const ok = r.late.index === 2 && r.late.badge === '3 / 3' && r.early.index === 0 && r.early.badge === '1 / 3';
  return ok || JSON.stringify(r);
});

ev("opening the editor on a segment lands in that segment's section", () => {
  const r = J(`
    createNote(); curNote.title = 'Sectioned';
    document.getElementById('editor').value = ${SECMD};
    saveNotesStore(); openRead();
    ${STUB}
    sc.scrollTop = 800;
    openReadEdit();
    const ta = document.getElementById('re-input');
    /* read the state now: an object literal in the return below would be
       evaluated after the key events have already moved the caret */
    const opened = { index: SECTION_INDEX, caret: ta.selectionStart, anchor: RE_ANCHOR,
                     sectionStart: READ_SECTIONS[SECTION_INDEX].start,
                     badge: document.getElementById('rd-pos').textContent };
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    const after = { index: SECTION_INDEX, caret: ta.selectionStart };
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    const back = { index: SECTION_INDEX, caret: ta.selectionStart };
    closeReadEdit();
    return { opened, after, back, kept: READ_NAV.keep };`);
  const ok = r.opened.anchor === 72 && r.opened.index === 1 && r.opened.caret === 72
    && r.opened.sectionStart === 30 && r.opened.badge === '2 / 3'
    && r.after.index === 2 && r.after.caret === 86
    && r.back.index === 1 && r.back.caret === 30 && r.kept === 30;
  return ok || JSON.stringify(r);
});

/* =================================================================== *
 * 9. Export: one section, one note or everything, in three formats
 * =================================================================== */
const EXNOTE = `(function(){
  createNote(); curNote.title = 'Export me';
  var N = String.fromCharCode(10);
  var md = ['# Alpha', '', 'A paragraph with **bold**.', '', '![tiny](${TINY}) @@center:large@@', '',
            '## Inner', '', '- one', '- two', '',
            '$$', 'x = 1', '$$', '', '[youtube](https://youtu.be/dQw4w9WgXcQ?t=125) @@center:medium@@', '',
            '# Beta', '', String.fromCharCode(96,96,96) + 'js', 'const a = 1;', String.fromCharCode(96,96,96), '',
            'Tail.', ''].join(N);
  document.getElementById('editor').value = md;
  saveNotesStore(); openRead();
  return md;
})()`;

ev("one section exports as markdown on its own, and says so when there are none", async () => {
  const r = await JA(`
    const md = ${EXNOTE};
    selectSection(1, { jump: false });   // the note opens on its H1, so 1 is Beta
    const sec = await buildExport('section', 'md');
    const whole = await buildExport('note', 'md');
    createNote(); curNote.title = 'Flat';
    document.getElementById('editor').value = 'no headings';
    saveNotesStore(); openRead();
    const refused = await buildExport('section', 'md');
    return { name: sec.name, text: sec.text, label: sec.label,
             wholeLen: whole.text.length, secShorter: sec.text.length < whole.text.length,
             wholeIsSource: whole.text === expandForExport(md).replace(/\\s+$/, '') || whole.text.length > sec.text.length,
             refused: refused.error || null };`);
  const ok = r.name === 'Export me - Beta.md' && r.text.indexOf('# Beta') === 0
    && r.text.indexOf('# Alpha') === -1 && r.text.indexOf('## Inner') === -1
    && r.text.indexOf('Tail.') !== -1 && r.secShorter && /no sections yet/i.test(r.refused || '');
  return ok || JSON.stringify(r);
});

ev("the vault exports as markdown, json and a web page, each importable again", async () => {
  const r = await JA(`
    ${EXNOTE}
    const m = await buildExport('vault', 'md');
    const j = await buildExport('vault', 'json');
    const h = await buildExport('vault', 'html');
    const before = NOTES_STORE.notes.length;
    const pm = planImport(m.text, 'gnote-vault.md');
    const pj = planImport(j.text, 'gnote-vault.json');
    const ph = planImport(h.text, 'gnote-vault.html');
    return { mdName: m.name, marker: m.text.slice(0, 22), mdOk: pm.ok, mdNotes: pm.notes.length,
             jsonName: j.name, jsonKind: JSON.parse(j.text).kind, jsonOk: pj.ok, jsonNotes: pj.notes.length,
             htmlName: h.name, htmlOk: ph.ok, htmlNotes: ph.notes.length, before };`);
  const ok = r.mdName === 'gnote-vault.md' && r.marker === '<!-- gnote-vault 1 -->'
    && r.mdOk && r.mdNotes === r.before && r.jsonName === 'gnote-vault.json' && r.jsonKind === 'vault'
    && r.jsonOk && r.jsonNotes === r.before && r.htmlName === 'gnote-vault.html'
    && r.htmlOk && r.htmlNotes === r.before;
  return ok || JSON.stringify(r);
});

ev("the exported web page is script-free, plays its video and keeps its images", async () => {
  const r = await JA(`
    ${EXNOTE}
    const b = await buildExport('note', 'html');
    const t = b.text;
    const doc = new DOMParser().parseFromString(t, 'text/html');
    const scripts = Array.from(doc.querySelectorAll('script'));
    return { name: b.name, mime: b.mime, doctype: t.slice(0, 15),
             csp: /frame-src https:\\/\\/www\\.youtube-nocookie\\.com/.test(t),
             scriptSrcNone: /script-src 'none'/.test(t),
             scripts: scripts.map(x => x.getAttribute('type')),
             players: doc.querySelectorAll('.youtube-embed-wrapper iframe').length,
             nocookie: (t.match(/youtube-nocookie\\.com\\/embed/g) || []).length,
             start: /start=125/.test(t),
             sized: doc.querySelectorAll('.media-embed-wrapper[data-size="medium"][data-align="center"]').length,
             images: doc.querySelectorAll('.doc-body img').length,
             inlineImage: /src="data:image\\//.test(t),
             math: doc.querySelectorAll('.katex').length > 0,
             mathCss: /KaTeX_AMS/.test(t) || /katex@0\\.16\\.11/.test(t),
             gears: doc.querySelectorAll('.media-adjust-trigger').length,
             stamps: doc.querySelectorAll('[data-blk-start]').length,
             tokens: /--bg-main:/.test(t),
             title: (doc.querySelector('title') || {}).textContent };`);
  const ok = r.name === 'Export me.html' && r.mime === 'text/html' && r.doctype === '<!doctype html>'
    && r.csp && r.scriptSrcNone && r.scripts.join('|') === 'application/json'
    && r.players === 1 && r.nocookie === 1 && r.start && r.sized === 1
    && r.images === 1 && r.inlineImage && r.math && r.mathCss
    && r.gears === 0 && r.stamps === 0 && r.tokens && r.title === 'Export me';
  return ok || JSON.stringify(r);
});

ev("an exported note imports back byte for byte, in all three formats", async () => {
  const r = await JA(`
    const md = ${EXNOTE};
    const source = expandForExport(md).replace(/\\s+$/, '');
    const out = {};
    for (const fmt of ['md', 'json', 'html']){
      const b = await buildExport('note', fmt);
      const plan = planImport(b.text, b.name);
      out[fmt] = { ok: plan.ok, kind: plan.kind, title: plan.notes[0] && plan.notes[0].title,
                   exact: plan.notes[0] ? plan.notes[0].content === source : false,
                   len: plan.notes[0] ? plan.notes[0].content.length : 0 };
    }
    out.sourceLen = source.length;
    return out;`);
  const ok = r.sourceLen > 100
    && r.md.ok && r.md.exact && r.md.title === 'Alpha'
    && r.json.ok && r.json.exact && r.json.title === 'Export me'
    && r.html.ok && r.html.exact && r.html.title === 'Export me'
    && r.md.len === r.sourceLen && r.json.len === r.sourceLen && r.html.len === r.sourceLen;
  return ok || JSON.stringify(r);
});

ev("the export dialog is a radiogroup pair and refuses a section that is not there", async () => {
  const r = await JA(`
    createNote(); curNote.title = 'Flat';
    document.getElementById('editor').value = 'no headings';
    saveNotesStore(); openRead();
    document.getElementById('pf-export').click();
    const dlg = document.getElementById('export-pop');
    const flat = { open: dlg.hasAttribute('open') || !dlg.hidden,
      sectionDisabled: document.querySelector('#ex-scope [data-ex-scope="section"]').disabled,
      scope: EXPORT_SCOPE, hint: document.getElementById('ex-hint').textContent };
    const md = ${EXNOTE};
    document.getElementById('pf-export').click();
    const chip = document.querySelector('#ex-scope [data-ex-scope="section"]');
    chip.click();
    document.querySelector('#ex-format [data-ex-format="html"]').click();
    const many = { sectionEnabled: !chip.disabled, scope: EXPORT_SCOPE,
      checked: chip.getAttribute('aria-checked'),
      name: document.getElementById('ex-scope-name').textContent,
      hint: document.getElementById('ex-hint').textContent };
    popClose('export-pop');
    return { flat, many, format: EXPORT_FORMAT,
             closed: !dlg.hasAttribute('open'),
             groups: document.querySelectorAll('#ex-scope[role="radiogroup"],#ex-format[role="radiogroup"]').length };`);
  const ok = r.flat.open && r.flat.sectionDisabled && r.flat.scope === 'note'
    && r.many.sectionEnabled && r.many.scope === 'section' && r.many.checked === 'true'
    && r.many.name === 'Alpha' && /Alpha/.test(r.many.hint) && /\.html/.test(r.many.hint)
    && r.format === 'html' && r.closed && r.groups === 2;
  return ok || JSON.stringify(r);
});

/* =================================================================== *
 * 10. Import: .md, .json and .html, planned before anything is written
 * =================================================================== */
ev("a Uni.note vault folds its stored sections back into one markdown string", () => {
  const r = J(`
    const uni = { format: 'uninote-vault', version: 2,
      folders: [ { id: 'f1', name: 'Maths', parentId: null },
                 { id: 'f2', name: 'Algebra', parentId: 'f1' },
                 { id: 'f2', name: 'a duplicate' } ],
      notes: [ { id: 'n1', folderId: 'f2', title: 'Quadratics',
                 sections: [ { id: 's1', title: 'Introduction', content: 'Hello.' },
                             { id: 's2', title: 'The formula', content: 'x = -b/2a' } ] },
               { id: 'n2', title: 'Plain', content: 'no sections here' } ] };
    const plan = planImport(JSON.stringify(uni), 'vault.json');
    const algebra = plan.folders.find(f => f.name === 'Algebra');
    const maths = plan.folders.find(f => f.name === 'Maths');
    return { ok: plan.ok, kind: plan.kind, notes: plan.notes.length, folders: plan.folders.length,
             dupWarned: plan.warnings.length,
             content: plan.notes[0].content, title: plan.notes[0].title,
             secondContent: plan.notes[1].content,
             remapped: plan.notes[0].id !== 'n1' && algebra.id !== 'f2',
             nested: algebra.parentId === maths.id,
             filed: plan.notes[0].folderId === algebra.id,
             flagged: plan.notes.every(n => n.isImported === true) };`);
  const ok = r.ok && r.kind === 'vault' && r.notes === 2 && r.folders === 2 && r.dupWarned === 1
    && r.content === '## Introduction\n\nHello.\n\n## The formula\n\nx = -b/2a'
    && r.title === 'Quadratics' && r.secondContent === 'no sections here'
    && r.remapped && r.nested && r.filed && r.flagged;
  return ok || JSON.stringify(r);
});

ev("a folder loop in an imported vault is cut instead of written", () => {
  const r = J(`
    const loop = { folders: [ { id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' } ],
                   notes: [ { title: 'x', content: 'y' } ] };
    const plan = planImport(JSON.stringify(loop), 'loop.json');
    /* walk every ancestor chain: none may revisit a folder */
    const byId = {}; plan.folders.forEach(f => byId[f.id] = f);
    let safe = true;
    plan.folders.forEach(f => {
      let cur = f.parentId, seen = {}, steps = 0;
      while (cur){ if (seen[cur] || ++steps > 60){ safe = false; break; } seen[cur] = 1; cur = byId[cur] ? byId[cur].parentId : null; }
    });
    return { ok: plan.ok, folders: plan.folders.length, warned: plan.warnings.length, acyclic: safe,
             atRoot: plan.folders.filter(f => !f.parentId).length };`);
  const ok = r.ok && r.folders === 2 && r.warned >= 1 && r.acyclic && r.atRoot >= 1;
  return ok || JSON.stringify(r);
});

ev("a web page from somewhere else becomes an editable note", () => {
  const r = J(`
    const foreign = '<!doctype html><html><head><title>Foreign page</title></head><body>'
      + '<h1>Chapter one</h1><p>Some <strong>bold</strong> text and a <a href="https://x.test">link</a>.</p>'
      + '<ul><li>alpha</li><li>beta</li></ul><pre>code here</pre>'
      + '<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=125"></iframe>'
      + '<blockquote><p>quoted</p></blockquote><script>alert(1)</' + 'script></body></html>';
    const plan = planImport(foreign, 'page.html');
    return { ok: plan.ok, kind: plan.kind, title: plan.notes[0].title, content: plan.notes[0].content };`);
  const ok = r.ok && r.kind === 'html' && r.title === 'Chapter one'
    && r.content.indexOf('# Chapter one') === 0
    && r.content.indexOf('**bold**') !== -1 && r.content.indexOf('[link](https://x.test)') !== -1
    && r.content.indexOf('- alpha') !== -1 && r.content.indexOf('```\ncode here\n```') !== -1
    && r.content.indexOf('[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ?t=125s)') !== -1
    && r.content.indexOf('> quoted') !== -1 && r.content.indexOf('alert') === -1
    && r.content.indexOf('<script') === -1;
  return ok || JSON.stringify(r);
});

ev("a bad import file is refused before anything is written", () => {
  const r = J(`
    const before = NOTES_STORE.notes.length, folders = homeState().folders.length;
    const bad = [planImport('   ', 'x.md'), planImport('{not json', 'x.json'),
                 planImport(JSON.stringify({ hello: 1 }), 'x.json'),
                 planImport(JSON.stringify({ notes: [] }), 'x.json'),
                 planImport(JSON.stringify({ notes: new Array(2001).fill({ title: 't', content: 'c' }) }), 'x.json'),
                 planImport(JSON.stringify({ folders: new Array(501).fill({ id: 'f', name: 'n' }), notes: [{ title:'t', content:'c' }] }), 'x.json')];
    return { allRefused: bad.every(p => p.ok === false), messages: bad.map(p => p.errors[0]),
             untouched: NOTES_STORE.notes.length === before && homeState().folders.length === folders,
             braceMarkdown: planImport('{ just a brace' + String.fromCharCode(10) + 'text', 'x.md').ok };`);
  const ok = r.allRefused && r.untouched && r.braceMarkdown
    && /empty/i.test(r.messages[0]) && /not valid JSON/i.test(r.messages[1])
    && /does not contain a note|No notes/i.test(r.messages[2]) && /no notes/i.test(r.messages[3])
    && /more than 2000 notes/i.test(r.messages[4]) && /more than 500 folders/i.test(r.messages[5]);
  return ok || JSON.stringify(r);
});

ev("an accepted import lands in the library, keeps its folder and opens the note", async () => {
  const r = await JA(`
    const before = NOTES_STORE.notes.length, foldersBefore = homeState().folders.length;
    const payload = { notes: [ { id: 'n9', folderId: 'f9', title: 'Imported note',
                                 content: 'Body text with **emphasis**.' } ],
                      folders: [ { id: 'f9', name: 'Imported folder', parentId: null } ] };
    const plan = planImport(JSON.stringify(payload), 'one.json');
    const ok = await applyImport(plan);
    const added = NOTES_STORE.notes.slice(before);
    const n = added[0];
    return { ok, added: added.length, foldersAdded: homeState().folders.length - foldersBefore,
             title: n.title, content: n.content, opened: curNote.id === n.id,
             inEditor: document.getElementById('editor').value === n.content,
             filed: homeState().folderOf[n.id],
             folderIsNew: homeState().folders.some(f => f.name === 'Imported folder' && f.id !== 'f9'),
             onDisk: JSON.parse(lsGet(nsKey(LS_NOTES))).notes.some(x => x.id === n.id) };`);
  const ok = r.ok && r.added === 1 && r.foldersAdded === 1 && r.title === 'Imported note'
    && r.content === 'Body text with **emphasis**.' && r.opened && r.inEditor
    && r.folderIsNew && r.filed && r.filed !== 'f9' && r.onDisk;
  return ok || JSON.stringify(r);
});

ev("the import door accepts .md, .json and .html", () => {
  const r = J(`
    const input = document.getElementById('file-md');
    const homeBtn = document.getElementById('btn-import');
    const readBtn = document.getElementById('pf-import');
    return { accept: input.getAttribute('accept'), label: input.getAttribute('aria-label'),
             homeTitle: homeBtn.getAttribute('title'), hasReadDoor: !!readBtn };`);
  const ok = ['.md', '.json', '.html'].every(ext => r.accept.indexOf(ext) !== -1)
    && /JSON or HTML/i.test(r.label) && /\.md, \.json or \.html/i.test(r.homeTitle) && r.hasReadDoor;
  return ok || JSON.stringify(r);
});

ev("a shared link with a second question mark still becomes a player", () => {
  const r = J(`
    const odd = extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ?t=90s');
    const tidy = extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s');
    const d = document.createElement('div');
    d.innerHTML = '<p><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ?t=90s">youtube</a></p>';
    embedYouTubePlayers(d, true);
    return { odd, tidy, frame: d.querySelector('iframe') ? d.querySelector('iframe').getAttribute('src') : null };`);
  const ok = r.odd && r.odd.videoId === 'dQw4w9WgXcQ' && r.odd.startTime === 90
    && r.tidy.videoId === 'dQw4w9WgXcQ' && r.tidy.startTime === 90
    && /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?start=90/.test(r.frame || '');
  return ok || JSON.stringify(r);
});

/* =================================================================== *
 * 11. Home: folders nest, and the tree is honest about what is inside
 * =================================================================== */
const TREE = `(function(){
  saveHome({ folders: [], folderOf: {} });
  HOME_OPEN.clear(); saveHomeTree();
  const maths = createFolder('Maths');
  const algebra = createFolder('Algebra', maths);
  const quad = createFolder('Quadratics', algebra);
  const physics = createFolder('Physics');
  const mk = function(title, fid){
    const n = makeNote(title, 'body of ' + title);
    NOTES_STORE.notes.push(n); setNoteFolder(n.id, fid); return n.id;
  };
  mk('Notes A', maths); mk('Notes B', algebra); mk('Notes C', quad);
  mk('Notes D', physics); mk('Loose note', '');
  saveNotesStore();
  /* creating a sub-folder opens its parent, which is what you want while
     building a tree; collapse everything so the gates start from a closed tree */
  HOME_OPEN.clear(); saveHomeTree();
  homeFolderFilter = ''; homeQuery = '';
  const search = document.getElementById('home-search'); if (search) search.value = '';
  showHome();
  return { maths, algebra, quad, physics };
})()`;
const ROWS = `Array.from(document.querySelectorAll('#home-folders .folder-row')).map(function(r){
    return r.dataset.depth + ':' + r.querySelector('.row-title').textContent + '|' + r.querySelector('.row-meta').textContent;
  })`;

ev("Home shows folders as a tree: top level first, a branch collapsed until asked", () => {
  const ids = J(`const t = ${TREE}; return t;`);
  const r = J(`return { rows: ${ROWS},
    label: document.getElementById('home-folders-label').textContent,
    tree: document.getElementById('home-folders').getAttribute('role'),
    twisties: document.querySelectorAll('#home-folders .row-twisty:not(.none)').length,
    ours: ['Notes A','Notes B','Notes C','Notes D','Loose note'].filter(function(t){
      return Array.from(document.querySelectorAll('#home-recent .row-title'))
        .some(function(el){ return el.textContent === t; }); }).length,
    maths: ${JSON.stringify(ids.maths)} };`);
  const ok = r.rows.length === 2 && r.rows[0].indexOf('0:Maths|') === 0
    && r.rows[0].indexOf('1 note') !== -1 && r.rows[0].indexOf('2 more in sub-folders') !== -1
    && r.rows[0].indexOf('1 sub-folder') !== -1
    && r.rows[1].indexOf('0:Physics|1 note') === 0
    && r.label === 'Folders - 4 folders, nested' && r.tree === 'tree'
    && r.twisties === 1 && r.ours === 5;
  return ok || JSON.stringify(r);
});

ev("a branch opens to show its sub-folders, and Home remembers that", () => {
  J(`const t = ${TREE}; return t;`);
  const r = J(`
    document.querySelector('#home-folders .row-twisty').click();
    const one = ${ROWS};
    document.querySelectorAll('#home-folders .row-twisty')[1].click();
    const two = ${ROWS};
    document.querySelectorAll('#home-folders .row-twisty')[2].click();
    const three = ${ROWS};
    return { one, two, three,
             expanded: document.querySelector('#home-folders .folder-row').getAttribute('aria-expanded'),
             stored: JSON.parse(localStorage.getItem(HOME_TREE_KEY) || '[]').length };`);
  const ok = r.one.length === 3 && r.one[1].indexOf('1:Algebra|') === 0
    && r.two.length === 4 && r.two[2].indexOf('2:Quadratics|') === 0
    && r.three.length === 4 && r.expanded === 'true' && r.stored === 2;
  return ok || JSON.stringify(r);
});

ev("opening a folder gives a breadcrumb trail that walks back up", () => {
  const ids = J(`const t = ${TREE}; return t;`);
  const r = J(`
    /* the tree starts closed: open Maths, then Algebra, the way a reader would */
    document.querySelector('[data-row="${ids.maths}"] .row-twisty').click();
    document.querySelector('[data-row="${ids.algebra}"] .row-twisty').click();
    document.querySelector('[data-row="${ids.quad}"] [data-act="open-folder"]').click();
    const crumbs = Array.from(document.querySelectorAll('.home-crumbs .crumb')).map(c => c.textContent);
    const deep = { filter: homeFolderFilter === ${JSON.stringify(ids.quad)},
                   notes: Array.from(document.querySelectorAll('#home-recent .row-title')).map(t => t.textContent),
                   active: !!document.querySelector('.folder-row.active'),
                   branchOpened: HOME_OPEN.has(${JSON.stringify(ids.quad)}) };
    document.querySelectorAll('.home-crumbs .crumb')[1].click();
    const up = { name: folderName(homeFolderFilter),
                 notes: document.querySelectorAll('#home-recent .row').length };
    document.querySelector('.home-crumbs .crumb').click();
    return { crumbs, deep, up,
             top: { filter: homeFolderFilter,
                    label: document.getElementById('home-recent-label').textContent,
                    looseShown: Array.from(document.querySelectorAll('#home-recent .row-title'))
                      .some(function(el){ return el.textContent === 'Loose note'; }) } };`);
  const ok = r.crumbs.join('/') === 'All notes/Maths/Algebra/Quadratics'
    && r.deep.filter && r.deep.notes.join('|') === 'Notes C' && r.deep.active && r.deep.branchOpened
    && r.up.name === 'Maths' && r.up.notes === 1
    && r.top.filter === '' && r.top.label === 'Recent notes' && r.top.looseShown === true;
  return ok || JSON.stringify(r);
});

ev("a folder cannot be moved into itself or into its own branch", () => {
  const ids = J(`const t = ${TREE}; return t;`);
  const r = J(`
    return { intoChild: canMoveFolder(${JSON.stringify(ids.maths)}, ${JSON.stringify(ids.algebra)}),
             intoGrandchild: canMoveFolder(${JSON.stringify(ids.maths)}, ${JSON.stringify(ids.quad)}),
             intoSelf: canMoveFolder(${JSON.stringify(ids.maths)}, ${JSON.stringify(ids.maths)}),
             intoSibling: canMoveFolder(${JSON.stringify(ids.maths)}, ${JSON.stringify(ids.physics)}),
             toTop: canMoveFolder(${JSON.stringify(ids.algebra)}, null),
             unknown: canMoveFolder(${JSON.stringify(ids.maths)}, 'not-a-folder'),
             nothing: canMoveFolder('', null),
             moveRefused: moveFolder(${JSON.stringify(ids.maths)}, ${JSON.stringify(ids.quad)}),
             stillRoot: folderParentId(${JSON.stringify(ids.maths)}) === null };`);
  const ok = r.intoChild === false && r.intoGrandchild === false && r.intoSelf === false
    && r.intoSibling === true && r.toTop === true && r.unknown === false && r.nothing === false
    && r.moveRefused === false && r.stillRoot === true;
  return ok || JSON.stringify(r);
});

ev("moving a folder takes its whole branch, and its notes, with it", () => {
  const ids = J(`const t = ${TREE}; return t;`);
  const r = J(`
    const before = folderNoteCount(${JSON.stringify(ids.algebra)}, true);
    const ok = moveFolder(${JSON.stringify(ids.algebra)}, ${JSON.stringify(ids.physics)});
    /* read these now: the dialog move below changes them */
    const physicsDeep = folderNoteCount(${JSON.stringify(ids.physics)}, true);
    const targets = moveTargets(${JSON.stringify(ids.maths)}).map(t => t.name);
    openMoveDlg(${JSON.stringify(ids.maths)});
    const sel = document.getElementById('move-target');
    const offered = Array.from(sel.options).map(o => o.textContent.trim());
    sel.value = ${JSON.stringify(ids.physics)};
    document.getElementById('move-ok').focus();
    document.getElementById('move-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return { ok, before, after: folderNoteCount(${JSON.stringify(ids.algebra)}, true),
             parent: folderParentId(${JSON.stringify(ids.algebra)}) === ${JSON.stringify(ids.physics)},
             quadStillUnder: folderParentId(${JSON.stringify(ids.quad)}) === ${JSON.stringify(ids.algebra)},
             physicsDeep, targets, offered,
             dialogMoved: folderParentId(${JSON.stringify(ids.maths)}) === ${JSON.stringify(ids.physics)},
             mathsOutOfOwnList: offered.join('|').indexOf('Maths') === -1 };`);
  const ok = r.ok && r.before === 2 && r.after === 2 && r.parent && r.quadStillUnder
    && r.physicsDeep === 3 && r.targets.length === 4 && r.targets[0] === 'Top level (no folder)'
    && r.targets.join('|').indexOf('Maths') === -1
    && r.offered.length === 4 && r.mathsOutOfOwnList && r.dialogMoved;
  return ok || JSON.stringify(r);
});

ev("deleting a folder lifts its sub-folders to where it was and keeps every note", () => {
  const ids = J(`const t = ${TREE}; return t;`);
  const r = J(`
    moveFolder(${JSON.stringify(ids.algebra)}, ${JSON.stringify(ids.physics)});
    const notesBefore = NOTES_STORE.notes.length;
    deleteFolder(${JSON.stringify(ids.physics)});
    return { notesIntact: NOTES_STORE.notes.length === notesBefore,
             algebraLifted: folderParentId(${JSON.stringify(ids.algebra)}) === null,
             quadStillUnderAlgebra: folderParentId(${JSON.stringify(ids.quad)}) === ${JSON.stringify(ids.algebra)},
             itsNotesUnfiled: noteFolder(NOTES_STORE.notes.find(n => n.title === 'Notes D').id) === '',
             gone: !folderById(${JSON.stringify(ids.physics)}) };`);
  const ok = r.notesIntact && r.algebraLifted && r.quadStillUnderAlgebra && r.itsNotesUnfiled && r.gone;
  return ok || JSON.stringify(r);
});

ev("a folder tree that arrives broken is repaired before it is drawn", () => {
  const r = J(`
    lsSet(HOME_KEY, JSON.stringify({ v:1, updated: Date.now(), folderOf: {}, folders: [
      { id:'a', name:'A', order:0, parentId:'c' }, { id:'b', name:'B', order:1, parentId:'a' },
      { id:'c', name:'C', order:2, parentId:'b' }, { id:'d', name:'D', order:3, parentId:'nope' },
      { id:'e', name:'E', order:4, parentId:'e' } ] }));
    _homeCache = null;
    const st = homeState();
    /* read the repaired tree now, before the deep chain replaces it */
    const loopCut = st.folders.map(f => f.id + '->' + f.parentId).join(' ');
    const roots = folderChildren(null).map(f => f.name).join(',');
    const deep = [];
    for (let i = 0; i < 60; i++) deep.push({ id:'f'+i, name:'Level '+i, order:i, parentId: i ? 'f'+(i-1) : null });
    lsSet(HOME_KEY, JSON.stringify({ v:1, updated: Date.now(), folderOf: {}, folders: deep }));
    _homeCache = null;
    const st2 = homeState();
    const byId = {}; st2.folders.forEach(f => byId[f.id] = f);
    let acyclic = true;
    st2.folders.forEach(f => {
      let cur = f.parentId, seen = {}, steps = 0;
      while (cur){ if (seen[cur] || ++steps > 80){ acyclic = false; break; } seen[cur] = 1; cur = byId[cur] ? byId[cur].parentId : null; }
    });
    return { loopCut, roots,
             deepest: Math.max.apply(null, st2.folders.map(f => folderDepth(f.id))),
             limit: FOLDER_MAX_DEPTH, acyclic,
             stillAllThere: st2.folders.length };`);
  const ok = r.loopCut === 'a->null b->a c->b d->null e->null'
    && r.roots === 'A,D,E' && r.deepest <= r.limit && r.limit === 50 && r.acyclic && r.stillAllThere === 60;
  return ok || JSON.stringify(r);
});

ev("a search reveals the folders that hold a match, ancestors included", () => {
  const r = J(`
    saveHome({ folders: [], folderOf: {} });
    const outer = createFolder('Outer'), inner = createFolder('Inner', outer);
    const n = makeNote('Findme now', 'the word zebra lives here');
    NOTES_STORE.notes.push(n); setNoteFolder(n.id, inner); saveNotesStore();
    homeQuery = 'zebra';
    const search = document.getElementById('home-search'); if (search) search.value = 'zebra';
    renderHome();
    const rows = ${ROWS};
    const notes = document.querySelectorAll('#home-recent .row').length;
    homeQuery = 'nothing-matches-this'; if (search) search.value = 'nothing-matches-this';
    renderHome();
    const none = document.querySelector('#home-folders .home-empty').textContent;
    homeQuery = ''; if (search) search.value = '';
    renderHome();
    return { rows, notes, none, restored: ${ROWS} };`);
  const ok = r.rows.length === 2 && r.rows[0].indexOf('0:Outer|') === 0 && r.rows[1].indexOf('1:Inner|') === 0
    && r.notes === 1 && /No folder matches that search\./.test(r.none)
    && r.restored.length === 2 && r.restored[1].indexOf('1:Inner|') === 0;
  return ok || JSON.stringify(r);
});

ev("a folder created while you are inside one is created inside it", () => {
  const r = J(`
    const t = ${TREE};
    homeFolderFilter = t.maths;
    openFolderDlg('create', homeFolderFilter);
    const title = document.getElementById('folderdlg-title').textContent;
    const sub = document.getElementById('folderdlg-sub').textContent;
    document.getElementById('folder-name').value = 'Geometry';
    document.getElementById('folder-ok').focus();
    document.getElementById('folder-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const made = homeState().folders.find(f => f.name === 'Geometry');
    openFolderDlg('create', '');
    return { title, sub, parent: made && made.parentId === t.maths,
             branchOpened: HOME_OPEN.has(t.maths),
             topTitle: document.getElementById('folderdlg-title').textContent,
             topSub: document.getElementById('folderdlg-sub').textContent };`);
  const ok = r.title === 'New sub-folder' && /inside "Maths"/.test(r.sub) && r.parent
    && r.branchOpened && r.topTitle === 'New folder' && /top level/.test(r.topSub);
  return ok || JSON.stringify(r);
});

/* =================================================================== *
 * 12. Import lands where you are standing, not silently at the top
 * =================================================================== */
/* saveNotesStore() merges whatever is on disk back in, which is right for two
   tabs and wrong for a fixture: write the empty store to disk and line up
   lastNotesRaw with it, or the previous gate's note walks straight back in. */
const RESET = `
  curNote = null;
  NOTES_STORE = { v: 1, current: "", notes: [] };
  lastNotesRaw = JSON.stringify(NOTES_STORE);
  try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
  _homeCache = null; _homeCacheKey = null;
  try { lsSet(HOME_KEY, JSON.stringify({ v:1, folders:[], folderOf:{} })); } catch(_){}
  homeFolderFilter = ""; HOME_OPEN.clear(); saveHomeTree();
  /* earlier sections leave Read open, and "is the desk on screen" is decided by
     neither Home nor Read being visible - so put both away first */
  try { closeReadEdit(); } catch(_){}
  ["view-read", "view-home"].forEach(id => {
    const v = document.getElementById(id); if (v) v.hidden = true;
  });`;

ev("a lone .md imported from Home becomes a note in the open folder", async () => {
  const r = await JA(`${RESET}
    showHome();
    const maths = createFolder('Maths');
    homeFolderFilter = maths; renderHome();
    document.getElementById('editor').value = '';
    const N = String.fromCharCode(10);
    const file = new File(['# Alpha' + N + N + 'body text'], 'alpha.md', { type: 'text/markdown' });
    const handled = await handleImportFile(file);
    const st = homeState();
    const n = NOTES_STORE.notes[0];
    return { handled, count: NOTES_STORE.notes.length, title: n && n.title,
             filed: n ? st.folderOf[n.id] : null, maths,
             editorUntouched: document.getElementById('editor').value === '',
             stillOnHome: homeIsOpen(),
             toast: document.getElementById('toast').textContent };`);
  const ok = r.handled === true && r.count === 1 && r.title === 'Alpha'
    && r.filed === r.maths && r.editorUntouched && r.stillOnHome
    && r.toast === 'Imported 1 note into \u201cMaths\u201d.';
  return ok || JSON.stringify(r);
});

ev("the same file from the desk still takes over the editor, as it always has", async () => {
  const r = await JA(`${RESET}
    showEditor();
    document.getElementById('editor').value = '';
    const N = String.fromCharCode(10);
    const file = new File(['# Desk' + N + N + 'body'], 'desk.md', { type: 'text/markdown' });
    const handled = await handleImportFile(file);
    return { handled, editor: document.getElementById('editor').value,
             notes: NOTES_STORE.notes.length };`);
  return (r.handled && r.editor === '# Desk\n\nbody' && r.notes === 0) || JSON.stringify(r);
});

ev("a vault imported into a folder nests there, with its own notes filed", async () => {
  const r = await JA(`${RESET}
    showHome();
    const maths = createFolder('Maths');
    homeFolderFilter = maths; renderHome();
    const payload = { app: 'G/note.', version: 1, kind: 'vault',
      folders: [ { id: 'fa', name: 'Sub one', parentId: null },
                 { id: 'fb', name: 'Sub two', parentId: 'fa' } ],
      notes: [ { title: 'N1', markdown: 'one', folderId: 'fa' },
               { title: 'N2', markdown: 'two', folderId: null },
               { title: 'N3', markdown: 'three' } ] };
    const ok = await applyImport(planImport(JSON.stringify(payload), 'vault.json'));
    const st = homeState();
    const byName = {}; st.folders.forEach(f => { byName[f.name] = f; });
    const filed = {};
    NOTES_STORE.notes.forEach(n => { filed[n.title] = st.folderOf[n.id]; });
    return { ok, count: st.folders.length,
      subOneInMaths: byName['Sub one'].parentId === maths,
      subTwoInSubOne: byName['Sub two'].parentId === byName['Sub one'].id,
      orders: st.folders.map(f => f.order),
      n1: filed.N1 === byName['Sub one'].id,
      n2: filed.N2 === maths, n3: filed.N3 === maths,
      stayedOnHome: homeIsOpen(),
      toast: document.getElementById('toast').textContent };`);
  const ok = r.ok && r.count === 3 && r.subOneInMaths && r.subTwoInSubOne
    && r.orders.join(',') === '0,1,2' && r.n1 && r.n2 && r.n3 && r.stayedOnHome
    && r.toast === 'Imported 3 notes and 2 folders into \u201cMaths\u201d.';
  return ok || JSON.stringify(r);
});

ev("with no folder open an import still lands at the top level, and says so plainly", async () => {
  const r = await JA(`${RESET}
    showEditor();
    const payload = { kind: 'vault', folders: [ { id: 'x', name: 'Box' } ],
      notes: [ { title: 'A', markdown: 'a' }, { title: 'B', markdown: 'b' } ] };
    const ok = await applyImport(planImport(JSON.stringify(payload), 'v.json'));
    const st = homeState();
    return { ok, boxParent: st.folders.find(f => f.name === 'Box').parentId,
             filed: NOTES_STORE.notes.map(n => st.folderOf[n.id] || null),
             toast: document.getElementById('toast').textContent };`);
  const ok = r.ok && r.boxParent === null && r.filed.join(',') === ','
    && r.toast === 'Imported 2 notes and 1 folder.';
  return ok || JSON.stringify(r);
});

ev("a folder left over from an earlier Home visit never hijacks a desk import", async () => {
  const r = await JA(`${RESET}
    showHome();
    const maths = createFolder('Maths');
    homeFolderFilter = maths; renderHome();
    showEditor();                      // Home is off screen; the filter is still set
    const payload = { kind: 'vault', folders: [ { id: 'b', name: 'Box' } ],
                      notes: [ { title: 'A', markdown: 'a' } ] };
    await applyImport(planImport(JSON.stringify(payload), 'v.json'));
    const st = homeState();
    return { filter: homeFolderFilter, maths,
             boxParent: st.folders.find(f => f.name === 'Box').parentId,
             filed: st.folderOf[NOTES_STORE.notes.find(n => n.title === 'A').id] || null,
             toast: document.getElementById('toast').textContent };`);
  return (r.filter === r.maths && r.boxParent === null && r.filed === null
    && r.toast === 'Imported 1 note and 1 folder.') || JSON.stringify(r);
});

ev("importing at the desk still opens the first note that came in", async () => {
  const r = await JA(`${RESET}
    showEditor();
    const payload = { kind: 'vault',
      notes: [ { title: 'First', markdown: 'one' }, { title: 'Second', markdown: 'two' } ] };
    await applyImport(planImport(JSON.stringify(payload), 'v.json'));
    return { open: curNote && curNote.title,
             editor: document.getElementById('editor').value,
             count: NOTES_STORE.notes.length };`);
  return (r.open === 'First' && r.editor === 'one' && r.count === 2) || JSON.stringify(r);
});

ev("an explicit destination from the desk files the notes and opens the first", async () => {
  const r = await JA(`${RESET}
    showHome();
    const maths = createFolder('Maths');
    showEditor();                            // Home is off screen again
    const payload = { kind: 'vault',
      notes: [ { title: 'Given', markdown: 'given body' }, { title: 'Other', markdown: 'other' } ] };
    await applyImport(planImport(JSON.stringify(payload), 'v.json'), { folderId: maths });
    const st = homeState();
    const given = NOTES_STORE.notes.find(n => n.title === 'Given');
    return { open: curNote && curNote.title, editor: document.getElementById('editor').value,
             filed: given ? st.folderOf[given.id] : null, maths,
             onHome: homeIsOpen(),
             toast: document.getElementById('toast').textContent };`);
  return (r.open === 'Given' && r.editor === 'given body' && r.filed === r.maths
    && r.onHome === false
    && r.toast === 'Imported 2 notes into \u201cMaths\u201d.') || JSON.stringify(r);
});

ev("Home offers Import next to New note and New folder", () => {
  const r = J(`
    const b = document.getElementById('btn-home-import');
    return { there: !!b, label: b ? b.textContent.trim() : '',
             title: b ? b.getAttribute('title') : '',
             named: b ? b.getAttribute('aria-label') : null,
             inHero: b ? !!b.closest('.hero-actions') : false };`);
  return (r.there && r.label === 'Import' && r.inHero && r.title !== r.label && r.title.length > 12)
    || JSON.stringify(r);
});

/* =================================================================== *
 * 13. Google Drive: the export you chose, saved where the reader lives
 * =================================================================== */
const GIS = `
  window.__consent = [];
  window.google = { accounts: { oauth2: { initTokenClient: function(cfg){
    return { requestAccessToken: function(opts){
      window.__consent.push({ scope: cfg.scope, prompt: (opts && opts.prompt) || '',
                              client: cfg.client_id });
      setTimeout(function(){
        if (window.__failToken) cfg.error_callback({ type: window.__failToken });
        else if (window.__deny) cfg.callback({ error: 'access_denied' });
        else cfg.callback({ access_token: window.__token || 'ya29.fake', expires_in: 3600 });
      }, 0);
    } };
  } } } };`;
const CLIENT = '4123456789-abc123def.apps.googleusercontent.com';
const DRIVE_RESET = `
  DRIVE.clientId = ""; DRIVE.token = ""; DRIVE.expires = 0; DRIVE.last = null;
  try { lsSet(LS_DRIVE, JSON.stringify({ clientId: "" }), false); } catch(_){}
  try { popClose("drivedlg"); } catch(_){}
  wireExportPop(); paintExportPop();
  createNote(); curNote.title = 'Drive note';
  curNote.content = '# Drive note' + String.fromCharCode(10) + 'hello';
  document.getElementById('editor').value = curNote.content; saveNotesStore();`;

ev("Drive: the export dialog offers it, and starts at setup", async () => {
  const r = await JA(`${DRIVE_RESET}
    const btn = document.getElementById('ex-drive');
    btn.click();
    return { label: btn.textContent, opened: popIsOpen('drivedlg'),
             origin: document.getElementById('drive-origin').textContent,
             steps: document.querySelectorAll('#drivedlg .drive-steps li').length,
             scopeInCopy: /drive\.file|OAuth client ID/.test(document.getElementById('drivedlg').textContent),
             forgetHidden: document.getElementById('drive-forget').hidden };`);
  return (r.label === 'Set up Google Drive' && r.opened && r.origin === 'http://localhost:8000'
    && r.steps === 4 && r.scopeInCopy && r.forgetHidden) || JSON.stringify(r);
});

ev("Drive: a client ID that is not one is refused, and nothing is stored", async () => {
  const r = await JA(`${DRIVE_RESET}
    openDriveDlg();
    document.getElementById('drive-client').value = 'not-a-client-id';
    document.getElementById('drive-save').click();
    await new Promise(res => setTimeout(res, 30));
    const err = document.getElementById('drive-err');
    return { shown: !err.hidden, text: err.textContent, stored: DRIVE.clientId,
             disk: lsGet(LS_DRIVE), stillOpen: popIsOpen('drivedlg') };`);
  return (/does not look like a client ID/.test(r.text) && r.shown && r.stored === ''
    && r.stillOpen) || JSON.stringify(r);
});

ev("Drive: connecting asks only for drive.file, and stores the ID - never a token", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    openDriveDlg();
    document.getElementById('drive-client').value = '${CLIENT}';
    document.getElementById('toast').textContent = '';
    document.getElementById('drive-save').click();
    await new Promise(res => setTimeout(res, 60));
    const disk = String(lsGet(LS_DRIVE) || '');
    return { scope: window.__consent[0] && window.__consent[0].scope,
             client: window.__consent[0] && window.__consent[0].client,
             connected: driveConnected(), closed: !popIsOpen('drivedlg'),
             label: document.getElementById('ex-drive').textContent,
             disk, tokenOnDisk: /ya29/.test(disk),
             toast: document.getElementById('toast').textContent };`);
  return (r.scope === 'https://www.googleapis.com/auth/drive.file' && r.client === CLIENT
    && r.connected && r.closed && r.label === 'Save to Google Drive' && r.tokenOnDisk === false
    && JSON.parse(r.disk).clientId === CLIENT && /connected/i.test(r.toast)) || JSON.stringify(r);
});

ev("Drive: saving posts the export as a multipart upload, with the token", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    await driveEnsureToken();
    window.__calls = [];
    window.fetch = async function(url, opts){
      const ct = String((opts && opts.headers && opts.headers['Content-Type']) || '');
      const b = /boundary=(.+)$/.exec(ct);
      window.__calls.push({ url: String(url), method: opts && opts.method,
        auth: String(opts && opts.headers && opts.headers['Authorization'] || ''),
        multipart: ct.indexOf('multipart/related') === 0,
        closed: !!(b && String(opts.body).indexOf('--' + b[1] + '--') > 0),
        named: /"name":"Drive note\.md"/.test(String(opts && opts.body)),
        typed: /"mimeType":"text\\/markdown"/.test(String(opts && opts.body)),
        body: /# Drive note/.test(String(opts && opts.body)) });
      return { ok: true, status: 200, json: async () => ({ id: 'file-1', name: 'Drive note.md',
        webViewLink: 'https://drive.google.com/file/d/file-1/view' }) };
    };
    document.getElementById('toast').textContent = '';
    const saved = await runDriveExport('note', 'md');
    const link = document.getElementById('ex-drive-link');
    return { saved, call: window.__calls[0], calls: window.__calls.length,
             linkHidden: link.hidden, href: link.href, linkText: link.textContent,
             hint: document.getElementById('ex-hint').textContent,
             toast: document.getElementById('toast').textContent,
             label: document.getElementById('ex-drive').textContent,
             usable: !document.getElementById('ex-drive').disabled };`);
  const c = r.call || {};
  return (r.saved && r.calls === 1
    && c.url === 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'
    && c.method === 'POST' && /^Bearer ya29\./.test(c.auth) && c.multipart && c.closed
    && c.named && c.typed && c.body
    && r.linkHidden === false && r.href === 'https://drive.google.com/file/d/file-1/view'
    && r.linkText === 'Open Drive note.md in Google Drive'
    && /Saved Drive note to Google Drive as Drive note\.md\./.test(r.hint)
    && /Saved to Google Drive as Drive note\.md\./.test(r.toast)
    && r.label === 'Save to Google Drive' && r.usable) || JSON.stringify(r);
});

ev("Drive: an hour-old token is renewed once, silently, and the save still lands", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    await driveEnsureToken();
    window.__n = 0; window.__auth = [];
    const before = window.__consent.length;
    window.fetch = async function(url, opts){
      window.__n++; window.__auth.push(String(opts.headers['Authorization']));
      return window.__n === 1
        ? { ok: false, status: 401, json: async () => ({ error: { message: 'Invalid Credentials' } }) }
        : { ok: true, status: 200, json: async () => ({ id: 'f2', name: 'Drive note.md',
            webViewLink: 'https://drive.google.com/file/d/f2/view' }) };
    };
    const saved = await runDriveExport('note', 'md');
    return { saved, fetches: window.__n, reConsented: window.__consent.length - before,
             link: document.getElementById('ex-drive-link').href,
             hint: document.getElementById('ex-hint').textContent };`);
  return (r.saved && r.fetches === 2 && r.reConsented === 1
    && r.link === 'https://drive.google.com/file/d/f2/view'
    && /Saved Drive note to Google Drive/.test(r.hint)) || JSON.stringify(r);
});

ev("Drive: a project without the API enabled says so in the reader's words", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    await driveEnsureToken();
    window.fetch = async function(){ return { ok: false, status: 403,
      json: async () => ({ error: { message: 'accessNotConfigured: The API is not enabled' } }) }; };
    const saved = await runDriveExport('note', 'md');
    return { saved, hint: document.getElementById('ex-hint').textContent,
             usable: !document.getElementById('ex-drive').disabled,
             label: document.getElementById('ex-drive').textContent };`);
  return (r.saved === false
    && /Drive refused the save\. The Google Drive API must be enabled/.test(r.hint)
    && r.usable && r.label === 'Save to Google Drive') || JSON.stringify(r);
});

ev("Drive: Google's window being blocked is a fix the reader can act on", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    DRIVE.token = ''; DRIVE.expires = 0;
    window.__failToken = 'popup_failed';
    const saved = await runDriveExport('note', 'md');
    window.__failToken = '';
    return { saved, hint: document.getElementById('ex-hint').textContent };`);
  return (r.saved === false && /Allow pop-ups/.test(r.hint)) || JSON.stringify(r);
});

ev("Drive: the client ID survives a reload; the token never touches storage", async () => {
  const r = await JA(`${DRIVE_RESET}
    ${GIS}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    await driveEnsureToken();
    /* a real save, so the token is definitely in memory when storage is read */
    window.__token = 'ya29.realtoken';
    await driveEnsureToken();
    window.fetch = async function(){ return { ok: true, status: 200,
      json: async () => ({ id: 'f9', name: 'Drive note.md',
        webViewLink: 'https://drive.google.com/file/d/f9/view' }) }; };
    const saved = await runDriveExport('note', 'md');
    const onDisk = String(lsGet(LS_DRIVE) || '');
    const shape = Object.keys(JSON.parse(onDisk) || {});
    const heldInMemory = driveConnected();
    DRIVE.clientId = ''; DRIVE.token = ''; DRIVE.expires = 0;
    loadDriveCfg(); paintDriveRow();
    return { saved, onDisk, shape, heldInMemory, back: DRIVE.clientId,
             connected: driveConnected(),
             label: document.getElementById('ex-drive').textContent };`);
  return (r.saved && r.heldInMemory && r.shape.join() === 'clientId'
    && !/ya29/.test(r.onDisk) && r.back === CLIENT && r.connected === false
    && r.label === 'Save to Google Drive') || JSON.stringify(r);
});

ev("Drive: forgetting it is one click, and the dialog goes back to setup", async () => {
  const r = await JA(`${DRIVE_RESET}
    DRIVE.clientId = '${CLIENT}'; saveDriveCfg();
    openDriveDlg();
    const forgetShown = !document.getElementById('drive-forget').hidden;
    const who = document.getElementById('drive-who').textContent;
    document.getElementById('drive-forget').click();
    document.getElementById('toast').textContent = '';
    const after = { id: DRIVE.clientId, disk: lsGet(LS_DRIVE),
      forgetHidden: document.getElementById('drive-forget').hidden,
      whoHidden: document.getElementById('drive-who').hidden };
    popClose('drivedlg'); paintDriveRow();
    return { forgetShown, who, after, label: document.getElementById('ex-drive').textContent };`);
  return (r.forgetShown && /Client ID saved|Connected/.test(r.who)
    && r.after.id === '' && r.after.forgetHidden && r.after.whoHidden
    && r.label === 'Set up Google Drive') || JSON.stringify(r);
});

ev("Drive: the sign-in script is fetched only when a save is asked for", () => {
  const inShell = /<script[^>]+accounts\.google\.com/.test(RAW);
  const onDemand = /function loadGis\(\)\{[\s\S]{0,900}?document\.head\.appendChild\(s\);/.test(RAW)
    && /await loadGis\(\);/.test(RAW);
  return (!inShell && onDemand) || JSON.stringify({ inShell, onDemand });
});

ev("Drive: the setup card is a real dialog, labelled, and reachable from Export", () => {
  const r = J(`
    const d = document.getElementById('drivedlg');
    const input = document.getElementById('drive-client');
    return { dialog: d && d.tagName === 'DIALOG',
             labelled: d && d.getAttribute('aria-labelledby') === 'drivedlg-title',
             titled: !!document.getElementById('drivedlg-title'),
             inputLabel: input && input.getAttribute('aria-label'),
             inputTitle: input && (input.getAttribute('title') || null),
             saveLabelled: !!document.getElementById('drive-save'),
             lede: /client ID is not a secret/.test(d.textContent) };`);
  return (r.dialog && r.labelled && r.titled && r.inputLabel === 'Google OAuth client ID'
    && r.inputTitle === null && r.saveLabelled && r.lede) || JSON.stringify(r);
});

/* =================================================================== *
 * The final hardening pass: alignment that moves, a desk that can resize,
 * a Home that pages and opens what it finds, a sync that retries itself,
 * and a shell that installs
 * =================================================================== */
ev("alignment moves a block photo on the sheet, not just its box's text-align", () => {
  /* the screen sheet wraps its selector list over lines; the exported sheet keeps
     each rule on one array line — so the two get their own windows */
  const screen = /\.md-media\[data-align="right"\] img[\s\S]{0,320}?margin-left:auto;margin-right:0/.test(CSS);
  const exported = (RAW.match(/'\.md-media\[data-align="right"\] img[\s\S]{0,80}?margin-left:auto;margin-right:0/g) || [])
    .length >= 1 && RAW.includes("'.md-media[data-align=" + '"right"' + "] img");
  return (screen && exported) || JSON.stringify({ screen, exported });
});

ev("Full edit sizes and aligns a photo from the caret's own line", async () => {
  await JA(`
    /* jsdom's Range has no boxes; the paginator's deepest-baseline probe must see
       an empty list, exactly as it would on a zero-height column */
    if (!window.Range.prototype.getClientRects){
      window.Range.prototype.getClientRects = function(){ return []; };
    }
    return true;
  `);
  const r = await JA(`
    showHome();
    await imgPut('p9', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
    const md = "# Layout note\\n\\nline two\\n\\n![pic](gnote-img:p9)\\n\\ntail.";
    NOTES_STORE = { v:1, current:'L1', notes:[{id:'L1',title:'Layout note',content:md,created:1,updated:1}] };
    curNote = NOTES_STORE.notes[0]; lastNotesRaw = JSON.stringify(NOTES_STORE); lsSet(LS_NOTES, lastNotesRaw);
    showEditor();
    const ed = document.getElementById('editor');
    ed.value = md; saveContent(); await flushRender();
    const lineStart = md.indexOf('![pic]');
    ed.setSelectionRange(lineStart, lineStart);
    const opened = openDeskMediaPop();
    const dlgOpen = document.getElementById('media-pop').hasAttribute('open');
    const hinted = DESK_MEDIA ? { size: DESK_MEDIA.size, align: DESK_MEDIA.align, line: DESK_MEDIA.line, video: DESK_MEDIA.video } : null;
    mediaLayoutChoice('size', 'small');
    const afterSize = ed.value;
    mediaLayoutChoice('align', 'right');
    const afterAlign = ed.value;
    await flushRender();
    const fig = document.querySelector('#pages .md-media, #preview-pane .md-media');
    return { opened, dlgOpen, hinted,
             hasSmall: afterSize.indexOf('@@center:small@@') !== -1,
             hasRight: afterAlign.indexOf('@@right:small@@') !== -1,
             lineKept: afterAlign.split('\\n')[4].indexOf('![pic]') === 0,
             figSize: fig && fig.getAttribute('data-size'), figAlign: fig && fig.getAttribute('data-align') };
  `);
  return (r.opened && r.dlgOpen && r.hinted && r.hinted.size === "medium" && r.hinted.line === 4 &&
          r.hinted.video === false && r.hasSmall && r.hasRight && r.lineKept &&
          r.figSize === "small" && r.figAlign === "right") || JSON.stringify(r);
});

ev("the desk's size buttons never write into a stale reading-view wrapper", () => {
  const r = J(`
    const stale = document.createElement('div');
    stale.className = 'media-embed-wrapper image-embed-wrapper md-media';
    stale.setAttribute('data-src-line', '99'); stale.setAttribute('data-src-ref', 'gnote-img:ghost');
    (document.getElementById('read-page') || document.body).appendChild(stale);
    const before = document.getElementById('editor').value;
    mediaLayoutChoice('align', 'left');
    const after = document.getElementById('editor').value;
    stale.remove();
    return { staleTouched: stale.getAttribute('data-align'), editorWrote: after.indexOf('@@left:small@@') !== -1,
             unchanged: before === after };
  `);
  return (r.staleTouched === null && r.editorWrote && !r.unchanged) || JSON.stringify(r);
});

ev("Home pages its rows and offers the rest instead of hiding them", () => {
  const r = J(`
    const notes = [];
    for (let i = 0; i < 40; i++) notes.push({ id:'pg'+i, title:'Page note '+i, content:'body '+i, created:i, updated:i });
    NOTES_STORE = { v:1, current:'pg0', notes }; curNote = notes[0];
    lastNotesRaw = JSON.stringify(NOTES_STORE); lsSet(LS_NOTES, lastNotesRaw);
    saveHome({ folders: [], folderOf: {} });
    homeQuery = ''; homeFolderFilter = ''; homeLimit = HOME_PAGE;
    showHome(); renderHome();
    const first = document.querySelectorAll('#home-recent .row').length;
    const more = document.querySelector('#home-recent .home-more');
    const label = more && more.textContent;
    if (more) more.click();
    const after = document.querySelectorAll('#home-recent .row').length;
    const moreGone = !document.querySelector('#home-recent .home-more');
    renderHome();
    return { first, moreLabel: label || '', after, moreGone, total: notes.length };
  `);
  return (r.first === 30 && /Show 10 more of 40 notes/.test(r.moreLabel) && r.after === 40 && r.moreGone)
    || JSON.stringify(r);
});

ev("searching opens the branch that actually holds the match", async () => {
  const r = await JA(`
    const folders = [ { id:'r1', name:'Root one', order:0, parentId:null },
                      { id:'c1', name:'Child one', order:1, parentId:'r1' },
                      { id:'g1', name:'Deep leaf', order:2, parentId:'c1' } ];
    saveHome({ folders, folderOf: { pg7: 'g1' } });
    HOME_OPEN.clear(); saveHomeTree();
    renderHome();
    const collapsedBefore = document.querySelectorAll('#home-folders .row').length;
    homeQuery = 'page note 7'; homeLimit = HOME_PAGE;
    queueHomeRender(); await new Promise(r => setTimeout(r, 160));
    const titles = [...document.querySelectorAll('#home-folders .row-title')].map(e => e.textContent);
    homeQuery = ''; queueHomeRender(); await new Promise(r => setTimeout(r, 160));
    return { collapsedBefore, titles };
  `);
  return (r.collapsedBefore === 1 && r.titles.includes("Deep leaf") && r.titles.includes("Child one"))
    || JSON.stringify(r);
});

ev("Home's word counts and search haystacks are memoised per note", () => {
  const r = J(`
    NOTE_WORDS_MEMO.clear(); NOTE_HAY_MEMO.clear();
    const n = NOTES_STORE.notes[0];
    const w1 = noteWords(n);
    /* poisoning the cache must change the next answer: a memo that is written but
       never read is not a memo */
    const key = noteMemoKey(n);
    NOTE_WORDS_MEMO.set(key, 12345);
    const w2 = noteWords(n);
    homeMatches(n, 'body');
    NOTE_HAY_MEMO.set(key, 'poisoned haystack');
    const h2 = homeMatches(n, 'poisoned');
    return { w1, w2, wordsReadFromCache: w2 === 12345, hayReadFromCache: h2 === true,
             hayIsLower: (NOTE_HAY_MEMO.get(key) || '').indexOf('BODY') === -1 };
  `);
  return (r.w1 > 0 && r.wordsReadFromCache && r.hayReadFromCache && r.hayIsLower) || JSON.stringify(r);
});

ev("the shell is installable: manifest, real icons, apple tags", async () => {
  const inHtml = RAW.includes('<link rel="manifest" href="manifest.webmanifest">') &&
    RAW.includes('rel="apple-touch-icon"') && RAW.includes('name="apple-mobile-web-app-capable"') &&
    RAW.includes('id="btn-install"');
  const manifest = JSON.parse(await readFile(path.join(ROOT, "manifest.webmanifest"), "utf8"));
  const iconsOk = manifest.icons.length >= 3 &&
    manifest.icons.some(i => i.purpose === "maskable" && i.sizes === "512x512") &&
    manifest.icons.every(i => existsSync(path.join(ROOT, i.src)));
  const sw = await readFile(path.join(ROOT, "sw.js"), "utf8");
  const swOk = /const VERSION = "9"/.test(sw) && sw.includes('"./manifest.webmanifest"') &&
    sw.includes('"./icons/icon-192.png"') && /\/icons\//.test(sw) && /webmanifest\)\$/.test(sw);
  const btn = J(`const b = document.getElementById('btn-install');
    return { exists: !!b, hidden: !!(b && b.hidden), label: b && b.textContent.trim() };`);
  return (inHtml && iconsOk && swOk && btn.exists && btn.hidden && btn.label === "Install")
    || JSON.stringify({ inHtml, iconsOk, swOk, btn });
});

ev("the install button appears only when the browser offers a prompt", () => {
  const r = J(`
    const b = document.getElementById('btn-install');
    const before = b.hidden;
    window.dispatchEvent(new Event('beforeinstallprompt'));
    const shown = !b.hidden && INSTALL_PROMPT !== null;
    window.dispatchEvent(new Event('appinstalled'));
    const after = b.hidden;
    return { before, shown, after };
  `);
  return (r.before && r.shown && r.after) || JSON.stringify(r);
});

ev("a failed push arms its own retry and the heartbeat flushes the queue", async () => {
  const r = await JA(`
    const origPush = cloudPush;
    let calls = 0;
    cloudPush = async () => { calls++; return true; };
    CLOUD_ON = true;
    DIRTY.add('retry-probe');
    clearPushRetry(); pushRetryDelay = PUSH_RETRY_MIN;
    schedulePushRetry();
    const armed = pushRetryTimer !== null;
    const heartbeatFlushes = /startPullHeartbeat[\\s\\S]{0,700}?cloudPush\\(\\)/.test(String(window.eval('startPullHeartbeat.toString()')));
    await new Promise(r => setTimeout(r, 4600));
    cloudPush = origPush;
    const fired = calls;
    clearPushRetry(); DIRTY.delete('retry-probe'); CLOUD_ON = false;
    return { armed, heartbeatFlushes, fired };
  `);
  return (r.armed && r.heartbeatFlushes && r.fired >= 1) || JSON.stringify(r);
});

ev("storage, render and boot failures all leave a readable message", () => {
  const boot = /function reportBootFailure\(err\)\{/.test(RAW) &&
    /try \{\n  applySettingsToControls\(\); applyCSSVars\(\);\n  initNotes\(\)/.test(RAW) &&
    /\} catch\(e\)\{ reportBootFailure\(e\); \}/.test(RAW);
  const decode = RAW.includes('img.decoding = "async"') && !RAW.includes('img.decoding = "sync"');
  const fatal = /class="fatal-error"/.test(RAW) && /reportRenderError/.test(RAW);
  return (boot && decode && fatal) || JSON.stringify({ boot, decode, fatal });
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
