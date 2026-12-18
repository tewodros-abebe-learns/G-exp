
"use strict";
/* ================================================================
   G/note.
   Pipeline:  protect code+math → Marked (GFM) → DOMPurify →
              restore code, render math with KaTeX →
              post-process (figures/tables/links) →
              deterministic pagination into A4 pages × N columns →
              browser Print-to-PDF (@page, vector text/math/links)
   Measured from the reference GPAI PDF: Liberation Serif 6.5pt,
   A4, 10mm margins, 3 columns, ≈4.8mm gutters, KaTeX math.
   ================================================================ */
const $ = s => document.querySelector(s);
const editor = $("#editor"), pagesEl = $("#pages");
const LS_CONTENT = "cs-studio:content:v1", LS_SETTINGS = "cs-studio:settings:v1";
let renderErrors = [];
let repaginateQueued = false;
let storageWarningShown = false;

function lsGet(key){
  try { return localStorage.getItem(nsKey(key)); } catch(e) { return null; }
}
/* Autosave failures must never be silent: the old code said "Saved in this
   browser" no matter what, so a full storage quota could lose a whole note on
   the next refresh. The truth now lives in the footer and stays there. */
let saveFailed = false;
let lastWrittenValue = null;   // what this tab last persisted to the content mirror
function setSaveState(ok){
  if (saveFailed === !ok) return;
  saveFailed = !ok;
  const dot = document.getElementById("save-dot"), label = document.getElementById("save-state");
  if (dot) dot.classList.toggle("bad", !ok);
  if (label){
    label.textContent = ok
      ? "Saved in this browser"
      : "NOT saved — browser storage is full or blocked. Use Save .md to keep a copy.";
    label.classList.toggle("bad", !ok);
  }
  if (!ok) setTimeout(() => { try { toast("Autosave unavailable (storage full or blocked). Use Save .md to keep a copy."); } catch(_){} }, 0);
}
/* ================= Writing to this browser, robustly =================
   Three guarantees, borrowed from Uni.note's local persistence layer:

   1. A write that fails is NOT lost. The value stays in memory and is retried
      the next time any write succeeds, when the tab becomes visible again and
      when the connection returns.
   2. A failure is never silent: the reader is told, in plain words, that the
      latest changes live in this tab only and should be exported.
   3. Writes to the same key are serialised, so two overlapping saves (a rename
      while an autosave is in flight, a restore during a sync) cannot interleave
      and leave half of each. */
const PENDING_WRITES = new Map();          // key -> the value that could not be stored
const WRITE_LANES = new Map();             // key -> the promise lane that owns it
const STORAGE_LISTENERS = [];
const STORAGE_WARNING = "Browser storage is unavailable or full. Latest changes remain in this tab only. Export a backup before closing or reloading.";
let lastStorageWarning = 0;

function subscribeStorageWarnings(fn){
  if (typeof fn === "function") STORAGE_LISTENERS.push(fn);
}
function reportStorageFailure(msg){
  const text = msg || STORAGE_WARNING;
  const now = Date.now();
  if (now - lastStorageWarning > 20000){
    lastStorageWarning = now;
    try { toast(text); } catch(_){}
  }
  STORAGE_LISTENERS.slice().forEach(fn => { try { fn(text); } catch(_){} });
}
function writeLocalValue(key, value){
  try {
    localStorage.setItem(nsKey(key), value);
    const wasPending = PENDING_WRITES.delete(key);
    retryPendingWrites();
    if (wasPending && !PENDING_WRITES.size) setSaveState(true);
    return true;
  } catch(e){
    PENDING_WRITES.set(key, value);         // kept in memory: a retry can still land it
    reportStorageFailure();
    return false;
  }
}
function retryPendingWrites(){
  if (!PENDING_WRITES.size) return 0;
  let landed = 0;
  Array.from(PENDING_WRITES.keys()).forEach(k => {
    const v = PENDING_WRITES.get(k);
    try { localStorage.setItem(nsKey(k), v); PENDING_WRITES.delete(k); landed++; } catch(_){}
  });
  if (landed && !PENDING_WRITES.size){
    try { setSaveState(true); } catch(_){}
    try { toast("Saved again — browser storage has room now."); } catch(_){}
  }
  return landed;
}
function hasPendingLocalWrites(){ return PENDING_WRITES.size > 0; }
/* Every key this app owns: what is on disk plus what is only in memory, so an
   export or a diagnosis can see a value that failed to persist. */
function listLocalKeys(){
  const keys = new Set();
  try { for (let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if (k) keys.add(k); } } catch(_){}
  PENDING_WRITES.forEach((v, k) => { try { keys.add(nsKey(k)); } catch(_){ keys.add(k); } });
  return Array.from(keys);
}
/* One lane per key. A rejected task must never wedge the lane, and a lane is
   only released when its task settles — never by a timer. */
function enqueueWrite(key, task){
  const lane = String(key);
  const prev = WRITE_LANES.get(lane) || Promise.resolve();
  const run = prev.then(() => task(), () => task());
  WRITE_LANES.set(lane, run.then(() => {}, () => {}));
  return run;
}
/* Synchronous on purpose: callers test the return value to know whether the
   bytes really landed (the mirror's "unsaved edits" invariant, the notes store's
   last-written copy). Ordering comes free — localStorage.setItem cannot
   interleave — while the retry lane lives inside writeLocalValue(). */
function lsSet(key, value, warnOnFailure = false){
  const ok = writeLocalValue(key, value);
  if (warnOnFailure) setSaveState(ok);
  return ok;
}
/* The mirror used to be one bare string for the whole app, so a second tab
   sitting on a different note looked "newer" and bled its text across. It now
   carries the id of the note it belongs to; a plain string from an older build
   is still read (and rewritten in the new shape on first save). */
const MIRROR_V = 1;
function writeMirror(text){
  const payload = JSON.stringify({ v: MIRROR_V, id: (curNote && curNote.id) || "", text: String(text == null ? "" : text) });
  const ok = lsSet(LS_CONTENT, payload, true);
  /* Keep the "does this tab have unsaved edits?" invariant in exactly one place.
     Every caller mirrors the text that is now in the editor, so a *successful*
     write means this tab is clean. Without this, switching or creating a note
     left lastWrittenValue pointing at the previous note's text: the tab looked
     dirty, so onForeignMirror/onForeignNotes refused the other tab's changes
     ("your unsaved edits will overwrite it") instead of adopting them, and two
     tabs could stop converging. Only set on success — a full quota must still
     report the tab as unsaved. */
  if (ok) lastWrittenValue = editor.value;
  return ok;
}
function readMirror(){
  const raw = lsGet(LS_CONTENT);
  if (raw === null) return null;
  if (raw.charAt(0) === "{"){
    let parsed = null, threw = false;
    try { parsed = JSON.parse(raw); } catch(_) { threw = true; }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)){
      if (parsed.v === MIRROR_V && typeof parsed.text === "string"){
        return { id: typeof parsed.id === "string" ? parsed.id : "", text: parsed.text, legacy: false };
      }
      /* Envelope-shaped but invalid — a torn write, or something else wrote this
         key. Never adopt its JSON as note text; the notes store still has the
         real content. (A note that is itself a JSON object has no v/text keys
         and falls through to the legacy branch below.) */
      if ("v" in parsed || "text" in parsed || "id" in parsed) return null;
      return { id: "", text: raw, legacy: true };
    }
    if (threw && /"v"\s*:|"text"\s*:/.test(raw.slice(0, 200))) return null;   // half-written envelope
  }
  return { id: "", text: raw, legacy: true };   // pre-envelope mirror: belongs to whatever note is open
}
function saveContent(){
  const ok = writeMirror(editor.value);   // immediate mirror — a refresh can never lose typed work
  if (ok) lastWrittenValue = editor.value;
  scheduleNotesSave();                    // the notes library write is throttled + flushed on hide
  return ok;
}

/* ---------------- notes library (no account, no server) ----------------
   Current note content mirrors `cs-studio:content:v1` (kept for old saves),
   the library itself lives in `cs-studio:notes:v1`, undo/redo in
   `cs-studio:history:v1`. Everything is plain localStorage = synchronous,
   so nothing is ever pending when the tab reloads or the browser closes. */
const LS_NOTES = "cs-studio:notes:v1", LS_HISTORY = "cs-studio:history:v1", LS_IMAGES = "cs-studio:images:v1";

/* ---------------- profiles: whose work is this browser showing? ----------------
   These four keys used to be one shared set for the whole browser. That was safe
   across tabs but not across accounts: sign out of one Google account, sign into
   another on the same machine, and the second person booted straight into the
   first person's notes — and the next autosave would have uploaded them into the
   wrong account. So every account-scoped key now carries a namespace suffix.

   PROFILE is "" for the signed-out profile, which maps to the historical bare
   key — an upgrade therefore adopts whatever is already stored with no migration
   and no risk. Design settings, dark mode and panel state deliberately stay
   per-browser (they are device preferences, not work), which is also why the
   first-paint script at the top of <body> needs no change. */
const PROFILE_KEY = "cs-studio:profile";
const ACCOUNT_SCOPED = new Set([LS_CONTENT, LS_NOTES, LS_HISTORY, LS_IMAGES]);
/* the reading theme and typography belong to the person, not to the browser */
try { ACCOUNT_SCOPED.add("cs-studio:readprefs:v1"); } catch(_){}
let PROFILE = "";
try { PROFILE = String(localStorage.getItem(PROFILE_KEY) || ""); } catch(_){ PROFILE = ""; }
function nsKey(key){
  /* defensive: if this is ever reached before the block above has run, fall back
     to the bare key rather than throwing inside a storage read */
  try { return (PROFILE && ACCOUNT_SCOPED.has(key)) ? key + "::" + PROFILE : key; }
  catch(_){ return key; }
}
function setProfile(id){
  PROFILE = String(id || "");
  try {
    if (PROFILE) localStorage.setItem(PROFILE_KEY, PROFILE);
    else localStorage.removeItem(PROFILE_KEY);
  } catch(_){}
}
const HIST_MAX = 3;               // up to 3 undo steps and 3 redo steps, persisted
let NOTES_STORE = null;           // {v:1,current:noteId,notes:[{id,title,content,created,updated}]}
let curNote = null;               // the open note object (a reference inside NOTES_STORE)
let notesSaveTimer = null;
let HIST_STORE = {};              // noteId -> {undo:[...], redo:[...]}
let burstTimer = null;            // coalesces a typing burst into one undo step
let committedBase = "";           // content of the last committed undo checkpoint

function uid(prefix){ return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function deriveTitle(text){
  const m = /^#{1,3}\s+(.+)$/m.exec(text || "");
  let t = (m ? m[1] : (String(text || "").split("\n").find(l => l.trim()) || "")).trim();
  t = t.replace(/[*_`$\\]/g, "").replace(/\s+/g, " ").slice(0, 80);
  return t || "Untitled note";
}
function makeNote(title, content){
  return { id: uid("n"), title: String(title || "Untitled note").slice(0, 120), content: String(content || ""), created: Date.now(), updated: Date.now() };
}
function parseNotesStore(raw){
  try {
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.notes)) return null;
    const notes = parsed.notes
      .filter(n => n && typeof n === "object" && typeof n.id === "string" && typeof n.content === "string")
      .map(n => ({
        id: n.id,
        title: (typeof n.title === "string" && n.title.trim()) ? n.title.slice(0, 120) : deriveTitle(n.content),
        content: n.content,
        created: Number.isFinite(+n.created) ? +n.created : Date.now(),
        updated: Number.isFinite(+n.updated) ? +n.updated : Date.now()
      }));
    if (!notes.length) return null;
    let current = typeof parsed.current === "string" ? parsed.current : notes[0].id;
    if (!notes.some(n => n.id === current)) current = notes[0].id;
    return { v: 1, current, notes };
  } catch(e){ return null; }
}
function loadNotesStore(){ return parseNotesStore(lsGet(LS_NOTES)); }

/* Fold another tab's library into ours instead of replacing it. Notes that only
   exist over there are kept (so saving here cannot delete them) and, for notes
   this tab is not editing, the newer copy wins. The object for the note that is
   open here is mutated in place, so `curNote` and the editor stay in sync. */
function mergeNotesStore(local, remote){
  if (!local) return remote;
  if (!remote) return local;
  const byId = new Map(local.notes.map(n => [n.id, n]));
  remote.notes.forEach(r => {
    const mine = byId.get(r.id);
    if (!mine){ local.notes.push(r); byId.set(r.id, r); return; }
    const editingHere = curNote && r.id === curNote.id;
    if (!editingHere && (r.updated || 0) > (mine.updated || 0)) Object.assign(mine, r);
  });
  if (!local.notes.length) return local;
  if (!local.notes.some(n => n.id === local.current)) local.current = local.notes[0].id;
  return local;
}
let lastNotesRaw = null;      // what we last read or wrote, to spot a foreign write
function saveNotesStore(){
  if (!NOTES_STORE) return;
  const editingId = curNote && curNote.id;
  if (curNote) { curNote.content = editor.value; curNote.updated = Date.now(); }
  /* another tab may have written while this one was typing: merge before writing,
     so a save can never drop a note that only exists in the other tab */
  const disk = lsGet(LS_NOTES);
  if (disk && disk !== lastNotesRaw){
    const remote = parseNotesStore(disk);
    if (remote){
      NOTES_STORE = mergeNotesStore(NOTES_STORE, remote);
      /* stay on the note being edited, not whatever the other tab had open */
      curNote = NOTES_STORE.notes.find(n => n.id === editingId) ||
                NOTES_STORE.notes.find(n => n.id === NOTES_STORE.current) || curNote;
      if (curNote) NOTES_STORE.current = curNote.id;
      HIST_STORE = pruneHistory(HIST_STORE, NOTES_STORE);
    }
  }
  const out = JSON.stringify(NOTES_STORE);
  if (out === lastNotesRaw) return;
  if (lsSet(LS_NOTES, out, true)){
    lastNotesRaw = out;
    /* the local write is the source of truth; the cloud is told afterwards and
       never blocks it. No-op when signed out. */
    try { cloudMarkDirty(curNote && curNote.id); } catch(_){}
  }
}
function scheduleNotesSave(){
  if (notesSaveTimer) return;
  notesSaveTimer = setTimeout(() => { notesSaveTimer = null; saveNotesStore(); }, 350);
}
function flushNotesSave(){
  if (notesSaveTimer){ clearTimeout(notesSaveTimer); notesSaveTimer = null; }
  saveNotesStore();
}
function initNotes(){
  NOTES_STORE = loadNotesStore();
  lastNotesRaw = lsGet(LS_NOTES);
  const mirror = readMirror();              // immediate mirror is the freshest copy of the open note
  if (!NOTES_STORE){
    const note = makeNote(deriveTitle(mirror ? mirror.text : SAMPLE), mirror ? mirror.text : SAMPLE);
    NOTES_STORE = { v: 1, current: note.id, notes: [note] };
  }
  curNote = NOTES_STORE.notes.find(n => n.id === NOTES_STORE.current) || NOTES_STORE.notes[0];
  NOTES_STORE.current = curNote.id;
  /* only trust the mirror for the note it says it belongs to (a legacy bare
     string belongs to whichever note is open) */
  const mirrorFits = !!mirror && (mirror.legacy || !mirror.id || mirror.id === curNote.id);
  if (mirrorFits && mirror.text !== curNote.content){ curNote.content = mirror.text; curNote.updated = Date.now(); }
  editor.value = curNote.content;
  writeMirror(curNote.content);            // (re)establish the mirror for *this* note
  saveNotesStore();
  const titleEl = $("#note-title"); if (titleEl) titleEl.value = curNote.title;
}
function switchToNote(id){
  const note = NOTES_STORE ? NOTES_STORE.notes.find(n => n.id === id) : null;
  if (!note){
    /* the id is stale (deleted here or on another device): stay on a real note
       rather than showing an editor with nothing behind it */
    try { toast("That note is not here any more."); } catch(_){}
    if (homeIsOpen()) renderHome();
    return;
  }
  if (note === curNote) return;
  commitPendingEdit(); flushNotesSave(); persistHistory();
  curNote = note; NOTES_STORE.current = note.id;
  editor.value = note.content; committedBase = note.content;
  const titleEl = $("#note-title"); if (titleEl) titleEl.value = note.title;
  writeMirror(note.content); saveNotesStore();
  updateHistUI(); renderNow().catch(reportRenderError);
}
function createNote(){
  commitPendingEdit(); flushNotesSave();
  const note = makeNote("Untitled note", "");
  NOTES_STORE.notes.push(note);
  curNote = note; NOTES_STORE.current = note.id;
  editor.value = ""; committedBase = "";
  const titleEl = $("#note-title"); if (titleEl) titleEl.value = note.title;
  writeMirror(""); saveNotesStore();
  updateHistUI(); renderNow().catch(reportRenderError);
  return note;
}
function deleteNote(id){
  if (!NOTES_STORE) return;
  const idx = NOTES_STORE.notes.findIndex(n => n.id === id);
  if (idx < 0) return;
  /* the copy goes to Recently deleted BEFORE the note leaves the library, so a
     mistaken delete can always be undone from Home for the next 30 days */
  try { addToTrash(NOTES_STORE.notes[idx], noteFolder(id)); } catch(_){}
  NOTES_STORE.notes.splice(idx, 1);
  if (id === (curNote && curNote.id)){
    if (NOTES_STORE.notes.length) switchToNote(NOTES_STORE.notes[Math.max(0, idx - 1)].id);
    else createNote();
  }
  delete HIST_STORE[id];   // after any switch, so no orphan entry is re-created
  try { cloudMarkDeleted(id); } catch(_){}   // tombstone, so the delete reaches other devices
  saveNotesStore(); persistHistory();
}
function renameCurrent(raw){
  const t = String(raw || "").trim().slice(0, 120);
  const el = $("#note-title");
  if (!t || !curNote){ if (el && curNote) el.value = curNote.title; return; }
  if (t === curNote.title) return;
  curNote.title = t; saveNotesStore(); renderNotesList();
}
function safeFileName(name){
  /* This string becomes the PDF's file name in two ways: the browser reads it
     from document.title for print-to-PDF, and Share uses it for the download.
     So it must survive an OS file system: no path characters, no control or
     bidi-override characters (they can make a name look like a different file),
     no zero-width joiners, no trailing dots/spaces, and never half of an emoji
     at the cut point — a lone surrogate makes some file systems write a name
     like "…\uFFFD" or refuse the file outright. */
  let s = String(name == null ? "" : name)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")         // C0/C1 controls
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "") // bidi + zero width
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "")
    .slice(0, 80);
  if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1);      // never split a surrogate pair
  return s.trim();
}

/* ---------------- undo / redo (3 steps each way, survives reloads) ---------------- */
function loadHistoryStore(){
  try {
    const parsed = JSON.parse(lsGet(LS_HISTORY) || "null");
    if (!parsed || typeof parsed !== "object" || !parsed.notes || typeof parsed.notes !== "object") return {};
    const clean = arr => Array.isArray(arr) ? arr.filter(x => typeof x === "string").slice(-HIST_MAX) : [];
    const out = {};
    Object.entries(parsed.notes).forEach(([id, h]) => {
      if (typeof id === "string" && h && typeof h === "object") out[id] = { undo: clean(h.undo), redo: clean(h.redo) };
    });
    return out;
  } catch(e){ return {}; }
}
function histFor(id){ if (!HIST_STORE[id]) HIST_STORE[id] = { undo: [], redo: [] }; return HIST_STORE[id]; }
/* Undo history for notes that no longer exist is dead weight — it used to be
   written back on every save, so deleting notes quietly filled the quota. */
function pruneHistory(store, notes){
  const alive = new Set(((notes && notes.notes) || []).map(n => n.id));
  Object.keys(store).forEach(id => { if (!alive.has(id)) delete store[id]; });
  return store;
}
let lastHistRaw = null;      // skip the write (and its quota churn) when nothing changed
function persistHistory(){
  if (NOTES_STORE) pruneHistory(HIST_STORE, NOTES_STORE);
  const build = () => JSON.stringify({ v: 1, notes: HIST_STORE });
  let raw = build(), guard = 0;
  // Undo history must never be the thing that fills the quota: trim oldest
  // steps (redo first) until it fits, then write silently.
  while (raw.length > 2400000 && guard++ < 80){
    let target = null, best = 0;
    Object.values(HIST_STORE).forEach(h => ["redo", "undo"].forEach(k => {
      if (h[k].length > best){ best = h[k].length; target = h[k]; }
    }));
    if (!target || target.length < 1) break;
    target.shift();
    raw = build();
  }
  if (raw === lastHistRaw) return;
  if (lsSet(LS_HISTORY, raw, false)) lastHistRaw = raw;
  else console.warn("G/note.: undo history kept in memory only (storage full).");
}
function updateHistUI(){
  const h = curNote ? histFor(curNote.id) : { undo: [], redo: [] };
  const u = $("#btn-undo"), r = $("#btn-redo");
  if (u) u.disabled = !h.undo.length;
  if (r) r.disabled = !h.redo.length;
}
function doPush(snap){
  if (!curNote) return;
  const h = histFor(curNote.id);
  h.undo.push(snap);
  while (h.undo.length > HIST_MAX) h.undo.shift();
  h.redo.length = 0;               // a new edit invalidates the redo branch
  persistHistory(); updateHistUI();
}
function sealBurst(){
  if (editor.value !== committedBase){
    const snap = committedBase;
    committedBase = editor.value;
    doPush(snap);
  }
}
function commitPendingEdit(){
  if (burstTimer){ clearTimeout(burstTimer); burstTimer = null; }
  sealBurst();
}
function histNoteInput(){
  clearTimeout(burstTimer);
  burstTimer = setTimeout(() => { burstTimer = null; sealBurst(); }, 900);
}
function applyHistoryState(value){
  editor.value = value; committedBase = value;
  saveContent(); renderNow().catch(reportRenderError);
  updateHistUI();
}
function doUndo(){
  if (!curNote) return;
  commitPendingEdit();
  const h = histFor(curNote.id);
  if (!h.undo.length) return;
  h.redo.push(editor.value);
  while (h.redo.length > HIST_MAX) h.redo.shift();
  applyHistoryState(h.undo.pop());
  persistHistory();
}
function doRedo(){
  if (!curNote) return;
  commitPendingEdit();
  const h = histFor(curNote.id);
  if (!h.redo.length) return;
  h.undo.push(editor.value);
  while (h.undo.length > HIST_MAX) h.undo.shift();
  applyHistoryState(h.redo.pop());
  persistHistory();
}
/* Wrap whole-content operations (sample / clear / import) as one undo step. */
function applyContentEdit(fn){
  commitPendingEdit();
  const prev = editor.value;
  fn();
  if (editor.value !== prev) doPush(prev);
  committedBase = editor.value;
}

/* ---------------- embedded images: short tags in the editor, data in the browser store ----
   Pasted/dropped images used to paste a megabyte of base64 into the editor.
   Now the editor holds `![alt](gnote-img:<id>)` and the bytes live in
   IndexedDB (localStorage fallback). renderMarkdown() swaps the tag back to
   the data URI before Markdown runs, so the rendered sheet — and the printed
   PDF — are exactly what they were with inline blobs. */
const IMAGE_REF = /(!\[[^\]\n]*\]\()gnote-img:([A-Za-z0-9_-]{1,64})\)/g;
const DATA_URI_IMG = /(!\[[^\]\n]*\]\()(data:image\/[a-z0-9.+_-]+;base64,[A-Za-z0-9+/=]+)\)/gi;
const IMG_MAP = new Map();
let imgBackend = "idb", imgDb = null;
/* The IndexedDB store is shared by every profile on this browser, so the record
   key carries the profile: "<profile>:<image id>". A bare id with no colon is the
   signed-out profile's, which is what an upgrading install already has. IMG_MAP
   itself is always keyed by the bare id — only one profile is ever loaded. */
function imgRowKey(id){ return PROFILE ? PROFILE + ":" + id : String(id); }
function imgRowSplit(key){
  const s = String(key), i = s.indexOf(":");
  return i < 0 ? { profile: "", id: s } : { profile: s.slice(0, i), id: s.slice(i + 1) };
}
function imgIdbOpen(){
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open("gnote-images", 1); } catch(e){ reject(e); return; }
    req.onupgradeneeded = () => { try { req.result.createObjectStore("images", { keyPath: "id" }); } catch(_){} };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB unavailable"));
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}
function imgIdbAll(db){
  return new Promise((resolve, reject) => {
    try {
      const rq = db.transaction("images", "readonly").objectStore("images").getAll();
      rq.onsuccess = () => resolve(rq.result || []);
      rq.onerror = () => reject(rq.error);
    } catch(e){ reject(e); }
  });
}
function imgIdbPut(db, id, data){
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction("images", "readwrite");
      tx.objectStore("images").put({ id: imgRowKey(id), data });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("write aborted"));
    } catch(e){ reject(e); }
  });
}
function imgLsDump(){
  try {
    const obj = JSON.parse(lsGet(LS_IMAGES) || "{}");
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch(e){ return {}; }
}
async function imgStoreInit(){
  try {
    const race = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("storage timeout")), 2500))]);
    const db = await race(imgIdbOpen());
    const rows = await race(imgIdbAll(db));
    /* One store holds every profile's bytes, so adopt only this profile's rows —
       the previous account's pictures must never appear in the next one's sheet. */
    rows.forEach(r => {
      if (!r || typeof r.id !== "string" || typeof r.data !== "string") return;
      const parts = imgRowSplit(r.id);
      if (parts.profile === PROFILE) IMG_MAP.set(parts.id, r.data);
    });
    imgDb = db; imgBackend = "idb";
  } catch(e){
    imgDb = null; imgBackend = "ls";   // file:// and blocked-storage browsers still work via localStorage
    const dump = imgLsDump();
    Object.entries(dump).forEach(([id, data]) => { if (typeof data === "string") IMG_MAP.set(id, data); });
  }
}
let IMG_READY = imgStoreInit();
/* Switching account re-reads the store for the new profile. IMG_MAP is cleared
   first so nothing from the previous account can survive into the new sheet. */
function imgReloadForProfile(){
  IMG_MAP.clear();
  IMG_READY = imgStoreInit();
  return IMG_READY;
}
function makeImgId(){
  let id;
  do { id = "i" + Math.random().toString(36).slice(2, 10); } while (IMG_MAP.has(id));
  return id;
}
/* Embedded photos are held in memory so a render can resolve `gnote-img:` tags.
   Keeping every photo of a long session there is a slow leak — and the PDF path
   holds a second copy while it rasterises — so the cache is capped and anything
   evicted is simply read back from IndexedDB when a note needs it. */
const IMG_MEM_MAX = 48e6;                 // ~48 M characters of base64
function imgIdsIn(text){
  const out = [];
  if (typeof text !== "string" || text.indexOf("gnote-img:") < 0) return out;
  text.replace(IMAGE_REF, (m, pre, id) => { out.push(id); return m; });
  return out;
}
function imgMemTrim(keep){
  let total = 0;
  IMG_MAP.forEach(v => { total += (v || "").length; });
  if (total <= IMG_MEM_MAX) return;
  for (const id of [...IMG_MAP.keys()]){
    if (total <= IMG_MEM_MAX) break;
    if (keep && keep.has(id)) continue;
    const v = IMG_MAP.get(id) || "";
    IMG_MAP.delete(id);
    total -= v.length;
  }
}
function imgIdbGet(db, id){
  return new Promise((resolve, reject) => {
    try {
      const rq = db.transaction("images", "readonly").objectStore("images").get(imgRowKey(id));
      rq.onsuccess = () => resolve(rq.result && rq.result.data);
      rq.onerror = () => reject(rq.error);
    } catch(e){ reject(e); }
  });
}
/* Load just the images this note references; nothing else is paged back in. */
async function imgEnsure(ids){
  const missing = ids.filter(id => !IMG_MAP.has(id));
  if (!missing.length) return;
  if (imgBackend === "idb" && imgDb){
    for (const id of missing){
      try { const d = await imgIdbGet(imgDb, id); if (typeof d === "string") IMG_MAP.set(id, d); } catch(_){}
    }
  }
  /* Whatever the browser store did not have may exist in the cloud — this is how
     a second device gets its pictures. No-op when signed out. */
  try { await cloudEnsureImages(ids); } catch(_){}
  imgMemTrim(new Set(ids));
}
async function imgPut(id, data){
  IMG_MAP.set(id, data);
  try { queueImageUpload(id, data); } catch(_){}   // fire-and-forget; local store stays the truth
  imgMemTrim(new Set(imgIdsIn(editor.value)));
  if (imgBackend === "idb" && imgDb){
    try { await imgIdbPut(imgDb, id, data); return true; }
    catch(e){ imgDb = null; imgBackend = "ls"; }
  }
  const dump = imgLsDump(); dump[id] = data;
  const ok = lsSet(LS_IMAGES, JSON.stringify(dump), false);
  if (!ok) IMG_MAP.delete(id);        // caller falls back to an inline blob then
  return ok;
}
function resolveImageRefs(md, errors){
  if (!/gnote-img:/.test(md)) return md;
  return md.replace(IMAGE_REF, (m, pre, id) => {
    const data = IMG_MAP.get(id);
    if (data) return pre + data + ")";
    const alt = /^!\[([^\]]*)\]/.exec(m);
    errors.push("Embedded image" + (alt && alt[1] ? " \"" + alt[1] + "\"" : "") + " (" + id + ") is missing from this browser's storage — re-insert it.");
    return "";
  });
}
/* Move inline base64 blobs out of note text into the image store (boot + import).
   Only rewrites the editor once every byte is safely stored, so a crash can
   never trade visible text for a dangling tag. */
async function extractInlineImages(text){
  await IMG_READY;
  if (!/data:image\//.test(text)) return text;
  const found = [];
  const replaced = text.replace(DATA_URI_IMG, (m, pre, data) => {
    const id = makeImgId();
    found.push([id, data]);
    return pre + "gnote-img:" + id + ")";
  });
  if (!found.length) return text;
  for (const [id, data] of found){
    if (!await imgPut(id, data)) return text;   // keep blobs inline; they still render
  }
  return replaced;
}
function expandRefs(text){
  if (!/gnote-img:/.test(text)) return text;
  return text.replace(IMAGE_REF, (m, pre, id) => { const d = IMG_MAP.get(id); return d ? pre + d + ")" : m; });
}

const missingLibraries = ["marked", "DOMPurify", "katex"].filter(name => typeof globalThis[name] === "undefined");
let dependencyError = "";
if (!missingLibraries.includes("marked")){
  try { marked.setOptions({ gfm:true, breaks:false, headerIds:false, mangle:false }); }
  catch(e) { dependencyError = "Marked failed to initialise: " + e.message; }
}
if (missingLibraries.length){
  /* The reader gets plain words; the technical detail stays in the console. */
  dependencyError = "Part of the app did not load. Refresh the page — if it is still missing, the app files are incomplete.";
  console.error("Required library failed to load: " + missingLibraries.join(", ") + " — the bundled libraries must sit beside index.html");
}

/* ---------------- sample (your Unit 4, in paste-ready Markdown) ---------------- */
const SAMPLE = String.raw`G11, Phy, U4:
# Unit 4: Force, Work, Energy, and Power

## The Concept of Force
A force is a push or a pull exerted on a body that changes its state of motion or causes deformation by changing its shape or size.
- **Vector Nature:** Force is a vector quantity determined by both magnitude and direction, represented as $\vec{F}$ or bold $\mathbf{F}$. It can be added using the head-to-tail method or trigonometric methods.
- **Measurement:** Forces are measured using the deformation of a spring. When a force is applied, the spring elongates, and a pointer on a calibrated scale reads the force value.
- **SI Unit:** The SI unit of force is the newton (N).

### Classification of Forces
1. **Contact Forces:** Forces that involve direct physical contact between two bodies, with the force experienced only while contact is maintained.
   - *Examples:* Applied forces, normal forces, frictional forces, and spring forces.
2. **Non-Contact Forces:** Forces that act on a body without physical contact.
   - *Examples:* Magnetic force (e.g., attraction of iron to a magnet) and gravitational force (e.g., an object falling back to Earth).

## Newton's First Law of Motion (Law of Inertia)
A body continues to be in its state of rest or of uniform motion in a straight line unless it is acted on by an unbalanced external force.
- **Inertia:** An inherent property of matter by which it continues in its existing state of rest or uniform motion in a straight line, resisting any attempt to change its velocity.
- **Mass as a Measure of Inertia:** Mass is the quantitative measure of an object's resistance to a change in its state of motion. Mass is constant everywhere. Objects with larger masses possess larger inertia and are more resistant to changes in velocity.
- **Inertial Frames of Reference:** A special set of reference frames in which Newton's first law is valid.
  - If an object does not interact with other objects, its acceleration is zero in an inertial frame.
  - Any reference frame moving with a constant velocity relative to an inertial frame is itself an inertial frame.

## Newton's Second Law of Motion
The acceleration of a body is directly proportional to the net force acting on it and inversely proportional to the mass of the body.

### The Net Force Formula
$$\vec{F} = m\vec{a}$$
- **Components:**
  - $\vec{F}$: Net force acting on the body, measured in Newtons (N) or kilogram-metres per second squared ($\mathrm{kg \cdot m/s^2}$).
  - $m$: Mass of the body, measured in kilograms (kg).
  - $\vec{a}$: Acceleration of the body, measured in metres per second squared ($\mathrm{m/s^2}$).
- **Application:** Used to calculate the acceleration produced when an unbalanced force acts on an object of a known mass. The direction of acceleration is always identical to the direction of the net force.
- **Definition of 1 Newton:** $1\ \mathrm{N} = 1\ \mathrm{kg \cdot m/s^2}$. It is the force that, acting on an object of mass $1\ \mathrm{kg}$, produces an acceleration of $1\ \mathrm{m/s^2}$.

### Gravitational Force (Weight) Formula
$$W = mg \qquad \text{or} \qquad F_g = mg$$
- **Components:**
  - $W$ (or $F_g$): Weight or gravitational force, measured in Newtons (N).
  - $m$: Mass of the body, measured in kilograms (kg).
  - $g$: Acceleration due to gravity, measured in metres per second squared ($\mathrm{m/s^2}$).
- **Application:** Calculate the magnitude of the gravitational pull on an object directed toward the centre of the Earth.
- **Earth's Surface Value:** $g \approx 9.8\ \mathrm{m/s^2}$ (or $10\ \mathrm{m/s^2}$ in simplified scenarios).
- **Variability:** $g$ decreases with height. On the Moon, $g_{\text{Moon}} \approx \tfrac{1}{6} g_{\text{Earth}}$.

## Newton's Third Law of Motion
Every action has an equal and opposite reaction. Forces always act in pairs.

### Action–Reaction Relationship
$$F_{12} = -F_{21}$$
- **Components:**
  - $F_{12}$: Force exerted by object 1 on object 2, in Newtons (N).
  - $F_{21}$: Force exerted by object 2 on object 1, in Newtons (N).
- **Application:** Analyze interacting bodies. Action and reaction are equal in magnitude, opposite in direction, and act on *different* objects — so they never cancel.
- **Example (Block on Table):** A block exerts a downward force on a table equal to its weight ($W=mg$); the table exerts an equal upward normal force on the block.

## Forces of Friction
Frictional force ($f$) is the resistance to the motion of an object offered by a contacting surface.
- **Surface Dependency:** Magnitude depends on the nature of the surfaces (rougher ⇒ larger friction).
- **Normal Force Dependency:** Friction is directly proportional to the normal force: $f_k = \mu_k F_N$, $0 \le f_s \le \mu_s F_N$.

### Types of Friction
1. **Static Friction:** Exists when a body tends to slide without moving; requires a relatively large force to overcome.
2. **Kinetic Friction:** Acts when surfaces slide or roll; its magnitude is less than maximum static friction for the same surfaces.

## Work & Kinetic Energy
Work is done when an applied force causes a displacement parallel to the force. It is the mechanical transfer of energy.

### Work Formula
$$W = FS\cos\theta$$
- **Components:** $W$ in Joules (J); $F$ in Newtons (N); $S$ in metres (m); $\theta$ = angle between $\vec{F}$ and $\vec{S}$.
- **Special cases:** $\theta=0^\circ \Rightarrow W=FS$ (maximum); $\theta=90^\circ \Rightarrow W=0$; $\theta=180^\circ \Rightarrow W=-FS$ (e.g. friction).

### Kinetic Energy Formula
$$E_k = \tfrac{1}{2}mv^2$$
- **Components:** $E_k$ in Joules (J); $m$ in kg; $v$ in m/s.
- **Application:** Motion-based energy of a moving body. Doubling $v$ quadruples $E_k$.

## Gravitational Potential Energy
Gravitational potential energy ($E_p$) is the stored energy possessed by an object due to its vertical position relative to a reference level, working against the downward pull of gravity.

### Gravitational Potential Energy Formula
$$E_p = mgh$$
- **Components:**
  - $E_p$: Gravitational potential energy, measured in Joules (J).
  - $m$: Mass of the object, measured in kilograms (kg).
  - $g$: Acceleration due to gravity, in metres per second squared ($\mathrm{m/s^2}$).
  - $h$: Vertical height above the reference level, measured in metres (m).
- **Application:** Applied to calculate stored energy based on height and mass.

## Mechanical Energy
Mechanical energy is the total sum of an object's kinetic and potential energies:
$$E_{\text{mechanical}} = E_k + E_p$$

## Power
Power is defined as the rate at which work is done or the rate at which energy is being transferred. It is a scalar quantity.

### Power Formula
$$P = \frac{W}{t} \qquad \text{or} \qquad P = \frac{E}{t}$$
- **Components:**
  - $P$: Power, measured in Watts (W) or Joules per second ($\mathrm{J/s}$).
  - $W$: Work done, measured in Joules (J). $E$: Energy transferred, in Joules (J).
  - $t$: Time taken for the transfer/work, measured in seconds (s).
- **Application:** Used to measure how rapidly work is performed or how quickly energy is consumed/produced by machines, motors, or pumps.
- **Definition of 1 Watt:** $1\ \mathrm{W} = 1\ \mathrm{J/s}$. It represents the power developed when $1\ \mathrm{J}$ of energy is transferred in $1\ \mathrm{s}$.

## Comprehensive Unit Synthesis
1. **Systematic Classification of Forces:** Mechanical systems are driven by forces classified into contact forces (requiring physical touch — friction, normal force, tension, spring forces) and non-contact forces (field forces acting through space — gravity, magnetism).
2. **Work–Energy Connection:** Work ($W = F_{\parallel}S$) is the mechanical process of translating forces into energy transfers, changing either kinetic energy ($E_k=\tfrac{1}{2}mv^2$) or potential energy ($E_p=mgh$).
3. **The Temporal Element (Power):** Performing the same work in half the time requires doubling the power output ($P=W/t$).

### Formula index (table demo)
| Formula | Use it when |
|---|---|
| $\vec{F}=m\vec{a}$ | Net force / acceleration |
| $W=mg$ | Weight of a mass |
| $E_k=\frac12 mv^2$ | Energy of motion |
| $E_p=mgh$ | Stored energy of height |
| $P=\dfrac{W}{t}$ | Rate of doing work |

## KEY NOTES
1. **Zero Work Conditions:**
   1. If displacement is zero, work is zero — holding a heavy book still for two hours does $W=0$.
   2. If force is perpendicular to displacement, work is zero — the lifting force does no work when carrying a bucket horizontally.
- **Friction Extremes:** $f_{\text{static}} > f_{\text{kinetic}}$ for the same surfaces.
- **Misconception:** Action–reaction pairs never cancel — they act on different bodies.
- **Unit Conversions:** Always convert mass to kg ($200\ \mathrm{g}=0.2\ \mathrm{kg}$).
- **Links work too:** see the [KaTeX supported functions](https://katex.org/docs/supported.html) reference.

> **How to test this tool:** edit anything on the left and watch pagination update. Paste an image into the editor, add your own display formulas and Markdown tables, drag the Font slider, then **Download PDF (Print)**.
`;

/* ---------------- settings ---------------- */
/* The default sheet is Uni.note's clean page: one column, generous leading,
   left-aligned, no rules, near-black ink on white. The dense three-column
   GPAI cheat sheet is still one tap away — it is the "Paper" preset below, and
   nothing about it changed. */
/* The one app theme, mirrored here so the desk can paint it during boot. The
   reading preferences own it (see applyReadPrefs); this is only the copy the
   early boot code is allowed to read. */
let APP_THEME = "dark";
/* Which note the reading view is showing, and the source offset it should land on
   after the next render. Declared here (not near renderRead) because boot() can
   reach the reading view long before that region of the script is evaluated. */
var READ_NAV = { note: null, keep: null };
/* Folder-tree state, declared early: boot() reaches normalizeHome() and
   renderHome() before the home region below is evaluated. */
var FOLDER_MAX_DEPTH = 50;
var HOME_OPEN = new Set();
var HOME_TREE_KEY = "cs-studio:hometree:v1";
const defaultSettings = {
  cols:1, paper:"a4", margin:20, columnGap:0,
  font:11, lineHeight:1.7, density:"1.7",
  wordSpacing:0, letterSpacing:0, paragraphSpacing:1, sentenceSpacing:0,
  listGap:0.35, listIndent:1.6, headingBefore:1.4, headingAfter:0.5,
  firstLineIndent:0, mathSpacing:0.5, tablePadding:0.4,
  bodyWeight:400, emphasisWeight:600, headingWeight:700,
  fontFamily:"serif", sheetBg:"#ffffff", sheetInk:"#1f1f1f",
  rules:false, justify:false, hyphens:false, pageno:false, footer:"", zoom:1, zoomMode:"fit",
  uiTheme:"light", topicFit:false
};

const STYLE_PRESETS = {
  uni: {
    cols:1, paper:"a4", margin:20, columnGap:0, font:11, lineHeight:1.7,
    wordSpacing:0, letterSpacing:0, paragraphSpacing:1, sentenceSpacing:0, listGap:0.35,
    listIndent:1.6, headingBefore:1.4, headingAfter:0.5, firstLineIndent:0,
    mathSpacing:0.5, tablePadding:0.4, bodyWeight:400, emphasisWeight:600,
    headingWeight:700, fontFamily:"serif", sheetBg:"#ffffff", sheetInk:"#1f1f1f",
    rules:false, justify:false, hyphens:false
  },
  gpai: {
    cols:3, paper:"a4", margin:10, columnGap:4.8, font:6.5, lineHeight:1.24,
    wordSpacing:0, letterSpacing:0, paragraphSpacing:0.42, sentenceSpacing:0, listGap:0.14,
    listIndent:1.35, headingBefore:0.95, headingAfter:0.4, firstLineIndent:0,
    mathSpacing:0.35, tablePadding:0.22, bodyWeight:400, emphasisWeight:700,
    headingWeight:700, fontFamily:"serif", sheetBg:"#ffffff", sheetInk:"#000000",
    rules:true, justify:true, hyphens:true
  },
  compact: {
    cols:3, paper:"a4", margin:8.5, columnGap:4, font:6.25, lineHeight:1.14,
    wordSpacing:-0.01, letterSpacing:-0.005, paragraphSpacing:0.2, listGap:0.06,
    listIndent:1.15, headingBefore:0.65, headingAfter:0.25, firstLineIndent:0,
    mathSpacing:0.22, tablePadding:0.14, bodyWeight:400, emphasisWeight:700,
    headingWeight:700, rules:true, justify:true, hyphens:true
  },
  readable: {
    cols:3, paper:"a4", margin:11, columnGap:5.5, font:7.25, lineHeight:1.38,
    wordSpacing:0.01, letterSpacing:0, paragraphSpacing:0.6, listGap:0.22,
    listIndent:1.45, headingBefore:1.05, headingAfter:0.45, firstLineIndent:0,
    mathSpacing:0.45, tablePadding:0.3, bodyWeight:400, emphasisWeight:700,
    headingWeight:700, rules:true, justify:true, hyphens:true
  },
  spacious: {
    cols:3, paper:"a4", margin:12.5, columnGap:6.5, font:8, lineHeight:1.5,
    wordSpacing:0.02, letterSpacing:0.005, paragraphSpacing:0.85, listGap:0.32,
    listIndent:1.6, headingBefore:1.25, headingAfter:0.55, firstLineIndent:0,
    mathSpacing:0.6, tablePadding:0.38, bodyWeight:400, emphasisWeight:700,
    headingWeight:700, rules:true, justify:false, hyphens:true
  }
};

let storedSettings = {};
try { storedSettings = JSON.parse(lsGet(LS_SETTINGS) || "{}") || {}; } catch(e) { storedSettings = {}; }
let S = { ...defaultSettings, ...storedSettings };
// v1 used a `density` select. Migrate it to the precise line-height slider.
// (density is kept in storage so older settings remain understandable.)
if (storedSettings.lineHeight == null && storedSettings.density != null) {
  const migrated = parseFloat(storedSettings.density);
  if (Number.isFinite(migrated)) S.lineHeight = migrated;
}
S = normalizeSettings(S);

const RANGE_FIELDS = [
  ["#opt-margin", "margin", "#val-margin", v => trimNum(v, 1) + "mm"],
  ["#opt-colgap", "columnGap", "#val-colgap", v => trimNum(v, 1) + "mm"],
  ["#opt-font", "font", "#val-font", v => trimNum(v, 2) + "pt"],
  ["#opt-line", "lineHeight", "#val-line", v => trimNum(v, 2) + "×"],
  ["#opt-word", "wordSpacing", "#val-word", v => signedEm(v)],
  ["#opt-sentence", "sentenceSpacing", "#val-sentence", v => em(v)],
  ["#opt-letter", "letterSpacing", "#val-letter", v => signedEm(v, 3)],
  ["#opt-paragraph", "paragraphSpacing", "#val-paragraph", v => em(v)],
  ["#opt-list-gap", "listGap", "#val-list-gap", v => em(v)],
  ["#opt-list-indent", "listIndent", "#val-list-indent", v => em(v)],
  ["#opt-heading-before", "headingBefore", "#val-heading-before", v => em(v)],
  ["#opt-heading-after", "headingAfter", "#val-heading-after", v => em(v)],
  ["#opt-first-indent", "firstLineIndent", "#val-first-indent", v => em(v)],
  ["#opt-math-gap", "mathSpacing", "#val-math-gap", v => em(v)],
  ["#opt-table-pad", "tablePadding", "#val-table-pad", v => em(v)],
  ["#opt-body-weight", "bodyWeight", "#val-body-weight", v => weightLabel(v)],
  ["#opt-emphasis-weight", "emphasisWeight", "#val-emphasis-weight", v => String(Math.round(v))],
  ["#opt-heading-weight", "headingWeight", "#val-heading-weight", v => String(Math.round(v))],
  ["#opt-zoom", "zoom", "#val-zoom", v => Math.round(v * 100) + "%"]
];

function normalizeSettings(raw){
  const src = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
  const out = { ...defaultSettings };
  const ranges = {
    margin:[0,30], columnGap:[0,8], font:[6,12], lineHeight:[1.05,1.85],
    wordSpacing:[-0.05,0.3], letterSpacing:[-0.03,0.08], paragraphSpacing:[0,1.2], sentenceSpacing:[0,0.6],
    listGap:[0,0.6], listIndent:[0.8,2.4], headingBefore:[0,1.8], headingAfter:[0,1],
    firstLineIndent:[0,1.5], mathSpacing:[0,1], tablePadding:[0.05,0.6],
    bodyWeight:[400,700], emphasisWeight:[500,900], headingWeight:[500,900], zoom:[0.35,1.3]
  };
  Object.entries(ranges).forEach(([key, [min, max]]) => {
    const n = Number(src[key]);
    out[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : defaultSettings[key];
  });
  ["bodyWeight", "emphasisWeight", "headingWeight"].forEach(key => {
    out[key] = Math.round(out[key] / 50) * 50;
  });
  const cols = Number(src.cols);
  out.cols = [1,2,3,4].includes(cols) ? cols : defaultSettings.cols;
  out.paper = src.paper === "letter" ? "letter" : "a4";
  const bool = (value, fallback) => value === true || value === "true" || value === 1 ? true :
    (value === false || value === "false" || value === 0 ? false : fallback);
  out.rules = bool(src.rules, defaultSettings.rules);
  out.justify = bool(src.justify, defaultSettings.justify);
  out.hyphens = bool(src.hyphens, defaultSettings.hyphens);
  out.topicFit = bool(src.topicFit, defaultSettings.topicFit);
  out.pageno = bool(src.pageno, defaultSettings.pageno);
  out.footer = typeof src.footer === "string" ? src.footer.slice(0, 300) : "";
  out.fontFamily = ["serif","sans","georgia","jakarta","google"].includes(src.fontFamily) ? src.fontFamily : defaultSettings.fontFamily;
  out.sheetBg = hexColor(src.sheetBg, defaultSettings.sheetBg);
  out.sheetInk = hexColor(src.sheetInk, defaultSettings.sheetInk);
  out.zoomMode = src.zoomMode === "manual" ? "manual" : "fit";
  /* the desk's own light/dark flag is derived from the one app theme, so an
     older saved setting still lands somewhere sensible */
  out.uiTheme = (src.uiTheme === "dark" || src.uiTheme === "black") ? "dark" : "light";
  out.density = String(out.lineHeight);
  return out;
}
/* Locally bundled webfonts, by setting value. Pagination measures real text, so
   a face that is still loading would pack the columns against fallback metrics;
   renderNow waits for these faces before it measures anything. */
const SHEET_WEB_FONTS = { jakarta: '"Plus Jakarta Sans"', google: '"Google Sans"' };
function sheetFontFamilyOf(value){
  const map = {
    serif: "Liberation Serif", sans: "Liberation Sans",
    georgia: "Georgia", jakarta: "Plus Jakarta Sans", google: "Google Sans"
  };
  return map[value] || "Liberation Serif";
}
async function ensureSheetFontReady(){
  const fam = SHEET_WEB_FONTS[S.fontFamily];
  if (!fam || !document.fonts || !document.fonts.load) return;
  try {
    await Promise.all([
      document.fonts.load('400 12px ' + fam),
      document.fonts.load('700 12px ' + fam),
      document.fonts.load('italic 400 12px ' + fam)
    ]).catch(() => {});
  } catch(_){}
}
function trimNum(value, decimals = 2){
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(decimals).replace(/\.?0+$/, "");
}
function em(value){ return trimNum(value, 2) + "em"; }
function signedEm(value, decimals = 2){
  const n = Number(value) || 0;
  return (n > 0 ? "+" : "") + trimNum(n, decimals) + "em";
}
function weightLabel(value){
  const n = Math.round(Number(value) || 400);
  if (n <= 425) return n + " Regular";
  if (n <= 550) return n + " Medium";
  if (n <= 650) return n + " Semi-bold";
  return n + " Bold";
}
function setRangeFill(input){
  if (!input) return;
  const min = parseFloat(input.min || 0), max = parseFloat(input.max || 100), value = parseFloat(input.value || 0);
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty("--fill", Math.max(0, Math.min(100, pct)) + "%");
}
function syncSegmented(id, value){
  document.querySelectorAll("#" + id + " button").forEach(btn => {
    btn.setAttribute("aria-pressed", String(btn.dataset.value) === String(value) ? "true" : "false");
  });
}
function segmentedValue(id, fallback){
  const active = document.querySelector("#" + id + " button[aria-pressed='true']");
  return active ? active.dataset.value : fallback;
}
function markActivePreset(){
  document.querySelectorAll(".preset-chip").forEach(chip => {
    const preset = STYLE_PRESETS[chip.dataset.preset];
    if (!preset) return;
    const active = Object.entries(preset).every(([key, value]) => {
      if (typeof value === "number") return Math.abs((+S[key] || 0) - value) < 0.001;
      return S[key] === value;
    });
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function applySettingsToControls(){
  syncSegmented("seg-cols", S.cols);
  syncSegmented("seg-paper", S.paper);
  syncSegmented("seg-fontfamily", S.fontFamily);
  document.querySelectorAll("#sw-sheetbg .swatch[data-value]").forEach(btn => {
    btn.setAttribute("aria-pressed", btn.dataset.value.toLowerCase() === S.sheetBg ? "true" : "false");
  });
  const bgCustom = $("#opt-sheetbg-custom");
  if (bgCustom && document.activeElement !== bgCustom) bgCustom.value = S.sheetBg;
  const bgOut = $("#val-sheetbg");
  if (bgOut) bgOut.textContent = S.sheetBg.toUpperCase();

  RANGE_FIELDS.forEach(([inputSel, key, outputSel, format]) => {
    const input = $(inputSel), output = $(outputSel);
    if (input) { input.value = S[key]; setRangeFill(input); }
    if (output) output.textContent = format(S[key]);
  });

  const footer = $("#opt-footer");
  if (footer && document.activeElement !== footer) footer.value = S.footer || "";
  // If the user is typing the footer, do not move their cursor by rewriting it.
  if (footer && document.activeElement === footer && footer.value !== (S.footer || "")) S.footer = footer.value;

  $("#opt-rules").checked = !!S.rules;
  $("#opt-justify").checked = !!S.justify;
  syncSegmented("seg-hyphens", S.hyphens ? "hyphenated" : "whole");
  const topicFitBox = $("#opt-topicfit");
  if (topicFitBox) topicFitBox.checked = !!S.topicFit;
  $("#opt-pageno").checked = !!S.pageno;

  const paperName = S.paper === "letter" ? "US Letter" : "A4";
  ["#help-paper", "#print-paper"].forEach(sel => { const el = $(sel); if (el) el.textContent = paperName; });

  const themeBtn = $("#btn-theme");
  if (themeBtn){
    const name = APP_THEME === "light" ? "light" : APP_THEME === "black" ? "full dark" : "dark";
    themeBtn.setAttribute("aria-pressed", String(APP_THEME !== "light"));
    themeBtn.dataset.themeNow = APP_THEME;
    themeBtn.title = "Theme: " + name + " — tap to change";
    themeBtn.setAttribute("aria-label", "Change theme, currently " + name);
  }
  markActivePreset();
}

/* ---------------- one repaint per drag tick, not one per event -----------
   Dragging a slider used to rebuild the whole panel on every input event: read
   every control back, rewrite every range fill and every output label, re-mark
   the preset chips, restyle the theme button and store the settings — once per
   pointer move, which on a long sheet is a style recalculation and a layout of
   every page per tick. The sheet itself still follows the thumb immediately
   (that is what applyCSSVars is for); the panel around it and the storage write
   are coalesced to one per animation frame, and `change` — which fires when the
   drag ends — does all three at once so nothing is ever left half-applied. */
var _ctlSyncFrame = 0, _ctlPersistTimer = null;
function applySettingsToControlsSoon(){
  if (_ctlSyncFrame) return;
  const step = (window.requestAnimationFrame || function(f){ return setTimeout(f, 16); });
  _ctlSyncFrame = step(() => { _ctlSyncFrame = 0; try { applySettingsToControls(); } catch(_){} });
}
function persistSettingsSoon(){
  if (_ctlPersistTimer) return;
  _ctlPersistTimer = setTimeout(() => { _ctlPersistTimer = null; try { persistSettings(); } catch(_){} }, 260);
}
function flushPersistSettings(){
  if (!_ctlPersistTimer) return;
  clearTimeout(_ctlPersistTimer); _ctlPersistTimer = null;
  try { persistSettings(); } catch(_){}
}
function readControls(opts){
  /* sync === false is the dragging path: the settings are current straight away,
     the panel repaint and the storage write land with the next frame. */
  const sync = !(opts && opts.sync === false);
  S.cols = +segmentedValue("seg-cols", S.cols);
  S.paper = segmentedValue("seg-paper", S.paper);
  S.fontFamily = segmentedValue("seg-fontfamily", S.fontFamily);
  // sheetBg is written by its swatch/colour listeners; it already lives in S,
  // so readControls must simply not clobber it.

  RANGE_FIELDS.forEach(([inputSel, key]) => {
    const input = $(inputSel);
    if (input) S[key] = parseFloat(input.value);
  });
  S.density = String(S.lineHeight);

  S.rules = $("#opt-rules").checked;
  S.justify = $("#opt-justify").checked;
  S.hyphens = (document.querySelector("#seg-hyphens button[aria-pressed='true']")?.dataset.value || "hyphenated") === "hyphenated";
  S.topicFit = !!$("#opt-topicfit")?.checked;
  S.pageno = $("#opt-pageno").checked;
  S.footer = $("#opt-footer").value;
  S = normalizeSettings(S);

  if (sync){ persistSettings(); applySettingsToControls(); applyCSSVars(); }
  else { persistSettingsSoon(); applySettingsToControlsSoon(); applyCSSVars(); }
}

function persistSettings(){
  lsSet(LS_SETTINGS, JSON.stringify(S));
}

function setSettings(patch, render = true){
  S = normalizeSettings({ ...S, ...(patch || {}) });
  persistSettings();
  applySettingsToControls();
  applyCSSVars();
  if (render) queueRender();
}

function calculateFitZoom(){
  const pane = $("#preview-pane");
  if (!pane || !pane.clientWidth) return Number.isFinite(+S.zoom) ? +S.zoom : 1;
  const cs = getComputedStyle(pane);
  const available = pane.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  const pagePx = (S.paper === "letter" ? 215.9 : 210) * 96 / 25.4;
  if (!available || !pagePx) return 1;
  return Math.max(0.35, Math.min(1.3, Math.floor((available / pagePx) * 100) / 100));
}
function syncZoomControl(){
  const input = $("#opt-zoom"), output = $("#val-zoom");
  if (input && document.activeElement !== input){ input.value = S.zoom; setRangeFill(input); }
  if (output) output.textContent = Math.round(S.zoom * 100) + "%";
}

/* Scale the preview with a transform and give the wrapper the scaled size, so
   the sheet keeps the exact layout it will be printed with. */
function applyZoomScale(){
  if (!pagesEl) return;
  const z = Number(S.zoom) > 0 ? Number(S.zoom) : 1;
  pagesEl.style.transform = Math.abs(z - 1) < 0.0001 ? "" : "scale(" + z + ")";
  const scaler = $("#pages-scaler");
  if (!scaler) return;
  const w = pagesEl.offsetWidth || 0, h = pagesEl.offsetHeight || 0;
  scaler.style.width = Math.round(w * z) + "px";
  scaler.style.height = Math.round(h * z) + "px";
}
function applyCSSVars(){
  /* ONE theme drives everything: the reading preferences hold it, the desk's
     uiTheme mirrors it, and the browser chrome colour follows it. */
  document.documentElement.dataset.theme = APP_THEME;
  S.uiTheme = APP_THEME === "light" ? "light" : "dark";
  const metaTheme = document.getElementById("meta-theme-color");
  if (metaTheme) metaTheme.setAttribute("content", APP_THEME === "light" ? "#f8f9fa" : (APP_THEME === "black" ? "#000000" : "#131314"));
  const themeBtn = document.getElementById("btn-theme");
  if (themeBtn){
    const name = APP_THEME === "light" ? "light" : APP_THEME === "black" ? "full dark" : "dark";
    themeBtn.setAttribute("aria-pressed", String(APP_THEME !== "light"));
    themeBtn.dataset.themeNow = APP_THEME;
    themeBtn.title = "Theme: " + name + " — tap to change";
    themeBtn.setAttribute("aria-label", "Change theme, currently " + name);
  }
  if (S.zoomMode === "fit") S.zoom = calculateFitZoom();
  const r = document.documentElement.style;
  const dims = S.paper === "letter" ? [215.9, 279.4] : [210, 297];
  r.setProperty("--page-w", dims[0] + "mm");
  r.setProperty("--page-h", dims[1] + "mm");
  r.setProperty("--margin-mm", S.margin);
  r.setProperty("--gap-mm", S.columnGap);
  r.setProperty("--body-pt", S.font);
  r.setProperty("--leading", S.lineHeight);
  r.setProperty("--word-spacing", S.wordSpacing + "em");
  r.setProperty("--letter-spacing", S.letterSpacing + "em");
  r.setProperty("--paragraph-gap", S.paragraphSpacing + "em");
  r.setProperty("--list-gap", S.listGap + "em");
  r.setProperty("--list-indent", S.listIndent + "em");
  r.setProperty("--heading-before", S.headingBefore + "em");
  r.setProperty("--heading-after", S.headingAfter + "em");
  r.setProperty("--first-line-indent", S.firstLineIndent + "em");
  r.setProperty("--math-gap", S.mathSpacing + "em");
  r.setProperty("--table-pad-y", S.tablePadding + "em");
  r.setProperty("--table-pad-x", (Number(S.tablePadding) + 0.12) + "em");
  r.setProperty("--body-weight", S.bodyWeight);
  r.setProperty("--emphasis-weight", S.emphasisWeight);
  r.setProperty("--heading-weight", S.headingWeight);
  r.setProperty("--sheet-bg", S.sheetBg);
  r.setProperty("--sheet-ink", S.sheetInk);
  try { syncColourControls(); } catch(_){}
  r.setProperty("--sentence-gap", S.sentenceSpacing + "em");
  const SHEET_FONTS = {
    serif: '"Liberation Serif","Times New Roman",Times,serif',
    sans: '"Liberation Sans",Arial,"Helvetica Neue",sans-serif',
    georgia: 'Georgia,"Times New Roman",Times,serif',
    jakarta: '"Plus Jakarta Sans","Liberation Sans",Arial,sans-serif',
    /* Google Sans has no Ethiopic/Arabic coverage; the rest of the stack carries
       those scripts instead of showing tofu. */
    google: '"Google Sans","Liberation Sans",Arial,sans-serif'
  };
  r.setProperty("--sheet-font", SHEET_FONTS[S.fontFamily] || SHEET_FONTS.serif);

  r.setProperty("--preview-zoom", S.zoom);
  applyZoomScale();
  syncZoomControl();

  const st = document.getElementById("pagesize-style") || document.createElement("style");
  st.id = "pagesize-style";
  st.textContent = "@page{size:" + (S.paper === "letter" ? "letter" : "A4") + ";margin:0}";
  document.head.appendChild(st);
}

/* ---------------- Markdown + math pipeline ---------------- */
const TOKEN = i => "\uE000" + i + "\uE001";
function escapeHtml(s){ return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }

function renderMarkdown(md, errors = []){
  if (dependencyError) throw new Error(dependencyError);
  const store = [];   // {kind:'code'|'math', display, text, lang}
  const keep = item => { store.push(item); return TOKEN(store.length-1); };

  // 1) fenced code blocks first (so math inside code stays literal)
  md = md.replace(/```([^\n`]*)\n([\s\S]*?)(?:```|(?=$))/g, (m, lang, code) => "\n\n" + keep({kind:"code", lang:lang.trim(), text:code.replace(/\n$/,"")}) + "\n\n");
  // 2) inline code `…` BEFORE math, so `$` inside code spans stays literal
  md = md.replace(/`([^`\n]+)`/g, (m, t) => keep({kind:"icode", text:t}));
  // 2b) embedded-image tags → data URIs (after code protection so tags inside
  //     fenced/inline code stay literal; before math so nothing else shifts)
  md = resolveImageRefs(md, errors);
  // 3) display math: $$…$$, \[…\], \begin{env}…\end{env}
  md = md.replace(/\$\$([\s\S]+?)\$\$/g, (m, t) => keep({kind:"math", display:true, text:t.trim()}));
  md = md.replace(/\\\[([\s\S]+?)\\\]/g, (m, t) => keep({kind:"math", display:true, text:t.trim()}));
  md = md.replace(/\\begin\{([a-zA-Z*]+)\}[\s\S]+?\\end\{\1\}/g, (m) => keep({kind:"math", display:true, text:m.trim()}));
  // 4) inline math: \(…\) then $…$ (single-line, not currency-like: no space right after $ or before closing $)
  md = md.replace(/\\\((.+?)\\\)/g, (m, t) => keep({kind:"math", display:false, text:t.trim()}));
  md = md.replace(/(?<![\\$\w])\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\w)/g, (m, t) => keep({kind:"math", display:false, text:t.trim()}));
  // 5) explicit breaks
  md = md.replace(/<!--\s*column-break\s*-->/gi, '\n\n<div data-break="column"></div>\n\n')
         .replace(/<!--\s*page-break\s*-->/gi,   '\n\n<div data-break="page"></div>\n\n')
         .replace(/<!--\s*keep-topic\s*-->/gi,   '\n\n<div data-break="topic"></div>\n\n');

  let html = marked.parse(md);
  html = DOMPurify.sanitize(html, {
    ADD_TAGS:["figure","figcaption","caption","svg","path","line","rect","circle","text","g","defs","marker","polygon","polyline","ellipse","use","title","desc"],
    ADD_ATTR:["target","data-break","viewBox","d","x","y","x1","y1","x2","y2","cx","cy","r","rx","ry","width","height","fill","stroke","stroke-width","points","transform","text-anchor","font-size","marker-end","marker-start","id","markerWidth","markerHeight","refX","refY","orient"],
    ALLOW_DATA_ATTR:false
  });

  // 6) restore protected chunks; render math with KaTeX
  html = html.replace(/\uE000(\d+)\uE001/g, (m, idx) => {
    const it = store[+idx]; if(!it) return m;
    if(it.kind === "code")  return "<pre><code>" + escapeHtml(it.text) + "</code></pre>";
    if(it.kind === "icode") return "<code>" + escapeHtml(it.text) + "</code>";
    try {
      const out = katex.renderToString(it.text, { displayMode: !!it.display, throwOnError:true, strict:false, trust:false, output:"htmlAndMathml" });
      return it.display ? '<div class="math-display">' + out + "</div>" : out;
    } catch(e){
      errors.push((it.display ? "$$" : "$") + it.text.slice(0,160) + "  →  " + e.message);
      return '<span class="math-error" title="KaTeX error">' + escapeHtml((it.display?"$$":"$") + it.text + (it.display?"$$":"$")) + "</span>";
    }
  });
  // a display-math token standing alone became <p>…</p> — unwrap it
  html = html.replace(/<p>(<div class="math-display">[\s\S]*?<\/div>)<\/p>/g, "$1");

  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  postProcess(tmp, null);   // the sheet: players stay print cards here
  return tmp;
}

/* Extra space after sentence-ending punctuation ("double spacing", tunable).
   Wraps the sentence-final word+punctuation in .sent-end (margin-right comes
   from --sentence-gap). Only matches inside a single text node, requires the
   next sentence to start with a capital/digit/quote, and never touches
   code, pre or KaTeX. At the default 0 the rendered sheet is the untouched
   GPAI original. Text content is unchanged, so the exported PDF's text
   (and word counts) stay exact. */
function applySentenceSpacing(root){
  if (!(S.sentenceSpacing > 0)) return;
  const re = /(\S*?[.!?]+["'”’)\]]*)(\s+)(?=[A-Z0-9"“‘'(])/;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node){
      if (!node.nodeValue || !/[.!?]/.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest("code,pre,.katex,.math-error,script,style")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  const globalRe = new RegExp(re.source, "g");
  nodes.forEach(node => {
    const text = node.nodeValue;
    if (!re.test(text)) return;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    globalRe.lastIndex = 0;
    while ((m = globalRe.exec(text))){
      const wordEnd = m.index + m[1].length;
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement("span");
      span.className = "sent-end";
      span.textContent = m[1];
      frag.appendChild(span);
      last = wordEnd; // the original whitespace stays as plain text in the next slice
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  });
}
function postProcess(root, srcMd){
  /* Media first: a YouTube reference becomes a player on a reading surface, or
     the link card that will actually print on the sheet. Doing it before the
     link pass keeps the card's own link safe and opening in a new tab. */
  const liveMedia = isReadSurface(root);
  try { embedYouTubePlayers(root, liveMedia); } catch(_){}
  // links: new tab on screen; still clickable in PDF (same-page anchors stay same-tab)
  root.querySelectorAll("a[href]").forEach(a => {
    const href = a.getAttribute("href") || "";
    if (href.startsWith("#")) { a.removeAttribute("target"); a.removeAttribute("rel"); }
    else { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  });
  // SVG <use> may reference local defs/markers only; never fetch an external document.
  root.querySelectorAll("use").forEach(u => {
    ["href", "xlink:href"].forEach(attr => {
      const value = u.getAttribute(attr);
      if (value && !value.startsWith("#")) u.removeAttribute(attr);
    });
    const xlink = u.getAttributeNS && u.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (xlink && !xlink.startsWith("#")) u.removeAttributeNS("http://www.w3.org/1999/xlink", "href");
  });
  // images → figure (+ caption from title if present, else no forced caption)
  root.querySelectorAll("img").forEach(img => {
    /* `decoding = "sync"` made the browser decode every photo on the main thread
       while it laid the sheet out — seconds of jank on an image-heavy note, on
       every keystroke. imagesReady() awaits img.decode() before pagination, so
       "async" measures exactly the same and stays off the typing path. */
    img.loading = "eager"; img.decoding = "async";
    // No load listener here: imagesReady() already waits for load before
    // pagination. Listening unconditionally made every render queue another
    // render (new <img> → load → render → …) for any document with an image.
    // an image that is the sole content of a <p> becomes a top-level <figure>
    const par = img.parentElement;
    if (par && par.tagName === "P" && par.childElementCount === 1 && !par.textContent.trim()){
      const fig = document.createElement("figure");
      par.replaceWith(fig); fig.appendChild(img);
      const cap = img.getAttribute("title");
      if (cap) { const fc = document.createElement("figcaption"); fc.textContent = cap; fig.appendChild(fc); }
    } else if (par && par.tagName !== "FIGURE") {
      const fig = document.createElement("figure");
      img.replaceWith(fig); fig.appendChild(img);
      const cap = img.getAttribute("title");
      if (cap) { const fc = document.createElement("figcaption"); fc.textContent = cap; fig.appendChild(fc); }
    }
  });
  // a lone <svg> inside a <p> becomes a figure (atomic for the paginator)
  root.querySelectorAll("p > svg").forEach(svg => {
    const p = svg.parentElement;
    // Ignore text inside the SVG itself (labels); only reject real prose around it.
    const onlySvg = p && [...p.childNodes].every(n => n === svg || (n.nodeType === 3 && !n.textContent.trim()));
    if (p && p.childElementCount === 1 && onlySvg){
      const fig = document.createElement("figure"); p.replaceWith(fig); fig.appendChild(svg);
    }
  });
  // tables → wrapper (lets the paginator split by rows)
  root.querySelectorAll("table").forEach(t => {
    if (t.parentElement && t.parentElement.classList.contains("table-wrap")) return;
    const w = document.createElement("div"); w.className = "table-wrap";
    t.replaceWith(w); w.appendChild(t);
  });
  // heading semantics: first H1 = document title; later H1s look like sections.
  // A lone short paragraph immediately before the first H1 becomes the kicker line ("G11, Phy, U4:").
  const h1s = root.querySelectorAll("h1");
  h1s.forEach((h, i) => { if (i > 0) h.classList.add("sectionlike"); });
  if (h1s.length){
    let prev = h1s[0].previousElementSibling;
    if (prev && prev.tagName === "P" && prev.textContent.trim().length <= 60) prev.classList.add("doc-kicker-line"), prev.style.marginBottom = ".1em";
  }
  /* @@align:size@@ directives, then the Uni.note wrapper + gear on every photo,
     then the line stamps a resize needs to find its own markdown line. */
  try { applyMediaDirectives(root); } catch(_){}
  if (liveMedia){
    try { decorateMedia(root); } catch(_){}
    try { stampMediaLines(root, srcMd); } catch(_){}
  }
  applySentenceSpacing(root);
  /* a reading surface learns which span of the source produced each block, so
     moving between reading, editing and previewing lands on the same segment */
  if (liveMedia && srcMd != null){ try { stampBlocks(root, srcMd); } catch(_){} }
}

/* ---------------- pagination: blocks → columns → pages ---------------- */
function newPage(pagesRoot, pageNo){
  const page = document.createElement("section");
  page.className = "page";
  const cols = [];
  for (let i = 0; i < S.cols; i++){
    const c = document.createElement("div");
    c.className = "col sheet" + (S.rules ? " rules" : "") + (S.justify ? "" : " no-justify") + (S.hyphens ? "" : " no-hyphens");
    page.appendChild(c); cols.push(c);
  }
  if (S.footer || S.pageno){
    const f = document.createElement("div"); f.className = "pagefoot";
    f.innerHTML = "<span>" + escapeHtml(S.footer || "") + "</span><span>" + (S.pageno ? pageNo : "") + "</span>";
    page.appendChild(f);
  }
  pagesRoot.appendChild(page);
  return cols;
}
/* NOTE: scrollHeight of a fixed-height column is always >= clientHeight,
   so measure the real content bottom (last flow child's rect) instead. */
function contentHeight(col){
  const last = col.lastElementChild;
  if (!last) return 0;
  const mb = parseFloat(getComputedStyle(last).marginBottom) || 0;
  return last.getBoundingClientRect().bottom - col.getBoundingClientRect().top + mb;
}
const overflows = col => contentHeight(col) > col.clientHeight + 1;

/* Group sections (h2/h3/sectionlike-h1 + everything until the next such
   heading) into .topic-group wrappers. `auto` groups every topic; otherwise
   only topics tagged with a preceding <!-- keep-topic --> line (a tag with no
   heading after it groups the next single block). Break directives close the
   current group and pass through untouched. */
function groupTopics(blocks, auto){
  const isStarter = n => n.tagName === "H2" || n.tagName === "H3" || (n.tagName === "H1" && n.classList.contains("sectionlike"));
  const out = [];
  let cur = null, keep = false;
  const close = () => { if (cur){ out.push(cur); cur = null; } };
  const open = marked => { cur = document.createElement("div"); cur.className = "topic-group"; if (marked) cur.dataset.keep = "1"; };
  for (const n of blocks){
    if (n.dataset && n.dataset.break === "topic"){ keep = true; continue; }
    if (n.dataset && (n.dataset.break === "column" || n.dataset.break === "page")){ close(); out.push(n); continue; }
    if (isStarter(n) && (auto || keep)){ close(); open(keep); keep = false; cur.appendChild(n); }
    else if (cur){ cur.appendChild(n); }
    else if (keep){ open(true); keep = false; cur.appendChild(n); close(); }
    else out.push(n);
  }
  close();
  return out;
}

function paginate(contentRoot){
  // Measure at true print scale. Chromium's rect geometry under CSS `zoom`
  // is not a reliable basis for pagination. The preview is transform-scaled and
  // clientHeight is not scaled, so the transform is switched off while packing;
  // applyZoomScale() puts the scale back when the pack is done.
  pagesEl.style.transform = "none";
  pagesEl.innerHTML = "";
  let pageNo = 1;
  let cols = newPage(pagesEl, pageNo), ci = 0;
  const col = () => cols[ci];
  const advance = (forcePage) => {
    if (forcePage || ci >= cols.length - 1){ pageNo++; cols = newPage(pagesEl, pageNo); ci = 0; }
    else ci++;
  };
  const blocks = [...contentRoot.childNodes].filter(n => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim()));
  // normalise stray text nodes into <p>
  let norm = blocks.map(n => {
    if (n.nodeType === 3){ const p = document.createElement("p"); p.textContent = n.textContent.trim(); return p; }
    return n;
  });
  // "Keep topics intact" mode (or explicit <!-- keep-topic --> tags): wrap each
  // section in a .topic-group so the packer can move it to a fresh column
  // whole, instead of letting it start at the foot of the current one.
  if (S.topicFit || norm.some(n => n.nodeType === 1 && n.dataset && n.dataset.break === "topic")){
    norm = groupTopics(norm, S.topicFit);
  }

  let placedBlocks = 0;
  for (let bi = 0; bi < norm.length; bi++){
    let node = norm[bi];
    // A break before any content must not manufacture a blank first column/page.
    // Later consecutive breaks are left alone (an intentional blank column/page).
    if (node.dataset && node.dataset.break === "column"){ if (placedBlocks) advance(false); continue; }
    if (node.dataset && node.dataset.break === "page"){ if (placedBlocks) advance(true); continue; }
    // keep headings with (at least the start of) what follows
    place(node, norm[bi+1]);
    placedBlocks++;
  }
  // drop a trailing empty page if breaks created one
  const allPages = [...pagesEl.querySelectorAll(".page")];
  const last = allPages[allPages.length-1];
  if (allPages.length > 1 && last && ![...last.querySelectorAll(".col")].some(c => c.childNodes.length)) last.remove();
  fitWideMath();        // shrinking wide maths changes heights, so it runs first
  enforceColumnFit();
  applyZoomScale();     // restore the preview scale for the finished pack
  updateStats();        // also re-sizes the scaled wrapper

  /* A topic enters the current column only when it fits the remaining space
     completely; otherwise it moves — whole — to the top of the next column.
     Topics taller than a full column split as usual (block by block). */
  function placeTopic(node){
    col().appendChild(node);
    if (!overflows(col())) return;
    col().removeChild(node);
    if (col().childNodes.length) advance(false);
    col().appendChild(node);
    if (!overflows(col())) return;
    col().removeChild(node);
    splitPlace(node, true);
  }

  function place(node, nextNode){
    if (node.classList && node.classList.contains("topic-group")){ placeTopic(node); return; }
    // heading keep-with-next: need heading + a little of next block in same column
    if (/^H[1-4]$/.test(node.tagName) && nextNode){
      col().appendChild(node);
      const need = 26; // px of following content
      if (contentHeight(col()) > col().clientHeight - need && col().childNodes.length > 1){
        col().removeChild(node); advance(false); col().appendChild(node);
      }
      if (overflows(col()) && col().childNodes.length > 1){ col().removeChild(node); advance(false); col().appendChild(node); }
      return;
    }
    col().appendChild(node);
    if (!overflows(col())) return;
    // doesn't fit here…
    if (col().childNodes.length === 1){
      // alone in a fresh column but still too tall → must split it in place
      col().removeChild(node);
      splitPlace(node, /*freshColumn=*/true);
      return;
    }
    col().removeChild(node);
    // try to fill the remaining space with the head of a splittable block
    if (isSplittable(node) && splitPlace(node, false)) return;
    advance(false);
    col().appendChild(node);
    if (overflows(col())){ col().removeChild(node); splitPlace(node, true); }
  }

  function isSplittable(node){
    return ["UL","OL","P","BLOCKQUOTE","PRE"].includes(node.tagName)
        || (node.classList && node.classList.contains("table-wrap"));
  }

  /* Split `node` across the current column (remainder) and following
     columns. Returns true if any part was placed. */
  function splitPlace(node, freshColumn){
    const parts = splitUnits(node);       // {shellProto, units:[Node...]} or null
    if (!parts){
      // Atomic block. In a fresh column we have no choice but to place it
      // (flagged). In a partly-filled column, decline so the caller moves
      // it to the next column instead of clipping it here.
      if (!freshColumn) return false;
      col().appendChild(node); node.classList.add("overflow-note");
      renderErrors.push("Oversized block placed without splitting: <" + node.tagName.toLowerCase() + "> " + node.textContent.trim().slice(0,80) + "…");
      return true;
    }
    let { shellProto, units } = parts;
    let placedAny = false, guard = 0, unitIndex = 0; // index, not shift(): O(n) on huge blocks
    const decorateShell = shell => {
      if (!placedAny && parts.decorateFirstShell) parts.decorateFirstShell(shell);
    };
    while (unitIndex < units.length && guard++ < 5000){
      const shell = shellProto.cloneNode(false);
      decorateShell(shell);
      if (placedAny) shell.classList.add("split-continuation");
      // for <ol> continuations keep numbering
      if (shell.tagName === "OL" && placedAny) shell.start = (shellProto._nextStart || 1);
      col().appendChild(shell);
      let took = 0;
      // Batch-append with binary refinement: overflow is monotonic as units
      // are added, so this finds the identical fill point as one-by-one
      // appending but with O(log n) forced layouts instead of one per word.
      let batch = (shell.tagName === "P" || shell.tagName === "PRE" || shell.tagName === "BLOCKQUOTE") ? 32 : 8;
      while (unitIndex < units.length){
        const n = Math.min(batch, units.length - unitIndex);
        for (let j = 0; j < n; j++) shellAppend(shell, units[unitIndex + j]);
        if (!overflows(col())){
          unitIndex += n; took += n; placedAny = true;
          batch = Math.min(batch * 2, 256);
          continue;
        }
        for (let j = n - 1; j >= 0; j--) shellRemove(shell, units[unitIndex + j]);
        if (n === 1) break;
        batch = Math.max(1, Math.floor(n / 2));
      }
      if (shell.tagName === "OL") shellProto._nextStart = (shell.start || 1) + took;
      if (!took){
        col().removeChild(shell);
        if (!freshColumn && col().childNodes.length){ advance(false); freshColumn = true; continue; }
        // single unit taller than a whole column: force-place it (flagged)
        const sh2 = shellProto.cloneNode(false);
        decorateShell(sh2);
        if (placedAny) sh2.classList.add("split-continuation");
        shellAppend(sh2, units[unitIndex++]);
        sh2.classList.add("overflow-note"); col().appendChild(sh2); placedAny = true;
        renderErrors.push("Very long item could not be split further (may overflow its column). Shorten the bullet/paragraph or add a manual break.");
        if (unitIndex < units.length) advance(false);
      } else if (unitIndex < units.length){
        shell.classList.add("split-head");
        advance(false); freshColumn = true;
      }
      if (shell.parentNode && !shellChildCount(shell)) shell.remove();
    }
    if (unitIndex < units.length) {
      renderErrors.push("A very large block could not be paginated completely; split it into smaller sections.");
    }
    return placedAny;
  }

  function shellAppend(shell, unit){
    if (shell.classList && shell.classList.contains("table-wrap")) shell.querySelector("tbody").appendChild(unit);
    else shell.appendChild(unit);
  }
  function shellRemove(shell, unit){ if (unit.parentNode) unit.parentNode.removeChild(unit); }
  function shellChildCount(shell){
    if (shell.classList && shell.classList.contains("table-wrap")) return shell.querySelectorAll("tbody tr").length;
    return shell.childNodes.length;
  }

  function splitUnits(node){
    if (node.classList && node.classList.contains("topic-group")){
      // split a too-tall topic at section-block granularity
      const units = [...node.children];
      return units.length > 1 ? { shellProto: node.cloneNode(false), units } : null;
    }
    if (node.tagName === "UL" || node.tagName === "OL"){
      const shell = node.cloneNode(false);
      const units = [...node.children].map(li => li.cloneNode(true));
      return units.length ? { shellProto: shell, units } : null;
    }
    if (node.classList && node.classList.contains("table-wrap")){
      const tbl = node.querySelector("table"); if (!tbl) return null;
      // Include footer rows: dropping <tfoot> would silently lose content when a table splits.
      const rows = [...tbl.querySelectorAll("tbody tr, tfoot tr")];
      if (!rows.length) return null; // atomic path: never let an unsplittable table vanish
      const caption = tbl.querySelector(":scope > caption");
      return {
        shellProto: makeTableShell(tbl),
        units: rows.map(r => r.cloneNode(true)),
        table:true,
        decorateFirstShell: caption ? shell => {
          const t = shell.querySelector("table");
          if (t && !t.querySelector(":scope > caption")) t.insertBefore(caption.cloneNode(true), t.firstChild);
        } : null
      };
    }
    if (node.tagName === "P" || node.tagName === "BLOCKQUOTE" || node.tagName === "PRE" || node.tagName === "FIGURE"){
      const shell = node.cloneNode(false);
      // units = child nodes; text nodes expanded word-by-word; <pre> by lines.
      // A single oversized token (long URL, minified code, huge hash) has no
      // whitespace split point, so chunk it by characters — otherwise it is one
      // unsplittable unit that overflows and gets clipped by overflow:hidden.
      let units = [];
      const CHUNK = 120;
      const pushText = txt => {
        if (!txt) return;
        if (txt.length > CHUNK){
          for (let i = 0; i < txt.length; i += CHUNK) units.push(document.createTextNode(txt.slice(i, i + CHUNK)));
        } else units.push(document.createTextNode(txt));
      };
      if (node.tagName === "PRE"){
        node.textContent.split("\n").forEach(line => pushText(line + "\n"));
      } else {
        [...node.childNodes].forEach(ch => {
          if (ch.nodeType === 3) ch.textContent.split(/(?<=\s)/).forEach(pushText);
          else units.push(ch.cloneNode(true));
        });
      }
      if (units.length < 2) return null;
      return { shellProto: shell, units };
    }
    return null;
  }
  function makeTableShell(tbl){
    const shellTbl = tbl.cloneNode(false);
    const cg = tbl.querySelector("colgroup"), th = tbl.querySelector("thead");
    if (cg) shellTbl.appendChild(cg.cloneNode(true));
    if (th) shellTbl.appendChild(th.cloneNode(true));
    shellTbl.appendChild(document.createElement("tbody"));
    const wrap = document.createElement("div"); wrap.className = "table-wrap"; wrap.appendChild(shellTbl);
    // make cloneNode(false) on the wrapper produce a fresh full shell:
    wrap.cloneNode = () => { const w = document.createElement("div"); w.className = "table-wrap"; w.appendChild(shellTbl.cloneNode(true)); return w; };
    return wrap;
  }
}

/* Last line of defence against clipped text. The packer works from the boxes it
   can see; ink can still reach past a column's last box (tall fractions, very
   tight line-height, a table's final row, sub/superscripts). Anything that ends
   up below a column is handed to the next column here — silently losing content
   is never acceptable, and a slightly short column is invisible. */
function enforceColumnFit(){
  const trueBottom = (col) => {
    const cb = col.getBoundingClientRect();
    let deepest = 0;
    for (const el of col.querySelectorAll("*")){
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (el.closest("svg") || (el.classList && el.classList.contains("katex-mathml"))) continue;
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom - cb.top > deepest) deepest = r.bottom - cb.top;
    }
    const w = document.createTreeWalker(col, NodeFilter.SHOW_TEXT);
    let tn;
    while ((tn = w.nextNode())){
      if (!tn.textContent.trim()) continue;
      const rg = document.createRange(); rg.selectNodeContents(tn);
      for (const r of rg.getClientRects()) if (r.height && r.bottom - cb.top > deepest) deepest = r.bottom - cb.top;
    }
    return deepest;
  };
  const columnAt = (pi, ci) => {
    const page = pagesEl.querySelectorAll(".page")[pi];
    if (!page) return null;
    const cols = [...page.querySelectorAll(".col")];
    if (ci < cols.length - 1) return cols[ci + 1];
    const nextPage = pagesEl.querySelectorAll(".page")[pi + 1];
    if (nextPage) return nextPage.querySelector(".col");
    const made = newPage(pagesEl, pagesEl.querySelectorAll(".page").length + 1);
    return made[0];
  };
  const pages = () => [...pagesEl.querySelectorAll(".page")];
  for (let pi = 0; pi < pages().length; pi++){
    const cols = [...pagesEl.querySelectorAll(".page")[pi].querySelectorAll(".col")];
    for (let ci = 0; ci < cols.length; ci++){
      const col = pagesEl.querySelectorAll(".page")[pi].querySelectorAll(".col")[ci];
      let guard = 0;
      while (guard++ < 80){
        const over = trueBottom(col) - col.clientHeight;
        if (over <= 0.5 || !col.lastElementChild) break;
        const last = col.lastElementChild;
        const target = columnAt(pi, ci);
        if (!target) break;
        if (col.children.length > 1){ target.insertBefore(last, target.firstChild); continue; }
        /* one over-tall block left: move its tail, keeping the head in place */
        if (last.children.length > 1){
          let moved = 0;
          while (last.children.length > 1 && moved < 40){
            target.insertBefore(last.lastElementChild, target.firstChild);
            moved++;
            if (trueBottom(col) - col.clientHeight <= 0.5) break;
          }
          if (last.children.length <= 1 && trueBottom(col) - col.clientHeight > 0.5){
            target.insertBefore(last, target.firstChild);
          }
        }
        break;
      }
    }
  }
  /* nothing should be left holding a page open on its own */
  const all = pages();
  if (all.length > 1){
    all.forEach(pg => {
      const cols = [...pg.querySelectorAll(".col")];
      if (cols.every(c => !c.childNodes.length)) pg.remove();
    });
  }
}

/* shrink any display equation / table wider than its column */
function fitWideMath(){
  document.querySelectorAll(".col .math-display").forEach(d => {
    d.style.fontSize = "";
    let guard = 0;
    while (d.scrollWidth > d.clientWidth + 1 && guard++ < 12){
      const cur = parseFloat(getComputedStyle(d).fontSize);
      d.style.fontSize = (cur * 0.92) + "px";
    }
  });
  // Inline formulas need the same horizontal protection; otherwise one long
  // fraction can be clipped by the fixed-width, overflow-hidden column.
  document.querySelectorAll(".col .katex").forEach(k => {
    if (k.closest(".math-display")) return;
    k.style.fontSize = "";
    const col = k.closest(".col");
    if (!col) return;
    let guard = 0;
    while (k.getBoundingClientRect().width > col.clientWidth + 1 && guard++ < 16){
      const cur = parseFloat(getComputedStyle(k).fontSize);
      if (!Number.isFinite(cur) || cur <= 1) break;
      k.style.fontSize = (cur * 0.92) + "px";
    }
  });
  document.querySelectorAll(".col table").forEach(t => {
    t.style.fontSize = "";
    let guard = 0;
    while (t.scrollWidth > t.clientWidth + 1 && guard++ < 8){
      const cur = parseFloat(getComputedStyle(t).fontSize);
      t.style.fontSize = (cur * 0.93) + "px";
    }
  });
}

/* ---------------- stats / errors ---------------- */
function updateStats(){
  const text = editor.value;
  const words = (text.match(/\S+/g) || []).length;
  const formulas = document.querySelectorAll("#pages .katex").length;
  const pgs = document.querySelectorAll("#pages .page").length;
  $("#stats").innerHTML = "<b>" + words.toLocaleString() + "</b> words · <b>" + formulas + "</b> formulas · <b>" + pgs + "</b> page" + (pgs===1?"":"s");
  const pageInfoEl = $("#pageinfo");
  if (pageInfoEl) pageInfoEl.textContent = pgs + " page" + (pgs===1?"":"s") + " · " + S.cols + (S.cols===1?" column":" columns") + " · " + (S.paper==="letter"?"US Letter":"A4");
  const lines = text ? text.split("\n").length : 0;
  const meta = $("#editor-meta");
  if (meta) meta.textContent = lines.toLocaleString() + " line" + (lines===1?"":"s");
  const badge = $("#errbadge");
  if (renderErrors.length){ badge.style.display = "inline-block"; badge.textContent = "⚠ " + renderErrors.length + " rendering problem" + (renderErrors.length===1?"":"s"); }
  else badge.style.display = "none";
  applyZoomScale();     // the wrapper must know the new sheet height
  syncHeaderHeight();
}
$("#errbadge").addEventListener("click", () => {
  $("#errlist").innerHTML = renderErrors.map(e => "<li>" + escapeHtml(e) + "</li>").join("");
  $("#errors").showModal();
});
$("#btn-close-errors").addEventListener("click", () => $("#errors").close());

/* ---------------- render driver ---------------- */
let debounce = null;
/* Wait for images to decode BEFORE paginating — otherwise a not-yet-loaded
   image measures as 0px tall, gets placed at a column bottom, and is then
   clipped when its real height arrives. (Classic paste-to-print bug.) */
async function imagesReady(root, errors, isCurrent){
  const imgs = [...root.querySelectorAll("img")];
  const stillCurrent = () => !isCurrent || isCurrent();
  await Promise.all(imgs.map(async img => {
    if (img.complete && img.naturalWidth) return;
    const ev = new Promise(r => { img.addEventListener("load", r, {once:true}); img.addEventListener("error", r, {once:true}); });
    const dec = (img.decode ? img.decode().catch(() => {}) : Promise.resolve());
    const finished = await Promise.race([
      Promise.all([ev, dec]).then(() => true),
      new Promise(r => setTimeout(() => r(false), 2500))
    ]);
    if (!stillCurrent()) return;
    if (!finished){
      // We paginate provisionally now; refresh exactly once when this slow
      // image actually arrives (normal-speed images never take this path).
      if (img.complete && img.naturalWidth) queueRepaginate();
      else if (!img.complete) img.addEventListener("load", () => { if (stillCurrent()) queueRepaginate(); }, { once:true });
    }
    if (!img.naturalWidth){
      const src = (img.getAttribute("src") || "").slice(0, 90);
      errors.push((finished || img.complete)
        ? "Image failed to load (check the URL or re-paste it): " + src
        : "Image is still loading; the preview will refresh when it arrives: " + src);
    }
  }));
}
let renderSequence = 0;
async function renderNow(){
  const mySequence = ++renderSequence;
  await ensureSheetFontReady();   // measure with the chosen face, not its fallback
  await IMG_READY;   // embedded-image tags resolve against the loaded browser store
  await imgEnsure(imgIdsIn(editor.value));   // page back in only what this note uses
  if (mySequence !== renderSequence) return false;
  const myErrors = [];
  const root = renderMarkdown(editor.value || "", myErrors);
  await imagesReady(root, myErrors, () => mySequence === renderSequence);
  if (mySequence !== renderSequence) return false; // a newer edit superseded this render
  renderErrors = myErrors;
  paginate(root);
  if (anchorPending){
    restorePreviewAnchor();
    /* the browser may lay out once more after zoom is restored */
    requestAnimationFrame(() => { if (!anchorPending) return; });
  }
  return true;
}
/* ---------------- keep your place across a re-pagination ----------------
   Opening or closing a side panel changes the column width, so the sheet
   re-paginates and every heading moves. Without this the reader was thrown back
   to the top of the sheet by a button that is only supposed to change the
   chrome. The heading under the top edge is remembered together with its offset,
   and put back once the new pagination is in place. */
let anchorPending = null;
function currentScroller(){
  const pv = $("#preview-pane");
  if (!pv) return null;
  const cs = getComputedStyle(pv);
  const own = (cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "overlay") &&
              pv.scrollHeight > pv.clientHeight + 4;
  return own ? pv : (document.scrollingElement || document.documentElement);
}
function scrollPosOf(sc){ return sc === $("#preview-pane") ? sc.scrollTop : Math.max(0, window.pageYOffset || 0); }
function scrollToPos(sc, y){
  if (sc === $("#preview-pane")) { sc.scrollTop = y; return; }
  try { window.scrollTo(0, y); } catch(_) { sc.scrollTop = y; }
}
function computePreviewAnchor(){
  const pv = $("#preview-pane");
  if (!pv || pv.classList.contains("empty")) return null;
  const sc = currentScroller();
  if (!sc) return null;
  const heads = [...pv.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  if (!heads.length) return null;
  const line = sc === pv ? pv.getBoundingClientRect().top : 0;
  let best = null, bestTop = -Infinity;
  for (const h of heads){
    const r = h.getBoundingClientRect();
    if (r.top <= line + 2 && r.top > bestTop){ best = h; bestTop = r.top; }
  }
  if (!best) best = heads[0], bestTop = best.getBoundingClientRect().top;
  return { index: heads.indexOf(best), text: best.textContent.trim(), offset: Math.round(bestTop - line),
           atTop: scrollPosOf(sc) < 2 };
}
function applyPreviewAnchor(a){
  if (!a) return;
  const pv = $("#preview-pane");
  if (!pv) return;
  const sc = currentScroller();
  if (!sc) return;
  /* reading from the very top: stay at the very top, never scroll down to line
     the first heading up with the edge */
  if (a.atTop){ scrollToPos(sc, 0); return; }
  const heads = [...pv.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  if (!heads.length) return;
  let target = heads[a.index];
  if (!target || target.textContent.trim() !== a.text) target = heads.find(h => h.textContent.trim() === a.text) || null;
  if (!target) return;
  const line = sc === pv ? pv.getBoundingClientRect().top : 0;
  const delta = Math.round(target.getBoundingClientRect().top - line) - a.offset;
  if (Math.abs(delta) < 2) return;
  scrollToPos(sc, Math.max(0, scrollPosOf(sc) + delta));
}
function capturePreviewAnchor(){
  const a = computePreviewAnchor();
  if (!a) return null;
  anchorPending = a;
  /* if no render lands (nothing actually changed), never apply this to a much
     later edit */
  clearTimeout(capturePreviewAnchor._t);
  capturePreviewAnchor._t = setTimeout(() => { if (anchorPending === a) anchorPending = null; }, 4000);
  return a;
}
function restorePreviewAnchor(){
  const a = anchorPending;
  anchorPending = null;
  applyPreviewAnchor(a);
}
function showFatalError(error){
  const message = error && error.message ? error.message : String(error || "Unknown render error");
  renderErrors = [message];
  pagesEl.innerHTML = '<div class="fatal-error" role="alert"><strong>The preview could not be rendered.</strong>' +
    escapeHtml(message) + '<br>Your editor content is untouched. Fix the problem above, then edit or reload to render again.</div>';
  try { updateStats(); } catch(_){}
}
function reportRenderError(error){
  console.error(error);
  showFatalError(error);
  try { toast("Render error: " + (error && error.message ? error.message : error)); } catch(_){}
}
/* A 3,000-heading sheet takes seconds to paginate; re-running that after every
   pause turned typing into a slideshow. The debounce now follows the measured
   cost of the last render: the heavier the sheet, the longer the preview waits
   for a real pause. Small sheets keep the snappy 220 ms. */
let renderCostMs = 0;
function renderDelay(){
  if (renderCostMs > 2500) return 1400;
  if (renderCostMs > 1200) return 900;
  if (renderCostMs > 600) return 450;
  return 220;
}
/* ---------------- Export/print freeze ----------------
   Opening the browser's print preview emulates a different viewport, which fires
   this page's own `resize` handlers — and those re-paginate, i.e. they destroy and
   rebuild the very DOM the print compositor is snapshotting. Nothing may re-render
   between the hand-off to the browser and the moment its dialog closes, so the
   whole render pipeline is held still for that window instead of racing it. */
var printHold = false, printHoldPending = false, printHoldWatchdog = null;
function holdRenderForPrint(hold){
  if (hold){
    if (printHold) return;
    printHold = true;
    if (debounce){ clearTimeout(debounce); debounce = null; }   // drop the queued render
    repaginateQueued = false;
    renderSequence++;        // any render still awaiting a promise stops at its next checkpoint
    /* safety valve: if a browser never fires afterprint, the editor must not
       stay frozen for the rest of the session */
    clearTimeout(printHoldWatchdog);
    printHoldWatchdog = setTimeout(() => holdRenderForPrint(false), 120000);
    return;
  }
  if (!printHold) return;
  printHold = false;
  clearTimeout(printHoldWatchdog); printHoldWatchdog = null;
  if (printHoldPending){ printHoldPending = false; queueRender(); }  // sheet went stale while held
}
function queueRender(){
  if (printHold){ printHoldPending = true; return; }   // refresh once, after the print dialog closes
  clearTimeout(debounce);
  debounce = setTimeout(async () => {
    debounce = null;
    const t0 = (performance && performance.now) ? performance.now() : Date.now();
    try { await renderNow(); } catch(e) { reportRenderError(e); }
    const cost = ((performance && performance.now) ? performance.now() : Date.now()) - t0;
    renderCostMs = Math.round(cost);
  }, renderDelay());
}
async function flushRender(){
  if (debounce){ clearTimeout(debounce); debounce = null; }
  await renderNow();
}
function queueRepaginate(){
  if (printHold){ printHoldPending = true; return; }
  if (repaginateQueued) return; repaginateQueued = true;
  setTimeout(() => { repaginateQueued = false; queueRender(); }, 60);
}
editor.addEventListener("input", () => { saveContent(); histNoteInput(); queueRender(); });
document.getElementById("controls").addEventListener("input", e => {
  if (e.target && e.target.id === "opt-zoom") S.zoomMode = "manual";
  readControls({ sync: false });
  /* the control under the thumb keeps its own fill and readout, every tick */
  if (e.target && e.target.type === "range"){
    setRangeFill(e.target);
    const out = RANGE_FIELDS.find(([sel]) => sel === "#" + e.target.id);
    if (out && out[2]){ const el = $(out[2]); if (el) el.textContent = out[3](S[out[1]]); }
  }
  queueRender();
});
document.getElementById("controls").addEventListener("change", () => { flushPersistSettings(); readControls(); queueRender(); });
/* opening or closing a group can re-wrap the head; keep the sticky offset true */
document.getElementById("controls").addEventListener("toggle", () => { syncHeaderHeight(); }, true);
window.addEventListener("resize", () => { syncHeaderHeight(); applyCSSVars(); queueRepaginate(); });

/* ---------------- design panel interactions ---------------- */
function syncHeaderHeight(){
  const header = $(".app-header");
  if (header) document.documentElement.style.setProperty("--header-h", header.offsetHeight + "px");
  /* the inspector's sticky group labels sit below its sticky head, so they need
     its real height: the head wraps to two lines on a narrow sidebar */
  const inspHead = document.querySelector("#controls .inspector-head");
  if (inspHead) document.documentElement.style.setProperty("--insp-head-h", inspHead.offsetHeight + "px");
}
function setDesignOpen(open, persist = true){
  if (document.body.classList.contains("design-closed") === open) capturePreviewAnchor();
  document.body.classList.toggle("design-closed", !open);
  const btn = $("#btn-design");
  if (btn) btn.setAttribute("aria-expanded", String(open));
  const panel = $("#controls");
  if (panel) panel.inert = !open;
  if (persist) {
    lsSet("cheatsheet-studio.design", open ? "open" : "closed");
  }
  requestAnimationFrame(() => { syncHeaderHeight(); applyCSSVars(); queueRepaginate(); });
}
$("#btn-design").addEventListener("click", () => {
  setDesignOpen(document.body.classList.contains("design-closed"));
});
const closeDesignBtn = $("#btn-close-design");
if (closeDesignBtn) closeDesignBtn.addEventListener("click", () => setDesignOpen(false));
syncHeaderHeight();
try {
  const designPref = lsGet("cheatsheet-studio.design");
  if (designPref === "closed" || (designPref === null && window.matchMedia("(max-width: 1180px)").matches)) {
    setDesignOpen(false, false);
  } else if (designPref === "open") {
    setDesignOpen(true, false);
  }
} catch(e) {}

document.querySelectorAll(".segmented").forEach(group => {
  group.addEventListener("click", e => {
    const btn = e.target.closest("button[data-value]");
    if (!btn) return;
    group.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
    readControls();
    /* switching to a bundled webfont must not repaginate against the fallback
       face and then reflow once the real one lands */
    if (group.id === "seg-fontfamily") ensureSheetFontReady().then(() => queueRender());
    else queueRender();
  });
});

document.querySelectorAll("#sw-sheetbg .swatch[data-value]").forEach(btn => {
  btn.addEventListener("click", () => setSettings({ sheetBg: btn.dataset.value }, false));
});
const sheetBgCustom = $("#opt-sheetbg-custom");
if (sheetBgCustom) sheetBgCustom.addEventListener("input", () => setSettings({ sheetBg: sheetBgCustom.value }, false));

document.querySelectorAll(".preset-chip").forEach(chip => {
  chip.addEventListener("click", () => {
    const preset = STYLE_PRESETS[chip.dataset.preset];
    if (!preset) return;
    setSettings({ ...preset });
    toast(chip.textContent.trim() + " preset applied");
  });
});

$("#btn-reset-style").addEventListener("click", async () => {
  if (!await askConfirm("Reset all design settings to the clean defaults? Your content and footer text will be kept.", { title: "Reset the design?", okLabel: "Reset design" })) return;
  setSettings({ ...defaultSettings, footer: S.footer, zoom: S.zoom, zoomMode: S.zoomMode, uiTheme: S.uiTheme });
  toast("Design reset to the clean look");
});

$("#btn-fit").addEventListener("click", () => {
  setSettings({ zoomMode:"fit", zoom: calculateFitZoom() }, false);
});
$("#btn-zoom-100").addEventListener("click", () => setSettings({ zoomMode:"manual", zoom: 1 }, false));

// Floating help/print panels close on outside click or Escape, like menus should.
document.addEventListener("click", e => {
  document.querySelectorAll(".help-menu[open], .print-check[open]").forEach(panel => {
    if (!panel.contains(e.target)) panel.open = false;
  });
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  document.querySelectorAll(".help-menu[open], .print-check[open]").forEach(panel => { panel.open = false; });
});

/* ---------------- insert helpers ---------------- */
function insertAtCursor(text){
  commitPendingEdit();              // the typing before this insertion is its own undo step
  const prev = editor.value;
  const s = editor.selectionStart ?? editor.value.length, e = editor.selectionEnd ?? s;
  editor.setRangeText(text, s, e, "end");
  editor.focus();
  if (editor.value !== prev) doPush(prev);   // insertion = one undo step
  committedBase = editor.value;
  saveContent(); queueRender(); updateHistUI();
}
function fileToDataURL(file){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("Could not read that file."));
    reader.onabort = () => reject(new Error("Reading that file was cancelled."));
    try { reader.readAsDataURL(file); } catch(e) { reject(e); }
  });
}
async function handleImageFile(file){
  if (!file) return;
  if (!file.type || !file.type.startsWith("image/")){ toast("That file is not an image."); return; }
  try {
    askPersistentStorage();
    let url = await fileToDataURL(file);
    if (typeof url !== "string" || !url.startsWith("data:")) throw new Error("The browser did not return image data.");
    url = await fitImageData(url, file.type || "");
    const alt = (file.name || "image").replace(/\.[^.]+$/,"").replace(/[\[\]]/g,"");
    await IMG_READY;
    const id = makeImgId();
    const stored = await imgPut(id, url);
    if (stored){
      // The editor shows a short tag instead of megabytes of base64.
      insertAtCursor("\n\n![" + alt + "](gnote-img:" + id + ")\n\n");
      toast("Image stored — a short tag stands for it in the editor");
    } else {
      insertAtCursor("\n\n![" + alt + "](" + url + ")\n\n");   // storage unavailable: old inline behaviour
      toast("Image embedded");
    }
  } catch(e) {
    console.error(e);
    toast("Could not embed that image: " + (e.message || e));
  }
}
/* Two storage guards for photos on a phone:
   - ask the browser to keep this origin's data (Safari otherwise evicts it after
     a week of not being used, and any browser may evict under pressure);
   - if the photo would not fit in the space that is actually left, scale it down
     on a canvas before storing it, rather than discovering the quota mid-write. */
let persistAsked = false;
function askPersistentStorage(){
  if (persistAsked) return;
  persistAsked = true;
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch(_){}
}
async function storageHeadroom(){
  try {
    if (!navigator.storage || !navigator.storage.estimate) return Infinity;
    const est = await navigator.storage.estimate();
    if (!est || !est.quota) return Infinity;
    return Math.max(0, est.quota - (est.usage || 0));
  } catch(_) { return Infinity; }
}
function loadImageEl(url){
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("could not decode that image"));
    img.src = url;
  });
}
async function fitImageData(url, type){
  const head = await storageHeadroom();
  if (!isFinite(head) || url.length * 2.2 <= head) return url;   // fits comfortably
  try {
    const img = await loadImageEl(url);
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) return url;
    const png = /^image\/png/i.test(type || "");
    let maxSide = 1600;
    for (let attempt = 0; attempt < 3; attempt++){
      const k = Math.min(1, maxSide / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const cx = cv.getContext("2d");
      cx.imageSmoothingQuality = "high";
      if (!png){ cx.fillStyle = "#ffffff"; cx.fillRect(0, 0, w, h); }
      cx.drawImage(img, 0, 0, w, h);
      const out = png ? cv.toDataURL("image/png") : cv.toDataURL("image/jpeg", 0.85);
      if (!isFinite(head) || out.length * 2.2 <= head) return out;
      maxSide = Math.round(maxSide * 0.7);
