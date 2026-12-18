    asleep:"Cloud storage is paused — your work stays safe in this browser",
  };
  el.textContent = labels[kind] || labels.off;
  el.dataset.state = kind;
  /* If the cloud library never loaded (an old offline copy, a blocked script)
     the pill stays out of the way entirely — the app is simply the local app. */
  try { el.hidden = !cloudReady(); } catch(_){ el.hidden = true; }
}
function cloudNote(msg){ CLOUD_NOTE = String(msg || ""); }

/* ---------------- session ---------------- */
function describeUser(u){
  const meta = (u && (u.user_metadata || {})) || {};
  return {
    id: u.id,
    email: u.email || meta.email || "signed in",
    name: meta.full_name || meta.name || (u.email || "").split("@")[0] || "you",
    avatar: meta.avatar_url || "",
  };
}
async function adoptSession(session, reason){
  if (!session || !session.user){
    CLOUD_ON = false; CLOUD_USER = null;
    cloudNote(reason || "");
    DIRTY.clear(); DEAD.clear(); REV.clear(); imgCloudIds = null; imgCloudCache = null;
    unsubscribeRealtime(); stopPullHeartbeat();
    setCloudStatus("off");
    renderCloudUI();
    return;
  }
  const u = describeUser(session.user);
  CLOUD_ON = true; CLOUD_USER = u; cloudNote("");
  if (PROFILE !== u.id){
    /* First load for this account on this browser: switch the whole local
       namespace over before reading or writing anything else. */
    setProfile(u.id);
    await seedProfileFromCloud();   // before initNotes(), or the sample note syncs up as a stray
    reloadForProfile();
    loadPending();
    await maybeAdoptLocalNotes();
  }
  setCloudStatus("sync");
  renderCloudUI();
  await cloudPull();
  await cloudPush();
  try { await pushMissingImages(true); } catch(_){}
  subscribeRealtime();
  setCloudStatus(DIRTY.size || DEAD.size ? "queue" : "idle");
  startPullHeartbeat();
}
/* Seed a brand-new local namespace straight from the cloud BEFORE initNotes()
   runs. Without this, a second device would find an empty store, create the
   built-in sample sheet, and then sync that sample up as a stray note. */
async function seedProfileFromCloud(){
  if (!CLOUD_ON || !cloudReady()) return false;
  try {
    if (parseNotesStore(lsGet(LS_NOTES))) return false;    // this device already has notes
    const { data: rows, error } = await SB.from("notes")
      .select("id,title,content,created,updated,rev,deleted")
      .eq("deleted", false).order("updated", { ascending: false }).limit(3000);
    if (error || !rows || !rows.length) return false;
    rows.forEach(r => REV.set(r.id, r.rev));
    const store = { v: 1, current: rows[0].id, notes: rows.map(r => ({
      id: r.id, title: r.title, content: r.content, created: +r.created, updated: +r.updated })) };
    const raw = JSON.stringify(store);
    lsSet(LS_NOTES, raw, false);
    lastNotesRaw = raw;
    return true;
  } catch(e){ console.error("seed from cloud:", e); return false; }
}
/* Re-read every local store for the profile now in effect. */
function reloadForProfile(){
  try { imgReloadForProfile(); } catch(_){}
  try { initNotes(); } catch(e){ console.error(e); }
  try { HIST_STORE = loadHistoryStore(); } catch(_){ HIST_STORE = {}; }
  committedBase = editor.value;
  try { updateHistUI(); } catch(_){}
  try { renderNotesList(); } catch(_){}
  const t = $("#note-title"); if (t && curNote) t.value = curNote.title;
  renderNow().catch(reportRenderError);
}
/* One-time: the notes that were already in this browser before anyone signed in
   are moved into the first account that signs in. They are copied, never
   deleted — signing out still shows them — and the flag stops a second account
   from adopting the same notes. */
async function maybeAdoptLocalNotes(){
  try {
    let claimed = "";
    try { claimed = String(localStorage.getItem(ADOPT_FLAG) || ""); } catch(_){}
    if (claimed) return;
    const raw = readRawKey(LS_NOTES, "");            // the signed-out profile
    const local = parseNotesStore(raw);
    if (!local || !local.notes.length){ markAdopted(); return; }
    const { count } = await SB.from("notes").select("id", { count: "exact", head: true }).eq("deleted", false);
    if (count && count > 0){ markAdopted(); return; } // this account already has its own notes
    const moved = [];
    for (const n of local.notes){
      if (!n || typeof n.id !== "string") continue;
      if (NOTES_STORE && !NOTES_STORE.notes.some(x => x.id === n.id)) NOTES_STORE.notes.push(n);
      moved.push(n.id);
    }
    if (!moved.length){ markAdopted(); return; }
    if (NOTES_STORE && (!curNote || !NOTES_STORE.notes.some(x => x.id === curNote.id))){
      curNote = NOTES_STORE.notes[0]; NOTES_STORE.current = curNote.id;
      editor.value = curNote.content; committedBase = curNote.content;
      writeMirror(curNote.content);
      const t = $("#note-title"); if (t) t.value = curNote.title;
    }
    moved.forEach(id => DIRTY.add(id));
    saveNotesStore(); renderNotesList(); persistPending();
    markAdopted();
    /* their pictures came with them */
    try { await adoptLocalImages(local.notes); } catch(_){}
    reloadForProfile();
    toast(moved.length + " note(s) stored in this browser were moved into your account.");
  } catch(e){ console.error("adopt local notes:", e); }
}
function markAdopted(){
  try { if (CLOUD_USER) localStorage.setItem(ADOPT_FLAG, CLOUD_USER.id); } catch(_){}
}
function readRawKey(key, profile){
  try { return localStorage.getItem(profile ? key + "::" + profile : key); } catch(_){ return null; }
}
async function adoptLocalImages(notes){
  /* Copy the signed-out profile's image bytes into this account's namespace and
     queue them for upload, so adopted notes do not arrive with broken pictures. */
  const ids = new Set();
  (notes || []).forEach(n => imgIdsIn(n && n.content).forEach(i => ids.add(i)));
  if (!ids.size) return;
  const rawDump = readRawKey(LS_IMAGES, "");
  let dump = {};
  try { dump = JSON.parse(rawDump || "{}") || {}; } catch(_){ dump = {}; }
  for (const id of ids){
    let data = null;
    if (typeof dump[id] === "string") data = dump[id];
    else {
      try {
        const db = await openOtherProfileDb();
        if (db) data = await imgIdbGetRaw(db, id);
      } catch(_){}
    }
    if (typeof data !== "string") continue;
    IMG_MAP.set(id, data);
    try { if (imgDb) await imgIdbPut(imgDb, id, data); } catch(_){}
    queueImageUpload(id, data);
  }
}
function openOtherProfileDb(){
  return new Promise((resolve) => {
    try {
      const rq = indexedDB.open("gnote-images", 1);
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => resolve(null);
      rq.onblocked = () => resolve(null);
    } catch(_){ resolve(null); }
  });
}
function imgIdbGetRaw(db, bareId){
  /* read a signed-out-profile row (bare id) while a different profile is active */
  return new Promise((resolve) => {
    try {
      const rq = db.transaction("images", "readonly").objectStore("images").get(bareId);
      rq.onsuccess = () => resolve(rq.result && rq.result.data);
      rq.onerror = () => resolve(null);
    } catch(_){ resolve(null); }
  });
}

/* ---------------- auth entry points ---------------- */
async function cloudSignIn(email, password){
  if (!cloudReady()) throw new Error(CLOUD_NOTE || "Cloud is unavailable in this build.");
  const { data, error } = await SB.auth.signInWithPassword({ email: String(email).trim(), password: String(password) });
  if (error) throw new Error(friendlyAuthError(error));
  await adoptSession(data.session);
  return data.user;
}
async function cloudSignUp(email, password){
  if (!cloudReady()) throw new Error(CLOUD_NOTE || "Cloud is unavailable in this build.");
  const { data, error } = await SB.auth.signUp({ email: String(email).trim(), password: String(password) });
  if (error) throw new Error(friendlyAuthError(error));
  if (!data.session) throw new Error("Check your email to confirm the address, then sign in.");
  await adoptSession(data.session);
  return data.user;
}
async function cloudSignInGoogle(){
  if (!cloudReady()) throw new Error(CLOUD_NOTE || "Cloud is unavailable in this build.");
  const { error } = await SB.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } },
  });
  if (error) throw new Error(friendlyAuthError(error));
}
async function cloudSignOut(){
  const had = CLOUD_USER;
  try { if (SB) await SB.auth.signOut(); } catch(_){}
  /* Local namespace first, then the credential: a hanging request must never be
     able to write into the account we just left. */
  CLOUD_ON = false; CLOUD_USER = null;
  DIRTY.clear(); DEAD.clear(); REV.clear(); imgCloudIds = null; imgCloudCache = null;
  unsubscribeRealtime(); stopPullHeartbeat();
  setProfile("");
  reloadForProfile();
  loadPending();
  cloudNote("");
  setCloudStatus("off", "Signed out — showing the notes stored in this browser");
  renderCloudUI();
  if (had) toast("Signed out of " + had.email + ". Their notes stay in the cloud.");
}
function friendlyAuthError(err){
  const m = String((err && (err.message || err)) || "Sign-in failed.");
  if (/invalid login credentials/i.test(m)) return "That email and password do not match.";
  if (/email not confirmed/i.test(m)) return "That address is not confirmed yet.";
  if (/rate limit/i.test(m)) return "Too many attempts — wait a minute and try again.";
  if (/already registered|already been registered/i.test(m)) return "That address already has an account — sign in instead.";
  if (/provider is not enabled|unsupported provider/i.test(m))
    return "Google sign-in is not available here. Use your email and password.";
  if (/password/i.test(m) && /short|least/i.test(m)) return "Use at least 6 characters.";
  if (/Failed to fetch|NetworkError|fetch/i.test(m)) return "Cannot reach the cloud — check your connection.";
  return m;
}

/* ---------------- pending queue (survives a reload) ---------------- */
function persistPending(){
  try { lsSet(LS_PENDING, JSON.stringify({ dirty: [...DIRTY], dead: [...DEAD] }), false); } catch(_){}
}
function loadPending(){
  DIRTY.clear(); DEAD.clear();
  loadCloudImageCache();
  try {
    const p = JSON.parse(lsGet(LS_PENDING) || "{}");
    if (p && Array.isArray(p.dirty)) p.dirty.forEach(x => typeof x === "string" && DIRTY.add(x));
    if (p && Array.isArray(p.dead)) p.dead.forEach(x => typeof x === "string" && DEAD.add(x));
  } catch(_){}
}

/* ---------------- push ---------------- */
function rowOf(n){
  return {
    id: n.id,
    title: String(n.title || "Untitled note").slice(0, 120),
    content: String(n.content == null ? "" : n.content),
    created: Number.isFinite(+n.created) ? +n.created : Date.now(),
    updated: Number.isFinite(+n.updated) ? +n.updated : Date.now(),
  };
}
function cloudMarkDirty(id){
  if (!CLOUD_ON || !id) return;
  DIRTY.add(id); DEAD.delete(id);
  persistPending();
  schedulePush();
}
function cloudMarkDeleted(id){
  if (!CLOUD_ON || !id) return;
  DEAD.add(id); DIRTY.delete(id);
  persistPending();
  schedulePush();
}
function schedulePush(){
  if (!CLOUD_ON) return;
  clearTimeout(pushTimer);
  setCloudStatus("sync");
  pushTimer = setTimeout(() => { cloudPush().catch(() => {}); }, 2200);
}
async function cloudPush(){
  if (!CLOUD_ON || !cloudReady() || pushing) return false;
  if (!DIRTY.size && !DEAD.size) return true;
  if (navigator.onLine === false){ setCloudStatus("queue"); return false; }
  pushing = true;
  setCloudStatus("sync");
  let ok = true;
  try {
    for (const id of [...DEAD]){
      const known = REV.get(id);
      const q = SB.from("notes").update({ deleted: true, updated: Date.now(), ...(known ? { rev: known + 1 } : {}) })
                  .eq("id", id);
      const { data, error } = await (known ? q.eq("rev", known).select("rev") : q.select("rev"));
      if (error){ if (!isMissingRow(error)) { handleCloudError(error); ok = false; } }
      else if (data && data.length){ REV.set(id, data[0].rev); DEAD.delete(id); }
      else { DEAD.delete(id); }              // nothing on the server to tombstone
      persistPending();
    }
    for (const id of [...DIRTY]){
      const n = NOTES_STORE && NOTES_STORE.notes.find(x => x.id === id);
      if (!n){ DIRTY.delete(id); continue; }
      if (!await pushNote(n)) ok = false;
      persistPending();
      /* ~3 writes/second is the ceiling Google/Supabase impose on sustained
         writes; a short gap keeps a burst of edits well inside it. */
      await new Promise(r => setTimeout(r, 120));
    }
  } catch(e){ handleCloudError(e); ok = false; }
  finally {
    pushing = false;
    persistPending();
    setCloudStatus(ok ? "idle" : (DIRTY.size || DEAD.size ? "queue" : "error"));
  }
  return ok;
}
async function pushNote(n){
  const row = rowOf(n);
  let known = REV.get(n.id);
  if (known === undefined){
    const { data, error } = await SB.from("notes").select("rev, updated, deleted").eq("id", n.id).maybeSingle();
    if (error){ handleCloudError(error); return false; }
    if (data){ REV.set(n.id, data.rev); known = data.rev; }
  }
  if (known === undefined){
    const { data, error } = await SB.from("notes")
      .insert({ ...row, rev: 1, deleted: false }).select("rev");
    if (!error && data && data.length){ REV.set(n.id, data[0].rev); DIRTY.delete(n.id); return true; }
    if (error && isUniqueViolation(error)){
      const again = await SB.from("notes").select("rev").eq("id", n.id).maybeSingle();
      if (again.data){ REV.set(n.id, again.data.rev); return pushNote(n); }
    }
    if (error) handleCloudError(error);
    return false;
  }
  const { data, error } = await SB.from("notes")
    .update({ ...row, rev: known + 1, deleted: false }).eq("id", n.id).eq("rev", known).select("rev");
  if (!error && data && data.length){ REV.set(n.id, data[0].rev); DIRTY.delete(n.id); return true; }
  if (error){ handleCloudError(error); return false; }
  return resolveConflict(n);              // 0 rows: the server moved on under us
}
/* The server has a different revision. Whoever is newer wins the note; the other
   version is kept as its own note so nothing is ever silently destroyed. */
async function resolveConflict(n){
  const { data: remote, error } = await SB.from("notes")
    .select("id,title,content,created,updated,rev,deleted").eq("id", n.id).maybeSingle();
  if (error){ handleCloudError(error); return false; }
  if (!remote){ REV.delete(n.id); return pushNote(n); }
  REV.set(n.id, remote.rev);
  if (remote.content === n.content && remote.title === n.title){
    DIRTY.delete(n.id); applyRemoteNote(remote); return true;
  }
  if ((+remote.updated || 0) >= (+n.updated || 0)){
    const stampTxt = new Date().toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const copy = makeNote((n.title || "Untitled note") + " (unsent edits " + stampTxt + ")", n.content);
    copy.created = +n.created || Date.now(); copy.updated = Date.now();
    NOTES_STORE.notes.push(copy);
    DIRTY.add(copy.id);
    /* This copy now owns the local edits, so the original id is no longer
       pending. Clearing it BEFORE applyRemoteNote matters: that function only
       writes the winner into the open editor when the note is not dirty, so
       leaving the flag set would show the losing text on screen while the store
       held the winner — and the next push would send the loser back up. */
    DIRTY.delete(n.id);
    applyRemoteNote(remote);
    saveNotesStore(); renderNotesList(); persistPending();
    toast("Another device had newer changes for “" + (n.title || "this note") + "” — your version was kept as a separate note.");
    return true;
  }
  const { data, error: e2 } = await SB.from("notes")
    .update({ ...rowOf(n), rev: remote.rev + 1, deleted: false }).eq("id", n.id).eq("rev", remote.rev).select("rev");
  if (!e2 && data && data.length){ REV.set(n.id, data[0].rev); DIRTY.delete(n.id); return true; }
  if (e2) handleCloudError(e2);
  return false;
}
function applyRemoteNote(r){
  if (!NOTES_STORE || !r) return;
  const mine = NOTES_STORE.notes.find(x => x.id === r.id);
  const incoming = { id: r.id, title: r.title, content: r.content, created: +r.created, updated: +r.updated };
  if (mine) Object.assign(mine, incoming); else NOTES_STORE.notes.push(incoming);
  if (curNote && curNote.id === r.id && !DIRTY.has(r.id)){
    curNote.content = incoming.content; curNote.title = incoming.title; curNote.updated = incoming.updated;
    if (editor.value !== incoming.content){
      editor.value = incoming.content; committedBase = incoming.content;
      writeMirror(incoming.content);
      const t = $("#note-title"); if (t) t.value = incoming.title;
    }
  }
}

/* ---------------- pull ---------------- */
/* Our own write comes back down the Realtime channel, so a pull is scheduled
   ~900ms after every push — which is exactly when the next debounced push may be
   in flight. A pull mutates REV for every row it reads; doing that under a push
   makes the push's rev guard fail and can spawn a spurious "(unsent edits …)"
   duplicate. Reads therefore wait for writes to finish (bounded, never forever).
   Writes do NOT wait for reads: typing must never be held up by a sync. */
function waitForPushIdle(ms = 8000){
  return new Promise(resolve => {
    if (!pushing) return resolve();
    const t0 = Date.now();
    const tick = () => (!pushing || Date.now() - t0 > ms) ? resolve() : setTimeout(tick, 50);
    tick();
  });
}
async function cloudPull(){
  if (!CLOUD_ON || !cloudReady() || pulling) return false;
  if (navigator.onLine === false) return false;
  await waitForPushIdle();
  if (pulling) return false;
  pulling = true;
  try {
    const { data: rows, error } = await SB.from("notes")
      .select("id,title,content,created,updated,rev,deleted")
      .order("updated", { ascending: false }).limit(3000);
    if (error){ handleCloudError(error); return false; }
    if (!NOTES_STORE) NOTES_STORE = { v: 1, current: "", notes: [] };
    const editingId = curNote && curNote.id;
    (rows || []).forEach(r => REV.set(r.id, r.rev));
    /* tombstones from another device remove the note here too — unless this
       device has unsent edits to it, in which case the push will reconcile */
    const gone = new Set((rows || []).filter(r => r.deleted).map(r => r.id));
    if (gone.size){
      NOTES_STORE.notes = NOTES_STORE.notes.filter(n => !gone.has(n.id) || DIRTY.has(n.id));
      if (editingId && gone.has(editingId) && !DIRTY.has(editingId)){
        curNote = NOTES_STORE.notes[0] || null;
        if (!curNote){ curNote = makeNote("Untitled note", ""); NOTES_STORE.notes.push(curNote); }
        NOTES_STORE.current = curNote.id;
        editor.value = curNote.content; committedBase = curNote.content;
        writeMirror(curNote.content);
        const t = $("#note-title"); if (t) t.value = curNote.title;
      }
    }
    const remote = { v: 1, current: NOTES_STORE.current, notes: (rows || []).filter(r => !r.deleted).map(r => ({
      id: r.id, title: r.title, content: r.content, created: +r.created, updated: +r.updated })) };
    if (remote.notes.length){
      NOTES_STORE = mergeNotesStore(NOTES_STORE, remote);
      curNote = NOTES_STORE.notes.find(n => n.id === editingId) ||
                NOTES_STORE.notes.find(n => n.id === NOTES_STORE.current) || curNote || NOTES_STORE.notes[0];
      if (curNote){
        NOTES_STORE.current = curNote.id;
        const fresh = remote.notes.find(r => r.id === curNote.id);
        if (fresh && !DIRTY.has(curNote.id) && editor.value !== fresh.content){
          editor.value = fresh.content; committedBase = fresh.content;
          curNote.content = fresh.content; curNote.title = fresh.title;
          writeMirror(fresh.content);
          const t = $("#note-title"); if (t) t.value = fresh.title;
        }
      }
      HIST_STORE = pruneHistory(HIST_STORE, NOTES_STORE);
      lastNotesRaw = JSON.stringify(NOTES_STORE);
      try { lsSet(LS_NOTES, lastNotesRaw, true); } catch(_){}
      renderNotesList();
      renderNow().catch(reportRenderError);
    }
    await refreshCloudImageIds();
    try { await pushMissingImages(true); } catch(_){}   // self-heal anything never uploaded
    return true;
  } catch(e){ handleCloudError(e); return false; }
  finally { pulling = false; }
}
function startPullHeartbeat(){
  stopPullHeartbeat();
  pullTimer = setInterval(() => {
    if (!CLOUD_ON || document.hidden) return;
    cloudPull().catch(() => {});
  }, 60000);
}
function stopPullHeartbeat(){ if (pullTimer) clearInterval(pullTimer); pullTimer = null; }

/* ---------------- realtime: another device changed something ---------------- */
function subscribeRealtime(){
  if (!CLOUD_ON || !cloudReady() || rtChannel) return;
  try {
    rtChannel = SB.channel("gnote-notes-" + PROFILE)
      .on("postgres_changes", { event: "*", schema: "public", table: "notes" }, (payload) => {
        const id = payload && payload.new && payload.new.id;
        if (id && REV.has(id) && payload.new && payload.new.rev) REV.set(id, payload.new.rev);
        /* a short settle delay: a burst of edits on the other device should
           produce one pull, not ten */
        clearTimeout(subscribeRealtime._t);
        subscribeRealtime._t = setTimeout(() => { cloudPull().catch(() => {}); }, 900);
      })
      .subscribe();
  } catch(_){ rtChannel = null; }
}
function unsubscribeRealtime(){
  if (!rtChannel || !SB) { rtChannel = null; return; }
  try { SB.removeChannel(rtChannel); } catch(_){}
  rtChannel = null;
}

/* ---------------- images ---------------- */
function dataUriToBlob(uri){
  try {
    const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(String(uri));
    if (!m) return null;
    const type = m[1] || "application/octet-stream";
    if (!m[2]) return new Blob([decodeURIComponent(m[3])], { type });
    const bin = atob(m[3]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  } catch(_){ return null; }
}
function blobToDataUri(blob){
  return new Promise((resolve, reject) => {
    try {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error || new Error("read failed"));
      fr.readAsDataURL(blob);
    } catch(e){ reject(e); }
  });
}
const IMG_UPLOADS = new Map();     // id -> promise, so a retry cannot double-upload
/* The bucket rejects anything over 10 MB (file_size_limit = 10485760). The app's
   own fitImageData only shrinks a picture when *local* browser storage is tight,
   so on a roomy device a 12 MB paste stored fine locally and then failed to
   upload with a generic error — the picture simply never reached the cloud, and
   showed as broken on every other device. Shrinking here keeps the full-quality
   original on this device and guarantees a copy always lands in the bucket. */
const CLOUD_MAX_BYTES = 10 * 1024 * 1024;
async function shrinkForCloud(uri){
  try {
    const img = await loadImageEl(uri);
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) return null;
    const png = /^image\/png/i.test(String(dataUriToBlob(uri)?.type || ""));
    let maxSide = 2400;
    for (let attempt = 0; attempt < 5; attempt++){
      const k = Math.min(1, maxSide / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const cx = cv.getContext("2d");
      if (!cx) return null;
      cx.imageSmoothingQuality = "high";
      if (!png){ cx.fillStyle = "#ffffff"; cx.fillRect(0, 0, w, h); }
      cx.drawImage(img, 0, 0, w, h);
      /* A PNG that big almost never fits: keep the format on the first attempt
         (transparency matters), then fall back to JPEG, which always will. */
      const out = (png && attempt === 0) ? cv.toDataURL("image/png") : cv.toDataURL("image/jpeg", 0.88);
      const ob = dataUriToBlob(out);
      if (ob && ob.size <= CLOUD_MAX_BYTES) return out;
      maxSide = Math.round(maxSide * 0.65);
    }
  } catch(_){}
  return null;
}
function queueImageUpload(id, dataUri){
  if (!CLOUD_ON || !cloudReady() || !id || typeof dataUri !== "string") return;
  if (IMG_UPLOADS.has(id)) return;
  const p = (async () => {
    let blob = dataUriToBlob(dataUri);
    if (!blob) return false;
    if (blob.size > CLOUD_MAX_BYTES){
      const small = await shrinkForCloud(dataUri);
      blob = small ? dataUriToBlob(small) : null;
      if (!blob){
        handleCloudError({ status: 413, message: "The object exceeded the maximum allowed size" });
        return false;
      }
    }
    const path = PROFILE + "/" + id;
    const { error } = await SB.storage.from(CLOUD_CFG.bucket).upload(path, blob, {
      contentType: blob.type || "image/png", upsert: true,
    });
    if (error){ handleCloudError(error); return false; }
    if (imgCloudIds) imgCloudIds.add(id);
    return true;
  })();
  IMG_UPLOADS.set(id, p);
  p.catch(() => {}).then(() => { setTimeout(() => IMG_UPLOADS.delete(id), 4000); });
}
/* The bucket is listed a page at a time. A single 1000-object page used to be
   the whole answer, which silently broke the 1001st picture: cloudEnsureImages
   trusts this list, so an image missing from it was never downloaded and showed
   as broken on every other device. 5000 is a generous ceiling — at the free
   tier's 1 GB bucket, 5000 photos would already be far over quota. */
async function listCloudImages(){
  const names = [];
  const opts = { sortBy: { column: "name", order: "asc" } };
  for (let page = 0; page < 5; page++){
    const o = { limit: 1000, offset: page * 1000, ...opts };
    let res = await SB.storage.from(CLOUD_CFG.bucket).list(PROFILE, o);
    /* An empty folder is a normal first-run state, not an error worth reporting. */
    if (res.error && page === 0 && !isMissingFolder(res.error)){
      delete o.sortBy;                                   // retry once, plain order
      res = await SB.storage.from(CLOUD_CFG.bucket).list(PROFILE, o);
    }
    if (res.error){ if (!isMissingFolder(res.error)) handleCloudError(res.error); return null; }
    const batch = res.data || [];
    batch.forEach(f => { if (f && f.name) names.push(f.name); });
    if (batch.length < 1000) break;
  }
  return names;
}
async function refreshCloudImageIds(){
  if (!CLOUD_ON || !cloudReady()) return;
  try {
    const names = await listCloudImages();
    /* Keep the previous list if this pass failed: throwing it away would make
       pushMissingImages re-upload the whole library on the next pull. */
    if (names === null) return;
    imgCloudIds = new Set(names);
    try { lsSet(LS_IMGCACHE, JSON.stringify([...imgCloudIds]), false); } catch(_){}
  } catch(_){}
}
/* The persisted list is only ever a fallback for the *upload* side, never for
   downloads: a stale cache must not stop a second device from fetching a picture
   that really is in the bucket. cloudEnsureImages keeps trusting imgCloudIds. */
function loadCloudImageCache(){
  imgCloudCache = null;
  try {
    const arr = JSON.parse(lsGet(LS_IMGCACHE) || "null");
    if (Array.isArray(arr)) imgCloudCache = new Set(arr.filter(x => typeof x === "string"));
  } catch(_){ imgCloudCache = null; }
}
/* Read one image straight from this browser's own store, without asking the
   cloud — pushMissingImages wants bytes the cloud provably does not have. */
async function localImageBytes(id){
  if (typeof IMG_MAP.get(id) === "string") return IMG_MAP.get(id);
  if (imgBackend === "idb" && imgDb){
    try { const d = await imgIdbGet(imgDb, id); if (typeof d === "string") return d; } catch(_){}
  }
  try { const dump = imgLsDump(); if (typeof dump[id] === "string") return dump[id]; } catch(_){}
  return null;
}
/* Everything this browser holds that the bucket does not goes up now.
   This is the gap that otherwise loses pictures: an image pasted while signed
   out, while offline, or in the second before a restored session finished
   adopting, is a no-op for queueImageUpload and nothing ever retried it. It runs
   after every pull, so the set self-heals without the owner doing anything. */
async function pushMissingImages(alreadyRefreshed){
  if (!CLOUD_ON || !cloudReady()) return 0;
  if (!alreadyRefreshed) await refreshCloudImageIds();
  const known = imgCloudIds || imgCloudCache;
  if (!known) return 0;                       // listing failed: try again next pull
  const ids = new Set();
  ((NOTES_STORE && NOTES_STORE.notes) || []).forEach(n => { try { imgIdsIn(n.content).forEach(i => ids.add(i)); } catch(_){} });
  const todo = [...ids].filter(id => !known.has(id) && !IMG_UPLOADS.has(id));
  if (!todo.length) return 0;
  let queued = 0;
  for (const id of todo.slice(0, 200)){       // bounded: a big library uploads over a few pulls
    const data = await localImageBytes(id);
    if (typeof data !== "string") continue;
    queueImageUpload(id, data);
    queued++;
  }
  if (queued) setCloudStatus("sync");
  return queued;
}
/* Pull the pictures this note needs but this browser does not have — a second
   device, or a fresh sign-in. Anything already cached costs nothing. */
async function cloudEnsureImages(ids){
  if (!CLOUD_ON || !cloudReady() || !ids || !ids.length) return;
  const missing = ids.filter(id => !IMG_MAP.has(id) && (!imgCloudIds || imgCloudIds.has(id)));
  if (!missing.length) return;
  for (const id of missing.slice(0, 24)){
    try {
      const { data, error } = await SB.storage.from(CLOUD_CFG.bucket).download(PROFILE + "/" + id);
      if (error || !data) continue;
      const uri = await blobToDataUri(data);
      if (typeof uri !== "string") continue;
      IMG_MAP.set(id, uri);
      try { if (imgDb) await imgIdbPut(imgDb, id, uri); } catch(_){}
    } catch(_){}
  }
  imgMemTrim(new Set(ids));
}

/* ---------------- error handling ---------------- */
function isMissingRow(err){ return /0 rows|no rows|Not found|406/i.test(String((err && err.message) || "")); }
function isUniqueViolation(err){ return (err && (err.code === "23505" || /duplicate key/i.test(String(err.message || "")))); }
function isMissingFolder(err){ return /not found|Bucket not found|404/i.test(String((err && err.message) || "")); }
function handleCloudError(err){
  const status = err && (err.status || (err.originalError && err.originalError.status));
  const msg = String((err && (err.message || err)) || "");
  if (status === 401 || /invalid token|token expired|JWT/i.test(msg)){
    /* The session died. Local work is untouched; the next click reconnects. */
    CLOUD_ON = false; CLOUD_USER = null;
    DIRTY.clear(); DEAD.clear(); imgCloudIds = null; imgCloudCache = null;
    unsubscribeRealtime(); stopPullHeartbeat();
    clearTimeout(pushTimer); pushTimer = null;
    cloudNote("Session expired — sign in again to sync.");
    setCloudStatus("off"); renderCloudUI();
    return;
  }
  if (status === 402 || /payment required|restricted/i.test(msg)){
    setCloudStatus("asleep");
    cloudNote("Cloud storage is paused. Your work stays safe in this browser.");
    return;
  }
  if (status === 413 || /exceeded the maximum allowed size|payload too large|too large/i.test(msg)){
    cloudNote("An image is bigger than the 10 MB cloud limit.");
    setCloudStatus("error", "An image is too big for the cloud — it stays saved in this browser");
    try { toast("That image is over the 10 MB cloud limit. It is still saved here; a smaller copy will sync next time."); } catch(_){}
    return;
  }
  if (status === 429 || /rate limit|too many/i.test(msg)){
    setCloudStatus("queue");
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { cloudPush().catch(() => {}); }, 15000);   // back off
    return;
  }
  if (/Failed to fetch|NetworkError|timeout|ECONN/i.test(msg) || navigator.onLine === false){
    setCloudStatus("queue");
    return;
  }
  console.error("cloud:", err);
  setCloudStatus("error");
}

/* ---------------- boot ---------------- */
async function cloudBoot(){
  if (cloudBooted) return;
  cloudBooted = true;
  loadPending();
  setCloudStatus("off");
  renderCloudUI();
  if (!cloudReady()){ setCloudStatus("off"); return; }
  try {
    /* Restore whoever was signed in on this browser. The local notes for that
       profile were already loaded synchronously at boot, so the app was usable
       while this round-trip happened. */
    const { data } = await SB.auth.getSession();
    /* adoptSession owns the whole profile switch (seed from cloud → reload →
       pending queue → one-time adoption of pre-account notes). Switching the
       profile here first made that block look already-done and silently skipped
       the seed, so a restored session on a fresh device would not pull the
       account's notes down before initNotes() ran. */
    if (data && data.session && data.session.user){
      await adoptSession(data.session);
    } else {
      /* No live session. Deliberately NOT switching the profile: an explicit
         sign-out already did that, and wiping the namespace here would hide
         notes this browser holds perfectly good copies of. The app stays fully
         usable offline; signing in again resumes syncing. */
      cloudNote("Sign in to sync across devices.");
      setCloudStatus("off");
      renderCloudUI();
    }
    SB.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT"){ CLOUD_ON = false; CLOUD_USER = null; setCloudStatus("off"); renderCloudUI(); return; }
      if (event === "TOKEN_REFRESHED") return;      // nothing to do, still signed in
      if (session && session.user) adoptSession(session, "").catch(() => {});
    });
  } catch(e){
    console.error("cloud boot:", e);
    setCloudStatus("error");
  }
}

/* ---------------- cloud UI ---------------- */
function renderCloudUI(){
  const out = $("#cloud-signedout"), inn = $("#cloud-signedin");
  if (!out || !inn) return;
  const on = !!CLOUD_ON;
  out.hidden = on; inn.hidden = !on;
  const g = $("#cloud-google");
  if (g) g.hidden = !(CLOUD_CFG.google && !on);
  const btn = $("#btn-cloud");
  if (btn){
    const label = btn.querySelector(".btn-label");
    if (label) label.textContent = on ? "Cloud" : "Sign in";
    btn.title = on ? "Cloud sync — " + (CLOUD_USER ? CLOUD_USER.email : "signed in")
                   : "Sign in to sync";
  }
  if (on && CLOUD_USER){
    const nameEl = $("#cloud-name"), mailEl = $("#cloud-acct-email");
    if (nameEl) nameEl.textContent = CLOUD_USER.name || CLOUD_USER.email;
    if (mailEl) mailEl.textContent = CLOUD_USER.email;
    const av = $("#cloud-avatar");
    if (av){
      const initial = String(CLOUD_USER.name || CLOUD_USER.email || "?").charAt(0).toUpperCase();
      if (CLOUD_USER.avatar){
        const img = document.createElement("img");
        img.id = "cloud-avatar"; img.className = "cloud-avatar";   // keep the round crop
        img.src = CLOUD_USER.avatar; img.alt = "";
        av.replaceWith(img);
      } else if (av.tagName === "IMG"){
        const d = document.createElement("div");
        d.id = "cloud-avatar"; d.className = "cloud-avatar"; d.textContent = initial;
        av.replaceWith(d);
      } else av.textContent = initial;
    }
    const cnt = $("#cloud-counts");
    if (cnt){
      const n = NOTES_STORE ? NOTES_STORE.notes.length : 0;
      const pend = DIRTY.size + DEAD.size;
      cnt.textContent = n + " note" + (n === 1 ? "" : "s") + " on this device · "
        + (imgCloudIds ? imgCloudIds.size + " image" + (imgCloudIds.size === 1 ? "" : "s") + " in the cloud"
                       : "images upload as you add them")
        + (pend ? " · " + pend + " change" + (pend === 1 ? "" : "s") + " waiting to send" : "");
    }
  }
  const pill = document.getElementById("cloud-state");
  if (pill) pill.hidden = !cloudReady();
}
function cloudSetError(msg){
  const el = $("#cloud-err");
  if (!el) return;
  el.textContent = String(msg || "");
  el.hidden = !msg;
}
function openCloudDialog(){
  const dlg = $("#clouddlg");
  if (!dlg) return;
  renderCloudUI();
  cloudSetError("");
  try { dlg.showModal(); } catch(e){ dlg.setAttribute("open", ""); }
  setTimeout(() => {
    const f = CLOUD_ON ? $("#cloud-syncnow") : $("#cloud-email");
    if (f) f.focus();
  }, 0);
}
function closeCloudDialog(){
  const dlg = $("#clouddlg");
  if (!dlg) return;
  try { dlg.close(); } catch(_){ dlg.removeAttribute("open"); }
}
function cloudDownload(blob, filename){
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function cloudExportAll(){
  if (!NOTES_STORE || !NOTES_STORE.notes.length){ toast("Nothing to export yet."); return; }
  /* Gather every image the notes reference so the archive is self-contained. */
  const ids = new Set();
  NOTES_STORE.notes.forEach(n => imgIdsIn(n.content).forEach(i => ids.add(i)));
  try { await imgEnsure([...ids]); } catch(_){}
  const images = {};
  ids.forEach(id => { const d = IMG_MAP.get(id); if (typeof d === "string") images[id] = d; });
  const missing = [...ids].filter(id => !images[id]);
  const archive = {
    app: "G/note.", archive: 1,
    exported: new Date().toISOString(),
    account: (CLOUD_USER && CLOUD_USER.email) || "this browser",
    notes: NOTES_STORE.notes.map(n => ({ id: n.id, title: n.title, content: n.content, created: n.created, updated: n.updated })),
    images,
  };
  const when = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  cloudDownload(new Blob([JSON.stringify(archive)], { type: "application/json" }),
                "g-note-backup-" + when + ".json");
  toast("Exported " + archive.notes.length + " note(s)" + (missing.length ? " — " + missing.length + " image(s) were unavailable" : ""));
}
async function cloudRestoreAll(file){
  let text = "";
  try { text = await file.text(); } catch(e){ toast("Could not read that file."); return; }
  let arc = null;
  try { arc = JSON.parse(text); } catch(e){ toast("That is not a G/note. backup file."); return; }
  if (!arc || !Array.isArray(arc.notes) || !arc.notes.length){ toast("That file has no notes in it."); return; }
  const imgCount = arc.images ? Object.keys(arc.images).length : 0;
  if (!await askConfirm("Restore " + arc.notes.length + " note(s)" + (imgCount ? " and " + imgCount + " image(s)" : "")
      + " from " + (arc.exported ? new Date(arc.exported).toLocaleString() : "this backup")
      + "? Notes already here are kept — a restored note only replaces its own older copy.",
      { title: "Restore this backup?", okLabel: "Restore" })) return;
  if (!NOTES_STORE) NOTES_STORE = { v: 1, current: "", notes: [] };
  if (imgCount){
    for (const [id, data] of Object.entries(arc.images)){
      if (typeof data !== "string") continue;
      try { await imgPut(id, data); } catch(_){}
    }
  }
  let added = 0, replaced = 0;
  arc.notes.forEach(raw => {
    if (!raw || typeof raw.id !== "string" || typeof raw.content !== "string") return;
    const n = { id: raw.id, title: String(raw.title || deriveTitle(raw.content)).slice(0, 120),
                content: raw.content, created: +raw.created || Date.now(), updated: +raw.updated || Date.now() };
    const mine = NOTES_STORE.notes.find(x => x.id === n.id);
    if (!mine){ NOTES_STORE.notes.push(n); added++; DIRTY.add(n.id); }
    else if ((n.updated || 0) > (mine.updated || 0)){ Object.assign(mine, n); replaced++; DIRTY.add(n.id); }
  });
  if (NOTES_STORE.notes.length && !NOTES_STORE.notes.some(x => x.id === NOTES_STORE.current)){
    NOTES_STORE.current = NOTES_STORE.notes[0].id;
  }
  if (!added && !replaced){ toast("Nothing in that backup could be used."); return; }
  saveNotesStore(); renderNotesList(); persistPending();
  renderNow().catch(reportRenderError);
  cloudPush().catch(() => {});
  try { await pushMissingImages(true); } catch(_){}
  toast("Restored: " + added + " added, " + replaced + " updated.");
}
(async function wireCloudUI(){
  const btn = $("#btn-cloud"), pill = document.getElementById("cloud-state"), dlg = $("#clouddlg");
  if (btn) btn.addEventListener("click", openCloudDialog);
  if (pill) pill.addEventListener("click", openCloudDialog);
  const c1 = $("#cloud-close"), c2 = $("#cloud-close2");
  if (c1) c1.addEventListener("click", closeCloudDialog);
  if (c2) c2.addEventListener("click", closeCloudDialog);
  if (dlg) dlg.addEventListener("cancel", () => cloudSetError(""));

  const busy = (on, label) => {
    ["#cloud-signin", "#cloud-signup", "#cloud-google"].forEach(sel => {
      const b = $(sel); if (!b) return;
      b.disabled = !!on;
      if (on && sel === label) b.textContent = "Working…";
    });
  };
  const restoreLabels = () => {
    const si = $("#cloud-signin"), su = $("#cloud-signup"), gg = $("#cloud-google");
    if (si){ si.disabled = false; si.textContent = "Sign in"; }
    if (su){ su.disabled = false; su.textContent = "Create account"; }
    if (gg){ gg.disabled = false; gg.textContent = "Continue with Google"; }
  };
  async function attempt(fn, label){
    cloudSetError(""); busy(true, label);
    /* restoreLabels must run on success too: a successful sign-in closes the
       dialog while the button still read "Working…" and stayed disabled, so the
       next time it opened (after a sign-out) Sign in was dead. */
    try { await fn(); closeCloudDialog(); }
    catch(e){ cloudSetError((e && e.message) || "That did not work."); }
    finally { restoreLabels(); }
  }
  const si = $("#cloud-signin");
  if (si) si.addEventListener("click", () => {
    const email = ($("#cloud-email") || {}).value || "", pass = ($("#cloud-pass") || {}).value || "";
    if (!email.trim() || !pass) { cloudSetError("Enter your email and password."); return; }
    attempt(() => cloudSignIn(email, pass), "#cloud-signin");
  });
  const su = $("#cloud-signup");
  if (su) su.addEventListener("click", () => {
    const email = ($("#cloud-email") || {}).value || "", pass = ($("#cloud-pass") || {}).value || "";
    if (!email.trim()) { cloudSetError("Enter an email address."); return; }
    if (String(pass).length < 6) { cloudSetError("Use a password of at least 6 characters."); return; }
    attempt(() => cloudSignUp(email, pass), "#cloud-signup");
  });
  const gg = $("#cloud-google");
  if (gg) gg.addEventListener("click", () => attempt(() => cloudSignInGoogle(), "#cloud-google"));
  const pass = $("#cloud-pass");
  if (pass) pass.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); const b = $("#cloud-signin"); if (b) b.click(); } });

  const sn = $("#cloud-syncnow");
  if (sn) sn.addEventListener("click", async () => {
    sn.disabled = true; sn.textContent = "Syncing…";
    try { await cloudPull(); await cloudPush(); await refreshCloudImageIds(); }
    catch(_){}
    sn.disabled = false; sn.textContent = "Sync now";
    renderCloudUI();
    toast(DIRTY.size || DEAD.size ? "Some changes could not be sent yet — they are queued." : "Up to date.");
  });
  const ea = $("#cloud-exportall");
  if (ea) ea.addEventListener("click", () => { cloudExportAll().catch(e => toast("Export failed: " + e.message)); });
  const ra = $("#cloud-restoreall"), rf = $("#cloud-restore-file");
  if (ra && rf) ra.addEventListener("click", () => { try { rf.click(); } catch(_){} });
  if (rf) rf.addEventListener("change", async () => {
    const f = rf.files && rf.files[0];
    rf.value = "";
    if (f) await cloudRestoreAll(f);
  });
  const so = $("#cloud-signout");
  if (so) so.addEventListener("click", async () => {
    const who = CLOUD_USER ? CLOUD_USER.email : "this account";
    if (!await askConfirm("Sign out of " + who + "? Their notes stay safe in the cloud and this browser goes back to the notes stored locally on it.",
        { title: "Sign out?", okLabel: "Sign out", danger: true })) return;
    so.disabled = true;
    try { await cloudSignOut(); } finally { so.disabled = false; }
    closeCloudDialog();
  });
})();

/* ---------------- boot ---------------- */
applySettingsToControls(); applyCSSVars();
initNotes();                        // notes library + content mirror (synchronous → refresh-safe)
HIST_STORE = loadHistoryStore();
committedBase = editor.value;
updateHistUI();
/* Cloud restore is deliberately async and after the local boot: the notes above
   are already on screen from this browser's own store, so a slow or dead network
   cannot delay or break the app. */
cloudBoot().catch(() => {});
/* Embedded images: let the browser store open (short grace period), migrate any
   legacy inline base64 blobs into stored tags, then render ONCE. Migrating
   before the first render keeps the preview from flickering or re-paginating
   after load. */
IMG_READY.then(async () => {
  try {
    const migrated = await extractInlineImages(editor.value);
    if (migrated !== editor.value){
      editor.value = migrated; committedBase = migrated; saveContent();
    }
  } catch(e){ console.error(e); }
  renderNow().catch(reportRenderError);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => queueRepaginate()).catch(() => {});
});
/* Last-resort flush: a tab close, refresh or backgrounding can never cost a
   keystroke, an undo step or the note library. */
function flushEverything(){
  commitPendingEdit(); persistHistory(); flushNotesSave();
  const payload = JSON.stringify({ v: MIRROR_V, id: (curNote && curNote.id) || "", text: editor.value });
  lsSet(LS_CONTENT, payload, false);
}
/* pagehide fires for a close, a reload and a bfcache freeze — including on iOS,
   where beforeunload does not. Registering beforeunload as well only cost us the
   back/forward cache, so it is gone. */
window.addEventListener("pagehide", flushEverything);
/* Two tabs used to fight silently: whichever one saved last won, and closing a
   stale tab could overwrite newer work. Now the tab with nothing unsaved adopts
   what the other one wrote, and a tab with unsaved edits is warned instead of
   being clobbered without a word. */
lastWrittenValue = editor.value;
/* Two tabs must never overwrite each other's *notes*.
   - A mirror write belongs to a note id: if it is not the note open here, it is
     ignored. (It used to be a bare string, so tab A showed and then saved tab
     B's different note over its own.)
   - A library write is merged when this tab is clean (adopt) or dirty (fold the
     other tab's notes in and keep typing), never written back blindly. */
function onForeignMirror(newValue){
  const parsed = (() => {
    try { const o = JSON.parse(newValue); if (o && o.v === MIRROR_V && typeof o.text === "string") return o; } catch(_){}
    return { id: "", text: newValue };
  })();
  if (parsed.id && curNote && parsed.id !== curNote.id) return;   // another note's text
  if (parsed.text === editor.value || parsed.text === lastWrittenValue) return;
  if (editor.value === lastWrittenValue){
    editor.value = parsed.text;
    committedBase = parsed.text;
    lastWrittenValue = parsed.text;
    queueRender();
    try { toast("This note was updated in another tab."); } catch(_){}
  } else {
    try { toast("Another tab changed this note — your unsaved edits here will overwrite it."); } catch(_){}
  }
}
function onForeignNotes(newValue){
  const remote = parseNotesStore(newValue);
  if (!remote) return;
  lastNotesRaw = newValue;
  const clean = editor.value === lastWrittenValue;
  const mineId = curNote && curNote.id;
  if (clean){
    /* Nothing unsaved here, so take the other tab's library — but stay on the
       note this tab is reading unless that note is gone. Jumping to a different
       note just because another tab opened one is jarring, and it is how the
       old code let one note's text land in another note's page. */
    const remoteMine = mineId ? remote.notes.find(n => n.id === mineId) : null;
    NOTES_STORE = remote;
    pruneHistory(HIST_STORE, NOTES_STORE);
    let msg = "";
    if (remoteMine){
      curNote = remoteMine;
      NOTES_STORE.current = remoteMine.id;
      if (remoteMine.content !== editor.value){
        editor.value = remoteMine.content;
        committedBase = remoteMine.content;
        lastWrittenValue = remoteMine.content;
        queueRender();
        msg = "This note was updated in another tab.";
      }
    } else {
      curNote = NOTES_STORE.notes.find(n => n.id === NOTES_STORE.current) || NOTES_STORE.notes[0];
      NOTES_STORE.current = curNote.id;
      editor.value = curNote.content;
      committedBase = curNote.content;
      lastWrittenValue = curNote.content;
      queueRender();
      msg = "That note was deleted in another tab — showing \"" + curNote.title + "\".";
    }
    const titleEl = $("#note-title"); if (titleEl) titleEl.value = curNote.title;
    writeMirror(curNote.content);
    updateHistUI(); renderNotesList();
    if (msg){ try { toast(msg); } catch(_){} }
  } else {
    // keep typing, but do not lose the other tab's notes
    NOTES_STORE = mergeNotesStore(NOTES_STORE, remote);
    curNote = NOTES_STORE.notes.find(n => n.id === (curNote && curNote.id)) || curNote;
    renderNotesList();
    try { toast("Another tab changed your notes — both sets kept."); } catch(_){}
  }
}
window.addEventListener("storage", e => {
  if (e.newValue === null) return;
  /* Compared against this profile's keys, so a second tab signed into a
     different account is (correctly) ignored instead of merging its notes in. */
  if (e.key === nsKey(LS_CONTENT)) return onForeignMirror(e.newValue);
  if (e.key === nsKey(LS_NOTES)) return onForeignNotes(e.newValue);
  if (e.key === nsKey(LS_HISTORY)){
    try {
      const parsed = JSON.parse(e.newValue);
      if (parsed && parsed.notes && typeof parsed.notes === "object" && editor.value !== lastWrittenValue){
        HIST_STORE = loadHistoryStore(); updateHistUI();   // adopt theirs, no merge fight over undo steps
      }
    } catch(_){}
  }
});
/* No connection is a normal state here: every asset is local and the service
   worker keeps them. Say so plainly instead of letting people wonder whether
   their work is still going anywhere. */
function setNetState(){
  const el = document.getElementById("net-state");
  if (!el) return;
  const offline = navigator.onLine === false;
  el.hidden = !offline;
  document.documentElement.classList.toggle("is-offline", offline);
}
window.addEventListener("online", () => {
  setNetState();
  try { toast("Back online."); } catch(_){}
  /* Anything queued while offline goes now, and the cloud copy is re-read in
     case another device wrote in the meantime. */
  try { if (CLOUD_ON){
    cloudPush().catch(() => {});
    cloudPull().catch(() => {});            // pull also re-queues never-uploaded images
  } } catch(_){}
});
window.addEventListener("offline", () => { setNetState(); try { toast("No connection — editing and Export still work."); } catch(_){} });
try { setNetState(); } catch(_){}

/* A back/forward cache restore brings the page back without re-reading storage. */
window.addEventListener("pageshow", e => {
  if (!e.persisted) return;
  const disk = lsGet(LS_NOTES);
  if (disk && disk !== lastNotesRaw) onForeignNotes(disk);
  const mirror = readMirror();
  if (mirror && !mirror.legacy && mirror.id === (curNote && curNote.id) && mirror.text !== editor.value && editor.value === lastWrittenValue){
    editor.value = mirror.text; lastWrittenValue = mirror.text; committedBase = mirror.text; queueRender();
  }
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushEverything(); });

/* ---------------- editor find bar (Ctrl/Cmd+F) ----------------
   Read-only: it never touches editor.value or the document model. Hits are
   painted in a metrics-matched overlay above the textarea, and every jump also
   selects the hit in the field so Escape lands you on the found words. */
(function editorFindBar(){
  const bar = $("#editor-search");
  const input = $("#editor-search-input");
  const countEl = $("#editor-search-count");
  const caseBtn = $("#editor-search-case");
  const prevBtn = $("#editor-search-prev");
  const nextBtn = $("#editor-search-next");
  const closeBtn = $("#editor-search-close");
  const findBtn = $("#btn-find");
  const mirror = $("#editor-highlights");
  if (!bar || !input || !countEl || !caseBtn || !prevBtn || !nextBtn || !closeBtn || !mirror) return;

  const ResizeObserverCtor = typeof window.ResizeObserver === "function" ? window.ResizeObserver : null;
  const MAX_MATCHES = 5000;   // total hits we count
  const MAX_MARKS = 1200;     // hits we paint (keeps huge documents responsive)
  let isOpen = false;
  let matches = [];
  let index = -1;
  let caseSensitive = false;
  let lastValue = null;
  let inputTimer = null;
  let docTimer = null;
  let watchTimer = null;

  function lineHeight(){
    const lh = parseFloat(getComputedStyle(editor).lineHeight);
    return isFinite(lh) && lh > 0 ? lh : 20;
  }

  /* keep the overlay box and its scroll position glued to the textarea */
  function syncOverlay(){
    mirror.style.width = editor.clientWidth + "px";
    mirror.style.height = editor.clientHeight + "px";
    mirror.scrollTop = editor.scrollTop;
  }

  /* Safety net: if this browser ever wraps the mirror differently from the
     textarea, hide the marks rather than showing misplaced ones. Find and
     navigation keep working either way. */
  function verifyOverlay(){
    let ok = true;
    try {
      if (editor.scrollHeight > editor.clientHeight + 2){
        ok = Math.abs(mirror.scrollHeight - editor.scrollHeight) <= Math.max(40, lineHeight() * 2);
      }
    } catch(_) { ok = false; }
    mirror.classList.toggle("off", !ok);
  }

  function collect(query){
    const out = [];
    if (!query) return out;
    const raw = editor.value;
    let hay = raw, needle = query;
    if (!caseSensitive){
      const lowerHay = raw.toLowerCase(), lowerNeedle = query.toLowerCase();
      // only fold case when it does not shift offsets (rare characters can)
      if (lowerHay.length === raw.length && lowerNeedle.length === query.length){
        hay = lowerHay; needle = lowerNeedle;
      }
    }
    if (!needle) return out;
    const step = Math.max(1, needle.length);
    let at = hay.indexOf(needle);
    while (at !== -1 && out.length < MAX_MATCHES){
      out.push({ start: at, end: at + needle.length });
      at = hay.indexOf(needle, at + step);
    }
    return out;
  }

  function paint(){
    const text = editor.value;
    const limit = Math.min(matches.length, MAX_MARKS);
    let html = "", pos = 0;
    for (let i = 0; i < limit; i++){
      const m = matches[i];
      if (m.start < pos) continue;
      html += escapeHtml(text.slice(pos, m.start));
      html += i === index ? '<mark class="current">' : "<mark>";
      html += escapeHtml(text.slice(m.start, m.end));
      html += "</mark>";
      pos = m.end;
    }
    html += escapeHtml(text.slice(pos));
    if (text.slice(-1) === "\n") html += "\u200b";   // the textarea keeps the trailing empty line
    mirror.innerHTML = html;
    syncOverlay();
    verifyOverlay();
  }

  function ensureVisible(){
    const mark = mirror.querySelector("mark.current");
    if (!mark) return;
    const m = mark.getBoundingClientRect();
    if (!m.height) return;
    const box = editor.getBoundingClientRect();
    const cs = getComputedStyle(editor);
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    /* reveal against the text area itself (not the padding box) so a jump never
       leaves the previous line half-clipped at the top edge */
    const topLimit = box.top + padTop;
    const bottomLimit = box.bottom - padBottom;
    if (m.top < topLimit) editor.scrollTop += m.top - topLimit;
    else if (m.bottom > bottomLimit) editor.scrollTop += m.bottom - bottomLimit;
    syncOverlay();
  }

  function selectHit(m){
    try { editor.setSelectionRange(m.start, m.end); } catch(_) {}
  }

  function showCount(empty){
    countEl.classList.toggle("empty", !!empty);
    const capped = matches.length >= MAX_MATCHES;
    countEl.textContent = matches.length ? (index + 1) + "/" + matches.length + (capped ? "+" : "") : "0/0";
    countEl.title = matches.length
      ? matches.length + (matches.length === 1 ? " match" : " matches") + (matches.length >= MAX_MATCHES ? " (count capped)" : "")
      : (input.value ? "No matches" : "");
  }

  function refresh(opts){
    opts = opts || {};
    const query = input.value || "";
    const previous = index >= 0 ? matches[index] : null;
    lastValue = editor.value;
    matches = collect(query);
    if (!matches.length){
      index = -1;
      mirror.innerHTML = "";
      showCount(!!query);
      return;
    }
    if (opts.jump){
      /* Anchor on the hit we are already on, not on the caret: otherwise every
         keystroke would re-anchor after the selection and walk the counter
         forward (typing "force" would land on the 14th hit, not the 1st). */
      const anchor = typeof opts.anchor === "number" ? opts.anchor
                   : (previous ? previous.start : editor.selectionStart);
      let found = -1;
      for (let i = 0; i < matches.length; i++){
        if (matches[i].end > anchor){ found = i; break; }
      }
      index = found === -1 ? 0 : found;
    } else if (previous){
      const same = matches.findIndex(m => m.start === previous.start);
      index = same !== -1 ? same : Math.min(index, matches.length - 1);
    } else {
      index = 0;
    }
    if (index < 0 || index >= matches.length) index = 0;
    showCount(false);
    paint();
    if (opts.jump && document.activeElement !== editor){
      selectHit(matches[index]);
      ensureVisible();
    }
  }

  function step(dir){
    if (!matches.length) return;
    index = (index + dir + matches.length) % matches.length;
    showCount(false);
    paint();
    selectHit(matches[index]);
    ensureVisible();
    if (document.activeElement !== input) input.focus({ preventScroll: true });
  }

  function open(){
    if (isOpen){
      input.focus({ preventScroll: true });
      input.select();
      return;
    }
    isOpen = true;
    bar.classList.add("open");
    if (findBtn) findBtn.setAttribute("aria-expanded", "true");
    let seed = "";
    try {
      const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
      if (sel && sel.length <= 80 && sel.indexOf("\n") === -1) seed = sel;
    } catch(_){}
    if (seed) input.value = seed;
    syncOverlay();
    refresh({ jump: true });
    input.focus({ preventScroll: true });
    input.select();
    watchTimer = setInterval(() => {
      if (isOpen && editor.value !== lastValue) refresh({ jump: false });
    }, 350);
  }

  function close(refocus){
    if (!isOpen) return;
    isOpen = false;
    bar.classList.remove("open");
    if (findBtn) findBtn.setAttribute("aria-expanded", "false");
    clearTimeout(inputTimer); inputTimer = null;
    clearTimeout(docTimer); docTimer = null;
    clearInterval(watchTimer); watchTimer = null;
    matches = []; index = -1; lastValue = null;
    mirror.innerHTML = "";
    mirror.classList.remove("off");
    countEl.textContent = "0/0";
    countEl.classList.remove("empty");
    countEl.title = "";
    if (refocus){
      try { editor.focus({ preventScroll: true }); } catch(_) { editor.focus(); }
    }
  }

  input.addEventListener("input", () => {
    clearTimeout(inputTimer);
    inputTimer = setTimeout(() => refresh({ jump: true }), 60);
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter"){ e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "F3"){ e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  });
  // keep the caret in the field while clicking the bar controls
  [caseBtn, prevBtn, nextBtn].forEach(btn => btn.addEventListener("mousedown", e => e.preventDefault()));
  prevBtn.addEventListener("click", () => step(-1));
  nextBtn.addEventListener("click", () => step(1));
  caseBtn.addEventListener("click", () => {
    caseSensitive = !caseSensitive;
    caseBtn.setAttribute("aria-pressed", String(caseSensitive));
    caseBtn.classList.toggle("active", caseSensitive);
    refresh({ jump: true });
    input.focus({ preventScroll: true });
  });
  closeBtn.addEventListener("click", () => close(true));
  if (findBtn) findBtn.addEventListener("click", () => { if (isOpen) close(true); else open(); });

  /* coalesce the frequent document-side updates (typing, resize, note swap) */
  function scheduleRefresh(){
    clearTimeout(docTimer);
    docTimer = setTimeout(() => { docTimer = null; if (isOpen) refresh({ jump: false }); }, 80);
  }

  /* parent layout changes (design panel toggle, zoom, split width) do not fire
     window resize, so watch the field itself */
  if (ResizeObserverCtor){
    try { new ResizeObserverCtor(() => { if (isOpen) syncOverlay(); }).observe(editor); } catch(_){}
  }

  editor.addEventListener("scroll", syncOverlay, { passive: true });
  editor.addEventListener("input", () => { if (isOpen) scheduleRefresh(); });
  window.addEventListener("resize", () => {
    if (!isOpen) return;
    syncOverlay();
    scheduleRefresh();
  });
  if (document.fonts && document.fonts.ready){
    document.fonts.ready.then(() => { if (isOpen){ syncOverlay(); scheduleRefresh(); } }).catch(() => {});
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" || e.key === "Esc"){
      if (isOpen && !document.querySelector("dialog[open]")){ e.preventDefault(); close(true); }
      return;
    }
    if (e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey || e.shiftKey) return;
    if (String(e.key).toLowerCase() !== "f") return;
    if (document.querySelector("dialog[open]")) return;   // let dialogs keep native find
    const active = document.activeElement;
    const typing = !!active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" ||
                                active.tagName === "SELECT" || active.isContentEditable);
    if (typing && active !== editor && !bar.contains(active)) return;
    e.preventDefault();
    open();
  });
})();

/* ---------------- outline panel (left) ----------------
   Lists the headings of the rendered sheet, grouped by the printed page they
   end up on, so a long sheet can be navigated without hunting through columns.
   Read-only: it observes #pages (which every render replaces) and never writes
   into it except for a paint-only flash class on the heading you jump to. */
(function editorOutline(){
  const panel = $("#outline-pane"), list = $("#outline-list"), countEl = $("#outline-count");
  const toggleBtn = $("#btn-outline"), closeBtn = $("#btn-close-outline");
  const preview = $("#preview-pane"), pagesRoot = $("#pages");
  if (!panel || !list || !countEl || !preview || !pagesRoot || !toggleBtn) return;

  const LS_KEY = "cheatsheet-studio.outline";
  const HEADINGS = "h1,h2,h3,h4,h5,h6";
  const NARROW = "(max-width: 1180px)";
  const reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  let items = [];        // [{ heading, level, text, page, btn }]
  let signature = "";    // page|level|text per entry — lets a re-render remap instead of rebuild
  let activeIdx = -1;
  let buildTimer = null;
  let lastSnap = "";
  let pinned = null;     // { idx, until } — keeps a clicked entry current while its jump settles
  let spyRaf = 0;
  let flashTimer = null;
  let flashEl = null;

  const clean = t => (t || "").replace(/\s+/g, " ").trim();
  const levelOf = h => Math.min(6, Math.max(1, parseInt(String(h.tagName).slice(1), 10) || 1));

  /* ---- jumping into the EDITOR ----
     The panel lists headings of the *rendered* sheet, but the thing you actually
     want to edit is the markdown. Scan the editor for its headings (ATX and
     setext, ignoring fenced code) and pair them with the rendered ones in order,
     so a click can put you on the exact line instead of just moving the preview. */
  function sourceHeadings(text){
    const out = [];
    const lines = String(text).split("\n");
    let offset = 0, fence = null;
    for (let i = 0; i < lines.length; i++){
      const line = lines[i];
      if (fence){
        if (line.trim().startsWith(fence)) fence = null;
      } else {
        const f = /^\s{0,3}(```|~~~)/.exec(line);
        if (f) fence = f[1];
        else {
          const atx = /^\s{0,3}(#{1,6})\s+/ .exec(line);
          if (atx){
            const text = line.slice(atx[0].length).replace(/\s+#*\s*$/, "").trim();
            out.push({ level: atx[1].length, text, offset, lineEnd: offset + line.length });
          } else if (i + 1 < lines.length && line.trim() && !/^\s{0,3}([-*+]|\d+\.)\s/.test(line) &&
                     /^\s{0,3}(=+|-+)\s*$/.test(lines[i + 1])){
            out.push({ level: lines[i + 1].trim().charAt(0) === "=" ? 1 : 2, text: line.trim(),
                       offset, lineEnd: offset + line.length });
          }
        }
      }
      offset += line.length + 1;
    }
    return out;
  }
  /* Rendering drops far more than emphasis markers — math delimiters become
     typeset glyphs, links keep only their label — so compare a canonical form:
