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
    try { await cloudPull(); await statePull(); await cloudPush(); await statePush(); await refreshCloudImageIds(); }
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
  try { retryPendingWrites(); } catch(_){}
  try { toast("Back online."); } catch(_){}
  /* Anything queued while offline goes now, and the cloud copy is re-read in
     case another device wrote in the meantime. */
  try { if (CLOUD_ON){
    cloudPush().catch(() => {});
    cloudPull().catch(() => {});            // pull also re-queues never-uploaded images
  } } catch(_){}
});
window.addEventListener("offline", () => { setNetState(); try { toast("No connection — editing and Export still work."); } catch(_){} });
/* Retries also run when the reader comes back to the tab: storage that was full
   a moment ago may have room now, and the values are still in memory. */
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible"){ try { retryPendingWrites(); } catch(_){} }
});
window.addEventListener("beforeunload", e => {
  if (!hasPendingLocalWrites()) return;
  e.preventDefault();
  e.returnValue = "Some changes could not be saved in this browser yet. Leave anyway?";
  return e.returnValue;
});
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
     letters and digits only. */
  const norm = t => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const key = t => norm(t).replace(/[^a-z0-9]+/g, "");
  /* Greedy in-order pairing: exact heading text first, then a prefix match, then
     whatever is left. A rendered heading the source parser cannot see (a raw HTML
     tag swallowing markdown, say) simply keeps the next unused source heading. */
  function pairWithSource(entries, src){
    const used = new Array(src.length).fill(false);
    const take = (pred) => {
      for (let s = 0; s < src.length; s++){
        if (used[s]) continue;
        if (pred(src[s])){ used[s] = true; return src[s]; }
      }
      return null;
    };
    const result = new Array(entries.length).fill(null);
    let cursor = 0;
    for (let i = 0; i < entries.length; i++){
      const want = key(entries[i].text);
      let hit = null;
      // 1. exact match, in document order from the last hit (keeps duplicates in order)
      for (let s = cursor; s < src.length && !hit; s++){
        if (used[s]) continue;
        if (src[s].level === entries[i].level && key(src[s].text) === want){ hit = src[s]; used[s] = true; cursor = s + 1; }
      }
      // 2. exact match anywhere, then same level + a long shared prefix
      if (!hit) hit = take(s => key(s.text) === want);
      if (!hit && want.length > 5) hit = take(s => s.level === entries[i].level && key(s.text).startsWith(want.slice(0, 16)));
      // 3. a rendered heading the source cannot express (raw HTML swallowed the
      //    markdown): fall back to the nearest unused heading of that level
      if (!hit) hit = take(s => s.level === entries[i].level);
      result[i] = hit;
    }
    return result;
  }

  /* Where a character offset sits inside the textarea, measured with a throwaway
     copy of the editor's own text metrics (there is no API for this). */
  function editorOffsetTop(offset){
    const meas = document.createElement("div");
    meas.className = "editor-highlights";
    meas.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;height:auto;overflow:visible";
    meas.style.width = editor.clientWidth + "px";
    meas.textContent = editor.value.slice(0, offset);
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    meas.appendChild(marker);
    (editor.parentElement || document.body).appendChild(meas);
    const y = marker.offsetTop;
    meas.remove();
    return y;
  }
  function jumpEditor(src){
    if (!src || !editor) return false;
    try {
      const pad = parseFloat(getComputedStyle(editor).paddingTop) || 18;
      const top = Math.max(0, editorOffsetTop(src.offset) - pad);
      editor.focus({ preventScroll: true });
      /* caret at the end of the heading text — never a selection, so a stray
         keystroke can't wipe the heading */
      const caret = Math.min(editor.value.length, src.lineEnd);
      try { editor.setSelectionRange(caret, caret); } catch(_) {}
      editor.scrollTop = top;
      /* iOS re-scrolls the field when it takes focus, so pin the position again
         on the next frame */
      requestAnimationFrame(() => { try { editor.scrollTop = top; } catch(_){} });
      if (isDrawer()){
        const pane = document.querySelector(".editor-pane");
        if (pane && pane.scrollIntoView) pane.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
      }
      return true;
    } catch(_){ return false; }
  }

  /* The preview is only its own scroll box on wide screens: below 760px the CSS
     lets the sheet flow and the *document* scrolls instead. So every measurement
     below asks which element really scrolls, and works in viewport coordinates —
     otherwise a jump on a phone silently scrolls a box that cannot scroll. */
  function scroller(){
    const cs = getComputedStyle(preview);
    const own = (cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "overlay") &&
                preview.scrollHeight > preview.clientHeight + 4;
    return own ? preview : (document.scrollingElement || document.documentElement);
  }
  function scrollTopOf(sc){
    return sc === preview ? preview.scrollTop : Math.max(0, window.pageYOffset || 0);
  }
  function scrollMaxOf(sc){
    if (sc === preview) return Math.max(0, preview.scrollHeight - preview.clientHeight);
    const doc = document.scrollingElement || document.documentElement;
    return Math.max(0, doc.scrollHeight - window.innerHeight);
  }
  /* Where a heading should come to rest: just under the sticky header when the
     document scrolls, just inside the pane when the pane scrolls. */
  function readingLine(sc){
    if (sc === preview) return preview.getBoundingClientRect().top + 12;
    /* the page header is tall on a phone; keep the heading clear of it when it is
       on screen, and leave a breathing gap when the header has scrolled away */
    const hd = document.querySelector(".app-header");
    const bottom = hd ? hd.getBoundingClientRect().bottom : 0;
    return (bottom > 24 ? bottom : 0) + 14;
  }
  const isDrawer = () => !!(window.matchMedia && window.matchMedia(NARROW).matches);

  /* A heading's textContent leaks rendered math (KaTeX ships MathML *and* an
     HTML twin) and drops image alt text. Build the label from a throwaway clone
     whose math becomes its TeX source and whose images become their alt text. */
  function labelOf(h){
    const simple = !h.querySelector(".katex, img, svg");
    if (simple) return clean(h.textContent);
    const clone = h.cloneNode(true);
    clone.querySelectorAll(".katex").forEach(k => {
      const tex = k.querySelector('annotation[encoding="application/x-tex"]');
      k.replaceWith(document.createTextNode(tex ? tex.textContent : k.textContent));
    });
    clone.querySelectorAll("img").forEach(img => {
      img.replaceWith(document.createTextNode(img.getAttribute("alt") || ""));
    });
    clone.querySelectorAll("svg").forEach(svg => svg.remove());
    return clean(clone.textContent);
  }

  function scan(){
    const out = [];
    const pages = pagesRoot.querySelectorAll(".page");
    for (let i = 0; i < pages.length; i++){
      const heads = pages[i].querySelectorAll(HEADINGS);
      for (let j = 0; j < heads.length; j++){
        const text = labelOf(heads[j]);
        if (!text) continue;
        out.push({ heading: heads[j], level: levelOf(heads[j]), text: text, page: i + 1 });
      }
    }
    return out;
  }

  function build(){
    const scanned = scan();
    const sig = scanned.map(e => e.page + "\u0002" + e.level + "\u0002" + e.text).join("\u0001");
    /* Same headings on the same pages → pagination only replaced the nodes.
       Re-point the entries instead of rebuilding, so typing in the editor does
       not make the panel flicker or lose its scroll position. */
    if (sig === signature && scanned.length === items.length){
      for (let i = 0; i < scanned.length; i++) items[i].heading = scanned[i].heading;
      spy();
      return;
    }
    signature = sig;
    items = scanned;
    activeIdx = -1;
    pinned = null;
    const keepScroll = list.scrollTop;
    list.innerHTML = "";
    if (!items.length){
      const broken = !!pagesRoot.querySelector(".fatal-error");
      const empty = document.createElement("div");
      empty.className = "outline-empty";
      empty.textContent = broken
        ? "The preview could not be rendered, so there is no outline yet."
        : "No headings yet — start a line with # to build an outline.";
      list.appendChild(empty);
      countEl.textContent = broken ? "Preview unavailable" : "No headings yet";
      return;
    }
    const srcList = sourceHeadings(editor ? editor.value : "");
    const srcFor = pairWithSource(items, srcList);
    items.forEach((it, i) => { it.src = srcFor[i]; });
    let wrap = null, currentPage = -1, pageCount = 0;
    const parentPage = [];          // deepest parent page per level, to spot continuations
    for (const entry of items){
      /* a sub-heading whose *section* began on an earlier page (the document
         title h1 spans every page, so only level 3 and deeper count) */
      let parentLvl = entry.level - 1;
      while (parentLvl >= 2 && parentPage[parentLvl] === undefined) parentLvl--;
      const continuesSection = entry.level >= 3 && parentLvl >= 2 &&
                               parentPage[parentLvl] !== undefined &&
                               parentPage[parentLvl] !== entry.page;
      if (entry.page !== currentPage){
        currentPage = entry.page;
        pageCount++;
        wrap = document.createElement("div");
        wrap.className = "outline-page";
        const label = document.createElement("div");
        label.className = "outline-page-label";
        label.textContent = "Page " + entry.page;
        wrap.appendChild(label);
        list.appendChild(wrap);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "outline-item lvl-" + entry.level + (continuesSection ? " cont" : "");
      btn.textContent = entry.text;
      /* headings can be long (or, in a malformed document, swallow whole
         paragraphs) — keep the tooltip readable */
      btn.title = "Page " + entry.page + " · " +
                  (entry.text.length > 140 ? entry.text.slice(0, 140) + "…" : entry.text);
      btn.addEventListener("click", () => activate(entry));
      wrap.appendChild(btn);
      entry.btn = btn;
      parentPage[entry.level] = entry.page;
      for (let deeper = entry.level + 1; deeper <= 6; deeper++) parentPage[deeper] = undefined;
    }
    countEl.textContent = items.length + (items.length === 1 ? " heading" : " headings") +
                          " · " + pageCount + (pageCount === 1 ? " page" : " pages");
    list.scrollTop = keepScroll;
    spy();
    flushPendingJump();          // the panel closed → new pagination → land on the clicked heading
  }

  function markActive(idx, reveal){
    if (idx < -1) idx = -1;
    if (idx >= items.length) idx = items.length - 1;
    if (idx === activeIdx){
      if (reveal && idx >= 0) revealItem(idx);
      return;
    }
    const prev = activeIdx >= 0 ? items[activeIdx] : null;
    if (prev && prev.btn){ prev.btn.classList.remove("current"); prev.btn.removeAttribute("aria-current"); }
    activeIdx = idx;
    const cur = idx >= 0 ? items[idx] : null;
    if (cur && cur.btn){ cur.btn.classList.add("current"); cur.btn.setAttribute("aria-current", "true"); }
    if (reveal && cur) revealItem(idx);
  }

  /* scroll the entry into view inside the list only (never the page) */
  function revealItem(idx){
    const btn = items[idx] && items[idx].btn;
    if (!btn) return;
    const box = list.getBoundingClientRect(), r = btn.getBoundingClientRect();
    if (r.top < box.top + 4) list.scrollTop += r.top - box.top - 4;
    else if (r.bottom > box.bottom - 4) list.scrollTop += r.bottom - box.bottom + 4;
  }

  function spy(){
    spyRaf = 0;
    if (!items.length){ markActive(-1, false); return; }
    /* Right after a click the smooth scroll sweeps past other headings (and a
       multi-column sheet can show several headings on one line), so keep the
       entry that was clicked until the jump has settled or the user scrolls. */
    if (pinned){
      if (Date.now() < pinned.until){ markActive(pinned.idx, false); return; }
      pinned = null;
    }
    const sc = scroller();
    const limit = readingLine(sc) + 4;
    /* The sheet is multi-column, so DOM order is column-major and *not* the
       same as top-to-bottom order. Look at every heading and keep the one that
       sits closest to (but above) the reading line; ties keep the earliest in
       document order, i.e. the left-most column. */
    let idx = -1, bestTop = -Infinity;
    for (let i = 0; i < items.length; i++){
      const h = items[i].heading;
      if (!h || !h.isConnected) continue;
      const top = h.getBoundingClientRect().top;
      if (top <= limit && top > bestTop + 1){ idx = i; bestTop = top; }
    }
    if (idx < 0) idx = 0;                                   // nothing above the fold yet → first heading
    /* At the very bottom the last heading can never reach the reading line, so
       force it — but only when the sheet actually scrolls. A sheet short enough
       to fit on one screen is already at the "bottom" from the start, and there
       the top of the document is the first heading, not the last. */
    const scrollable = scrollMaxOf(sc) > 4;
    if (scrollable && scrollTopOf(sc) >= scrollMaxOf(sc) - 4) idx = items.length - 1;
    markActive(idx, true);
  }
  function queueSpy(){ if (!spyRaf) spyRaf = requestAnimationFrame(spy); }

  function flash(h){
    if (reduceMotion) return;             // honour the OS "reduce motion" setting
    try {
      if (flashEl && flashEl !== h) flashEl.classList.remove("outline-flash");
      h.classList.remove("outline-flash");
      void h.offsetWidth;                    // restart the animation
      h.classList.add("outline-flash");
      flashEl = h;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        try { h.classList.remove("outline-flash"); } catch(_){}
        if (flashEl === h) flashEl = null;
      }, 1100);
    } catch(_){}
  }

  function goTo(entry, opts){
    const h = entry.heading;
    if (!h || !h.isConnected){
      /* a render landed between the click and the jump — rebuild, then follow
         the same heading (matched by text, then by page) if it still exists */
      const wasIdx = Math.max(0, items.indexOf(entry));
      const wasOcc = occurrenceOf(wasIdx);
      build();
      const atIdx = items[wasIdx];
      if (atIdx && atIdx.text === entry.text) { goTo(atIdx); return; }
      let seen = 0, found = null;
      for (const e of items){
        if (e.text !== entry.text || e.page !== entry.page) continue;
        if (seen === wasOcc){ found = e; break; }
        seen++;
      }
      if (found || (found = items.find(e => e.text === entry.text))) goTo(found);
      return;
    }
    const sc = scroller();
    const r = h.getBoundingClientRect();
    /* On a phone the panes are stacked, so the caret in the editor and the
       heading in the preview cannot both be positioned at once — and focusing
       the editor wins, which used to cancel this scroll halfway. There the tap
       means "take me to this part of my text", so the caret is the destination
       and the preview is left where it is. */
    const stacked = !!(window.matchMedia && window.matchMedia(NARROW).matches);
    if (!stacked){
      const top = Math.max(0, scrollTopOf(sc) + (r.top - readingLine(sc)));
      const smooth = !reduceMotion && !(opts && opts.instant);
      try {
        if (sc === preview && preview.scrollTo) preview.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
        else if (sc !== preview && typeof window.scrollTo === "function") window.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
        else sc.scrollTop = top;
      } catch(_) { sc.scrollTop = top; }
    }
    flash(h);
    jumpEditor(entry.src);              // put the caret on that section in the editor
    const idx = items.indexOf(entry);
    markActive(idx, false);
    pinned = { idx: Math.max(0, idx), until: Date.now() + 950 };
    queueSpy();
  }

  /* A tap on an entry now closes the panel — on a phone the drawer would
     otherwise sit on top of the very section it just revealed. On desktop
     closing hands the width back to the sheet, which re-paginates and moves the
     headings, so the jump is re-targeted once the new pagination has settled. */
  let pendingJump = null, pendingTimer = null;
  /* Headings can repeat ("## Same" three times), so identify the click by its
     position *and* by how many earlier entries share the same text — matching on
     the text alone would always send you to the first duplicate. */
  function occurrenceOf(idx){
    const e = items[idx];
    if (!e) return 0;
    let n = 0;
    for (let i = 0; i < idx; i++) if (items[i].text === e.text && items[i].page === e.page) n++;
    return n;
  }
  function resolvePending(){
    if (!pendingJump) return null;
    const p = pendingJump;
    const same = items[p.idx];
    if (same && same.text === p.text && same.page === p.page) return same;
    let seen = 0;
    for (let i = 0; i < items.length; i++){
      const e = items[i];
      if (e.text !== p.text || e.page !== p.page) continue;
      if (seen === p.occurrence) return e;
      seen++;
    }
    return items.find(e => e.text === p.text) || null;
  }
  function flushPendingJump(){
    if (pendingTimer){ clearTimeout(pendingTimer); pendingTimer = null; }
    if (!pendingJump) return;
    const entry = resolvePending();
    if (!entry) return;                       // not rebuilt yet — the next build retries
    pendingJump = null;
    goTo(entry, { instant: true });
  }
  function activate(entry){
    const drawer = isDrawer();
    setOpen(false, false, !drawer);           // a drawer is an overlay: no re-pagination needed
    if (drawer){ goTo(entry); return; }
    pendingJump = { idx: Math.max(0, items.indexOf(entry)), text: entry.text, page: entry.page,
                    occurrence: occurrenceOf(items.indexOf(entry)) };
    if (!pendingTimer) pendingTimer = setTimeout(() => { pendingTimer = null; flushPendingJump(); }, 700);
  }

  function setOpen(open, persist = true, repaginate = true){
    if (repaginate !== false && document.body.classList.contains("outline-closed") === open) capturePreviewAnchor();
    document.body.classList.toggle("outline-closed", !open);
    /* a drawer over a page that itself scrolls: freeze the page behind it, or a
       tap meant for the list drags the sheet along underneath */
    document.body.classList.toggle("outline-lock", !!open && isDrawer());
    toggleBtn.setAttribute("aria-expanded", String(!!open));
    try { panel.inert = !open; } catch(_){}
    if (persist) lsSet(LS_KEY, open ? "open" : "closed");
    if (repaginate !== false){
      requestAnimationFrame(() => { try { syncHeaderHeight(); applyCSSVars(); queueRepaginate(); } catch(_){} });
    }
  }

  toggleBtn.addEventListener("click", () => {
    const willOpen = document.body.classList.contains("outline-closed");
    setOpen(willOpen);
    if (willOpen && activeIdx >= 0) requestAnimationFrame(() => revealItem(activeIdx));
  });
  if (closeBtn) closeBtn.addEventListener("click", () => setOpen(false));
  function onScroll(){
    if (pinned && Date.now() < pinned.until) return;   // the jump itself is still settling
    pinned = null;
    queueSpy();
  }
  preview.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("scroll", onScroll, { passive: true });   // phones scroll the document, not the pane
  /* any real gesture means the user is steering again — hand control back */
  ["wheel", "touchstart", "pointerdown", "keydown"].forEach(ev => {
    const release = () => { pinned = null; queueSpy(); };
    preview.addEventListener(ev, release, { passive: true });
    window.addEventListener(ev, release, { passive: true });
  });
  window.addEventListener("resize", () => {
    queueSpy();
    const open = !document.body.classList.contains("outline-closed");
    document.body.classList.toggle("outline-lock", open && isDrawer());
    /* moving between drawer and docked layout must re-measure the page width */
    syncHeaderHeight(); applyCSSVars(); queueRepaginate();
  });

  /* Every render replaces #pages. Pagination can take a while on long sheets,
     so rebuild only once the page/heading counts stop changing — a fixed delay
     would happily snapshot a half-paginated document. */
  function scheduleBuild(){
    if (buildTimer) return;
    const tick = () => {
      const snap = pagesRoot.querySelectorAll(".page").length + ":" + pagesRoot.querySelectorAll(HEADINGS).length;
      if (snap === lastSnap){ buildTimer = null; build(); return; }
      lastSnap = snap;
      buildTimer = setTimeout(tick, 140);
    };
    buildTimer = setTimeout(tick, 140);
  }
  if (typeof MutationObserver === "function"){
    try { new MutationObserver(scheduleBuild).observe(pagesRoot, { childList: true, subtree: true }); } catch(_){}
  }

  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.documentElement.classList.remove("booting");   // panels may animate again
  }));
  build();                                    // empty state before the first render
  let pref = null;
  try { pref = lsGet(LS_KEY); } catch(_){}
  const narrow = !!(window.matchMedia && window.matchMedia(NARROW).matches);
  setOpen(pref === "open" ? true : (pref === "closed" ? false : !narrow), false, false);
  scheduleBuild();
})();

/* =====================================================================================
   Uni.note merge — Home page, folders and the Read view
   -------------------------------------------------------------------------------------
   Ported from github.com/tewodros-abebe-learns/Uni-note (React/Vite build) into this
   zero-build single file. Uni.note semantics kept 1:1:
     • themes light | dark | black ("Full Dark", OLED), default dark, legacy ids mapped
     • five reading faces, ids persisted, stacks resolved, serif gets looser leading
     • @@align:size@@ media directives: left|center|right × small|medium|large|full
       = 35 / 65 / 85 / 100 % of the measure, stray @@ markers cleaned up
     • Home: hero, search with "/" hint, Recent notes rows, Folders rows
   Deliberate deviation: YouTube stays a link card here, never an iframe, so print/PDF
   output keeps working. Folders live in this browser, scoped per signed-in account;
   notes and images remain the cloud-synced data.
   ===================================================================================== */
const HOME_KEY = "cs-studio:home:v1";
const READ_KEY = "cs-studio:readprefs:v1";
try { ACCOUNT_SCOPED.add(HOME_KEY); } catch(_){}

/* Uni.note's three themes, and their own descriptions. This is the app's ONE
   theme setting: it recolours the chrome, the desk, the sheet and the reading
   view together, because every rule reads the same custom properties. */
const READ_THEMES = [
  { id:"light", name:"Light",     sub:"Clean bright workspace" },
  { id:"dark",  name:"Dark",      sub:"Easy on the eyes · default" },
  { id:"black", name:"Full Dark", sub:"True black · OLED" }
];
const READ_FONTS = {
  "google":         { name:"Google Sans",     sub:"Default · clean and modern for everything", varName:"--rf-google", serif:false, sample:"The quick brown fox jumps over the lazy dog" },
  "source-serif":   { name:"Source Serif",    sub:"Long reading · geography, philosophy, history", varName:"--rf-serif", serif:true, sample:"The quick brown fox jumps over the lazy dog" },
  "lora":            { name:"Lora",            sub:"Warm book serif · essays and literature", varName:"--rf-lora", serif:true, sample:"The quick brown fox jumps over the lazy dog" },
  "lexend":          { name:"Lexend",          sub:"Easy-reading sans · designed to reduce reading strain", varName:"--rf-lexend", serif:false, sample:"The quick brown fox jumps over the lazy dog" },
  "jetbrains-mono":  { name:"JetBrains Mono",  sub:"Monospace · code and technical notes", varName:"--rf-mono", serif:false, sample:"The quick brown fox jumps over the lazy dog" }
};
const READ_FONT_ORDER = ["google","source-serif","lora","lexend","jetbrains-mono"];
const READ_DEFAULTS = { theme:"dark", font:"source-serif", size:21, weight:400, width:720, zoom:100, align:"left", editSize:"m" };
const READ_EDIT_SIZES = { s:15, m:18, l:22 };

function normalizeReadTheme(t){
  const legacy = { paper:"light", sepia:"light", alabaster:"light", sunset:"light",
                   midnight:"dark", royal:"dark", forest:"dark", nord:"dark", obsidian:"black" };
  const s = String(t == null ? "" : t).trim().toLowerCase();
  if (READ_THEMES.some(x => x.id === s)) return s;
  return legacy[s] || READ_DEFAULTS.theme;
}
function normalizeReadFont(id){
  const legacy = { merriweather:"source-serif", serif:"source-serif", comic:"lexend", sans:"google",
                   "product-sans":"google", mono:"jetbrains-mono", georgia:"source-serif", jakarta:"lexend" };
  const s = String(id == null ? "" : id).trim().toLowerCase();
  if (READ_FONTS[s]) return s;
  return READ_FONTS[legacy[s]] ? legacy[s] : READ_DEFAULTS.font;
}
function normalizeReadPrefs(raw){
  const src = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
  const num = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt; };
  return {
    theme:  normalizeReadTheme(src.theme),
    font:   normalizeReadFont(src.font),
    size:   num(src.size, 14, 34, READ_DEFAULTS.size),
    weight: Math.round(num(src.weight, 300, 700, READ_DEFAULTS.weight) / 50) * 50,
    width:  num(src.width, 460, 1040, READ_DEFAULTS.width),
    zoom:   num(src.zoom, 70, 160, READ_DEFAULTS.zoom),
    align:  ["left","center","right"].includes(String(src.align || "").toLowerCase()) ? String(src.align).toLowerCase() : READ_DEFAULTS.align,
    editSize: READ_EDIT_SIZES[String(src.editSize || "").toLowerCase()] ? String(src.editSize).toLowerCase() : READ_DEFAULTS.editSize
  };
}
let READ_PREFS = normalizeReadPrefs(null);
try { READ_PREFS = normalizeReadPrefs(JSON.parse(lsGet(READ_KEY) || "null")); } catch(_){}
function saveReadPrefs(patch){
  READ_PREFS = normalizeReadPrefs({ ...READ_PREFS, ...(patch || {}) });
  READ_UPDATED = Date.now();
  try { lsSet(READ_KEY, JSON.stringify(READ_PREFS)); } catch(_){}
  applyReadPrefs();
  try { scheduleStatePush(); } catch(_){}
}

/* ---------- folders (this device, per signed-in account) ---------- */
let _homeCache = null, _homeCacheKey = null;
function normalizeHome(raw){
  const src = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
  const list = Array.isArray(src.folders) ? src.folders : [];
  const folders = [];
  list.forEach((f, i) => {
    if (!f || typeof f !== "object") return;
    const id = String(f.id || "").slice(0, 64);
    if (!id || folders.some(x => x.id === id)) return;
    if (folders.length >= 200) return;
    const nm = String(f.name == null ? "" : f.name).trim().slice(0, 80);
    folders.push({ id, name: nm || "Untitled folder", order: Number.isFinite(+f.order) ? +f.order : i });
  });
  folders.sort((a, b) => a.order - b.order);
  const folderOf = {};
  const map = (src.folderOf && typeof src.folderOf === "object" && !Array.isArray(src.folderOf)) ? src.folderOf : {};
  Object.keys(map).forEach(k => {
    const v = String(map[k] || "");
    if (v && folders.some(f => f.id === v)) folderOf[String(k).slice(0, 64)] = v;
  });
  return { v:1, folders, folderOf, updated: Number.isFinite(+src.updated) ? +src.updated : 0 };
}
function homeState(){
  let k = HOME_KEY;
  try { k = nsKey(HOME_KEY); } catch(_){}
  if (_homeCache && _homeCacheKey === k) return _homeCache;
  let parsed = null;
  try { parsed = JSON.parse(lsGet(HOME_KEY) || "null"); } catch(_){ parsed = null; }
  _homeCache = normalizeHome(parsed);
  _homeCacheKey = k;
  return _homeCache;
}
function saveHome(patch){
  const st = normalizeHome({ ...homeState(), ...(patch || {}) });
  st.updated = Date.now();
  HOME_UPDATED = st.updated;
  _homeCache = st;
  try { lsSet(HOME_KEY, JSON.stringify(st)); } catch(_){}
  try { scheduleStatePush(); } catch(_){}
  return st;
}
function folderName(fid){
  if (!fid) return "";
  const f = homeState().folders.find(x => x.id === fid);
  return f ? f.name : "";
}
function createFolder(name){
  const nm = String(name || "").trim().slice(0, 80) || "Untitled folder";
  const st = homeState();
  const id = uid("fld");
  const order = st.folders.length ? Math.max(...st.folders.map(f => f.order)) + 1 : 0;
  saveHome({ folders: st.folders.concat([{ id, name: nm, order }]) });
  return id;
}
function renameFolder(fid, name){
  const nm = String(name || "").trim().slice(0, 80);
  if (!nm) return false;
  saveHome({ folders: homeState().folders.map(f => f.id === fid ? { ...f, name: nm } : f) });
  return true;
}
function deleteFolder(fid){
  const st = homeState();
  const folderOf = { ...st.folderOf };
  Object.keys(folderOf).forEach(k => { if (folderOf[k] === fid) delete folderOf[k]; });
  saveHome({ folders: st.folders.filter(f => f.id !== fid), folderOf });
}
function noteFolder(fid){ return fid ? homeState().folderOf[fid] || "" : ""; }
/* Moving a note is validated before it is written: an unknown note or an
   unknown folder is refused rather than filed into nowhere. */
function setNoteFolder(noteId, fid){
  const id = String(noteId || "");
  const target = String(fid || "");
  if (!id) return false;
  if (NOTES_STORE && !NOTES_STORE.notes.some(n => n.id === id)) return false;
  if (target && !homeState().folders.some(f => f.id === target)) return false;
  const folderOf = { ...homeState().folderOf };
  if (target) folderOf[id] = target; else delete folderOf[id];
  saveHome({ folderOf });
  return true;
}

/* ---------- small helpers ---------- */
function escHtml(s){
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
function noteWords(n){
  const t = String((n && n.content) || "").replace(/[#>*_`~\-\[\]()!]/g, " ");
  const w = t.split(/\s+/).filter(Boolean);
  return w.length;
}
function fmtWhen(ts){
  const d = new Date(Number(ts) || Date.now());
  if (!Number.isFinite(d.getTime())) return "";
  const diff = Date.now() - d.getTime();
  if (diff < 60000) return "just now";
  if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + " min ago";
  if (diff < 86400000) return Math.round(diff / 3600000) + " h ago";
  if (diff < 604800000) return Math.round(diff / 86400000) + " d ago";
  return d.toLocaleDateString(undefined, { month:"short", day:"numeric", year:"numeric" });
}
function homeConfirm(msg){
  /* reuse the app's own confirm dialog when it exposes one, else fall back */
  try {
    const fn = ["askConfirm","askUser","ask","showConfirm","confirmDialog"]
      .map(n => (typeof window[n] === "function" ? window[n] : null)).find(Boolean);
    if (fn) return Promise.resolve(fn(msg));
  } catch(_){}
  let ok = false;
  try { ok = window.confirm(msg); } catch(_){ ok = false; }
  return Promise.resolve(ok);
}
/* Call one of the desk's own functions by name. Deliberately NOT arity-aware:
   trimming arguments to fn.length silently drops the note id from switchToNote()
   whenever the function is wrapped, and then the app switches to (or creates) the
   wrong note. Pass every argument and let the callee ignore what it does not use. */
function uniCall(name, ...args){
  try {
    const fn = window[name];
    if (typeof fn === "function"){ fn.apply(null, args); return true; }
  } catch(_){}
  return false;
}

/* ---------- Home ---------- */
let homeQuery = "";
let homeFolderFilter = "";

function homeNotes(){
  const list = (NOTES_STORE && Array.isArray(NOTES_STORE.notes)) ? NOTES_STORE.notes.slice() : [];
  return list.sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
}
function homeMatches(n, q){
  if (!q) return true;
  const hay = (String(n.title || "") + " " + String(n.content || "")).toLowerCase();
  return hay.indexOf(q) !== -1;
}
function highlight(text, q){
  const safe = escHtml(text);
  if (!q) return safe;
  const i = String(text).toLowerCase().indexOf(q);
  if (i === -1) return safe;
  return escHtml(String(text).slice(0, i)) + "<mark class=\"hl\">" +
         escHtml(String(text).slice(i, i + q.length)) + "</mark>" +
         escHtml(String(text).slice(i + q.length));
}
function rowHtml(opts){
  const acts = (opts.actions || []).map(a =>
    `<button class="btn small ghost" type="button" data-act="${escHtml(a.act)}" data-id="${escHtml(opts.id)}" title="${escHtml(a.title || a.label)}">` +
    `<span class="btn-label">${escHtml(a.label)}</span></button>`).join("");
  return `<div class="row" data-row="${escHtml(opts.id)}">
    <span class="row-ico" aria-hidden="true">${opts.icon || ""}</span>
    <span class="row-main" data-act="${escHtml(opts.openAct)}" data-id="${escHtml(opts.id)}" role="button" tabindex="0">
      <span class="row-title">${opts.title}</span>
      <span class="row-meta">${opts.meta}</span>
    </span>
    <span class="row-acts">${acts}
      ${opts.deletable ? `<button class="row-del" type="button" data-act="${escHtml(opts.deleteAct)}" data-id="${escHtml(opts.id)}" aria-label="Delete">
        <svg class="icon" viewBox="0 0 24 24" style="width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>` : ""}
    </span>
  </div>`;
}
const ICO_NOTE = '<svg class="icon" viewBox="0 0 24 24" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h5"/></svg>';
const ICO_FOLDER = '<svg class="icon" viewBox="0 0 24 24" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

function renderHome(){
  const recent = $("#home-recent"), folders = $("#home-folders");
  if (!recent || !folders) return;
  const q = homeQuery.trim().toLowerCase();
  const st = homeState();
  const all = homeNotes();

  /* recent notes, optionally narrowed to one folder */
  let notes = all.filter(n => homeMatches(n, q));
