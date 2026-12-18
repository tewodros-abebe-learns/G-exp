  if (homeFolderFilter) notes = notes.filter(n => noteFolder(n.id) === homeFolderFilter);
  const label = $("#home-recent-label");
  if (label){
    label.innerHTML = homeFolderFilter
      ? `Notes in <span class="chip">${escHtml(folderName(homeFolderFilter) || "folder")}<button type="button" data-act="clear-folder" aria-label="Show all notes">✕</button></span>`
      : "Recent notes";
  }
  if (!notes.length){
    recent.innerHTML = `<div class="home-empty">${
      all.length ? "Nothing matches that search." : "No notes yet."
    }</div>`;
  } else {
    recent.innerHTML = notes.slice(0, 30).map(n => {
      const w = noteWords(n), fld = folderName(noteFolder(n.id));
      const meta = [fmtWhen(n.updated), w + (w === 1 ? " word" : " words")].concat(fld ? [fld] : []).join(" · ");
      return rowHtml({
        id: n.id, icon: ICO_NOTE, openAct: "open-note", deleteAct: "del-note", deletable: true,
        title: highlight(String(n.title || "Untitled note").slice(0, 90), q),
        meta: escHtml(meta),
        actions: [{ act:"open-note", label:"Open" }, { act:"full-edit", label:"Full edit" }]
      });
    }).join("");
  }

  /* folders */
  const shownFolders = st.folders.filter(f => !q || f.name.toLowerCase().indexOf(q) !== -1);
  if (!shownFolders.length){
    folders.innerHTML = `<div class="home-empty">${
      st.folders.length ? "No folder matches that search." : "No folders yet."
    }</div>`;
  } else {
    folders.innerHTML = shownFolders.map(f => {
      const count = all.filter(n => noteFolder(n.id) === f.id).length;
      return rowHtml({
        id: f.id, icon: ICO_FOLDER, openAct: "open-folder", deleteAct: "del-folder", deletable: true,
        title: highlight(f.name, q),
        meta: escHtml(count + (count === 1 ? " note" : " notes")),
        actions: [{ act:"open-folder", label:"Open" }, { act:"rename-folder", label:"Rename" }]
      });
    }).join("");
  }
}
function showHome(){
  const v = $("#view-home");
  if (!v) return;
  renderHome();
  v.hidden = false;
  document.documentElement.classList.add("on-home");
}
function showEditor(){
  const v = $("#view-home");
  if (v) v.hidden = true;
  document.documentElement.classList.remove("on-home");
}
function homeIsOpen(){
  const v = $("#view-home");
  return !!(v && !v.hidden);
}
/* Open = the reading experience (Uni.note's default); Full edit = the design studio. */
function openNoteInRead(id){
  const n = homeNotes().find(x => x.id === id);
  if (!n) return false;
  uniCall("switchToNote", id);
  uniCall("renderNotesList");
  openRead();
  return true;
}
function openNoteFromHome(id){
  const n = homeNotes().find(x => x.id === id);
  if (!n) return false;
  showEditor();
  uniCall("switchToNote", id);
  uniCall("renderNotesList");
  return true;
}
function newNoteFromHome(){
  showEditor();
  uniCall("createNote");
  homeFolderFilter && curNote && setNoteFolder(curNote.id, homeFolderFilter);
  renderHome();
}

/* ================= Recently deleted: 30 days, per account =================
   Deleting used to be final. It is not any more: the note is copied into a
   per-account trash before it leaves the library, kept for 30 days, and can be
   put back — with its folder — from Home. The cloud still gets a tombstone, so
   the delete reaches other devices; a restore pushes the note back with
   deleted:false, which revives it everywhere. */
const TRASH_KEY = "cs-studio:trash:v1";
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const TRASH_CAP = 200;
try { ACCOUNT_SCOPED.add(TRASH_KEY); } catch(_){}

function jsonClone(v){
  try { return JSON.parse(JSON.stringify(v)); } catch(_){ return null; }
}
function normalizeTrash(raw){
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
  const now = Date.now(), out = [], seen = new Set();
  list.forEach(e => {
    if (!e || typeof e !== "object" || !e.note || !e.note.id) return;
    const id = String(e.note.id).slice(0, 64);
    if (!id || seen.has(id)) return;
    seen.add(id);
    const at = Number.isFinite(+e.deletedAt) ? +e.deletedAt : now;
    if (now - at > TRASH_RETENTION_MS) return;        // older than 30 days: gone
    if (out.length >= TRASH_CAP) return;
    const note = jsonClone(e.note);
    if (!note) return;
    out.push({ note, deletedAt: at, folder: typeof e.folder === "string" ? e.folder.slice(0, 64) : "" });
  });
  out.sort((a, b) => b.deletedAt - a.deletedAt);
  return out;
}
function readTrash(){
  let raw = null;
  try { raw = JSON.parse(lsGet(TRASH_KEY) || "null"); } catch(_){ raw = null; }
  return normalizeTrash(raw);
}
function writeTrash(list){
  const next = normalizeTrash(list);
  writeLocalValue(TRASH_KEY, JSON.stringify(next));
  return next;
}
function listTrash(){ return readTrash(); }
function addToTrash(note, folder){
  if (!note || !note.id) return readTrash();
  const kept = readTrash().filter(e => String(e.note.id) !== String(note.id));
  const copy = jsonClone(note);
  if (!copy) return kept;
  kept.unshift({ note: copy, deletedAt: Date.now(), folder: typeof folder === "string" ? folder : "" });
  return writeTrash(kept);
}
function takeFromTrash(id){
  const list = readTrash();
  const hit = list.find(e => String(e.note.id) === String(id));
  if (!hit) return null;
  writeTrash(list.filter(e => String(e.note.id) !== String(id)));
  return hit;
}
function removeFromTrash(id){
  writeTrash(readTrash().filter(e => String(e.note.id) !== String(id)));
}
function clearTrash(){ writeTrash([]); }
/* Restoring is a normal write: the note goes back into the library, keeps its
   folder, and is marked dirty so the cloud learns it exists again. An id that
   has been re-used in the meantime gets a fresh id instead of clobbering it. */
function restoreFromTrash(id){
  const hit = takeFromTrash(id);
  if (!hit || !NOTES_STORE) return null;
  let note = hit.note;
  if (NOTES_STORE.notes.some(n => n.id === note.id)){
    note = Object.assign({}, note, { id: uid("n"), title: (note.title || "Untitled note") + " (restored)", updated: Date.now() });
  }
  NOTES_STORE.notes.push(note);
  NOTES_STORE.current = note.id;
  curNote = note;
  if (hit.folder && homeState().folders.some(f => f.id === hit.folder)) setNoteFolder(note.id, hit.folder);
  try { saveNotesStore(); } catch(_){}
  try { renderNotesList(); } catch(_){}
  try { if (typeof editor !== "undefined" && editor) editor.value = String(note.content || ""); } catch(_){}
  try { cloudMarkDirty(note.id); } catch(_){}
  return note;
}
function renderTrashPop(){
  const box = $("#trash-list");
  if (!box) return;
  const items = readTrash();
  const clear = $("#trash-clear");
  if (clear) clear.hidden = items.length === 0;
  box.textContent = "";
  if (!items.length){
    const p = document.createElement("p");
    p.className = "pop-empty";
    p.textContent = "Nothing here. Deleted notes are kept for 30 days.";
    box.appendChild(p);
    return;
  }
  items.forEach(e => {
    const row = document.createElement("div");
    row.className = "pop-item";
    row.style.cursor = "default";
    const days = Math.max(0, Math.ceil((TRASH_RETENTION_MS - (Date.now() - e.deletedAt)) / 86400000));
    const words = (String(e.note.content || "").match(/\S+/g) || []).length;
    const main = document.createElement("span");
    main.style.flex = "1";
    const b = document.createElement("b");
    b.textContent = String(e.note.title || "Untitled note");
    const s = document.createElement("span");
    s.textContent = words + " words · " + days + " days left" + (e.folder ? " · " + (folderName(e.folder) || "folder") : "");
    main.appendChild(b); main.appendChild(s);
    const back = document.createElement("button");
    back.type = "button"; back.className = "btn small"; back.textContent = "Put back";
    back.setAttribute("data-trash-restore", String(e.note.id));
    const gone = document.createElement("button");
    gone.type = "button"; gone.className = "btn small ghost"; gone.textContent = "Delete forever";
    gone.setAttribute("data-trash-purge", String(e.note.id));
    row.appendChild(main); row.appendChild(back); row.appendChild(gone);
    box.appendChild(row);
  });
}
function openTrashPop(){
  renderTrashPop();
  popOpen("trash-pop");
}

/* ================= Folders and reading preferences follow the account =================
   Folders used to live in this browser only, so signing in on a second device
   showed the notes but not the way they were organised. They now travel through
   the per-account state table, merged so that nothing is ever dropped:
   folders are unioned by id, filings by note id, and the newer copy of a name
   wins. Reading preferences take the newer copy outright. */
let HOME_UPDATED = 0;
let READ_UPDATED = 0;
let statePushTimer = null;

function scheduleStatePush(){
  if (typeof CLOUD_ON === "undefined" || !CLOUD_ON) return;
  clearTimeout(statePushTimer);
  statePushTimer = setTimeout(() => { statePush().catch(() => {}); }, 1200);
}
async function statePush(){
  if (!CLOUD_ON || !cloudReady()) return false;
  const rows = [];
  try { rows.push({ key: "home", value: homeState(), updated: HOME_UPDATED || Date.now() }); } catch(_){}
  try { rows.push({ key: "readprefs", value: READ_PREFS, updated: READ_UPDATED || Date.now() }); } catch(_){}
  let ok = true;
  for (const r of rows){
    /* one lane per key: a burst of folder edits cannot interleave two writes */
    const done = await enqueueWrite("state:" + r.key, async () => {
      const { error } = await SB.from("app_state")
        .upsert({ key: r.key, value: r.value, updated: r.updated }, { onConflict: "key" });
      if (error){ handleCloudError(error); return false; }
      return true;
    });
    if (!done) ok = false;
  }
  return ok;
}
function mergeHomeState(local, cloud){
  const base = normalizeHome(local);
  const other = normalizeHome(cloud);
  const folders = base.folders.slice();
  other.folders.forEach(f => {
    const hit = folders.find(x => x.id === f.id);
    if (!hit) folders.push(f);
    else if ((+other.updated || 0) > (+base.updated || 0)) hit.name = f.name;
  });
  /* a filing both sides know about follows the newer side, so un-filing a note
     on this device is not undone by an older copy from the account state */
  const folderOf = (+other.updated || 0) > (+base.updated || 0)
    ? Object.assign({}, base.folderOf, other.folderOf)
    : Object.assign({}, other.folderOf, base.folderOf);
  /* a filing that points at a folder neither side has is dropped, never shown */
  Object.keys(folderOf).forEach(k => { if (!folders.some(f => f.id === folderOf[k])) delete folderOf[k]; });
  return normalizeHome({ folders, folderOf, updated: Math.max(+base.updated || 0, +other.updated || 0) });
}
async function statePull(){
  if (!CLOUD_ON || !cloudReady()) return false;
  const { data, error } = await SB.from("app_state").select("key, value, updated");
  if (error){ handleCloudError(error); return false; }
  const rows = data || [];
  const home = rows.find(r => r.key === "home");
  if (home && home.value){
    if (!rows.length) { /* nothing to do */ }
    const local = homeState();
    const localHas = local.folders.length || Object.keys(local.folderOf || {}).length;
    if (!localHas){
      _homeCache = null; _homeCacheKey = "";
      writeLocalValue(HOME_KEY, JSON.stringify(normalizeHome(home.value)));
      HOME_UPDATED = +home.updated || HOME_UPDATED;
    } else if ((+home.updated || 0) >= (HOME_UPDATED || 0)){
      _homeCache = null; _homeCacheKey = "";
      writeLocalValue(HOME_KEY, JSON.stringify(mergeHomeState(local, home.value)));
      HOME_UPDATED = +home.updated || HOME_UPDATED;
    } else {
      /* this browser is newer: merge so the cloud copy is not lost, then push */
      _homeCache = null; _homeCacheKey = "";
      writeLocalValue(HOME_KEY, JSON.stringify(mergeHomeState(local, home.value)));
      scheduleStatePush();
    }
  } else if (CLOUD_ON){
    scheduleStatePush();               // first device to sign in uploads what it has
  }
  const prefs = rows.find(r => r.key === "readprefs");
  if (prefs && prefs.value && (+prefs.updated || 0) >= (READ_UPDATED || 0)){
    try { saveReadPrefs(prefs.value, true); } catch(_){}
    READ_UPDATED = +prefs.updated || READ_UPDATED;
  }
  try { renderHome(); } catch(_){}
  try { uniCall("renderNotesList"); } catch(_){}
  return true;
}

/* ---------- Read view ---------- */
function readMarkdownToNode(md){
  const errs = [];
  let out = null;
  try { out = renderMarkdown(md, errs); } catch(_){ out = null; }
  if (out && typeof out === "object" && out.nodeType) return out;
  const holder = document.createElement("div");
  holder.innerHTML = String(out == null ? "" : out);
  return holder;
}
/* ================= Pop-ups =================
   Uni.note keeps its toolbar short by moving secondary controls into modals.
   These helpers are the only way a pop-up is opened or closed, so the "is it
   open?" question has one answer everywhere (the dialog's own open attribute),
   which is also what the automated checks read. */
function popOpen(id){
  const dlg = typeof id === "string" ? $(id.charAt(0) === "#" ? id : "#" + id) : id;
  if (!dlg) return null;
  try { if (typeof dlg.showModal === "function" && !dlg.hasAttribute("open")) dlg.showModal(); else dlg.setAttribute("open", ""); }
  catch(_){ try { dlg.setAttribute("open", ""); } catch(__){} }
  document.querySelectorAll('[aria-expanded][data-pop-for]').forEach(b =>
    b.setAttribute("aria-expanded", b.getAttribute("data-pop-for") === dlg.id ? "true" : "false"));
  return dlg;
}
function popClose(id){
  const dlg = typeof id === "string" ? $(id.charAt(0) === "#" ? id : "#" + id) : id;
  if (!dlg) return;
  try { if (typeof dlg.close === "function" && dlg.hasAttribute("open")) dlg.close(); else dlg.removeAttribute("open"); }
  catch(_){ try { dlg.removeAttribute("open"); } catch(__){} }
  document.querySelectorAll('[aria-expanded][data-pop-for]').forEach(b => {
    if (b.getAttribute("data-pop-for") === dlg.id) b.setAttribute("aria-expanded", "false");
  });
}
function popIsOpen(id){
  const dlg = typeof id === "string" ? $(id.charAt(0) === "#" ? id : "#" + id) : id;
  return !!dlg && dlg.hasAttribute("open");
}
function anyPopOpen(){
  return Array.prototype.some.call(document.querySelectorAll("dialog.pop"), d => d.hasAttribute("open"));
}
/* A click on any [data-pop-close] dismisses; a click on the backdrop (the dialog
   element itself, not its card) dismisses too, which is how Uni.note's modals
   behave. */
document.addEventListener("click", e => {
  const btn = e.target.closest && e.target.closest("[data-pop-close]");
  if (btn){ popClose(btn.getAttribute("data-pop-close")); return; }
  const dlg = e.target.closest && e.target.closest("dialog.pop");
  if (dlg && e.target === dlg) popClose(dlg.id);
});
/* Escape closes the topmost pop-up only — the reading view stays open behind it.
   This listener is registered before the reading view's own Escape handler, so
   it wins while a pop-up is on screen. */
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !anyPopOpen()) return;
  const open = Array.prototype.filter.call(document.querySelectorAll("dialog.pop"), d => d.hasAttribute("open"));
  if (open.length){ popClose(open[open.length - 1].id); e.preventDefault(); e.stopImmediatePropagation(); }
});

/* ================= YouTube: the same pipeline Uni.note runs =================
   A video can be written three ways and all three become a real player:
     - [youtube](https://youtu.be/ID)                       the Insert pop-up's form
     - [Any label](https://www.youtube.com/watch?v=ID&t=90s)
     - a bare link on its own line
   extractYouTubeId() also accepts a Shorts URL, an /embed/ URL and a bare
   11-character ID, and keeps a start time when the link carries one. Playlist
   and channel links have no 11-character id, so they stay ordinary links. */
const YT_SIZES = ["small", "medium", "large", "full"];
const YT_ALIGNS = ["left", "center", "right"];
const YT_SIZE_PCT = { small: 35, medium: 65, large: 85, full: 100 };
function ytParseStart(value){
  const raw = String(value == null ? "" : value).trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Math.max(0, parseInt(raw, 10));
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return 0;
  return (parseInt(m[1] || "0", 10) * 3600) + (parseInt(m[2] || "0", 10) * 60) + parseInt(m[3] || "0", 10);
}
function extractYouTubeId(input){
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return null;
  const bare = raw.match(/^([a-zA-Z0-9_-]{11})$/);
  if (bare) return { videoId: bare[1], startTime: 0, url: "https://www.youtube.com/watch?v=" + bare[1] };
  let u;
  try { u = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) ? raw : "https://" + raw); } catch(_){ return null; }
  const host = String(u.hostname || "").toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  if (host !== "youtube.com" && host !== "youtu.be" && host !== "youtube-nocookie.com") return null;
  let videoId = "", start = 0;
  if (host === "youtu.be"){
    videoId = decodeURIComponent(u.pathname.replace(/^\//, "")).split("/")[0];
    start = ytParseStart(u.searchParams.get("t") || u.searchParams.get("start"));
  } else {
    const seg = u.pathname.split("/").filter(Boolean);
    if (seg[0] === "watch") videoId = u.searchParams.get("v") || "";
    else if (seg[0] === "embed" || seg[0] === "shorts" || seg[0] === "live" || seg[0] === "v") videoId = seg[1] || "";
    start = ytParseStart(u.searchParams.get("t") || u.searchParams.get("start"));
  }
  videoId = String(videoId || "").trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;
  return { videoId, startTime: start, url: raw };
}
function ytEmbedSrc(info){
  const q = [];
  if (info && info.startTime) q.push("start=" + info.startTime);
  q.push("rel=0", "modestbranding=1");
  return "https://www.youtube-nocookie.com/embed/" + info.videoId + "?" + q.join("&");
}
function ytWatchUrl(info){
  return "https://www.youtube.com/watch?v=" + info.videoId + (info.startTime ? "&t=" + info.startTime + "s" : "");
}
function gearButton(label, tip){
  const b = document.createElement("button");
  b.type = "button";
  b.className = "media-adjust-trigger";
  b.setAttribute("data-media-gear", "1");
  /* the tooltip says what happens, the accessible name says what it is */
  b.setAttribute("title", tip || "Resize or move this");
  b.setAttribute("aria-label", label);
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/>' +
    '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>';
  return b;
}
function ytPrintCard(info, always){
  const card = document.createElement("div");
  card.className = "yt-print-card" + (always ? " always" : "");
  const b = document.createElement("b");
  b.textContent = "Watch the video";
  const a = document.createElement("a");
  a.className = "yt-print-url";
  a.href = ytWatchUrl(info);
  a.textContent = ytWatchUrl(info);
  const note = document.createElement("span");
  note.className = "yt-print-note";
  note.textContent = info.startTime
    ? "Opens at " + info.startTime + " seconds. A player cannot be printed, so the link is here instead."
    : "A player cannot be printed, so the link is here instead.";
  card.appendChild(b); card.appendChild(a); card.appendChild(note);
  return card;
}
function buildYouTubeWrapper(info, align, size, live){
  const wrap = document.createElement("div");
  wrap.className = "media-embed-wrapper youtube-embed-wrapper md-media";
  wrap.setAttribute("data-media-type", "video");
  wrap.setAttribute("data-video-id", info.videoId);
  wrap.setAttribute("data-raw-url", ytWatchUrl(info));
  wrap.setAttribute("data-yt", info.videoId);
  wrap.setAttribute("data-start", String(info.startTime || 0));
  wrap.setAttribute("data-align", YT_ALIGNS.indexOf(align) >= 0 ? align : "center");
  wrap.setAttribute("data-size", YT_SIZES.indexOf(size) >= 0 ? size : "medium");
  if (live){
    const f = document.createElement("iframe");
    f.src = ytEmbedSrc(info);
    f.title = "YouTube video player";
    f.setAttribute("loading", "lazy");
    f.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
    f.setAttribute("allowfullscreen", "");
    f.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    wrap.appendChild(f);
    wrap.appendChild(gearButton("Adjust video size and alignment", "Resize or move this video"));
  }
  /* the sheet is a print preview: it shows the card that will actually print */
  wrap.appendChild(ytPrintCard(info, !live));
  return wrap;
}
function isReadSurface(root){
  if (!root) return false;
  if (root.id === "read-page" || root.id === "re-preview") return true;
  return !!(root.closest && root.closest(".read-view"));
}
/* Walks a rendered tree and turns every YouTube reference into a player (in the
   reading view) or into the print card (on the sheet). Idempotent: anything
   already inside a wrapper is skipped, so the reading view's second
   postProcess() pass cannot nest players. */
function embedYouTubePlayers(root, live){
  if (!root || !root.querySelectorAll) return 0;
  let made = 0;
  /* A first pass over a detached tree cannot know it is heading for the reading
     view, so it builds the print card only; this upgrades it to a real player
     once the tree is on a reading surface. Running twice is therefore safe. */
  Array.prototype.slice.call(root.querySelectorAll(".youtube-embed-wrapper")).forEach(w => {
    if (!live || w.querySelector("iframe")) return;
    const id = w.getAttribute("data-video-id") || "";
    const info = id ? { videoId: id, startTime: Number(w.getAttribute("data-start")) || 0 } : null;
    if (!info) return;
    const f = document.createElement("iframe");
    f.src = ytEmbedSrc(info);
    f.title = "YouTube video player";
    f.setAttribute("loading", "lazy");
    f.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
    f.setAttribute("allowfullscreen", "");
    f.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    w.insertBefore(f, w.firstChild);
    w.insertBefore(gearButton("Adjust video size and alignment", "Resize or move this video"), f.nextSibling);
    const card = w.querySelector(".yt-print-card");
    if (card) card.classList.remove("always");
    made++;
  });
  const swap = (el, info) => {
    const wrap = buildYouTubeWrapper(info, "", "", live);
    const block = el.parentElement;
    /* "alone" means the block holds nothing but this link — a @@align:size@@
       marker next to it is real text and must survive the swap */
    const blockText = String(block ? block.textContent || "" : "");
    const elText = String(el.textContent || "");
    const at = elText ? blockText.indexOf(elText) : -1;
    const rest = at >= 0 ? blockText.slice(0, at) + blockText.slice(at + elText.length) : blockText;
    const alone = !!block && block.children.length === 1 && !rest.trim()
                  && block.tagName !== "LI" && block.tagName !== "TD" && block.tagName !== "TH"
                  && !block.classList.contains("md-media");
    if (alone && block.parentNode) block.parentNode.replaceChild(wrap, block);
    else if (el.parentNode) el.parentNode.replaceChild(wrap, el);
    made++;
  };
  const MARKER = /@@\s*[a-zA-Z]*\s*(?::\s*[a-zA-Z]*\s*)?@@/;
  Array.prototype.slice.call(root.querySelectorAll("a[href]")).forEach(a => {
    if (a.closest(".media-embed-wrapper") || a.closest(".yt-print-card")) return;
    const href = String(a.getAttribute("href") || "").trim();
    const info = extractYouTubeId(href);
    if (!info) return;                       // playlists and channels stay plain links
    const label = String(a.textContent || "").trim();
    /* Uni.note embeds on three signals only, and so do we: the [youtube](…) /
       [video](…) marker form, a bare link that is alone on its line, and any
       link carrying an @@align:size@@ directive — that directive is an explicit
       instruction about a photo or a player, so the link is media. A link the
       author labelled with their own words stays a link. */
    const isMarkerForm = /^(youtube|video)$/i.test(label);
    const block = a.parentElement;
    const blockText = String(block ? block.textContent || "" : "");
    const at = label ? blockText.indexOf(label) : -1;
    const rest = at >= 0 ? blockText.slice(0, at) + blockText.slice(at + label.length) : blockText;
    const bareAlone = !rest.replace(MARKER, "").trim() && extractYouTubeId(label) !== null
                      && extractYouTubeId(label).videoId === info.videoId;
    if (!isMarkerForm && !bareAlone && !MARKER.test(rest)) return;
    swap(a, info);
  });
  /* a bare URL on its own line that marked left as plain text (no autolink) */
  Array.prototype.slice.call(root.querySelectorAll("p")).forEach(p => {
    if (p.closest(".media-embed-wrapper") || p.querySelector("img,iframe,svg,a")) return;
    const txt = String(p.textContent || "").trim();
    if (!txt || txt.length > 220) return;
    const info = extractYouTubeId(txt.replace(MARKER, "").trim());
    if (info) swap(p, info);
  });
  return made;
}

/* ================= Media layout: size + alignment =================
   The marker in the markdown is the source of truth. A resize therefore writes
   @@align:size@@ back into the text (Uni.note's updateMediaMarker) and lets the
   normal render pipeline redraw — the DOM is never the only copy, so a resize
   survives a reload, an export and a sync to another device. */
let MEDIA_TARGET = null;        // the wrapper the pop-ups are pointing at
function activeTextSurface(){
  const reEd = $("#read-edit"), reTa = $("#re-input");
  if (reEd && !reEd.hidden && reTa) return { kind: "read-edit", el: reTa };
  const rv = $("#view-read");
  if (rv && !rv.hidden && curNote) return { kind: "read-page", el: null };
  const ed = $("#editor");
  if (ed) return { kind: "desk", el: ed };
  return null;
}
function surfaceText(s){
  if (!s) return "";
  if (s.kind === "read-page") return String((curNote && curNote.content) || "");
  return String(s.el.value || "");
}
function setSurfaceText(s, text){
  if (!s) return;
  if (s.kind === "read-page"){
    if (curNote){ curNote.content = text; curNote.updated = Date.now(); }
    /* the desk's textarea is the store's source for the open note, so it has to
       carry the same text — otherwise the save below would write the pre-resize
       copy back over the change */
    try { const ed = $("#editor"); if (ed) ed.value = text; } catch(_){}
    try { saveNotesStore(); } catch(_){}
    try { renderNotesList(); } catch(_){}
    try { renderRead(); } catch(_){}
    return;
  }
  const ta = s.el;
  ta.value = text;
  /* the textarea's own input handler owns the dirty flag, snapshots, autosave
     and re-render — dispatching it keeps every guarantee in one place */
  try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
  if (s.kind === "read-edit"){
    const pv = $("#re-preview");
    if (pv && !pv.hidden){ try { setRawMode(false); } catch(_){} }
  }
}
function mediaLineMatches(line, hint){
  if (!line || !hint || !hint.src) return false;
  return line.indexOf(hint.src) !== -1;
}
function mediaMarker(align, size){
  return "@@" + (YT_ALIGNS.indexOf(align) >= 0 ? align : "center") + ":" +
                (YT_SIZES.indexOf(size) >= 0 ? size : "medium") + "@@";
}
/* Rewrites (or adds) the marker on the line that owns this photo or player.
   Returns the new text, or null when the line could not be found — in which
   case the caller must not pretend the resize was saved. */
function updateMediaMarker(text, hint, align, size){
  if (!hint) return null;
  const lines = String(text == null ? "" : text).split("\n");
  let idx = -1;
  if (Number.isFinite(hint.line) && hint.line >= 0 && hint.line < lines.length
      && mediaLineMatches(lines[hint.line], hint)) idx = hint.line;
  if (idx < 0){ for (let i = 0; i < lines.length; i++){ if (mediaLineMatches(lines[i], hint)){ idx = i; break; } } }
  if (idx < 0) return null;
  const stripped = lines[idx].replace(/@@\s*[a-zA-Z]*\s*(?::\s*[a-zA-Z]*\s*)?@@/g, "").replace(/\s+$/, "");
  lines[idx] = stripped + " " + mediaMarker(align, size);
  return lines.join("\n");
}
/* Which line of the markdown owns this photo or player, and what to look for on
   that line. Both are stamped during render (see stampMediaLines) because an
   image's on-screen src is a data URL that never appears in the text. */
function hintForWrapper(wrap){
  if (!wrap) return null;
  const ref = wrap.getAttribute("data-src-ref") || "";
  const line = Number(wrap.getAttribute("data-src-line"));
  const videoId = wrap.getAttribute("data-video-id") || "";
  const src = ref || videoId;
  if (!src) return null;
  return { videoId, src, line: Number.isFinite(line) ? line : NaN };
}
function mediaKeyOf(wrap){
  if (!wrap) return "";
  const v = wrap.getAttribute("data-video-id");
  if (v) return "yt:" + v;
  const ref = wrap.getAttribute("data-src-ref");
  if (ref) return "ref:" + ref;
  const img = wrap.querySelector("img");
  return img ? "src:" + String(img.getAttribute("src") || "").slice(-48) : "";
}
function findWrapperByKey(key, root){
  if (!key) return null;
  const scope = root || document;
  const all = scope.querySelectorAll ? scope.querySelectorAll(".media-embed-wrapper") : [];
  for (let i = 0; i < all.length; i++) if (mediaKeyOf(all[i]) === key) return all[i];
  return null;
}
/* The media tokens in a markdown source, line by line, in document order. Block
   media keeps its order through marked, so the Nth wrapper in the rendered tree
   belongs to the Nth token here — that is how a photo's gear finds its own line
   without ever comparing data URLs. */
function mediaTokensByLine(md){
  const MARKER = /@@\s*[a-zA-Z]*\s*(?::\s*[a-zA-Z]*\s*)?@@/;
  const target = m => { const inner = /\(([^)]*)\)/.exec(m); return inner ? inner[1] : ""; };
  const out = [];
  String(md == null ? "" : md).split("\n").forEach((line, i) => {
    /* Only what will actually become a wrapper is counted, and in the same order
       the render produces: every image, the [youtube](…) / [video](…) marker
       form, a bare video link alone on its line, and a labelled link only when a
       directive on that line says it is media. Counting a labelled link without
       a directive would shift every later photo onto the wrong line. */
    const tokens = [];
    (line.match(/!\[[^\]]*\]\(([^)]*)\)/g) || []).forEach(m => tokens.push(target(m)));
    (line.match(/\[(?:youtube|video)\]\(([^)]*)\)/gi) || []).forEach(m => {
      const info = extractYouTubeId(target(m));
      if (info) tokens.push(info.videoId);
    });
    if (!tokens.length){
      const bare = extractYouTubeId(line.replace(MARKER, "").trim());
      if (bare) tokens.push(bare.videoId);
      else if (MARKER.test(line)){
        const labelled = (line.match(/\[[^\]]*\]\(([^)]*)\)/g) || [])
          .map(m => extractYouTubeId(target(m))).filter(Boolean);
        if (labelled.length) tokens.push(labelled[0].videoId);
      }
    }
    tokens.forEach(tk => out.push({ line: i, ref: tk }));
  });
  return out;
}
function stampMediaLines(root, md){
  if (!root || !root.querySelectorAll || md == null) return 0;
  const tokens = mediaTokensByLine(md);
  const wraps = root.querySelectorAll(".media-embed-wrapper");
  let n = 0;
  for (let i = 0; i < wraps.length && i < tokens.length; i++){
    wraps[i].setAttribute("data-src-line", String(tokens[i].line));
    if (tokens[i].ref) wraps[i].setAttribute("data-src-ref", String(tokens[i].ref));
    n++;
  }
  return n;
}
function setMediaLayout(wrap, align, size){
  if (!wrap) return false;
  const a = YT_ALIGNS.indexOf(align) >= 0 ? align : (wrap.getAttribute("data-align") || "center");
  const s = YT_SIZES.indexOf(size) >= 0 ? size : (wrap.getAttribute("data-size") || "medium");
  const surface = activeTextSurface(), hint = hintForWrapper(wrap);
  const text = surfaceText(surface);
  /* the element answers immediately, then the markdown is made to agree */
  wrap.setAttribute("data-align", a);
  wrap.setAttribute("data-size", s);
  const key = mediaKeyOf(wrap), scope = wrap.closest("#read-page") || wrap.closest("#re-preview") || wrap.parentNode;
  const next = updateMediaMarker(text, hint, a, s);
  if (next !== null && next !== text){
    setSurfaceText(surface, next);
    /* the re-render replaced every node, so re-select the same media by identity */
    selectMedia(findWrapperByKey(key, scope) || findWrapperByKey(key, document));
    return true;
  }
  /* nothing to write back to (a detached preview, or a line we could not find):
     the wrapper has already changed on screen, and says so honestly */
  selectMedia(wrap);
  return false;
}
function selectMedia(wrap){
  MEDIA_TARGET = (wrap && wrap.classList && wrap.classList.contains("media-embed-wrapper")) ? wrap : null;
  syncMediaUi(MEDIA_TARGET);
  return MEDIA_TARGET;
}
function syncMediaUi(wrap){
  const badge = $("#re-media-badge");
  if (badge){
    if (!wrap) badge.hidden = true;
    else {
      badge.hidden = false;
      const kind = wrap.getAttribute("data-media-type") === "video" ? "Video" : "Photo";
      const pct = YT_SIZE_PCT[wrap.getAttribute("data-size")] || 100;
      const b = badge.querySelector("b");
      if (b) b.textContent = kind + " · " + (wrap.getAttribute("data-align") || "center") + " · " + pct + "%";
    }
  }
  [["#fmt-sizes", "media-size", "data-size"], ["#fmt-aligns", "media-align", "data-align"],
   ["#mp-sizes", "mp-size", "data-size"], ["#mp-aligns", "mp-align", "data-align"],
   ["#yt-sizes", "yt-size", null], ["#yt-aligns", "yt-align", null]].forEach(([sel, attr, from]) => {
    const box = $(sel); if (!box) return;
    const want = (from && wrap) ? wrap.getAttribute(from) : null;
    Array.prototype.forEach.call(box.querySelectorAll("[data-" + attr + "]"), b => {
      if (!want) return;
      b.setAttribute("aria-checked", b.getAttribute("data-" + attr) === want ? "true" : "false");
    });
  });
  const chip = $("#fmt-target");
  if (chip){
    chip.textContent = "";
    const c = document.createElement("span");
    c.className = "pop-chip";
    c.textContent = wrap
      ? (wrap.getAttribute("data-media-type") === "video" ? "Video player" : "Photo") + " — " +
        (YT_SIZE_PCT[wrap.getAttribute("data-size")] || 100) + "% · " + (wrap.getAttribute("data-align") || "center")
      : "Nothing selected — tap the gear on a photo or a player";
    chip.appendChild(c);
  }
  Array.prototype.forEach.call(document.querySelectorAll(".active-media-selected"), el => el.classList.remove("active-media-selected"));
  if (wrap && wrap.classList) wrap.classList.add("active-media-selected");
  const sub = $("#media-pop-sub");
  if (sub) sub.textContent = !wrap ? "Applies to the photo or player you tapped."
    : (wrap.getAttribute("data-media-type") === "video" ? "Applies to the video player you tapped." : "Applies to the photo you tapped.");
}
/* The gear on every photo and player — and a click on the media itself — opens
   the same pop-up: one control surface for both media types. */
document.addEventListener("click", e => {
  const gear = e.target.closest && e.target.closest(".media-adjust-trigger");
  const wrap = gear ? gear.closest(".media-embed-wrapper")
                    : (e.target.closest && e.target.closest(".media-embed-wrapper"));
  if (!wrap || !isReadSurface(wrap)) return;              // the sheet has no controls
  if (!gear && e.target.closest("iframe,a,button,input")) return;
  e.preventDefault();
  selectMedia(wrap);
  popOpen("media-pop");
});
/* Gives every photo in the reading view the same wrapper, gear and size rules a
   video has — that is what makes images resizable exactly like Uni.note's. */
function decorateMedia(root){
  if (!root || !root.querySelectorAll || !isReadSurface(root)) return;
  Array.prototype.forEach.call(root.querySelectorAll(".media-embed-wrapper"), w => {
    if (w.getAttribute("data-media-type") === "video") return;
    w.setAttribute("data-media-type", "image");
    if (!w.classList.contains("image-embed-wrapper")) w.classList.add("image-embed-wrapper");
    if (!w.querySelector("[data-media-gear]")) w.appendChild(gearButton("Adjust photo size and alignment", "Resize or move this photo"));
  });
  Array.prototype.forEach.call(root.querySelectorAll("img"), img => {
    if (img.closest(".media-embed-wrapper") || img.closest(".yt-print-card")) return;
    const host = img.parentElement;
    if (!host || host.tagName === "TD" || host.tagName === "TH" || host.tagName === "LI") return;
    if (host.tagName === "FIGURE" && host.querySelector("figcaption")) return;   // a captioned figure stays as it is
    /* an @@align:size@@ directive already boxed this photo: upgrade that box into
       the Uni.note wrapper instead of nesting a second one inside it. A directive
       next to the picture makes the box an inline span, which cannot carry a
       width, so it is turned into a block here. */
    const boxed = img.closest(".md-media");
    if (boxed){
      boxed.classList.add("media-embed-wrapper", "image-embed-wrapper");
      boxed.setAttribute("data-media-type", "image");
      if (boxed.tagName === "SPAN") boxed.style.display = "block";
      if (!boxed.querySelector("[data-media-gear]")) boxed.appendChild(gearButton("Adjust photo size and alignment", "Resize or move this photo"));
      return;
    }
    /* No size or alignment is invented here: a photo the author gave no
       @@align:size@@ directive to keeps filling the measure exactly as before,
       and the gear is what adds a directive when they want one. */
    const wrap = document.createElement("div");
    wrap.className = "media-embed-wrapper image-embed-wrapper md-media";
    wrap.setAttribute("data-media-type", "image");
    host.insertBefore(wrap, img);
    wrap.appendChild(img);
    wrap.appendChild(gearButton("Adjust photo size and alignment", "Resize or move this photo"));
  });
}


/* @@align:size@@ — attach the directive to the nearest media element and clean the marker */
function findMediaForTextNode(tn){
  const sel = ".media-embed-wrapper, img, .yt-card, [data-yt], a[href*='youtube.com'], a[href*='youtu.be']";
  let node = tn.parentElement;
  for (let guard = 0; node && node.id !== "read-page" && guard < 8; guard++, node = node.parentElement){
    const kids = Array.from(node.children);
    const idx = kids.indexOf(tn.parentElement);
    for (let i = (idx === -1 ? kids.length - 1 : idx - 1); i >= 0; i--){
      if (kids[i].matches && kids[i].matches(sel)) return kids[i];
      const hit = kids[i].querySelector && kids[i].querySelector(sel);
      if (hit) return hit;
    }
    if (node.matches && node.matches(sel)) return node;
    const own = node.querySelector && node.querySelector(sel);
    if (own) return own;
  }
  return null;
}
function wrapMedia(el, align, size){
  if (!el || !el.parentElement) return;
  /* a photo or player that already wears Uni.note's wrapper is sized in place —
     wrapping it again would apply the size twice */
  const existing = el.closest ? el.closest(".media-embed-wrapper") : null;
  if (existing){
    if (align) existing.setAttribute("data-align", align);
    if (size) existing.setAttribute("data-size", size);
    existing.classList.add("md-media");
    return;
  }
  let box = el.closest ? el.closest(".md-media") : null;
  if (!box){
    const block = el.parentElement;
    const only = block && block.children.length === 1 && !String(block.textContent || "").trim();
    if (only && block.tagName !== "LI" && block.tagName !== "TD"){
      box = block;
    } else {
      box = document.createElement("span");
      el.parentElement.insertBefore(box, el);
      box.appendChild(el);
    }
  }
  box.classList.add("md-media");
  if (align) box.setAttribute("data-align", align);
  if (size) box.setAttribute("data-size", size);
}
function applyMediaDirectives(root){
  if (!root) return 0;
  const hits = [];
  try {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let tn;
    while ((tn = walker.nextNode())){
      if (tn.nodeValue && tn.nodeValue.indexOf("@@") !== -1) hits.push(tn);
    }
  } catch(_){ /* no TreeWalker: markers simply stay inert text */ }
  let applied = 0;
  hits.forEach(tn => {
    const re = /@@\s*([a-zA-Z]*)\s*(?::\s*([a-zA-Z]*)\s*)?@@/g;
    const text = tn.nodeValue;
    let m, align = "", size = "";
    while ((m = re.exec(text))){
      const a = String(m[1] || "").toLowerCase(), b = String(m[2] || "").toLowerCase();
      if (/^(left|center|right)$/.test(a)) align = a;
      if (/^(small|medium|large|full)$/.test(b)) size = b;
      else if (/^(small|medium|large|full)$/.test(a)) size = a;
    }
    tn.nodeValue = text.replace(/@@\s*[a-zA-Z]*\s*(?::\s*[a-zA-Z]*\s*)?@@/g, "");
    if (!align && !size) return;
    const target = findMediaForTextNode(tn);
    if (target){ wrapMedia(target, align, size); applied++; }
  });
  root.querySelectorAll("p, div").forEach(p => {
    if (p.classList.contains("md-media")) return;
    if (!String(p.textContent || "").trim() && !p.querySelector("img,svg,iframe,video,a")) p.remove();
  });
  return applied;
}
function renderRead(){
  const page = $("#read-page"), titleEl = $("#read-title");
  if (!page) return;
  const n = curNote;
  if (titleEl) titleEl.textContent = (n && n.title) ? String(n.title) : "Reading";
  page.innerHTML = "";
  if (!n){
    page.innerHTML = '<div class="read-empty">No note is open.<br>Go back and pick a note first.</div>';
    return;
  }
  const src = readMarkdownToNode(String(n.content || ""));
  while (src.firstChild) page.appendChild(src.firstChild);
  /* identical treatment to the sheet, plus the players, wrappers and gears that
     only a reading surface gets (postProcess now runs the directive pass too) */
  try { postProcess(page, String(n.content || "")); } catch(_){}
  applyReadPrefs();
  const sc = $("#read-scroll");
  if (sc) sc.scrollTop = 0;
}
function applyReadPrefs(){
  const v = $("#view-read");
  if (!v) return;
  const def = READ_FONTS[READ_PREFS.font] || READ_FONTS[READ_DEFAULTS.font];
  /* the reading preferences are the single source for the app theme: the chrome,
     the desk and the reading view all follow it */
  APP_THEME = normalizeReadTheme(READ_PREFS.theme);
  try { applyCSSVars(); } catch(_){}
  v.dataset.rdtheme = READ_PREFS.theme;
  v.style.setProperty("--rd-font", "var(" + def.varName + ")");
  v.style.setProperty("--rd-size", READ_PREFS.size + "px");
  v.style.setProperty("--rd-weight", String(READ_PREFS.weight));
  v.style.setProperty("--rd-w", READ_PREFS.width + "px");
  const rpg = $("#read-page");
  if (rpg){ rpg.style.zoom = (READ_PREFS.zoom / 100); rpg.style.textAlign = READ_PREFS.align; }
  const rta = $("#re-input");
  if (rta) rta.style.fontSize = (READ_EDIT_SIZES[READ_PREFS.editSize] || 18) + "px";
  const rpv = $("#re-preview");
  if (rpv){ rpv.style.zoom = (READ_PREFS.zoom / 100); rpv.style.textAlign = READ_PREFS.align; }
  [["re-left","left"],["re-center","center"],["re-right","right"]].forEach(([id, a]) => {
    const b = $("#" + id); if (b) b.setAttribute("aria-pressed", READ_PREFS.align === a ? "true" : "false");
  });
  [["re-s","s"],["re-m","m"],["re-l","l"]].forEach(([id, s]) => {
    const b = $("#" + id); if (b) b.setAttribute("aria-pressed", READ_PREFS.editSize === s ? "true" : "false");
  });
  try { refreshUsageMeter(); } catch(_){}
  const page = $("#read-page");
  if (page) page.classList.toggle("serif", !!def.serif);

  const themes = $("#pf-themes");
  if (themes && !themes.childElementCount){
    themes.innerHTML = READ_THEMES.map(t =>
      `<button class="pf-card" type="button" role="radio" data-theme-id="${t.id}" aria-checked="false">
        <span class="pf-swatch t-${t.id}" aria-hidden="true">Aa</span>
        <span class="pf-name">${escHtml(t.name)}</span><span class="pf-sub">${escHtml(t.sub)}</span>
      </button>`).join("");
  }
  const fonts = $("#pf-fonts");
  if (fonts && !fonts.childElementCount){
    fonts.innerHTML = READ_FONT_ORDER.map(id => {
      const f = READ_FONTS[id];
      return `<button class="pf-card" type="button" role="radio" data-font-id="${id}" aria-checked="false">
        <span class="pf-name" style="font-family:var(${f.varName})">${escHtml(f.name)} — ${escHtml(f.sample)}</span>
        <span class="pf-sub">${escHtml(f.sub)}</span>
      </button>`;
    }).join("");
  }
  if (themes) themes.querySelectorAll("[data-theme-id]").forEach(b =>
    b.setAttribute("aria-checked", b.dataset.themeId === READ_PREFS.theme ? "true" : "false"));
  if (fonts) fonts.querySelectorAll("[data-font-id]").forEach(b =>
    b.setAttribute("aria-checked", b.dataset.fontId === READ_PREFS.font ? "true" : "false"));
  [["pf-size","size","px"],["pf-weight","weight",""],["pf-width","width","px"],["pf-zoom","zoom","%"]].forEach(([id, key, unit]) => {
    const input = $("#" + id), out = $("#" + id + "-val");
    if (input && document.activeElement !== input) input.value = READ_PREFS[key];
    if (out) out.textContent = READ_PREFS[key] + unit;
  });
}
function openRead(){
  const v = $("#view-read");
  if (!v) return;
  if (!curNote){ try { toast("Open a note first"); } catch(_){} return; }
  v.hidden = false;
  closeReadEdit();
  applyReadPrefs();
  renderRead();
  document.documentElement.classList.add("on-read");
  try { $("#btn-read-prefs").focus(); } catch(_){}
}
function closeRead(){
  closeReadEdit();
  const v = $("#view-read");
  if (v) v.hidden = true;
  const p = $("#read-prefs");
  if (p){ p.hidden = true; }
  const t = $("#btn-read-prefs");
  if (t) t.setAttribute("aria-expanded", "false");
  document.documentElement.classList.remove("on-read");
}
function readIsOpen(){
  const v = $("#view-read");
  return !!(v && !v.hidden);
}

/* ---------- folder dialog ---------- */
let folderDlgMode = "create", folderDlgId = "";
function openFolderDlg(mode, id){
  const dlg = $("#folderdlg");
  if (!dlg) return;
  folderDlgMode = mode; folderDlgId = id || "";
  const title = $("#folderdlg-title"), input = $("#folder-name"), ok = $("#folder-ok");
  if (mode === "rename"){
    if (title) title.textContent = "Rename folder";
    if (input) input.value = folderName(id) || "";
    if (ok) ok.textContent = "Save";
  } else {
    if (title) title.textContent = "New folder";
    if (input) input.value = "";
    if (ok) ok.textContent = "Create";
  }
  try { dlg.showModal(); } catch(_){ try { dlg.setAttribute("open",""); } catch(__){} }
  if (input) setTimeout(() => { try { input.focus(); input.select(); } catch(_){} }, 30);
}

/* ---------- wiring ---------- */
function initUniMerge(){
  const readBtn = $("#btn-read");
  if (readBtn && !readBtn.dataset.wired){
    readBtn.dataset.wired = "1";
    readBtn.addEventListener("click", () => openRead());
  }
  const backBtn = $("#btn-read-back"), closeBtn = $("#btn-read-close"), editBtn = $("#btn-read-edit");
  if (backBtn && !backBtn.dataset.wired){
    backBtn.dataset.wired = "1";
    backBtn.addEventListener("click", () => {
      if (readEditOpen()){ closeReadEdit(); renderRead(); } else closeRead();
    });
  }
  if (closeBtn && !closeBtn.dataset.wired){ closeBtn.dataset.wired = "1"; closeBtn.addEventListener("click", () => closeRead()); }
  if (editBtn && !editBtn.dataset.wired){
    editBtn.dataset.wired = "1";
    editBtn.addEventListener("click", () => openReadEdit());
  }
  const prefsBtn = $("#btn-read-prefs"), prefs = $("#read-prefs");
  if (prefsBtn && !prefsBtn.dataset.wired){
    prefsBtn.dataset.wired = "1";
    prefsBtn.addEventListener("click", () => {
      if (!prefs) return;
      prefs.hidden = !prefs.hidden;
      prefsBtn.setAttribute("aria-expanded", prefs.hidden ? "false" : "true");
      if (!prefs.hidden) applyReadPrefs();
    });
  }
  const themes = $("#pf-themes"), fonts = $("#pf-fonts");
  if (themes && !themes.dataset.wired){
    themes.dataset.wired = "1";
    themes.addEventListener("click", e => {
      const b = e.target.closest("[data-theme-id]");
      if (b) saveReadPrefs({ theme: b.dataset.themeId });
    });
  }
  if (fonts && !fonts.dataset.wired){
    fonts.dataset.wired = "1";
    fonts.addEventListener("click", e => {
      const b = e.target.closest("[data-font-id]");
      if (b) saveReadPrefs({ font: b.dataset.fontId });
    });
  }
  [["pf-size","size"],["pf-weight","weight"],["pf-width","width"]].forEach(([id, key]) => {
    const input = $("#" + id);
    if (!input || input.dataset.wired) return;
    input.dataset.wired = "1";
    input.addEventListener("input", () => {
      const patch = {}; patch[key] = Number(input.value);
      saveReadPrefs(patch);
    });
  });

  /* home */
  const homeBtn = $("#btn-home");
  if (homeBtn && !homeBtn.dataset.wired){ homeBtn.dataset.wired = "1"; homeBtn.addEventListener("click", () => showHome()); }
  const enter = $("#btn-home-enter");
  if (enter && !enter.dataset.wired){ enter.dataset.wired = "1"; enter.addEventListener("click", () => showEditor()); }
  const cloudJump = $("#btn-home-cloud");
  if (cloudJump && !cloudJump.dataset.wired){
    cloudJump.dataset.wired = "1";
    cloudJump.addEventListener("click", () => { const b = $("#btn-cloud"); if (b) b.click(); });
  }
  const newNote = $("#btn-home-newnote");
  if (newNote && !newNote.dataset.wired){ newNote.dataset.wired = "1"; newNote.addEventListener("click", () => newNoteFromHome()); }
  const newFolder = $("#btn-home-newfolder");
  if (newFolder && !newFolder.dataset.wired){
    newFolder.dataset.wired = "1";
    newFolder.addEventListener("click", () => openFolderDlg("create", ""));
  }
  const trashBtn = $("#btn-home-trash");
  if (trashBtn && !trashBtn.dataset.wired){
    trashBtn.dataset.wired = "1";
    trashBtn.addEventListener("click", () => openTrashPop());
  }
  const trashList = $("#trash-list");
  if (trashList && !trashList.dataset.wired){
    trashList.dataset.wired = "1";
    trashList.addEventListener("click", e => {
      const back = e.target.closest("[data-trash-restore]");
      const gone = e.target.closest("[data-trash-purge]");
      if (back){
        const note = restoreFromTrash(back.getAttribute("data-trash-restore"));
        if (note){
          try { toast('"' + (note.title || "Untitled note") + '" is back.'); } catch(_){}
          renderHome();
          try { uniCall("renderNotesList"); } catch(_){}
        } else { try { toast("That note could not be put back."); } catch(_){} }
        renderTrashPop();
        return;
      }
      if (gone){
        const id = gone.getAttribute("data-trash-purge");
        homeConfirm("Delete this note forever? This cannot be undone.").then(ok => {
          if (!ok) return;
          removeFromTrash(id);
          renderTrashPop();
        });
      }
    });
  }
  const trashClear = $("#trash-clear");
  if (trashClear && !trashClear.dataset.wired){
    trashClear.dataset.wired = "1";
    trashClear.addEventListener("click", () => {
      homeConfirm("Delete everything in Recently deleted, forever?").then(ok => {
        if (!ok) return;
        clearTrash();
        renderTrashPop();
      });
    });
  }
  const search = $("#home-search");
  if (search && !search.dataset.wired){
    search.dataset.wired = "1";
    search.addEventListener("input", () => { homeQuery = search.value || ""; renderHome(); });
  }
  const clickables = [["home-recent", 1], ["home-folders", 1], ["home-recent-label", 1]];
  clickables.forEach(([id]) => {
    const box = $("#" + id);
    if (!box || box.dataset.wired) return;
    box.dataset.wired = "1";
    const run = act => {
      const el = act.target.closest("[data-act]");
      if (!el) return;
      const a = el.dataset.act, idv = el.dataset.id;
      if (a === "open-note" || a === "read-note"){
        /* a note can be gone by the time it is tapped — deleted here, or deleted
           on another device and pulled in. Say so instead of showing nothing. */
        if (!openNoteInRead(idv)){
          try { toast("That note is not here any more. It may have been deleted on another device."); } catch(_){}
          try { uniCall("renderNotesList"); } catch(_){}
          renderHome();
        }
      }
      else if (a === "full-edit"){
        if (!openNoteFromHome(idv)){
          try { toast("That note is not here any more. It may have been deleted on another device."); } catch(_){}
          try { uniCall("renderNotesList"); } catch(_){}
          renderHome();
        }
      }
      else if (a === "del-note"){
        const n = homeNotes().find(x => x.id === idv);
        homeConfirm('Delete "' + ((n && n.title) || "this note") + '"? It stays in Recently deleted for 30 days.').then(ok => {
          if (!ok) return;
          setNoteFolder(idv, "");
          uniCall("deleteNote", idv);          // copies to Recently deleted, splices, tombstones
          renderHome();
          uniCall("renderNotesList");
          try { toast("Deleted. Put it back from Recently deleted within 30 days."); } catch(_){}
        });
      }
      else if (a === "open-folder"){ homeFolderFilter = idv; homeQuery = ""; if (search) search.value = ""; renderHome(); }
      else if (a === "clear-folder"){ homeFolderFilter = ""; renderHome(); }
      else if (a === "rename-folder"){ openFolderDlg("rename", idv); }
      else if (a === "del-folder"){
        homeConfirm('Delete the folder "' + (folderName(idv) || "") + '"? Its notes are kept.').then(ok => {
          if (!ok) return;
          deleteFolder(idv);
          if (homeFolderFilter === idv) homeFolderFilter = "";
          renderHome();
        });
      }
    };
    box.addEventListener("click", run);
    box.addEventListener("keydown", e => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const el = e.target.closest && e.target.closest("[data-act]");
      if (!el) return;
      e.preventDefault(); el.click();
    });
  });

  const form = $("#folder-form");
  if (form && !form.dataset.wired){
    form.dataset.wired = "1";
    form.addEventListener("submit", e => {
      const btn = e.submitter || document.activeElement;
      const val = btn && btn.value ? btn.value : "cancel";
      if (val !== "ok") return;
      const name = ($("#folder-name") || {}).value || "";
      if (!String(name).trim()){ try { toast("Give the folder a name"); } catch(_){} return; }
      if (folderDlgMode === "rename"){
        renameFolder(folderDlgId, name);
        try { toast("Folder renamed"); } catch(_){}
      } else {
        createFolder(name);
        try { toast("Folder created"); } catch(_){}
      }
      renderHome();
    });
  }

  /* keyboard: "/" focuses search on home, Escape leaves the reading view */
  if (!document.documentElement.dataset.uniKeys){
    document.documentElement.dataset.uniKeys = "1";
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && readIsOpen()){
        if (readEditOpen()){ closeReadEdit(); renderRead(); } else closeRead();
        return;
      }
      const tag = (e.target && e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || (e.target && e.target.isContentEditable);
      if (e.key === "/" && !typing && homeIsOpen()){
        const s = $("#home-search");
        if (s){ e.preventDefault(); s.focus(); }
      }
    });
  }

  /* keep the reading view honest when the note list changes underneath it */
  if (typeof MutationObserver === "function"){
    try {
      new MutationObserver(() => { if (homeIsOpen()) renderHome(); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ["data-profile"] });
    } catch(_){}
  }

  applyReadPrefs();
  /* Owner's rule: opening the URL always lands on Home. Only an explicit
     #editor / #desk hash drops you straight at the design studio. */
  const hash = String(location.hash || "").toLowerCase();
  if (hash === "#editor" || hash === "#desk") showEditor(); else showHome();
}

/* Re-render Home after the notes library changes (create/delete/switch/cloud pull). */
function uniRefresh(){
  try { if (homeIsOpen()) renderHome(); if (readIsOpen()) renderRead(); } catch(_){}
}
try {
  if (typeof MutationObserver === "function"){
    const notesList = $("#notes-list");
    if (notesList) new MutationObserver(() => uniRefresh()).observe(notesList, { childList: true });
  }
} catch(_){}

initUniMerge();

/* =====================================================================================
   Final polish — paper and text colour by hex code, and a wider page-margin range
   -------------------------------------------------------------------------------------
   hexColor() is the single parser for every colour that reaches the sheet: it accepts
   #rgb, #rrggbb, rgb and rrggbb, folds them to lowercase #rrggbb, and returns the
   fallback for anything else so a half-typed code can never blank the page. It is a
   function declaration on purpose — normalizeSettings() runs during boot, long before
   this block executes, and only hoisting makes that safe.
   ===================================================================================== */
function hexColor(value, dflt){
  const s = String(value == null ? "" : value).trim().replace(/^#/, "");
  const m = /^([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s.toLowerCase());
  if (!m) return dflt;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split("").map(c => c + c).join("");
  return "#" + hex;
}
function syncColourControls(){
  if (typeof S !== "object" || !S) return;
  [["sheetbg", S.sheetBg, "#FFFFFF"], ["sheetink", S.sheetInk, "#000000"]].forEach(([key, val, dflt]) => {
    const hex = hexColor(val, dflt).toUpperCase();
    const box = $("#opt-" + key + "-hex");
    /* A box flagged invalid is mid-typing: leave it alone. Any settings change re-runs
       this sync, and clobbering the field would erase the code being typed (and hide
       the fact that it does not parse yet). Leaving the field restores it. */
    if (box && document.activeElement !== box && box.getAttribute("aria-invalid") !== "true"){
      box.value = hex;
    }
    const out = $("#val-" + key);
    if (out) out.textContent = hex;
    const pick = $("#opt-" + key + "-custom");
    if (pick && document.activeElement !== pick) pick.value = hexColor(val, dflt);
    const group = $("#sw-" + key);
    if (group) group.querySelectorAll('.swatch[data-value]').forEach(b =>
      b.setAttribute("aria-pressed", hexColor(b.dataset.value, "") === hexColor(val, "") ? "true" : "false"));
  });
}
function wireColourControls(){
  /* Paper keeps the swatch/picker listeners the desk already had; only its hex box is new.
     Text colour is new all the way down, so all three of its controls are wired here. */
  const hex = $("#opt-sheetbg-hex");
  if (hex && !hex.dataset.wired){
    hex.dataset.wired = "1";
    hex.addEventListener("input", () => {
      const parsed = hexColor(hex.value, null);
      if (!parsed){ hex.setAttribute("aria-invalid", "true"); return; }   // never commit a half-typed code
      hex.removeAttribute("aria-invalid");
      setSettings({ sheetBg: parsed }, false);
    });
    hex.addEventListener("blur", () => {
      hex.removeAttribute("aria-invalid");
      hex.value = hexColor(S.sheetBg, "#FFFFFF").toUpperCase();
    });
    hex.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); hex.blur(); } });
  }
  [["#opt-sheetink-hex", "sheetInk"], ["#opt-sheetink-custom", "sheetInk"]].forEach(([sel, key]) => {
    const el = $(sel);
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";
    el.addEventListener("input", () => {
      const parsed = hexColor(el.value, null);
      if (!parsed){ if (el.classList.contains("hexbox")) el.setAttribute("aria-invalid", "true"); return; }
      el.removeAttribute && el.removeAttribute("aria-invalid");
      const patch = {}; patch[key] = parsed;
      setSettings(patch, false);
    });
    if (el.classList.contains("hexbox")){
      el.addEventListener("blur", () => {
        el.removeAttribute("aria-invalid");
        el.value = hexColor(S[key], "#000000").toUpperCase();
      });
      el.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); el.blur(); } });
    }
  });
  const ink = $("#sw-sheetink");
  if (ink && !ink.dataset.wired){
    ink.dataset.wired = "1";
    ink.addEventListener("click", e => {
      const b = e.target.closest('.swatch[data-value]');
      if (!b) return;
      setSettings({ sheetInk: hexColor(b.dataset.value, S.sheetInk) }, false);
    });
  }
}
wireColourControls();
syncColourControls();

/* =====================================================================================
   Reading view, part two — Uni.note's editor and preference-modal features
   -------------------------------------------------------------------------------------
   Edit opens a Uni.note-style writing surface inside the reading view: undo/redo,
   S/M/L type sizes, three alignments, underline, highlight, a formula wrapper, an
   image picker that stores bytes through the same pipeline as the design studio,
   a YouTube link row, a Raw Markdown / preview toggle and Save. Save writes through
   the desk's own textarea + saveNotesStore(), so multi-tab merging and the cloud
   push behave exactly as they do at the desk.
   The preference panel also gains Uni.note's zoom slider, storage meter, fullscreen
   toggle and the vault / per-note exports.
   ===================================================================================== */
let RE_UNDO = [], RE_REDO = [], RE_DIRTY = false, RE_TYPE_TIMER = null;

function reSnapshot(){
  const ta = $("#re-input"); if (!ta) return;
  if (RE_UNDO[RE_UNDO.length - 1] === ta.value) return;
  RE_UNDO.push(ta.value);
  if (RE_UNDO.length > 60) RE_UNDO.shift();
  RE_REDO.length = 0;
  RE_DIRTY = true;
}
/* RE_UNDO always holds the current value on top, so undo steps back one entry. */
function reUndo(){
  const ta = $("#re-input"); if (!ta || RE_UNDO.length < 2) return;
  RE_REDO.push(RE_UNDO.pop());
  ta.value = RE_UNDO[RE_UNDO.length - 1];
  RE_DIRTY = true;
}
function reRedo(){
  const ta = $("#re-input"); if (!ta || !RE_REDO.length) return;
  const v = RE_REDO.pop();
  RE_UNDO.push(v);
  ta.value = v;
  RE_DIRTY = true;
}
function reWrap(before, after){
  const ta = $("#re-input"); if (!ta) return;
  if (ta.hidden) setRawMode(true);
  reSnapshot();
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  const sel = ta.value.slice(s, e) || "text";
  ta.value = ta.value.slice(0, s) + before + sel + after + ta.value.slice(e);
  ta.selectionStart = s + before.length;
  ta.selectionEnd = s + before.length + sel.length;
  ta.focus();
  RE_DIRTY = true;
}
/* ================= Pop-up wiring: Insert, Layout, Colour, YouTube =================
   One rule for all of them: the pop-up owns the choice, the toolbar stays short,
   and applying a choice writes straight into the markdown and saves. */
const HL_COLORS = ["#fde047", "#a7f3d0", "#bfdbfe", "#fbcfe8", "#fed7aa", "#e9d5ff"];
let YT_DRAFT = null;
let HL_COLOR = HL_COLORS[0];

function insertIntoTextarea(ta, text){
  if (!ta) return;
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  try { ta.selectionStart = ta.selectionEnd = s + text.length; } catch(_){}
  try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
  try { ta.focus(); } catch(_){}
}
/* Inserts at the cursor of whichever writing surface is open: the reading view's
   editor when it is open, otherwise the desk's editor. */
function reInsert(text){
  const reEd = $("#read-edit"), ta = $("#re-input");
  if (reEd && !reEd.hidden && ta){
    if (ta.hidden) setRawMode(true);
    try { reSnapshot(); } catch(_){}
    insertIntoTextarea(ta, text);
    RE_DIRTY = true;
    return;
  }
  const ed = $("#editor");
  if (ed){ insertIntoTextarea(ed, text); return; }
  if (ta){ if (ta.hidden) setRawMode(true); insertIntoTextarea(ta, text); }
}
/* Which media would Uni.note's magic format hit? The line the cursor is on
   first, then the first photo or player in the note. */
function cursorMediaLine(){
  const s = activeTextSurface();
  if (!s) return NaN;
  const text = surfaceText(s);
  const pos = s.el ? (s.el.selectionStart || 0) : text.length;
  return String(text).slice(0, pos).split("\n").length - 1;
}
function detectMediaTarget(){
  if (MEDIA_TARGET && document.contains(MEDIA_TARGET)) return MEDIA_TARGET;
  const scope = $("#read-page") || $("#re-preview") || document;
  const line = cursorMediaLine();
  if (Number.isFinite(line) && scope.querySelector){
    const hit = scope.querySelector('.media-embed-wrapper[data-src-line="' + line + '"]');
    if (hit) return selectMedia(hit);
  }
  const first = scope.querySelector ? scope.querySelector(".media-embed-wrapper") : null;
  return first ? selectMedia(first) : null;
}
function mediaLayoutChoice(attr, value){
  const target = detectMediaTarget();
  if (!target){
    try { toast("Add a photo or a video first — then its size buttons work."); } catch(_){}
    return;
  }
  if (attr === "size") setMediaLayout(target, null, value);
  else setMediaLayout(target, value, null);
}
function openYouTubePop(){
  YT_DRAFT = null;
  const u = $("#yt-url");
  if (u) u.value = "";
  [["#yt-sizes", "yt-size", "medium"], ["#yt-aligns", "yt-align", "center"]].forEach(([sel, attr, dflt]) => {
    const box = $(sel); if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll("[data-" + attr + "]"), b =>
      b.setAttribute("aria-checked", b.getAttribute("data-" + attr) === dflt ? "true" : "false"));
  });
  ytValidate();
  popOpen("re-youtube-pop");
  if (u) setTimeout(() => { try { u.focus(); } catch(_){} }, 0);
}
/* Live validation, exactly like Uni.note's video pop-up: the field turns green
   with a thumbnail when the link resolves, red with plain words when it does not,
   and Insert stays disabled until there is a real video. */
function ytValidate(){
  const u = $("#yt-url"), hint = $("#yt-hint"), thumb = $("#yt-thumb"),
        img = $("#yt-thumb-img"), chips = $("#yt-chips"), ok = $("#yt-insert");
  const raw = u ? String(u.value || "").trim() : "";
  const info = extractYouTubeId(raw);
  YT_DRAFT = info;
  if (thumb) thumb.hidden = !info;
  if (chips) chips.hidden = !info;
  if (ok) ok.disabled = !info;
  if (u){ if (info) u.setAttribute("aria-invalid", "false"); else if (raw) u.setAttribute("aria-invalid", "true"); else u.removeAttribute("aria-invalid"); }
  if (!raw){ if (hint){ hint.textContent = "Paste a watch link, a Short, or an 11-character video ID."; hint.className = "pop-hint"; } return null; }
  if (!info){
    if (hint){ hint.textContent = "That is not a YouTube video. Paste a watch link, a Short, or an 11-character video ID."; hint.className = "pop-hint bad"; }
    return null;
  }
  if (hint){ hint.textContent = "Ready to insert."; hint.className = "pop-hint good"; }
  if (img) img.src = "https://img.youtube.com/vi/" + info.videoId + "/mqdefault.jpg";
  if (chips){
    chips.textContent = "";
    [["Video ID", info.videoId], info.startTime ? ["Starts at", info.startTime + "s"] : ["Plays", "from the start"]]
      .forEach(([k, v]) => {
        const c = document.createElement("span");
        c.className = "pop-chip";
        c.textContent = k + ": " + v;
        chips.appendChild(c);
      });
  }
  return info;
}
function popRadioValue(sel, attr, dflt){
  const box = $(sel);
  if (!box) return dflt;
  const hit = box.querySelector('[data-' + attr + '][aria-checked="true"]');
  return hit ? hit.getAttribute("data-" + attr) : dflt;
}
function insertYouTubeFromPop(){
  const info = YT_DRAFT || ytValidate();
  if (!info){
    const u = $("#yt-url");
    if (u){ u.setAttribute("aria-invalid", "true"); try { u.focus(); } catch(_){} }
    return;
  }
  const size = popRadioValue("#yt-sizes", "yt-size", "medium");
  const align = popRadioValue("#yt-aligns", "yt-align", "center");
  /* the canonical watch URL is what gets written, so the same note renders the
     same player on every device and after every export */
  reInsert("[youtube](" + ytWatchUrl(info) + ") " + mediaMarker(align, size) + "\n");
  popClose("re-youtube-pop");
  try { toast("Video added. Tap its gear to resize it."); } catch(_){}
}
function openColorPop(){
  const box = $("#re-swatches");
  if (box && !box.childElementCount){
    HL_COLORS.concat(["custom"]).forEach(c => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pop-swatch";
      b.setAttribute("data-hl", c);
      if (c !== "custom") b.style.background = c;
      b.setAttribute("aria-label", c === "custom" ? "Your own colour" : "Highlight " + c);
      b.setAttribute("aria-pressed", c === HL_COLOR ? "true" : "false");
      box.appendChild(b);
    });
  }
  if (box) Array.prototype.forEach.call(box.querySelectorAll("[data-hl]"), b =>
    b.setAttribute("aria-pressed", b.getAttribute("data-hl") === HL_COLOR ? "true" : "false"));
  popOpen("re-color-pop");
}
function applyHighlight(){
  const custom = $("#re-color-custom");
  const color = HL_COLOR === "custom" && custom ? custom.value : HL_COLOR;
  reWrap('<mark style="background:' + color + '">', "</mark>");
  popClose("re-color-pop");
}
function removeHighlight(){
  const ta = $("#re-input") && !$("#read-edit").hidden ? $("#re-input") : $("#editor");
  if (!ta) return;
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  const scope = e > s ? [s, e] : (() => {
    const before = ta.value.slice(0, s), after = ta.value.slice(s);
    const ls = before.lastIndexOf("\n") + 1;
    const le = s + (after.indexOf("\n") === -1 ? after.length : after.indexOf("\n"));
    return [ls, le];
  })();
  const picked = ta.value.slice(scope[0], scope[1]);
  const cleaned = picked.replace(/<\/?mark[^>]*>/g, "");
  if (cleaned === picked){ try { toast("Nothing highlighted there yet."); } catch(_){} return; }
  ta.value = ta.value.slice(0, scope[0]) + cleaned + ta.value.slice(scope[1]);
  try { ta.selectionStart = ta.selectionEnd = scope[0] + cleaned.length; } catch(_){}
  try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
  popClose("re-color-pop");
}
function wirePopControls(){
  [["re-insert", () => popOpen("re-insert-pop")],
   ["re-layout", () => { detectMediaTarget(); popOpen("re-format-pop"); }],
   ["re-highlight", () => openColorPop()],
   ["re-youtube", () => { popClose("re-insert-pop"); openYouTubePop(); }],
   ["re-image", () => { popClose("re-insert-pop"); const f = $("#re-file"); if (f) f.click(); }],
   ["re-math", () => { popClose("re-insert-pop"); reWrap("$", "$"); }],
   ["yt-insert", () => insertYouTubeFromPop()],
   ["yt-cancel", () => popClose("re-youtube-pop")],
   ["re-color-ok", () => applyHighlight()],
   ["re-color-none", () => removeHighlight()]
  ].forEach(([id, fn]) => {
    const el = $("#" + id);
    if (!el || el.dataset.popWired) return;
    el.dataset.popWired = "1";
    el.addEventListener("click", fn);
  });
  const u = $("#yt-url");
  if (u && !u.dataset.popWired){
    u.dataset.popWired = "1";
    u.addEventListener("input", () => ytValidate());
    u.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); insertYouTubeFromPop(); } });
  }
  [["#yt-sizes", "yt-size"], ["#yt-aligns", "yt-align"], ["#fmt-sizes", "media-size"], ["#fmt-aligns", "media-align"],
   ["#mp-sizes", "mp-size"], ["#mp-aligns", "mp-align"]].forEach(([sel, attr]) => {
    const box = $(sel);
    if (!box || box.dataset.popWired) return;
    box.dataset.popWired = "1";
    box.addEventListener("click", e => {
      const b = e.target.closest("[data-" + attr + "]");
      if (!b) return;
      Array.prototype.forEach.call(box.querySelectorAll("[data-" + attr + "]"), x =>
        x.setAttribute("aria-checked", x === b ? "true" : "false"));
      const value = b.getAttribute("data-" + attr);
      if (attr.indexOf("size") >= 0) mediaLayoutChoice("size", value);
      else mediaLayoutChoice("align", value);
    });
  });
  const sw = $("#re-swatches");
  if (sw && !sw.dataset.popWired){
    sw.dataset.popWired = "1";
    sw.addEventListener("click", e => {
      const b = e.target.closest("[data-hl]");
      if (!b) return;
      HL_COLOR = b.getAttribute("data-hl");
      if (HL_COLOR === "custom"){ const c = $("#re-color-custom"); if (c) HL_COLOR = c.value; }
      Array.prototype.forEach.call(sw.querySelectorAll("[data-hl]"), x =>
        x.setAttribute("aria-pressed", x === b ? "true" : "false"));
    });
  }
  const cc = $("#re-color-custom");
  if (cc && !cc.dataset.popWired){
    cc.dataset.popWired = "1";
    cc.addEventListener("input", () => { HL_COLOR = cc.value; });
  }
}
try { wirePopControls(); } catch(_){}

function readEditOpen(){ const ed = $("#read-edit"); return !!(ed && !ed.hidden); }
function openReadEdit(){
  const ed = $("#read-edit"), sc = $("#read-scroll"), ta = $("#re-input");
  if (!ed || !ta || !curNote) return;
  ta.value = String(curNote.content || "");
  RE_UNDO = [ta.value]; RE_REDO = []; RE_DIRTY = false;
  ed.hidden = false;
  if (sc) sc.hidden = true;
  setRawMode(true);
  applyReadPrefs();
  ta.focus();
}
function closeReadEdit(){
  const ed = $("#read-edit"), sc = $("#read-scroll");
  if (ed) ed.hidden = true;
  if (sc) sc.hidden = false;
  ["re-insert-pop", "re-format-pop", "re-color-pop", "re-youtube-pop", "media-pop"].forEach(popClose);
  selectMedia(null);
}
function setRawMode(raw){
  const ta = $("#re-input"), pv = $("#re-preview"), btn = $("#re-raw");
  if (!ta || !pv) return;
  if (!raw){
    pv.innerHTML = "";
    const src = readMarkdownToNode(ta.value);
    while (src.firstChild) pv.appendChild(src.firstChild);
    try { postProcess(pv, ta.value); } catch(_){}
    applyReadPrefs();
  }
  ta.hidden = !raw;
  pv.hidden = raw;
  if (btn){
    btn.setAttribute("aria-pressed", raw ? "true" : "false");
    btn.textContent = raw ? "Preview" : "Raw Markdown";
  }
}
function readEditSave(){
  const ta = $("#re-input"); if (!ta || !curNote) return false;
  editor.value = ta.value;          // the desk's textarea stays the single source
  saveNotesStore();                 // merges other tabs, stamps updated, persists
  uniCall("schedulePush");
  uniCall("queueRender");
  RE_UNDO = [ta.value]; RE_REDO = []; RE_DIRTY = false;
  renderRead();
  refreshUsageMeter();
  try { toast("Saved"); } catch(_){}
  return true;
}
function refreshUsageMeter(){
  const val = $("#pf-usage-val"), bar = $("#pf-usage-bar");
  if (!val) return;
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i);
      if (!k || k.indexOf("cs-studio:") !== 0) continue;
      bytes += (k.length + String(localStorage.getItem(k) || "").length) * 2;
    }
  } catch(_){}
  const kb = bytes / 1024;
  val.textContent = (kb >= 1024 ? (kb / 1024).toFixed(2) + " MB"
                                : kb.toFixed(kb < 10 ? 2 : 1) + " KB") + " / 5 MB";
  if (bar) bar.style.width = Math.min(100, (bytes / (5 * 1024 * 1024)) * 100).toFixed(1) + "%";
}
function downloadText(text, name, mime){
  try {
    const blob = new Blob([text], { type: mime || "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch(_){} }, 4000);
    return true;
  } catch(_){ return false; }
}
function slugName(s, dflt){
  const s2 = String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s2 || dflt;
}
function exportVault(){
  const payload = { app:"G/note.", kind:"vault", exported:new Date().toISOString(),
    notes:(NOTES_STORE && NOTES_STORE.notes) || [], folders:homeState().folders };
  return downloadText(JSON.stringify(payload, null, 2), "gnote-vault.json", "application/json");
}
function exportNoteMd(){
  if (!curNote) return false;
  return downloadText(String(curNote.content || ""), slugName(curNote.title, "note") + ".md", "text/markdown");
}
function exportNoteJson(){
  if (!curNote) return false;
  return downloadText(JSON.stringify(curNote, null, 2), slugName(curNote.title, "note") + ".json", "application/json");
}
function toggleFullscreen(){
  try {
    const d = document;
    if (d.fullscreenElement){ if (d.exitFullscreen) return !!d.exitFullscreen(); }
    else if (d.documentElement && d.documentElement.requestFullscreen) return !!d.documentElement.requestFullscreen();
  } catch(_){}
  return false;
}
function wireReadExtras(){
  [["re-undo", () => reUndo()], ["re-redo", () => reRedo()],
   ["re-s", () => saveReadPrefs({ editSize:"s" })], ["re-m", () => saveReadPrefs({ editSize:"m" })], ["re-l", () => saveReadPrefs({ editSize:"l" })],
   ["re-left", () => saveReadPrefs({ align:"left" })], ["re-center", () => saveReadPrefs({ align:"center" })], ["re-right", () => saveReadPrefs({ align:"right" })],
   ["re-underline", () => reWrap("<u>", "</u>")],
   /* highlight, formula, photo and video now live in the Insert and Colour
      pop-ups — see wirePopControls(), bound once at start-up */
   ["re-raw", () => setRawMode($("#re-input") ? $("#re-input").hidden : true)],
   ["re-save", () => readEditSave()],
   ["pf-fullscreen", () => toggleFullscreen()],
   ["pf-vault", () => exportVault()],
   ["pf-md", () => exportNoteMd()],
   ["pf-json", () => exportNoteJson()],
   ["pf-desk", () => { closeRead(); showEditor(); }]
  ].forEach(([id, fn]) => {
    const el = $("#" + id);
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";
    el.addEventListener("click", fn);
  });
  const ta = $("#re-input");
  if (ta && !ta.dataset.wired){
    ta.dataset.wired = "1";
    ta.addEventListener("input", () => {
      RE_DIRTY = true;
      clearTimeout(RE_TYPE_TIMER);
      RE_TYPE_TIMER = setTimeout(() => reSnapshot(), 700);
    });
  }
  const file = $("#re-file");
  if (file && !file.dataset.wired){
    file.dataset.wired = "1";
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      file.value = "";
      if (!f.type || f.type.indexOf("image/") !== 0){ try { toast("That file is not an image."); } catch(_){} return; }
      try {
        try { askPersistentStorage(); } catch(_){}
        let url = await fileToDataURL(f);
        if (typeof url !== "string" || url.indexOf("data:") !== 0) throw new Error("no image data");
        try { url = await fitImageData(url, f.type || ""); } catch(_){}
        const alt = String(f.name || "image").replace(/\.[^.]+$/, "").replace(/[\[\]]/g, "");
        await IMG_READY;
        /* base64 becomes a stored short tag exactly as it does at the desk */
        let md = String.fromCharCode(10,10) + "![" + alt + "](" + url + ")" + String.fromCharCode(10,10);
        try { md = await extractInlineImages(md); } catch(_){}
        reInsert(md);
        try { toast("Image added"); } catch(_){}
      } catch(_){
        try { toast("That image could not be read."); } catch(_){}
      }
    });
  }
}
wireReadExtras();
