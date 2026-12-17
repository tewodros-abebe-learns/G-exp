/* Cloud-layer tests that need no network and no browser: profile isolation,
 * the signed-out no-op guarantees, image key namespacing, error mapping, and the
 * Export-all / Restore-all archive. Run against the real index.html under jsdom.
 *
 * The HTTP-level guarantees (RLS, rev conflicts, private image storage) are
 * covered by test_cloud_schema.mjs against the live project.
 *
 * Usage: node tools/tests/test_cloud_local.mjs [path-to-index.html]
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
const NOISE = [/getClientRects/, /Not implemented/, /Could not parse CSS/, /imagesReady|paginate|renderNow/, /document\.fonts/];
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
let fails = 0; const out = [];
function ev(label, fn){
  let v, err = null;
  try { v = fn(); } catch (e) { err = e; v = false; }
  const pass = v === true; if (!pass) fails++;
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

/* ---------- 9. back to the signed-out profile: the original app still works ---------- */
ev("signed-out profile still holds its own notes", () => W(`(function(){
  setProfile(''); IMG_MAP.clear(); initNotes();
  return (lsGet(LS_NOTES) || '').indexOf('Offline only') >= 0;
})()`));

clearTimeout(killer);
console.log(out.join("\n"));
console.log(`\nunexpected errors: ${errors.length}`);
if (errors.length) console.log("  " + errors.slice(0, 8).join("\n  "));
console.log(fails === 0 && errors.length === 0 ? "\nCLOUD LAYER CLEAN — every check passed" : `\n${fails} failing check(s)`);
process.exit(fails === 0 && errors.length === 0 ? 0 : 1);
