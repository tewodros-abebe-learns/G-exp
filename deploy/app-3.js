    });
    ti.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); ti.blur(); } });
    row.appendChild(ti);
    if (n.id === curNote.id){
      const badge = document.createElement("span");
      badge.className = "note-row-badge"; badge.textContent = "editing";
      row.appendChild(badge);
    }
    const meta = document.createElement("span");
    meta.className = "note-row-meta";
    const d = new Date(n.updated || Date.now());
    meta.textContent = d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " +
      d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    row.appendChild(meta);
    const open = document.createElement("button");
    open.className = "btn small note-row-open"; open.textContent = "Open";
    if (n.id === curNote.id) open.disabled = true;
    open.addEventListener("click", () => { notesDlg.close(); switchToNote(n.id); });
    row.appendChild(open);
    const del = document.createElement("button");
    del.className = "btn small ghost icon-only note-row-del";
    del.title = "Delete this note"; del.setAttribute("aria-label", "Delete note");
    del.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6.5 7l1 13h9l1-13"/><path d="M10 11v5M14 11v5"/></svg>';
    del.addEventListener("click", async () => {
      if (await askConfirm('Delete "' + String(n.title || "this note").slice(0, 120) + '"? This cannot be undone.', { title: "Delete this note?", okLabel: "Delete", danger: true })){ deleteNote(n.id); renderNotesList(); }
    });
    row.appendChild(del);
    list.appendChild(row);
  });
}
/* Native confirm() cannot be relied on. Chrome silently returns false for every
   dialog once the user has ticked "prevent this page from creating additional
   dialogs", and several embedded browsers do the same — which made deleting a
   note, resetting the design and replacing the editor impossible, with no
   explanation. This asks in the page instead and returns a promise. */
let askInFlight = null;
/* keep Tab inside the prompt: two buttons, so cycle them explicitly instead of
   letting focus visit the document in between */
(function trapAskFocus(){
  const dlg = $("#askdlg");
  if (!dlg) return;
  dlg.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const items = [$("#ask-cancel"), $("#ask-ok")].filter(Boolean);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement);
    if (e.shiftKey){
      if (i <= 0){ e.preventDefault(); items[items.length - 1].focus(); }
    } else if (i === -1 || i === items.length - 1){
      e.preventDefault(); items[0].focus();
    }
  });
})();
function askConfirm(message, opts = {}){
  const dlg = $("#askdlg");
  const native = () => { try { return Promise.resolve(!!window.confirm(message)); } catch(_) { return Promise.resolve(false); } };
  if (!dlg || typeof dlg.showModal !== "function") return native();
  if (askInFlight) return Promise.resolve(false);   // one question at a time
  const msg = $("#askdlg-msg"), ok = $("#ask-ok"), cancel = $("#ask-cancel"), title = $("#askdlg-title");
  if (msg) msg.textContent = String(message || "");
  if (title) title.textContent = opts.title || "Please confirm";
  if (ok){ ok.textContent = opts.okLabel || "Continue"; ok.classList.toggle("danger", !!opts.danger); }
  if (cancel) cancel.textContent = opts.cancelLabel || "Cancel";
  dlg.returnValue = "";
  askInFlight = new Promise(resolve => {
    const finish = () => {
      dlg.removeEventListener("close", finish);
      askInFlight = null;
      resolve(dlg.returnValue === "ok");
    };
    dlg.addEventListener("close", finish);
    try { dlg.showModal(); } catch(_) {
      dlg.removeEventListener("close", finish);
      askInFlight = null;
      resolve(false);
      return;
    }
    /* the safe choice gets the focus, so a stray Enter never destroys anything */
    setTimeout(() => { const c = $("#ask-cancel"); if (c) c.focus(); }, 0);
  });
  return askInFlight;
}
$("#btn-notes").addEventListener("click", () => {
  renderNotesList();
  try { notesDlg.showModal(); } catch(e){ notesDlg.setAttribute("open", ""); }
});
$("#btn-notes-close").addEventListener("click", () => notesDlg.close());
$("#btn-new-note").addEventListener("click", () => {
  notesDlg.close();
  createNote();
  toast("New note — give it a name above the editor");
  const el = $("#note-title");
  if (el){ el.focus(); el.select(); }
});
$("#btn-theme").addEventListener("click", () => setSettings({ uiTheme: S.uiTheme === "dark" ? "light" : "dark" }, false));
$("#btn-download-md").addEventListener("click", () => {
  // Tags are expanded so the saved .md is fully self-contained (images included).
  const url = URL.createObjectURL(new Blob([expandRefs(editor.value)], { type:"text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = (safeFileName(curNote && curNote.title) || "g-note") + ".md";
  document.body.appendChild(a); // required by some browsers for a synthetic download click
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});
const APP_TITLE = document.title;
/* The sheet is only safe to hand to the browser once the chosen face is in, every
   image is decoded and the layout has actually been painted. imagesReady() gives a
   slow photo 2.5 s and then paginates provisionally, which is exactly what an
   Export must not do — on a phone that is when a pasted photo is still arriving. */
async function waitForSheetImages(budget){
  const until = Date.now() + budget;
  for (;;){
    /* Only images that are still *arriving* are worth waiting for. One that is
       complete with no pixels is broken (dead URL, blocked host) — it will never
       improve, so Export must not sit on it. */
    const pending = [...document.querySelectorAll("#pages img")].filter(i => !i.complete);
    if (!pending.length) return true;
    if (Date.now() > until) return false;
    await new Promise(r => setTimeout(r, 120));
  }
}
async function waitForPrintReady(budget){
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, wait(budget)]);
  } catch(_){}
  await waitForSheetImages(budget);
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));  // one painted frame
}
$("#btn-print").addEventListener("click", async () => {
  const btn = $("#btn-print");
  if (btn.disabled) return;
  if (pdfBuildInFlight){ toast("The PDF is being prepared — one moment."); return; }
  if (typeof window.print !== "function"){
    toast("This browser can't open a print dialog — use Share to get a PDF file.");
    return;
  }
  btn.disabled = true;
  holdRenderForPrint(true);            // nothing may re-paginate while the browser captures
  const slowNotice = setTimeout(() => toast("Waiting for the sheet to finish loading…"), 700);
  try {
    await flushRender();               // never print a stale preview after a just-typed edit / slider move
    await waitForPrintReady(10000);    // fonts in, slow images decoded, layout painted
    await flushRender();               // paginate once more now that everything has landed
    document.title = safeFileName(curNote && curNote.title) || "g-note";   // nice default PDF filename = note name
    window.print();
  } catch(e) {
    reportRenderError(e);
  } finally {
    clearTimeout(slowNotice);
    holdRenderForPrint(false);
    document.title = APP_TITLE;
    btn.disabled = false;
  }
});
/* Covers Ctrl/⌘+P as well: freeze the sheet for the capture, and keep the tab
   title pointing at the note so the suggested file name is the note's name. */
window.addEventListener("beforeprint", () => { holdRenderForPrint(true); });
window.addEventListener("afterprint", () => { holdRenderForPrint(false); document.title = APP_TITLE; });

/* ---------------- Share: a real PDF file ----------------
   Export goes through the browser's print dialog, which owns the PDF and never
   hands the file to the page. Share builds the PDF itself instead — every
   rendered sheet page is rasterised at print resolution and laid into a
   jsPDF document at the exact paper size — so the actual file can go straight
   into the phone's share sheet (WhatsApp, Gmail, Drive…) or be downloaded. */
let PDF_LIBS = null;
function loadScriptOnce(src){
  return new Promise((resolve, reject) => {
    const abs = new URL(src, location.href).href;
    if ([...document.scripts].some(s => s.src === abs)) return resolve();
    const el = document.createElement("script");
    el.src = src; el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(el);
  });
}
function loadPdfLibs(){
  if (!PDF_LIBS){
    PDF_LIBS = (async () => {
      await loadScriptOnce("https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js");
      await loadScriptOnce("https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js");
      if (typeof window.html2canvas !== "function" || !window.jspdf || typeof window.jspdf.jsPDF !== "function"){
        throw new Error("PDF engine unavailable");
      }
      return { html2canvas: window.html2canvas, jsPDF: window.jspdf.jsPDF };
    })().catch(err => { PDF_LIBS = null; throw err; });
  }
  return PDF_LIBS;
}
/* A long sheet can take a while to rasterise page by page, so the scrim carries
   a Cancel button: the loop between pages checks the flag and bails out cleanly
   instead of leaving someone stuck behind an overlay they cannot dismiss. */
let exportCancel = false;
let pdfBuildInFlight = false;   // two builds at once fight over the preview's transform
function pdfBusy(show, msg, cancellable){
  let el = $("#pdf-busy");
  if (!show){ if (el) el.remove(); exportCancel = false; return; }
  if (!el){
    el = document.createElement("div");
    el.id = "pdf-busy";
    el.className = "pdf-busy";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML = '<div class="pdf-busy-card"><span class="pdf-spin" aria-hidden="true"></span><span id="pdf-busy-msg"></span>' +
                   '<button type="button" class="btn small ghost" id="pdf-cancel" hidden>Cancel</button></div>';
    document.body.appendChild(el);
    const btn = el.querySelector("#pdf-cancel");
    if (btn) btn.addEventListener("click", () => { exportCancel = true; btn.disabled = true; btn.textContent = "Cancelling…"; });
  }
  const m = $("#pdf-busy-msg"), c = $("#pdf-cancel");
  if (m && msg) m.textContent = msg;
  if (c) c.hidden = !cancellable;
  if (cancellable) c.disabled = false, c.textContent = "Cancel";
  if (show) exportCancel = false;
}
async function buildPdfBlob(){
  if (pdfBuildInFlight) throw new Error("busy");
  pdfBuildInFlight = true;
  try { return await buildPdfBlobInner(); }
  finally { pdfBuildInFlight = false; }
}
async function buildPdfBlobInner(){
  /* captured first: flushing the render (below) re-paginates the sheet, which
     drops the preview back to the top before we ever get to measure it */
  const savedAnchor = computePreviewAnchor();
  await flushRender();                                   // share exactly what is on screen
  const { html2canvas, jsPDF } = await loadPdfLibs();
  const pagesEl = $("#pages");
  const pages = [...pagesEl.querySelectorAll(".page")];
  if (!pages.length) throw new Error("Nothing to export");
  /* WYSIWYG: the preview is scaled with CSS zoom, which confuses the copy the
     rasteriser makes, so it is briefly neutralised (behind a scrim). */
  /* Shared PDFs are read on phones, so they need real resolution: a 2x raster is
     only ~190 dpi and looks soft the moment you pinch in. Text sheets are stored
     losslessly (a text page compresses well as PNG and stays crisp); sheets with
     photos stay JPEG, where PNG would balloon the file. */
  const hasPhoto = !!pagesEl.querySelector("img");
  /* Long sheets are rasterised page by page, so a 20-page book would spend
     minutes on a phone. Quality stays 3x where it matters (one or two pages,
     which is what a cheat sheet almost always is) and steps down with length;
     phones and tablets get a lower ceiling, and the pixel budget is capped so a
     huge paper size can never allocate a canvas the browser refuses. */
  const coarse = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  let scale = pages.length <= 2 ? 3 : pages.length <= 6 ? 2.25 : pages.length <= 20 ? 1.75 : 1.5;
  if (coarse) scale = Math.min(scale, 2);
  const first = pages[0];
  if (first){
    const w = first.offsetWidth || 794, h = first.offsetHeight || 1123;
    const budget = 16e6;                       // iOS caps canvases near 16.7 MP
    scale = Math.max(1, Math.min(scale, Math.sqrt(budget / (w * h))));
    scale = Math.round(scale * 100) / 100;
  }
  /* very long sheets also switch to JPEG: lossless pages would add tens of MB */
  const lossless = !hasPhoto && pages.length <= 6;
  const prevTransform = pagesEl.style.transform;
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--sheet-bg").trim() || "#ffffff";
  /* rendering at 100% collapses the preview's layout and the flush above
     re-paginates it — both would drop the reader back to the top */
  applyPreviewAnchor(savedAnchor);
  exportCancel = false;
  pdfBusy(true, pages.length > 2 ? "Preparing PDF… " + pages.length + " pages" : "Preparing PDF…", pages.length > 2);
  pagesEl.style.transform = "none";   // rasterise the real, unscaled page
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    const a4 = S.paper !== "letter";
    const wmm = a4 ? 210 : 215.9, hmm = a4 ? 297 : 279.4;
    const pdf = new jsPDF({ unit: "mm", format: [wmm, hmm], orientation: "portrait", compress: true });
    const title = (curNote && curNote.title) || "G/note sheet";
    try { pdf.setProperties({ title, creator: "G/note", subject: "Cheat sheet" }); } catch(_){}
    for (let i = 0; i < pages.length; i++){
      if (exportCancel) throw new Error("cancelled");
      pdfBusy(true, "Preparing PDF… page " + (i + 1) + " of " + pages.length, true);
      await new Promise(r => setTimeout(r, 30));         // let that message paint
      const canvas = await html2canvas(pages[i], {
        scale, backgroundColor: bg, logging: false, useCORS: true, imageTimeout: 20000,
        windowWidth: document.documentElement.clientWidth,
      });
      if (i) pdf.addPage([wmm, hmm], "portrait");
      if (lossless) pdf.addImage(canvas.toDataURL("image/png"), "PNG", 0, 0, wmm, hmm, undefined, "FAST");
      else pdf.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, wmm, hmm, undefined, "FAST");
    }
    return { blob: pdf.output("blob"), name: (safeFileName((curNote && curNote.title)) || "g-note") + ".pdf", pages: pages.length };
  } finally {
    pagesEl.style.transform = prevTransform;
    applyPreviewAnchor(savedAnchor);
    requestAnimationFrame(() => applyPreviewAnchor(savedAnchor));   // in case the browser lays out again
    pdfBusy(false);
  }
}
function saveBlob(blob, name){
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
}

/* Handing a file to the system share sheet needs a *fresh* user gesture. Building
   the PDF takes seconds, which is longer than Chrome keeps that gesture alive, so
   the direct attempt often fails — and the old code then quietly downloaded the
   file instead, which made Share look like a second download button. Now the file
   is offered in a small sheet whose tap is itself the gesture. */
function pdfFileOf(blob, name){
  try { return new File([blob], name, { type: "application/pdf" }); }
  catch(_) { const f = new Blob([blob], { type: "application/pdf" }); f.name = name; return f; }
}
function canShareFile(file){
  try {
    if (typeof navigator.share !== "function") return false;
    if (typeof navigator.canShare !== "function") return true;   // older API: try it
    return navigator.canShare({ files: [file] });
  } catch(_) { return false; }
}
async function tryShare(file, title){
  try {
    await navigator.share({ files: [file], title, text: "Cheat sheet from G/note" });
    return "shared";
  } catch (err){
    if (err && err.name === "AbortError") return "aborted";      // they backed out on purpose
    return "blocked";                                           // no gesture / unsupported
  }
}
let shareCardEl = null;
function hideShareCard(){
  if (shareCardEl){ shareCardEl.remove(); shareCardEl = null; }
  document.removeEventListener("keydown", onShareCardKey, true);
}
function onShareCardKey(e){ if (e.key === "Escape") hideShareCard(); }
function showShareCard(st){
  hideShareCard();
  const kb = Math.max(1, Math.round(st.blob.size / 1024));
  const card = document.createElement("div");
  card.id = "share-card";
  card.className = "share-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Share the finished PDF");

  const head = document.createElement("div");
  head.className = "share-card-head";
  const title = document.createElement("strong");
  title.textContent = "PDF ready";
  const sub = document.createElement("span");
  sub.className = "share-card-sub";
  sub.textContent = st.pages + (st.pages === 1 ? " page" : " pages") + " · " + kb + " KB";
  head.append(title, sub);

  const actions = document.createElement("div");
  actions.className = "share-card-actions";
  if (st.canFile){
    const go = document.createElement("button");
    go.type = "button"; go.className = "btn primary"; go.id = "share-go";
    go.textContent = "Share PDF";
    go.addEventListener("click", async () => {
      go.disabled = true;
      const res = await tryShare(st.file, st.title);
      go.disabled = false;
      if (res !== "blocked") hideShareCard();
      else toast("This browser blocked the share sheet — download it instead");
    });
    actions.appendChild(go);
  }
  const dl = document.createElement("button");
  dl.type = "button"; dl.className = "btn"; dl.id = "share-dl";
  dl.textContent = "Download";
  dl.addEventListener("click", () => { saveBlob(st.blob, st.name); hideShareCard(); toast("Saved " + st.name); });
  const x = document.createElement("button");
  x.type = "button"; x.className = "btn ghost icon-only"; x.id = "share-x";
  x.setAttribute("aria-label", "Close");
  x.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  x.addEventListener("click", hideShareCard);
  actions.append(dl, x);
  card.append(head, actions);
  if (!st.canFile){
    const note = document.createElement("p");
    note.className = "share-card-note";
    note.textContent = "This browser can't hand files to other apps. Download it and attach it yourself.";
    card.appendChild(note);
  }
  document.body.appendChild(card);
  shareCardEl = card;
  document.addEventListener("keydown", onShareCardKey, true);
  setTimeout(() => {
    document.addEventListener("pointerdown", function outside(e){
      if (!shareCardEl || shareCardEl.contains(e.target)) return;
      if (e.target.closest && e.target.closest("#btn-share")) return;
      hideShareCard();
      document.removeEventListener("pointerdown", outside, true);
    }, true);
  }, 0);
  const primary = card.querySelector("#share-go") || card.querySelector("#share-dl");
  if (primary) primary.focus({ preventScroll: true });
}

$("#btn-share").addEventListener("click", async () => {
  const btn = $("#btn-share");
  if (btn.disabled) return;
  const label = btn.querySelector(".btn-label");
  btn.disabled = true;
  if (label) label.textContent = "Preparing…";
  try {
    const { blob, name, pages } = await buildPdfBlob();
    const file = pdfFileOf(blob, name);
    const title = name.replace(/\.pdf$/i, "");
    const canFile = canShareFile(file);
    /* fast path: if the gesture is still alive, the system sheet opens right away */
    if (canFile){
      const res = await tryShare(file, title);
      if (res !== "blocked") return;
    }
    showShareCard({ blob, file, name, title, pages, canFile });
  } catch(e){
    if (String(e && e.message) === "cancelled"){ toast("PDF build cancelled"); }
    else if (String(e && e.message) === "busy"){ toast("The PDF is already being prepared — one moment."); }
    else { console.error(e); toast("Could not build the PDF — try Export instead"); }
  } finally {
    exportCancel = false;
    btn.disabled = false;
    if (label) label.textContent = "Share";
  }
});
/* Idle work, done once the sheet is on screen: warm the PDF engine so Share
   starts instantly, pull the sheet fonts in so a slow connection never swaps
   them under a finished layout, and register the offline shell. */
try {
  const warm = () => {
    loadPdfLibs().catch(() => {});
    ensureSheetFontReady();
    registerOfflineShell();
  };
  if ("requestIdleCallback" in window) requestIdleCallback(warm, { timeout: 4000 });
  else setTimeout(warm, 2500);
} catch(_){}
/* The app is fully static, so a tiny service worker makes it work with no
   connection after the first visit. It never pins an old build: navigations are
   network-first, so online visitors always get the newest index.html. */
function registerOfflineShell(){
  try {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
    navigator.serviceWorker.register("sw.js").catch(() => {});
  } catch(_){}
}

function toast(msg){
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2200);
}

/* ===================== cloud sync (Supabase) =====================
   The browser stores stay the live copy: typing, undo, rendering, Export and
   offline editing all work exactly as they did before this existed, and nothing
   here can block them. The cloud is a mirror that is pushed after a short idle
   debounce and pulled on sign-in, on boot, when the connection returns and when
   another device changes something (Realtime).

   Three rules keep it safe:
     1. Signed out, offline, or with the cloud unreachable, the app is the old
        app. Every entry point below starts by checking and then returns.
     2. A write carries the server revision it was based on (`rev`). If the
        server has moved on, the write affects 0 rows and we reconcile instead of
        clobbering — the losing version is kept as a separate note, never lost.
     3. Deletes are tombstones. Without one, the other device would simply
        re-upload its copy and the note would come back.

   Per-account isolation lives in the profile namespacing above: each account has
   its own local namespace, so switching accounts on one browser cannot show or
   upload the previous person's notes. */
const CLOUD_CFG = {
  url: "https://sqknldphrozmkimneioh.supabase.co",
  /* The publishable key is public by design — it ships in this file. It grants
     nothing on its own: Row Level Security limits every request to the signed-in
     account's own rows. Never put a secret key here. */
  key: "sb_publishable_OlLqCIbS5Jt7NGY-uN23Kg_5IFyf_nk",
  bucket: "gnote-images",
  /* Flipped to true once the owner has finished CLOUD.md §4 (Google OAuth client
     pasted into the Supabase dashboard). Until then the button stays hidden and
     email + password sign-in works with no further setup. */
  google: false,
};
const LS_PENDING = "cs-studio:pending:v1";   // unsent changes, so a reload cannot lose them
const LS_IMGCACHE = "cs-studio:cloudimg:v1"; // image ids known to exist in the bucket
const ADOPT_FLAG = "cs-studio:local-adopted"; // which account claimed the pre-account notes
try { ACCOUNT_SCOPED.add(LS_PENDING); ACCOUNT_SCOPED.add(LS_IMGCACHE); } catch(_){}

let SB = null;
let CLOUD_ON = false;
let CLOUD_USER = null;
let CLOUD_NOTE = "";                 // why we are not syncing, in plain words
const DIRTY = new Set();             // note ids with local edits not yet pushed
const DEAD = new Set();              // note ids deleted locally, tombstone not yet pushed
const REV = new Map();               // note id -> last server revision we saw
let pushing = false, pulling = false, pushTimer = null, pullTimer = null, rtChannel = null;
let cloudBooted = false, imgCloudIds = null;

function cloudReady(){
  if (typeof supabase === "undefined") { CLOUD_NOTE = CLOUD_NOTE || "Cloud library did not load."; return false; }
  if (!CLOUD_CFG.url || !CLOUD_CFG.key) return false;
  if (!SB){
    try {
      SB = supabase.createClient(CLOUD_CFG.url, CLOUD_CFG.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true,
                storageKey: "gnote.cloud.auth" },
        realtime: { params: { eventsPerSecond: 2 } },
      });
    } catch(e){ CLOUD_NOTE = "Cloud client failed to start."; return false; }
  }
  return !!SB;
}
function cloudStatus(){ return CLOUD_ON ? "on" : "off"; }

/* ---------------- status line ----------------
   A separate element from #save-state on purpose: that one reports the truth
   about local storage and must never be overwritten by cloud chatter. */
function setCloudStatus(kind, text){
  const el = document.getElementById("cloud-state");
  if (!el) return;
  const labels = {
    off:   text || (CLOUD_NOTE ? "Cloud: " + CLOUD_NOTE : "Not signed in — saved in this browser only"),
    sync:  "Syncing…",
    idle:  text || ("Synced" + (CLOUD_USER ? " · " + CLOUD_USER.email : "")),
    queue: text || ("Offline — " + (DIRTY.size + DEAD.size) + " change(s) queued"),
    error: text || "Cloud unreachable — your work is safe in this browser",
    asleep:"Cloud storage is asleep — open the Supabase dashboard and press Resume",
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
    DIRTY.clear(); DEAD.clear(); REV.clear(); imgCloudIds = null;
    unsubscribeRealtime();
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
  DIRTY.clear(); DEAD.clear(); REV.clear(); imgCloudIds = null;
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
async function cloudPull(){
  if (!CLOUD_ON || !cloudReady() || pulling) return false;
  if (navigator.onLine === false) return false;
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
function queueImageUpload(id, dataUri){
  if (!CLOUD_ON || !cloudReady() || !id || typeof dataUri !== "string") return;
  if (IMG_UPLOADS.has(id)) return;
  const p = (async () => {
    const blob = dataUriToBlob(dataUri);
    if (!blob) return false;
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
async function refreshCloudImageIds(){
  if (!CLOUD_ON || !cloudReady()) return;
  try {
    const { data, error } = await SB.storage.from(CLOUD_CFG.bucket).list(PROFILE, { limit: 1000 });
    if (error){ if (!isMissingFolder(error)) handleCloudError(error); return; }
    imgCloudIds = new Set((data || []).map(f => f.name));
    try { lsSet(LS_IMGCACHE, JSON.stringify([...imgCloudIds]), false); } catch(_){}
  } catch(_){}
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
    cloudNote("Session expired — sign in again to sync.");
    setCloudStatus("off"); renderCloudUI();
    return;
  }
  if (status === 402 || /payment required|restricted/i.test(msg)){
    setCloudStatus("asleep");
    cloudNote("Cloud storage is asleep or over its free quota.");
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
    if (data && data.session && data.session.user){
      if (PROFILE !== data.session.user.id){ setProfile(data.session.user.id); reloadForProfile(); loadPending(); }
      await adoptSession(data.session);
    } else {
      /* No live session. Deliberately NOT switching the profile: an explicit
         sign-out already did that, and wiping the namespace here would hide
         notes this browser holds perfectly good copies of. The app stays fully
         usable offline; signing in again resumes syncing. */
      cloudNote("Sign in to sync these notes to your other devices.");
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
