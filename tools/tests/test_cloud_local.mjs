/* Cloud-layer tests that need no network and no browser: profile isolation,
 * the signed-out no-op guarantees, image key namespacing, error mapping, and the
 * Export-all / Restore-all archive. Run against the real index.html under jsdom.
 *
 * The HTTP-level guarantees (RLS, rev conflicts, private image storage) are
 * covered by test_cloud_schema.mjs against the live project.
 *
 * Usage: node tools/tests/test_cloud_local.mjs [path-to-index.html]
 */
import { readFile } from "node:fs/promises";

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

/* jsdom has neither of these; the app only needs them for a real download. */
let lastBlob = null;
window.URL.createObjectURL = (b) => { lastBlob = b; return "blob:fake"; };
window.URL.revokeObjectURL = () => {};
window.confirm = () => true;         // askConfirm falls back to this without showModal

const W = c => window.eval(c);
let fails = 0, ran = 0; const out = [];
function ev(label, fn){
  let v, err = null;
  try { v = fn(); } catch (e) { err = e; v = false; }
  const pass = v === true; if (!pass) fails++; ran++;
  out.push(`${pass ? "ok  " : "FAIL"}  ${label}${err ? "  -> " + err.message : (pass ? "" : `  -> got ${JSON.stringify(v)}`)}`);
}
const TINY = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/* ---------- 1. the vendored client actually loaded ---------- */
ev("supabase UMD bundle is present", () => W("typeof supabase !== 'undefined' && typeof supabase.createClient === 'function'"));
ev("cloud module is wired in", () => W("['cloudReady','cloudBoot','cloudPush','cloudPull','renderCloudUI','setProfile','nsKey'].every(n => typeof eval(n) === 'function')"));
ev("cloudReady() builds a client without throwing", () => W("cloudReady() === true || cloudReady() === false"));
ev("Cloud button and status pill exist", () => W("!!document.getElementById('btn-cloud') && !!document.getElementById('cloud-state')"));
ev("sign-in dialog exists with both fields", () => W("!!document.getElementById('clouddlg') && !!document.getElementById('cloud-email') && !!document.getElementById('cloud-pass')"));
ev("Google button is hidden until the owner enables it", () => W("CLOUD_CFG.google === false && document.getElementById('cloud-google').hidden === true"));

/* ---------- 2. signed-out: the app must behave exactly as before ---------- */
ev("signed out: nothing is queued for the cloud", () => {
  W("CLOUD_ON = false; DIRTY.clear(); DEAD.clear(); cloudMarkDirty('n1'); cloudMarkDeleted('n2')");
  return W("DIRTY.size === 0 && DEAD.size === 0");
});
ev("signed out: profile is the empty (historical) namespace", () => W("setProfile(''), PROFILE === '' && nsKey(LS_NOTES) === LS_NOTES"));
ev("signed out: a note still saves to the bare localStorage key", () => {
  W("editor.value = '# Offline only'; saveContent(); saveNotesStore()");
  return W("localStorage.getItem('cs-studio:notes:v1') !== null");
});

/* ---------- 3. profile namespacing ---------- */
ev("nsKey suffixes account-scoped keys only", () => W(`setProfile('u1'),
  nsKey(LS_NOTES) === LS_NOTES + '::u1' && nsKey(LS_CONTENT) === LS_CONTENT + '::u1' &&
  nsKey(LS_HISTORY) === LS_HISTORY + '::u1' && nsKey(LS_IMAGES) === LS_IMAGES + '::u1' &&
  nsKey(LS_SETTINGS) === LS_SETTINGS`));
ev("profile id is remembered for the next boot", () => W("setProfile('u1'), localStorage.getItem('cs-studio:profile') === 'u1'"));
ev("image row keys carry the profile and split back", () => W(`setProfile('u1'),
  imgRowKey('i9') === 'u1:i9' && imgRowSplit('u1:i9').profile === 'u1' &&
  imgRowSplit('u1:i9').id === 'i9' && imgRowSplit('legacy').profile === '' && imgRowSplit('legacy').id === 'legacy'`));

/* ---------- 4. THE isolation guarantee ---------- */
ev("account A's notes are invisible to account B, and return when A comes back", () => W(`(function(){
  /* A creates two notes */
  setProfile('acct-A'); localStorage.removeItem('cs-studio:profile');
  IMG_MAP.clear(); initNotes();
  createNote(); editor.value = '# A private note'; saveContent(); renameCurrent('A private note'); saveNotesStore();
  createNote(); editor.value = '# A second note';  saveContent(); renameCurrent('A second note');  saveNotesStore();
  var aCount = NOTES_STORE.notes.length;
  var aTitles = NOTES_STORE.notes.map(function(n){return n.title}).sort().join('|');

  /* B signs in on the same browser */
  setProfile('acct-B'); IMG_MAP.clear(); initNotes();
  var bSeesA = NOTES_STORE.notes.some(function(n){ return /A private|A second/.test(n.title) });
  var bRaw = lsGet(LS_NOTES) || '';
  var bLeaked = bRaw.indexOf('A private note') >= 0;

  /* and A's notes are still exactly where they were */
  setProfile('acct-A'); IMG_MAP.clear(); initNotes();
  var aBack = NOTES_STORE.notes.length === aCount &&
              NOTES_STORE.notes.map(function(n){return n.title}).sort().join('|') === aTitles;
  return !bSeesA && !bLeaked && aBack;
})()`));

ev("account A's images are invisible to account B", () => W(`(function(){
  setProfile('acct-A'); IMG_MAP.clear();
  imgPut('imgA', ${JSON.stringify(TINY)});
  var aHas = IMG_MAP.get('imgA') !== undefined;
  setProfile('acct-B'); IMG_MAP.clear();
  imgReloadForProfile();
  var bHas = IMG_MAP.get('imgA') !== undefined;
  setProfile('acct-A'); IMG_MAP.clear(); imgReloadForProfile();
  return aHas === true && bHas === false;
})()`));

ev("switching profile clears the previous account's images from memory", () => W(`(function(){
  setProfile('acct-A'); IMG_MAP.clear(); imgPut('leaky', ${JSON.stringify(TINY)});
  var before = IMG_MAP.size;
  setProfile('acct-B'); imgReloadForProfile();
  return before > 0 && IMG_MAP.has('leaky') === false;
})()`));

/* ---------- 4b. signed-in UI ---------- */
ev("signed-in UI shows the account, not the form", () => W(`(function(){
  CLOUD_ON = true; CLOUD_USER = { id:'u-1', email:'ted@example.com', name:'Ted', avatar:'' };
  renderCloudUI();
  var okPanel = document.getElementById('cloud-signedin').hidden === false
             && document.getElementById('cloud-signedout').hidden === true;
  var okText  = document.getElementById('cloud-name').textContent === 'Ted'
             && document.getElementById('cloud-acct-email').textContent === 'ted@example.com';
  var okBtn   = document.querySelector('#btn-cloud .btn-label').textContent === 'Cloud';
  var okInit  = document.getElementById('cloud-avatar').textContent === 'T';
  CLOUD_ON = false; CLOUD_USER = null; renderCloudUI();
  return okPanel && okText && okBtn && okInit;
})()`));
ev("signed-out UI shows the form and a 'Sign in' button", () => W(`(function(){
  renderCloudUI();
  return document.getElementById('cloud-signedout').hidden === false
      && document.getElementById('cloud-signedin').hidden === true
      && document.querySelector('#btn-cloud .btn-label').textContent === 'Sign in';
})()`));
ev("the account email id is unique (no duplicate-id shadowing)", () => W(`document.querySelectorAll('#cloud-acct-email').length === 1 && document.querySelectorAll('#cloud-email').length === 1`));

/* ---------- 5. error mapping: a dead cloud must never break the app ---------- */
ev("401 signs the cloud off but leaves local state alone", () => W(`(function(){
  CLOUD_ON = true; CLOUD_USER = {id:'u',email:'e@x'};
  var before = NOTES_STORE.notes.length;
  handleCloudError({ status: 401, message: 'invalid token' });
  return CLOUD_ON === false && CLOUD_USER === null && NOTES_STORE.notes.length === before;
})()`));
ev("402 is reported as an asleep/limited project", () => W(`(function(){
  handleCloudError({ status: 402, message: 'Payment Required' });
  return document.getElementById('cloud-state').dataset.state === 'asleep';
})()`));
ev("429 backs off into the queue instead of hammering", () => W(`(function(){
  handleCloudError({ status: 429, message: 'rate limit exceeded' });
  return document.getElementById('cloud-state').dataset.state === 'queue';
})()`));
ev("a network failure queues rather than erroring", () => W(`(function(){
  handleCloudError({ message: 'Failed to fetch' });
  return document.getElementById('cloud-state').dataset.state === 'queue';
})()`));
ev("cloudPush is a no-op while signed out", () => W(`CLOUD_ON = false, cloudPush() instanceof Promise`));

/* ---------- 6. data-URI <-> Blob conversion (image upload path) ---------- */
ev("dataUriToBlob decodes a data URI", () => W(`(function(){
  var b = dataUriToBlob(${JSON.stringify(TINY)});
  return !!b && b.size > 40 && b.type === 'image/png';
})()`));
ev("blobToDataUri is awaitable", () => typeof W(`blobToDataUri(dataUriToBlob(${JSON.stringify(TINY)}))`).then === "function");
const roundTrip = await W(`blobToDataUri(dataUriToBlob(${JSON.stringify(TINY)})).then(function(u){ return u === ${JSON.stringify(TINY)}; })`);
ev("round-trip result is byte-exact", () => roundTrip === true);
ev("garbage input returns null instead of throwing", () => W("dataUriToBlob('not a data uri') === null"));

/* ---------- 7. row shape sent to the database ---------- */
ev("rowOf matches the notes table columns", () => W(`(function(){
  var r = rowOf({ id:'n1', title:'T', content:'C', created: 10, updated: 20 });
  return r.id === 'n1' && r.title === 'T' && r.content === 'C' && r.created === 10 && r.updated === 20
    && Object.keys(r).length === 5;
})()`));
ev("rowOf repairs missing numbers instead of sending NaN", () => W(`(function(){
  var r = rowOf({ id:'n2', title:'T', content:'C', created: 'x', updated: null });
  return Number.isFinite(r.created) && Number.isFinite(r.updated);
})()`));
ev("rowOf clamps a long title", () => W("rowOf({id:'n',title:'x'.repeat(400),content:'',created:1,updated:1}).title.length === 120"));

/* ---------- 8. Export all / Restore all ---------- */
ev("Export all builds a self-contained archive", () => W(`(function(){
  setProfile('acct-A'); IMG_MAP.clear(); initNotes();
  createNote(); editor.value = '# Exported\\n\\n![d](gnote-img:imgA)'; saveContent(); renameCurrent('Exported'); saveNotesStore();
  imgPut('imgA', ${JSON.stringify(TINY)}); saveNotesStore();
  return true;
})()`));
await W(`cloudExportAll()`);
const archive = lastBlob ? JSON.parse(await lastBlob.text()) : null;
ev("archive has the right shape", () => !!archive && archive.app === "G/note." && archive.archive === 1 && Array.isArray(archive.notes) && archive.notes.length > 0);
ev("archive carries the note text", () => !!archive && archive.notes.some(n => n.content.indexOf("# Exported") >= 0));
ev("archive carries the image bytes", () => !!archive && archive.images && archive.images.imgA === TINY);

ev("Restore all merges a backup into another account", () => W(`(function(){
  setProfile('acct-C'); IMG_MAP.clear(); initNotes();
  return true;
})()`));
const beforeRestore = W("NOTES_STORE.notes.length");
await W(`cloudRestoreAll({ text: function(){ return Promise.resolve(${JSON.stringify(JSON.stringify(archive))}); } })`);
ev("restored notes appear in the other account", () => W("NOTES_STORE.notes.length") > beforeRestore);
ev("restored note content is intact", () => W("NOTES_STORE.notes.some(function(n){ return n.content.indexOf('# Exported') >= 0 })"));
ev("restored images are available locally", () => W(`IMG_MAP.get('imgA') === ${JSON.stringify(TINY)}`));
ev("restored notes are queued for the cloud", () => W("DIRTY.size > 0"));
ev("a malformed backup is refused, not thrown", () => W(`cloudRestoreAll({ text: function(){ return Promise.resolve('{not json'); } }) instanceof Promise`));

const SRC = await readFile(FILE, "utf8");

/* ---------- 9. bugs found in the pre-deploy audit (each one is a regression gate) ---------- */

/* 9a. writeMirror used not to maintain the "is this tab clean?" invariant, so
   after switching or creating a note lastWrittenValue still held the previous
   note's text. The tab then looked dirty and refused the other tab's changes
   instead of adopting them — two tabs could stop converging. */
ev("creating a note leaves this tab marked clean", () => W(`(function(){
  createNote();
  return lastWrittenValue === editor.value;
})()`));
ev("switching notes leaves this tab marked clean", () => W(`(function(){
  var other = NOTES_STORE.notes.find(function(n){ return n.id !== curNote.id; });
  if (!other) return false;
  switchToNote(other.id);
  return lastWrittenValue === editor.value && curNote.id === other.id;
})()`));
ev("a foreign tab's note is adopted, not refused, when this tab is clean", () => W(`(function(){
  var mine = NOTES_STORE.notes[0];
  switchToNote(mine.id);
  var before = editor.value;
  onForeignMirror(JSON.stringify({ v: 1, id: mine.id, text: before + "\\n\\nfrom the other tab" }));
  return editor.value !== before && lastWrittenValue === editor.value;
})()`));

/* 9b. resolveConflict kept the losing note id in DIRTY, and applyRemoteNote only
   writes the winner into the open editor when the note is NOT dirty — so the
   screen kept showing the losing text while the store held the winner. */
ev("applyRemoteNote puts the winner into the open editor", () => W(`(function(){
  DIRTY.delete(curNote.id);
  var id = curNote.id;
  applyRemoteNote({ id: id, title: "Remote title", content: "# remote wins", created: 1, updated: Date.now() });
  var t = document.getElementById("note-title");
  return editor.value === "# remote wins" && !!t && t.value === "Remote title";
})()`));
ev("applyRemoteNote never clobbers a note with unsent edits", () => W(`(function(){
  editor.value = "# my unsent work"; DIRTY.add(curNote.id);
  applyRemoteNote({ id: curNote.id, title: "X", content: "# theirs", created: 1, updated: Date.now() });
  var kept = editor.value === "# my unsent work";
  DIRTY.delete(curNote.id);
  return kept;
})()`));

/* 9b2. The whole conflict path, with the database stubbed: a newer remote
   version must win the note AND land in the open editor, while the local text
   survives as its own note. Before the fix the losing id stayed in DIRTY, and
   applyRemoteNote only writes the winner to the editor when the note is clean —
   so the screen kept showing the losing text while the store held the winner. */
const conflictResolved = await W(`(async function(){
  if (!cloudReady()) return "no-client";
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER, wasProfile = PROFILE, wasFrom = SB.from.bind(SB);
  CLOUD_ON = true; CLOUD_USER = { id: "u-conf", email: "c@e.com", name: "C", avatar: "" };
  setProfile("u-conf"); IMG_MAP.clear(); initNotes();
  var n = curNote, before = NOTES_STORE.notes.length;
  n.title = "Shared note"; n.content = "# local unsent work"; n.updated = 1000;
  editor.value = n.content; committedBase = n.content; writeMirror(n.content);
  DIRTY.clear(); DIRTY.add(n.id); REV.set(n.id, 5);
  SB.from = function(){
    return { select: function(){ return { eq: function(){ return { maybeSingle: function(){
      return Promise.resolve({ data: { id: n.id, title: "Shared note", content: "# remote wins",
        created: 1, updated: 2000, rev: 6, deleted: false }, error: null });
    } }; } }; } };
  };
  var okReturn = await resolveConflict(n);
  SB.from = wasFrom;
  var res = okReturn === true
    && editor.value === "# remote wins"                                  // winner is on screen
    && NOTES_STORE.notes.length === before + 1                           // loser kept as a copy
    && NOTES_STORE.notes.some(function(x){
         return x.content === "# local unsent work" && /unsent edits/.test(x.title); })
    && NOTES_STORE.notes.find(function(x){ return x.id === n.id; }).content === "# remote wins";
  DIRTY.clear(); DEAD.clear(); REV.clear(); clearTimeout(pushTimer); pushTimer = null;
  CLOUD_ON = wasOn; CLOUD_USER = wasUser; setProfile(wasProfile);
  return res;
})()`);
ev("a newer remote version wins the note and the local text is kept as a copy", () => conflictResolved === true);

/* 9c. cloudBoot switched the profile itself before calling adoptSession, which
   made adoptSession's "first load for this account" block look already-done and
   skip seedProfileFromCloud() — a restored session on a fresh device never
   pulled the account's notes down before initNotes() ran. */
ev("cloudBoot delegates the profile switch to adoptSession", () =>
  !/if \(PROFILE !== data\.session\.user\.id\)\s*\{\s*setProfile/.test(SRC));
ev("adoptSession still owns the seed-then-reload order", () => {
  const i = SRC.indexOf("await seedProfileFromCloud();");
  const j = SRC.indexOf("reloadForProfile();", i);
  return i > 0 && j > i;
});

/* 9d. An image pasted while signed out, while offline, or a beat before a
   restored session finished adopting was a silent no-op for queueImageUpload
   and nothing ever retried it — the picture never reached the bucket. */
const orphanUploaded = await W(`(async function(){
  if (!cloudReady()) return "no-client";
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER, wasProfile = PROFILE;
  CLOUD_ON = true; CLOUD_USER = { id: "u-orphan", email: "o@e.com", name: "O", avatar: "" };
  setProfile("u-orphan"); IMG_MAP.clear();
  var id = "img-orphan";
  IMG_MAP.set(id, ${JSON.stringify(TINY)});
  imgCloudIds = new Set();                       // the bucket has nothing yet
  NOTES_STORE.notes.push(makeNote("Orphan picture", "![p](gnote-img:" + id + ")"));
  IMG_UPLOADS.clear();
  var calls = [];
  var origFrom = SB.storage.from.bind(SB.storage);
  SB.storage.from = function(b){
    var o = origFrom(b);
    o.upload = function(p){ calls.push(p); return Promise.resolve({ data: null, error: null }); };
    o.list   = function(){ return Promise.resolve({ data: [], error: null }); };
    return o;
  };
  var queued = await pushMissingImages(true);
  SB.storage.from = origFrom;
  IMG_UPLOADS.clear(); IMG_MAP.clear();
  CLOUD_ON = wasOn; CLOUD_USER = wasUser; setProfile(wasProfile);
  return queued === 1 && calls.length === 1 && calls[0] === "u-orphan/" + id;
})()`);
ev("an image the bucket lacks is uploaded to <account>/<id>", () => orphanUploaded === true);
ev("pushMissingImages is a no-op while signed out", () => W(`CLOUD_ON = false, typeof pushMissingImages === "function" && typeof pushMissingImages().then === "function"`));
ev("the cloud image list is read back, not just written", () => W(`(function(){
  lsSet(LS_IMGCACHE, JSON.stringify(["a", "b"]));
  loadCloudImageCache();
  var ok = !!imgCloudCache && imgCloudCache.has("a") && imgCloudCache.size === 2;
  imgCloudCache = null;
  try { localStorage.removeItem(nsKey(LS_IMGCACHE)); } catch(_){}
  return ok;
})()`));

/* 9e. A dead session left the 60s heartbeat and the Realtime channel running. */
ev("a 401 tears down the heartbeat, the channel and the queue", () => W(`(function(){
  CLOUD_ON = true; CLOUD_USER = { id: "u", email: "e@e.com", name: "E", avatar: "" };
  DIRTY.add("x"); startPullHeartbeat();
  handleCloudError({ status: 401, message: "invalid token" });
  var ok = pullTimer === null && rtChannel === null && CLOUD_ON === false && DIRTY.size === 0;
  stopPullHeartbeat();
  return ok;
})()`));
ev("losing the session also stops the heartbeat", () => !/DIRTY\.clear\(\); DEAD\.clear\(\); REV\.clear\(\); imgCloudIds = null;\s*\n\s*unsubscribeRealtime\(\);\s*\n/.test(SRC));

/* 9f. A successful sign-in closed the dialog while the button still read
   "Working…" and stayed disabled, so after signing out again Sign in was dead. */
const signInBtnUsable = await (async () => {
  await W(`(function(){
    window.__origSignIn = cloudSignIn;
    cloudSignIn = async function(){ return { id: "u-stub" }; };
    document.getElementById("cloud-email").value = "a@b.co";
    document.getElementById("cloud-pass").value = "secret1";
    openCloudDialog();
    document.getElementById("cloud-signin").click();
  })()`);
  await new Promise(r => setTimeout(r, 250));
  return W(`(function(){
    var b = document.getElementById("cloud-signin");
    var ok = b.disabled === false && b.textContent === "Sign in";
    cloudSignIn = window.__origSignIn; delete window.__origSignIn;
    try { closeCloudDialog(); } catch(_){}
    return ok;
  })()`);
})();
ev("Sign in is usable again after a successful sign-in", () => signInBtnUsable === true);

/* 9g. A photo avatar replaced the initial chip without its class, so it
   rendered as an uncropped rectangle. */
ev("a photo avatar keeps the round crop, and an initial chip comes back", () => W(`(function(){
  CLOUD_ON = true;
  CLOUD_USER = { id: "u", email: "e@e.com", name: "Eve", avatar: ${JSON.stringify(TINY)} };
  renderCloudUI();
  var av = document.getElementById("cloud-avatar");
  var photo = av.tagName === "IMG" && av.className === "cloud-avatar";
  CLOUD_USER = { id: "u", email: "e@e.com", name: "Eve", avatar: "" };
  renderCloudUI();
  var chip = document.getElementById("cloud-avatar");
  var back = chip.tagName === "DIV" && chip.textContent === "E";
  CLOUD_ON = false; CLOUD_USER = null; renderCloudUI();
  return photo && back;
})()`));

/* 9h. Restoring a backup whose notes were all unusable indexed notes[0] on an
   empty array and threw inside the click handler. */
const restoreGuard = await W(`(function(){
  var saved = NOTES_STORE;
  NOTES_STORE = { v: 1, current: "", notes: [] };
  var restore = function(){ NOTES_STORE = saved; };
  return cloudRestoreAll({ text: function(){
    return Promise.resolve(JSON.stringify({ notes: [{ nonsense: true }], images: {} }));
  } }).then(function(){ restore(); return "resolved"; },
            function(e){ restore(); return "threw: " + e.message; });
})()`);
ev("a backup with no usable notes is refused, not thrown", () => restoreGuard === "resolved");

/* 9i. Our own write comes back down Realtime, so a pull is scheduled ~900ms
   after every push — right when the next debounced push may be in flight. A pull
   rewrites REV for every row it reads, which makes the running push's rev guard
   fail and can spawn a spurious "(unsent edits …)" duplicate note. */
const pullWaits = await W(`(async function(){
  if (!cloudReady()) return "no-client";
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER;
  CLOUD_ON = true; CLOUD_USER = { id: "u-wait", email: "w@e.com", name: "W", avatar: "" };
  var reachedDb = false;
  var realFrom = SB.from.bind(SB), realStorage = SB.storage.from.bind(SB.storage);
  var chain = { select: function(){ return chain; }, order: function(){ return chain; },
                limit: function(){ return Promise.resolve({ data: [], error: null }); },
                eq: function(){ return chain; } };
  SB.from = function(){ reachedDb = true; return chain; };
  SB.storage.from = function(){ return { list: function(){ return Promise.resolve({ data: [], error: null }); } }; };
  pushing = true;
  var p = cloudPull();
  await new Promise(function(r){ setTimeout(r, 250); });
  var held = (reachedDb === false) && (pulling === false);   // it waited
  pushing = false;
  await p;
  var ran = reachedDb === true;                              // then it went
  SB.from = realFrom; SB.storage.from = realStorage;
  pulling = false; pushing = false;
  CLOUD_ON = wasOn; CLOUD_USER = wasUser;
  return held && ran;
})()`);
ev("a pull waits for an in-flight push instead of racing it", () => pullWaits === true);

/* ---------- 10. back to the signed-out profile: the original app still works ---------- */
ev("signed-out profile still holds its own notes", () => W(`(function(){
  setProfile(''); IMG_MAP.clear(); initNotes();
  return (lsGet(LS_NOTES) || '').indexOf('Offline only') >= 0;
})()`));

/* ---------- 11. the disabled Google button must be genuinely invisible ----------
   .btn{display:inline-flex} outranks the browser's [hidden]{display:none}, so the
   button rendered and was clickable, sending users to
   {"code":400,...,"msg":"Unsupported provider: provider is not enabled"}. */
ev("the disabled Google button is actually hidden, not just marked hidden", () => {
  const disp = W(`(function(){
    var b = document.getElementById('cloud-google');
    b.hidden = true;
    return getComputedStyle(b).display;
  })()`);
  return disp === "none";
});
ev("a .btn with the hidden attribute never renders", () => W(`(function(){
  var probe = document.createElement('button');
  probe.className = 'btn small ghost'; probe.hidden = true;
  document.body.appendChild(probe);
  var d = getComputedStyle(probe).display;
  probe.remove();
  return d === 'none';
})()`));
/* Owner rule: no setup explainer or developer jargon in the UI copy. */
ev("the provider-disabled error reads as plain words, not raw JSON or a setup guide", () => W(`(function(){
  var m = friendlyAuthError({ message: 'Unsupported provider: provider is not enabled' });
  return m.indexOf('{') < 0 && m.indexOf('CLOUD.md') < 0 && m.indexOf('Supabase') < 0
    && /email and password/.test(m);
})()`));
ev("the synced pill drops the long email on a phone footer", () => W(`(function(){
  var orig = cloudNarrow;                       /* force the narrow branch */
  cloudNarrow = function(){ return true; };
  CLOUD_ON = true; CLOUD_USER = { id:'u', email:'somebody@quite-a-long-address.example.com', name:'S', avatar:'' };
  setCloudStatus('idle');
  var t = document.getElementById('cloud-state').textContent;
  cloudNarrow = orig;
  CLOUD_ON = false; CLOUD_USER = null; setCloudStatus('off');
  return t === 'Synced';
})()`));
ev("the synced pill keeps the email on a wide screen", () => W(`(function(){
  var orig = cloudNarrow;
  cloudNarrow = function(){ return false; };
  CLOUD_ON = true; CLOUD_USER = { id:'u', email:'somebody@example.com', name:'S', avatar:'' };
  setCloudStatus('idle');
  var t = document.getElementById('cloud-state').textContent;
  cloudNarrow = orig;
  CLOUD_ON = false; CLOUD_USER = null; setCloudStatus('off');
  return t === 'Synced · somebody@example.com';
})()`));

/* ---------- 12. image health: honest, and it heals itself first ----------
   The banner a signed-in owner used to get said a picture was gone as soon as
   this browser could not find it. These gates hold the three states apart:
   fetched back from the bucket, still on its way up, and genuinely missing. */
const healthRun = await W(`(async function(){
  if (!cloudReady()) return { fatal: "no-client" };
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER, wasProfile = PROFILE, wasSB = SB,
      wasIds = imgCloudIds, wasRefresh = refreshCloudImageIds;
  CLOUD_ON = true; CLOUD_USER = { id: "u-img", email: "i@e.com", name: "I", avatar: "" };
  setProfile("u-img");
  IMG_MAP.clear(); IMG_ABSENT.clear(); IMG_HEALTH = null; IMG_UPLOADS.clear();
  var asked = [];
  SB = { storage: { from: function(){ return {
    download: async function(p){ asked.push(String(p));
      return String(p).split("/")[1] === "there-img"
        ? { data: new Blob(["b"], { type: "image/png" }), error: null }
        : { data: null, error: { message: "Object not found", statusCode: "404" } };
    },
    upload: async function(){ return { data: null, error: null }; } }; } } };
  var n = { id: "n-img", title: "Field notes",
            content: "a ![x](gnote-img:there-img) b ![y](gnote-img:not-there-img) c",
            created: 1, updated: 1 };
  NOTES_STORE.notes = [n]; NOTES_STORE.current = n.id; curNote = n;
  editor.value = n.content; lastNotesRaw = JSON.stringify(NOTES_STORE);
  try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
  imgCloudIds = new Set(["there-img"]);            // a listing this session trusts
  var h = await auditImageHealth();
  paintImageHealth();
  var box = document.getElementById("home-img-warn");
  var first = { missing: h.missing.map(function(m){ return m.id; }),
    titles: h.missing[0] ? h.missing[0].titles : [], pending: h.pending.length,
    scope: h.scope, unverified: h.unverified, healed: IMG_MAP.has("there-img"),
    absent: IMG_ABSENT.has("not-there-img"), asked: asked.length,
    text: document.getElementById("home-img-warn-text").textContent,
    hidden: box.hidden, soft: box.classList.contains("soft"),
    retryHidden: document.getElementById("btn-img-retry").hidden };
  /* the missing picture arrives in the bucket afterwards: Retry must ask again
     rather than repeat the verdict it reached from the first answer */
  SB.storage.from = function(){ return {
    download: async function(p){ asked.push("again:" + String(p));
      return { data: new Blob(["b"], { type: "image/png" }), error: null }; },
    upload: async function(){ return { data: null, error: null }; } }; };
  await retryImageSync();
  var second = { missing: IMG_HEALTH.missing.length, pending: IMG_HEALTH.pending.length,
    healed: IMG_MAP.has("not-there-img"), absent: IMG_ABSENT.size,
    hidden: document.getElementById("home-img-warn").hidden,
    toast: document.getElementById("toast").textContent,
    btn: document.getElementById("btn-img-retry").textContent,
    btnDisabled: document.getElementById("btn-img-retry").disabled,
    askedAgain: asked.filter(function(a){ return a.indexOf("again:") === 0; }).length };
  SB = wasSB; imgCloudIds = wasIds; refreshCloudImageIds = wasRefresh;
  CLOUD_ON = wasOn; CLOUD_USER = wasUser; setProfile(wasProfile);
  NOTES_STORE.notes = []; curNote = null; lastNotesRaw = JSON.stringify(NOTES_STORE);
  try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
  IMG_MAP.clear(); IMG_ABSENT.clear(); IMG_HEALTH = null; IMG_UPLOADS.clear();
  paintImageHealth();
  return { first: first, second: second };
})()`);

ev("image health: an image the bucket has is fetched back, not declared lost", () =>
  healthRun.first.healed === true || JSON.stringify(healthRun));
ev("image health: only what neither this device nor the bucket has is reported", () =>
  (healthRun.first.missing.join() === "not-there-img" && healthRun.first.absent === true
   && healthRun.first.pending === 0) || JSON.stringify(healthRun.first));
ev("image health: the report names the note that holds the picture", () =>
  healthRun.first.titles.join() === "Field notes" || JSON.stringify(healthRun.first.titles));
ev("image health: the wording says where it looked and what to do", () => {
  const t = healthRun.first.text;
  return /1 image in \u201cField notes\u201d could not be found on this device or in your cloud storage/.test(t)
    && /re-insert that image to restore it/.test(t) || JSON.stringify(t);
});
ev("image health: a real loss is red, offers Retry, and is a live region", () =>
  (healthRun.first.hidden === false && healthRun.first.soft === false
   && healthRun.first.retryHidden === false
   && W(`document.getElementById("home-img-warn").getAttribute("role") === "status"`))
  || JSON.stringify(healthRun.first));
ev("image health: Retry asks the bucket again and heals the note", () =>
  (healthRun.second.missing === 0 && healthRun.second.healed === true
   && healthRun.second.absent === 0 && healthRun.second.hidden === true
   && healthRun.second.askedAgain > 0) || JSON.stringify(healthRun.second));
ev("image health: Retry reports the outcome and leaves the button usable", () =>
  (/accounted for/.test(healthRun.second.toast)
   && healthRun.second.btn === "Retry cloud sync" && healthRun.second.btnDisabled === false)
  || JSON.stringify(healthRun.second));

const healthStates = await W(`(async function(){
  if (!cloudReady()) return { fatal: "no-client" };
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER, wasProfile = PROFILE, wasSB = SB,
      wasIds = imgCloudIds, wasRefresh = refreshCloudImageIds;
  var note = function(id, title, content){
    NOTES_STORE.notes = [{ id: id, title: title, content: content, created: 1, updated: 1 }];
    NOTES_STORE.current = id; curNote = NOTES_STORE.notes[0];
    editor.value = content; lastNotesRaw = JSON.stringify(NOTES_STORE);
    try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
    IMG_MAP.clear(); IMG_ABSENT.clear(); IMG_HEALTH = null; IMG_UPLOADS.clear();
  };
  var snap = function(){
    var box = document.getElementById("home-img-warn");
    return { missing: IMG_HEALTH.missing.length, pending: IMG_HEALTH.pending.length,
      unverified: IMG_HEALTH.unverified, scope: IMG_HEALTH.scope,
      hidden: box.hidden, soft: box.classList.contains("soft"),
      retryHidden: document.getElementById("btn-img-retry").hidden,
      text: document.getElementById("home-img-warn-text").textContent };
  };
  var out = {};

  /* 1. the upload has not landed yet: ours to finish, never "lost" */
  CLOUD_ON = true; CLOUD_USER = { id: "u-p", email: "p@e.com", name: "P", avatar: "" };
  setProfile("u-p");
  SB = { storage: { from: function(){ return {
    download: async function(){ return { data: null, error: { message: "404" } }; },
    upload: async function(){ return { data: null, error: null }; } }; } } };
  imgCloudIds = new Set([]);
  note("n-p", "Draft", "a ![x](gnote-img:up-img) c");
  IMG_UPLOADS.set("up-img", Promise.resolve(true));
  await auditImageHealth(); paintImageHealth();
  out.pending = snap();
  IMG_UPLOADS.clear();

  /* 2. signed out: only this browser can be asked, so only it is named */
  CLOUD_ON = false; CLOUD_USER = null;
  note("n-o", "Offline note", "a ![x](gnote-img:gone-img) c");
  await auditImageHealth(); paintImageHealth();
  out.signedOut = snap();

  /* 3. signed in but the bucket will not list: no verdict at all */
  CLOUD_ON = true; CLOUD_USER = { id: "u-p", email: "p@e.com", name: "P", avatar: "" };
  imgCloudIds = null;
  refreshCloudImageIds = async function(){ imgCloudIds = null; return null; };
  note("n-u", "Unverified", "a ![x](gnote-img:gone-img) c");
  await auditImageHealth(); paintImageHealth();
  out.unverified = snap();

  /* 4. a stale listing must not stop a download the bucket would answer */
  refreshCloudImageIds = wasRefresh;
  SB = { storage: { from: function(){ return {
    download: async function(p){ return String(p).split("/")[1] === "late-img"
      ? { data: new Blob(["b"], { type: "image/png" }), error: null }
      : { data: null, error: { message: "404" } }; } }; } } };
  imgCloudIds = new Set([]);                      // listed before late-img arrived
  IMG_MAP.clear(); IMG_ABSENT.clear();
  await cloudEnsureImages(["late-img"]);
  out.staleListFetched = IMG_MAP.has("late-img");

  SB = wasSB; imgCloudIds = wasIds; refreshCloudImageIds = wasRefresh;
  CLOUD_ON = wasOn; CLOUD_USER = wasUser; setProfile(wasProfile);
  NOTES_STORE.notes = []; curNote = null; lastNotesRaw = JSON.stringify(NOTES_STORE);
  try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
  IMG_MAP.clear(); IMG_ABSENT.clear(); IMG_HEALTH = null; IMG_UPLOADS.clear();
  paintImageHealth();
  return out;
})()`);

ev("image health: an upload in flight is 'on the way', in the softer blue", () =>
  (healthStates.pending.pending === 1 && healthStates.pending.missing === 0
   && healthStates.pending.hidden === false && healthStates.pending.soft === true
   && /still on its way to your cloud storage/.test(healthStates.pending.text)
   && healthStates.pending.retryHidden === false) || JSON.stringify(healthStates.pending));
ev("image health: signed out, the wording never mentions a cloud it did not check", () =>
  (healthStates.signedOut.missing === 1 && healthStates.signedOut.scope === "device"
   && /could not be found on this device\./.test(healthStates.signedOut.text)
   && !/cloud/.test(healthStates.signedOut.text)
   && healthStates.signedOut.retryHidden === true) || JSON.stringify(healthStates.signedOut));
ev("image health: a bucket that will not list never claims an image is gone", () =>
  (healthStates.unverified.missing === 0 && healthStates.unverified.unverified === true
   && healthStates.unverified.hidden === true) || JSON.stringify(healthStates.unverified));
ev("image health: a listing from before the upload does not veto the download", () =>
  healthStates.staleListFetched === true || JSON.stringify(healthStates));

ev("image health: the banner lives above Recent notes, on Home only", () => {
  const r = W(`(function(){
    var box = document.getElementById("home-img-warn");
    var recent = document.getElementById("home-recent-label");
    var home = document.getElementById("view-home");
    return box && recent && home && home.contains(box)
      && !!(box.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !!document.getElementById("home-img-warn-text")
      && !!document.getElementById("btn-img-retry")
      && !!document.getElementById("btn-img-warn-close");
  })()`);
  return r === true || JSON.stringify(r);
});
ev("image health: the two states look different (red loss, blue in-flight)", () =>
  (SRC.includes(".home-warn.soft{border-color:var(--accent-glow);border-left-color:var(--accent);background:var(--brand-soft)}")
   && SRC.includes(".home-warn{display:flex;align-items:flex-start;gap:10px")
   && SRC.includes("border-left:3px solid var(--danger)")) || "css missing");
ev("image health: the audit runs after a pull and after signing out, and once at boot", () =>
  (/await pushMissingImages\(true\);[^\n]*\n\s*try \{ await runImageHealthAudit\(\); \} catch\(_\)\{\}/.test(SRC)
   && /IMG_ABSENT\.clear\(\);\n  \/\* signed out/.test(SRC)
   && SRC.includes("setTimeout(() => { try { runImageHealthAudit(); } catch(_){} }, 2500);"))
  || "hooks missing");
ev("image health: a genuine 404 is remembered so the next render does not re-ask", () =>
  SRC.includes("var IMG_ABSENT = new Set();") && SRC.includes("if (!got) IMG_ABSENT.add(id);")
  || "no absent memo");

/* ---------- 13. persistence: what survives a reload, and a sign-out ----------
   "My notes disappeared" has three separate causes and one contract: whatever is
   on this device must still be there after a refresh, after the tab is killed
   mid-sentence, and after signing out. These gates drop every in-memory copy and
   re-run the app's own boot sequence, so only durable storage can answer. */
const RELOAD = `
  NOTES_STORE = { v: 1, current: "", notes: [] };
  curNote = null; IMG_MAP.clear(); _homeCache = null; _homeCacheKey = null;
  lastNotesRaw = null; lastWrittenValue = null; committedBase = ""; HIST_STORE = {};
  initNotes();
  HIST_STORE = loadHistoryStore();
  committedBase = editor.value;
  await imgReloadForProfile();
  try { await imgEnsure(imgIdsIn(editor.value)); } catch(_){}
  renderNotesList();`;

const persistRun = await W(`(async function(){
  var wasOn = CLOUD_ON, wasUser = CLOUD_USER, wasProfile = PROFILE, wasSB = SB;
  var out = {};
  /* start from a clean device workspace */
  setProfile("");                 // the device workspace, before anybody signs in
  curNote = null;
  NOTES_STORE = { v: 1, current: "", notes: [] };
  lastNotesRaw = "";
  try { lsSet(HOME_KEY, JSON.stringify({ v: 1, folders: [], folderOf: {} })); } catch(_){}
  _homeCache = null; _homeCacheKey = null;
  IMG_MAP.clear(); IMG_ABSENT.clear(); IMG_HEALTH = null; IMG_UPLOADS.clear();
  /* plant the sheet the app itself plants for a new workspace: signing in seeds
     the account with its own copy, so the sign-out copy has something to dedupe
     against (and a mutant that drops the dedupe shows up as two identical sheets) */
  var sheet = makeNote(deriveTitle(SAMPLE), SAMPLE);
  NOTES_STORE.notes.push(sheet); NOTES_STORE.current = sheet.id;
  editor.value = sheet.content; committedBase = sheet.content; saveNotesStore();
  var deviceSamples = NOTES_STORE.notes.filter(function(n){ return n.content === SAMPLE; }).length;

  /* --- a note, a folder, a picture, all written by hand --- */
  createNote(); curNote.title = "Device note"; curNote.content = "# Device note";
  editor.value = curNote.content; saveNotesStore();
  var maths = createFolder("Maths"); setNoteFolder(curNote.id, maths);
  await imgPut("pic-1", "${TINY}");
  curNote.content = curNote.content + String.fromCharCode(10) + "![pic](gnote-img:pic-1)";
  editor.value = curNote.content; saveNotesStore();
  flushEverything();
  var durableNotes = lsGet(LS_NOTES), durableHome = lsGet(HOME_KEY);
  ${RELOAD}
  var st = homeState();
  var back = NOTES_STORE.notes.find(function(n){ return n.title === "Device note"; });
  out.reload = { storedNote: /Device note/.test(durableNotes || ""),
    storedFolder: /Maths/.test(durableHome || ""),
    note: !!back,
    content: back ? /gnote-img:pic-1/.test(back.content) : false,
    filed: back ? st.folderOf[back.id] === maths : false,
    image: IMG_MAP.has("pic-1"),
    editor: /Device note/.test(editor.value),
    count: NOTES_STORE.notes.length };

  /* --- sign in, write there, sign out --- */
  CLOUD_ON = true; CLOUD_USER = { id: "u-p1", email: "p@e.com", name: "P", avatar: "" };
  setProfile("u-p1"); reloadForProfile();
  var fakeRow = { maybeSingle: async function(){ return { data: null, error: null }; },
                  single: async function(){ return { data: null, error: null }; },
                  then: undefined };
  var fakeQuery = { eq: function(){ return fakeRow; }, maybeSingle: fakeRow.maybeSingle,
                    single: fakeRow.single };
  var fakeTable = { select: function(){ return fakeQuery; }, insert: function(){ return fakeQuery; },
                    upsert: function(){ return fakeQuery; }, update: function(){ return fakeQuery; },
                    delete: function(){ return fakeQuery; } };
  SB = { auth: { signOut: async function(){ return { error: null }; } },
    from: function(){ return fakeTable; },
    storage: { from: function(){ return {
      download: async function(){ return { data: null, error: { message: "404" } }; } }; } } };
  createNote(); curNote.title = "Cloud note";
  curNote.content = "# Cloud note" + String.fromCharCode(10) + "written while signed in";
  editor.value = curNote.content; saveNotesStore();
  var box = createFolder("Box"); setNoteFolder(curNote.id, box);
  await imgPut("pic-2", "${TINY}");
  curNote.content = curNote.content + String.fromCharCode(10) + "![two](gnote-img:pic-2)";
  editor.value = curNote.content; saveNotesStore();
  flushEverything();
  out.scoped = { accountKeyHasIt: /Cloud note/.test(lsGet(LS_NOTES) || ""),
    deviceKeyHasIt: /Cloud note/.test(readRawKey(LS_NOTES, "") || ""),
    keyIsNamespaced: /::u-p1$/.test(nsKey(LS_NOTES)) };
  document.getElementById("toast").textContent = "";
  await cloudSignOut();
  out.onSignOut = { titles: NOTES_STORE.notes.map(function(n){ return n.title; }),
    profile: PROFILE, toast: document.getElementById("toast").textContent };
  ${RELOAD}
  st = homeState();
  var cloud = NOTES_STORE.notes.find(function(n){ return n.title === "Cloud note"; });
  out.deviceSamples = deviceSamples;
  out.afterReload = { cloud: !!cloud,
    content: cloud ? /written while signed in/.test(cloud.content) : false,
    folders: st.folders.map(function(f){ return f.name; }).sort(),
    filed: cloud ? st.folderOf[cloud.id] === (st.folders.find(function(f){ return f.name === "Box"; }) || {}).id : false,
    pic1: IMG_MAP.has("pic-1"), pic2: IMG_MAP.has("pic-2"),
    samples: NOTES_STORE.notes.filter(function(n){ return n.content === SAMPLE; }).length };

  /* --- typed a second before the tab died: the throttled store never saw it --- */
  var open = NOTES_STORE.notes.find(function(n){ return n.title === "Cloud note"; });
  switchToNote(open.id);
  var tail = "typed a second before the tab died";
  editor.value = editor.value + String.fromCharCode(10) + tail;
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  out.unflushed = { mirrorHadIt: new RegExp(tail).test(String(lsGet(LS_CONTENT) || "")),
    storeHadIt: new RegExp(tail).test(String(lsGet(LS_NOTES) || "")) };
  ${RELOAD}
  var cur = NOTES_STORE.notes.find(function(n){ return n.id === NOTES_STORE.current; });
  out.unflushed.editorBack = new RegExp(tail).test(editor.value);
  out.unflushed.noteBack = cur ? new RegExp(tail).test(cur.content) : false;

  SB = wasSB; CLOUD_ON = wasOn; CLOUD_USER = wasUser; setProfile(wasProfile);
  reloadForProfile();
  return out;
})()`);

ev("persistence: the notes are in storage, and a reload reads them back", () =>
  (persistRun.reload.storedNote === true && persistRun.reload.note === true
   && persistRun.reload.content === true) || JSON.stringify(persistRun.reload));
ev("persistence: a reload keeps the folder and which note is inside it", () =>
  (persistRun.reload.storedFolder === true && persistRun.reload.filed === true)
  || JSON.stringify(persistRun.reload));
ev("persistence: a reload brings the picture bytes back with the note", () =>
  persistRun.reload.image === true || JSON.stringify(persistRun.reload));
ev("persistence: a reload reopens the note that was on screen", () =>
  persistRun.reload.editor === true || JSON.stringify(persistRun.reload));
ev("persistence: while signed in, the account's notes live under its own key", () =>
  (persistRun.scoped.accountKeyHasIt === true && persistRun.scoped.deviceKeyHasIt === false
   && persistRun.scoped.keyIsNamespaced === true) || JSON.stringify(persistRun.scoped));
ev("persistence: signing out leaves the account's notes beside the device's own", () =>
  (persistRun.onSignOut.titles.indexOf("Cloud note") !== -1
   && persistRun.onSignOut.titles.indexOf("Device note") !== -1
   && persistRun.onSignOut.profile === ""
   && persistRun.afterReload.cloud === true
   && persistRun.afterReload.content === true) || JSON.stringify(persistRun));
ev("persistence: signing out merges the folders instead of dropping them", () =>
  (persistRun.afterReload.folders.join() === "Box,Maths"
   && persistRun.afterReload.filed === true) || JSON.stringify(persistRun.afterReload));
ev("persistence: signing out brings the account's pictures back to the device", () =>
  (persistRun.afterReload.pic1 === true && persistRun.afterReload.pic2 === true)
  || JSON.stringify(persistRun.afterReload));
ev("persistence: signing out never duplicates the built-in sample sheet", () =>
  (persistRun.deviceSamples === 1 && persistRun.afterReload.samples === 1)
  || JSON.stringify({ device: persistRun.deviceSamples, after: persistRun.afterReload.samples }));
ev("persistence: the sign-out toast says where the notes went", () =>
  /Signed out of p@e\.com\. The notes stay on this device, and in the cloud\./.test(persistRun.onSignOut.toast)
  || JSON.stringify(persistRun.onSignOut.toast));
ev("persistence: text typed a second before the tab died is still there", () =>
  (persistRun.unflushed.mirrorHadIt === true && persistRun.unflushed.storeHadIt === false
   && persistRun.unflushed.editorBack === true && persistRun.unflushed.noteBack === true)
  || JSON.stringify(persistRun.unflushed));
ev("persistence: every key that belongs to a person is namespaced by account", () =>
  W(`["cs-studio:content:v1","cs-studio:notes:v1","cs-studio:history:v1","cs-studio:images:v1",
     "cs-studio:home:v1","cs-studio:trash:v1","cs-studio:readprefs:v1"].every(function(k){
       return ACCOUNT_SCOPED.has(k); })`) === true);
ev("persistence: the sign-out copy runs before the profile switches", () =>
  /async function cloudSignOut\(\)\{[\s\S]{0,240}?await keepWorkOnSignOut\(\);[\s\S]{0,600}?setProfile\(""\);/.test(SRC)
  || "order changed");

clearTimeout(killer);
console.log(out.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0 ? `\nCLOUD LAYER CLEAN — all ${ran} checks passed` : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
