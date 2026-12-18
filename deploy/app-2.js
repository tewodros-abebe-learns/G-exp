    }
    return url;   // nothing helped; the caller still has the fallbacks
  } catch(_) { return url; }
}
function isTextLikeFile(file){
  if (!file) return false;
  return (file.type && file.type.startsWith("text/")) || /\.(md|markdown|txt|text)$/i.test(file.name || "");
}
/* A text file dropped on the desk still lands in the editor; anything else goes
   through the importer, which understands .json and .html as well. */
async function handleMdFile(file){
  if (!file) return;
  if (!isTextLikeFile(file)){
    if (/\.(json|html?|htm)$/i.test(String(file.name || ""))){ await handleImportFile(file); return; }
    toast("Unsupported file: import a .md, .markdown, .txt, .json or .html file, or an image.");
    return;
  }
    try {
      const text = await extractInlineImages(await file.text()); // imported base64 → stored tags
      if (editor.value.trim() && !await askConfirm("Replace what is in the editor with this file? Choose Cancel to insert it at the cursor instead.", { title: "Replace the editor?", okLabel: "Replace" })){
        insertAtCursor("\n\n" + text);
      } else {
        applyContentEdit(() => { editor.value = text; });
        saveContent(); queueRender();
        if (curNote && curNote.title === "Untitled note"){
          const t = (file.name || "").replace(/\.[^.]+$/, "").trim();
          if (t){ curNote.title = t.slice(0, 120); const el = $("#note-title"); if (el) el.value = curNote.title; saveNotesStore(); }
        }
        toast("Loaded " + (file.name || "file"));
      }
    } catch(e) {
    console.error(e);
    toast("Could not read that file: " + (e.message || e));
  }
}
async function handleFiles(files){
  for (const file of [...(files || [])]){
    if (file.type && file.type.startsWith("image/")) await handleImageFile(file);
    else if (/\.(json|html?|htm)$/i.test(String(file.name || ""))) await handleImportFile(file);
    else await handleMdFile(file);
  }
}
editor.addEventListener("paste", async ev => {
  const items = [...(ev.clipboardData?.files || [])];
  if (items.length){ ev.preventDefault(); await handleFiles(items); }
});
function dragHasFiles(e){ return [...(e.dataTransfer?.types || [])].includes("Files"); }
document.addEventListener("dragover", e => {
  if (!dragHasFiles(e)) return; // preserve ordinary text drag-and-drop into the textarea
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("dragend", () => document.body.classList.remove("dragging"));
document.addEventListener("drop", async e => {
  const files = [...(e.dataTransfer?.files || [])];
  document.body.classList.remove("dragging");
  if (!files.length) return; // let the browser handle dropped text normally
  e.preventDefault();
  await handleFiles(files);
});

/* ---------------- buttons ---------------- */
$("#btn-sample").addEventListener("click", async () => {
  if (editor.value.trim() && editor.value !== SAMPLE && !await askConfirm("Replace the editor with the Unit-4 sample sheet?", { title: "Load the sample?" })) return;
  applyContentEdit(() => { editor.value = SAMPLE; });
  saveContent(); renderNow().catch(reportRenderError); toast("Sample loaded");
});
$("#btn-clear").addEventListener("click", async () => {
  if (!await askConfirm("Clear the editor?", { title: "Clear everything?", okLabel: "Clear", danger: true })) return;
  applyContentEdit(() => { editor.value = ""; });
  saveContent(); renderNow().catch(reportRenderError);
});
$("#btn-import").addEventListener("click", () => $("#file-md").click());
$("#file-md").addEventListener("change", e => {
  const f = e.target.files && e.target.files[0]; e.target.value = "";
  if (f) handleImportFile(f);
});
$("#btn-image").addEventListener("click", () => $("#file-img").click());
/* the desk's own size + alignment control: same pop-up the reading view uses */
try {
  const bml = $("#btn-media-layout");
  if (bml) bml.addEventListener("click", () => {
    if (!openDeskMediaPop()) return;
    /* a photo's own line may not be where the caret sits: move the caret there so
       the next click targets the same media instead of drifting */
    try {
      const hint = DESK_MEDIA;
      if (hint && Number.isFinite(hint.line)){
        const lines = String($("#editor").value || "").split("\n");
        let pos = 0;
        for (let i = 0; i < hint.line && i < lines.length; i++) pos += lines[i].length + 1;
        $("#editor").setSelectionRange(pos, pos + (lines[hint.line] || "").length);
      }
    } catch(_){}
  });
} catch(_){}
$("#file-img").addEventListener("change", e => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) handleImageFile(f); });

$("#btn-topic").addEventListener("click", () => {
  const pos = editor.selectionStart ?? 0;
  const lineStart = editor.value.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const lineEndIdx = editor.value.indexOf("\n", pos);
  const line = editor.value.slice(lineStart, lineEndIdx === -1 ? editor.value.length : lineEndIdx);
  if (/<!--\s*keep-topic\s*-->/.test(line)){ toast("This line already carries a keep-topic tag."); return; }
  commitPendingEdit();
  const prev = editor.value;
  editor.setRangeText("<" + "!-- keep-topic --" + ">\n", lineStart, lineStart, "end");
  if (editor.value !== prev) doPush(prev);
  committedBase = editor.value;
  saveContent(); queueRender(); updateHistUI();
  toast("Topic tag added — that section will stay in one column");
});

/* ---------------- note name, notes library, theme, undo/redo ---------------- */
const titleInputEl = $("#note-title");
if (titleInputEl){
  titleInputEl.addEventListener("change", () => renameCurrent(titleInputEl.value));
  titleInputEl.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); titleInputEl.blur(); } });
}
$("#btn-undo").addEventListener("click", doUndo);
$("#btn-redo").addEventListener("click", doRedo);
editor.addEventListener("keydown", e => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "z" && !e.shiftKey){ e.preventDefault(); doUndo(); }
  else if ((k === "z" && e.shiftKey) || k === "y"){ e.preventDefault(); doRedo(); }
});

const notesDlg = $("#notesdlg");
function renderNotesList(){
  const list = $("#notes-list");
  if (!list || !NOTES_STORE) return;
  list.innerHTML = "";
  const rows = [...NOTES_STORE.notes].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  if (!rows.length){
    const empty = document.createElement("div");
    empty.className = "notes-empty"; empty.textContent = "No notes yet — create one below.";
    list.appendChild(empty); return;
  }
  rows.forEach(n => {
    const row = document.createElement("div");
    row.className = "note-row" + (n.id === curNote.id ? " current" : "");
    const ti = document.createElement("input");
    ti.className = "note-row-title"; ti.value = n.title; ti.maxLength = 120;
    ti.setAttribute("aria-label", "Rename note");
    ti.title = "Rename";
    ti.addEventListener("change", () => {
      const t = (ti.value || "").trim().slice(0, 120);
      if (!t){ ti.value = n.title; return; }
      n.title = t;
      if (n === curNote){ const el = $("#note-title"); if (el) el.value = t; }
      saveNotesStore();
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
      if (await askConfirm('Delete "' + String(n.title || "this note").slice(0, 120) + '"? It stays in Recently deleted for 30 days.', { title: "Delete this note?", okLabel: "Delete", danger: true })){ deleteNote(n.id); renderNotesList(); }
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
/* The header button walks the same three themes the Preferences cards offer. */
$("#btn-theme").addEventListener("click", () => {
  /* walks the same three themes the Preferences cards offer */
  const order = ["light", "dark", "black"];
  const next = order[(order.indexOf(APP_THEME) + 1) % order.length];
  try { saveReadPrefs({ theme: next }); } catch(_){ APP_THEME = next; try { applyCSSVars(); } catch(__){} }
  try { setSettings({ uiTheme: next === "light" ? "light" : "dark" }, false); } catch(_){}
  try { toast("Theme: " + (next === "light" ? "Light" : next === "black" ? "Full Dark" : "Dark")); } catch(_){}
});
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
    navigator.serviceWorker.register("sw.js").then(reg => {
      /* The worker skips waiting, so a deploy can replace the shell under an open
         tab. Say so once: an offline visit afterwards should not look like a bug. */
      let announced = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (announced) return;
        announced = true;
        try { if (reg && reg.active) toast("G/note. updated itself — the newest version is now live."); } catch(_){}
      });
    }).catch(() => {});
  } catch(_){}
}
/* ---------------- installable ----------------
   Chrome, Edge and Android hand the prompt to the page; Safari and Firefox never
   fire it, so the button stays hidden there and the manifest still makes the app
   addable from the browser's own menu. */
var INSTALL_PROMPT = null;
function installedStandalone(){
  try {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
    if (window.navigator && window.navigator.standalone === true) return true;
  } catch(_){}
  return false;
}
function wireInstallPrompt(){
  try {
    const b = $("#btn-install");
    window.addEventListener("beforeinstallprompt", e => {
      try { e.preventDefault(); } catch(_){}
      INSTALL_PROMPT = e;
      if (b && !installedStandalone()) b.hidden = false;
    });
    window.addEventListener("appinstalled", () => {
      INSTALL_PROMPT = null;
      if (b) b.hidden = true;
      try { toast("Installed. G/note. now opens in its own window — and works with no connection."); } catch(_){}
    });
    if (b && !b.dataset.wired){
      b.dataset.wired = "1";
      b.addEventListener("click", async () => {
        const p = INSTALL_PROMPT;
        if (!p || typeof p.prompt !== "function"){
          try { toast("This browser did not offer an install prompt. On iPhone or iPad: Share, then Add to Home Screen."); } catch(_){}
          return;
        }
        INSTALL_PROMPT = null;
        b.hidden = true;
        try { p.prompt(); } catch(_){}
        try { await p.userChoice; } catch(_){}
      });
    }
    if (b && installedStandalone()) b.hidden = true;
  } catch(_){}
}
try { wireInstallPrompt(); } catch(_){}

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
let cloudBooted = false, imgCloudIds = null, imgCloudCache = null;

function cloudReady(){
  if (typeof supabase === "undefined") { CLOUD_NOTE = CLOUD_NOTE || "Cloud sync is unavailable."; return false; }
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
/* On a phone the footer is one tight line, so the signed-in pill drops the
   (long) email there; the account panel and the button tooltip still show it. */
const CLOUD_NARROW = (typeof matchMedia === "function") ? matchMedia("(max-width: 760px)") : null;
function cloudNarrow(){ return !!(CLOUD_NARROW && CLOUD_NARROW.matches); }

/* ---------------- status line ----------------
   A separate element from #save-state on purpose: that one reports the truth
   about local storage and must never be overwritten by cloud chatter. */
function setCloudStatus(kind, text){
  const el = document.getElementById("cloud-state");
  if (!el) return;
  const labels = {
    off:   text || (CLOUD_NOTE ? "Cloud: " + CLOUD_NOTE : "Not signed in — saved in this browser only"),
    sync:  "Syncing…",
    idle:  text || ("Synced" + (CLOUD_USER && !cloudNarrow() ? " · " + CLOUD_USER.email : "")),
    queue: text || ("Offline — " + (DIRTY.size + DEAD.size) + " change(s) queued"),
    error: text || "Cloud unreachable — your work is safe in this browser",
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
    try { clearPushRetry(); pushRetryDelay = PUSH_RETRY_MIN; } catch(_){}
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
  try { await statePull(); } catch(_){}     // folders and reading settings follow the account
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
/* ---------------- signing out must not empty the desk ----------------
   Adoption copies this browser's notes into an account and leaves the originals
   alone, so notes written BEFORE signing in still show after signing out. Notes
   written WHILE signed in only ever lived in the account's namespace — signing
   out dropped the desk to whatever was there before, which reads as "my notes
   disappeared". So the account's work is copied back into the device's own
   workspace first: same ids (a later sign-in merges instead of duplicating),
   folders merged the same way a pull merges them, pictures included. */
async function keepImagesOnDevice(ids){
  if (!ids || !ids.size) return 0;
  const keep = PROFILE;
  const got = [];
  for (const id of ids){
    let data = IMG_MAP.get(id);
    if (typeof data !== "string" && imgBackend === "idb" && imgDb){
      try { data = await imgIdbGet(imgDb, id); } catch(_){}
    }
    if (typeof data === "string") got.push([id, data]);
  }
  if (!got.length) return 0;
  PROFILE = "";                      // imgRowKey()/lsGet() now name the device rows
  for (const pair of got){
    try {
      if (imgBackend === "idb" && imgDb) await imgIdbPut(imgDb, pair[0], pair[1]);
      else { const dump = imgLsDump(); dump[pair[0]] = pair[1]; lsSet(LS_IMAGES, JSON.stringify(dump), false); }
    } catch(_){}
  }
  PROFILE = keep;
  return got.length;
}
async function keepWorkOnSignOut(){
  if (!PROFILE) return 0;
  const notes = (NOTES_STORE && NOTES_STORE.notes) || [];
  if (!notes.length) return 0;
  const local = parseNotesStore(readRawKey(LS_NOTES, "")) || { v: 1, current: "", notes: [] };
  const have = new Set(local.notes.map(n => n && n.id));
  /* every profile is seeded with the built-in sample sheet, so the account's copy
     of it must not arrive on a device that already has one: two identical Unit-4
     sheets after signing out looks like the copy went wrong */
  const deviceHasSample = local.notes.some(n => n && n.content === SAMPLE);
  let added = 0;
  notes.forEach(n => {
    if (!n || typeof n.id !== "string" || have.has(n.id)) return;
    if (n.content === SAMPLE && deviceHasSample) return;
    let copy = n;
    try { copy = JSON.parse(JSON.stringify(n)); } catch(_){}
    local.notes.push(copy); have.add(n.id); added++;
  });
  if (added){
    if (!local.current || !have.has(local.current))
      local.current = (curNote && curNote.id) || (local.notes[0] && local.notes[0].id) || "";
    try { localStorage.setItem(LS_NOTES, JSON.stringify(local)); } catch(_){ return 0; }
  }
  /* folders and reading settings follow the notes, merged exactly as a pull
     merges them, so a device that already has its own folders keeps them */
  try {
    const mine = readRawKey(HOME_KEY, PROFILE);
    if (mine){
      const parseHome = raw => { try { return normalizeHome(JSON.parse(raw || "null")); } catch(_){ return normalizeHome(null); } };
      const theirs = readRawKey(HOME_KEY, "");
      const merged = theirs ? mergeHomeState(parseHome(theirs), parseHome(mine)) : parseHome(mine);
      if (merged) localStorage.setItem(HOME_KEY, JSON.stringify(merged));
    }
    const prefs = readRawKey("cs-studio:readprefs:v1", PROFILE);
    if (prefs && !readRawKey("cs-studio:readprefs:v1", ""))
      localStorage.setItem("cs-studio:readprefs:v1", prefs);
  } catch(_){}
  const ids = new Set();
  notes.forEach(n => { try { imgIdsIn(n && n.content).forEach(i => ids.add(i)); } catch(_){} });
  try { await keepImagesOnDevice(ids); } catch(_){}
  return added;
}
async function cloudSignOut(){
  const had = CLOUD_USER;
  /* before the profile switches: afterwards these keys and image rows belong to
     the device, not to the account being left */
  try { await keepWorkOnSignOut(); } catch(_){}
  try { if (SB) await SB.auth.signOut(); } catch(_){}
  /* Local namespace first, then the credential: a hanging request must never be
     able to write into the account we just left. */
  CLOUD_ON = false; CLOUD_USER = null;
  DIRTY.clear(); DEAD.clear(); REV.clear(); imgCloudIds = null; imgCloudCache = null;
  unsubscribeRealtime(); stopPullHeartbeat();
  setProfile("");
  reloadForProfile();
  loadPending();
  IMG_ABSENT.clear();
  /* signed out, the cloud cannot be asked: re-audit so the banner stops claiming
     a picture is gone when it is merely out of reach until the next sign-in */
  try { runImageHealthAudit(); } catch(_){}
  cloudNote("");
  setCloudStatus("off", "Signed out — showing the notes stored in this browser");
  renderCloudUI();
  if (had) toast("Signed out of " + had.email + ". The notes stay on this device, and in the cloud.");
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
      /* a lane per note id: two overlapping saves of the same note cannot
         interleave and leave the server with half of each */
      if (!await enqueueWrite("note:" + id, () => pushNote(n))) ok = false;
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
    /* A failed push with work still queued gets its own retry, backing off to a
       minute so a dead server is not hammered and a live one is caught quickly. */
    if (ok){ pushRetryDelay = PUSH_RETRY_MIN; clearPushRetry(); }
    else if (DIRTY.size || DEAD.size) schedulePushRetry();
  }
  return ok;
}
/* ---------------- push retry with backoff ---------------- */
const PUSH_RETRY_MIN = 4000, PUSH_RETRY_MAX = 60000;
let pushRetryTimer = null, pushRetryDelay = PUSH_RETRY_MIN;
function clearPushRetry(){ if (pushRetryTimer) clearTimeout(pushRetryTimer); pushRetryTimer = null; }
function schedulePushRetry(){
  if (pushRetryTimer || !CLOUD_ON) return;
  const wait = pushRetryDelay;
  pushRetryTimer = setTimeout(() => {
    pushRetryTimer = null;
    pushRetryDelay = Math.min(PUSH_RETRY_MAX, Math.round(pushRetryDelay * 2.5));
    if (!CLOUD_ON || !(DIRTY.size || DEAD.size)) return;
    cloudPush().catch(() => {});
  }, wait);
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
    try { await runImageHealthAudit(); } catch(_){}     // and say so honestly, on Home
    return true;
  } catch(e){ handleCloudError(e); return false; }
  finally { pulling = false; }
}
function startPullHeartbeat(){
  stopPullHeartbeat();
  pullTimer = setInterval(() => {
    if (!CLOUD_ON || document.hidden) return;
    /* A push that failed while the connection stayed up — a 500, a dropped
       socket, a laptop waking from sleep — used to sit in the queue until the
       next edit, because the heartbeat only ever pulled. Flush first, then read. */
    if (DIRTY.size || DEAD.size) cloudPush().catch(() => {});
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
var IMG_ABSENT = new Set();        // ids this session has proven are not in the bucket
async function cloudEnsureImages(ids){
  if (!CLOUD_ON || !cloudReady() || !ids || !ids.length) return;
  /* A stale listing must not decide this. An image uploaded on another device
     after our last list really is in the bucket, and skipping the download left
     it broken here until someone pressed Sync now. So every id we do not hold is
     asked for; a genuine 404 is remembered, so the next render does not pay for
     the same dead request again. */
  const missing = ids.filter(id => !IMG_MAP.has(id) && !IMG_ABSENT.has(id));
  if (!missing.length) return;
  for (const id of missing.slice(0, 24)){
    try {
      const { data, error } = await SB.storage.from(CLOUD_CFG.bucket).download(PROFILE + "/" + id);
      if (error || !data){ IMG_ABSENT.add(id); continue; }
      const uri = await blobToDataUri(data);
      if (typeof uri !== "string"){ IMG_ABSENT.add(id); continue; }
      IMG_MAP.set(id, uri);
      IMG_ABSENT.delete(id);
      if (imgCloudIds) imgCloudIds.add(id);
      try { if (imgDb) await imgIdbPut(imgDb, id, uri); } catch(_){}
    } catch(_){}
  }
  imgMemTrim(new Set(ids));
}

/* ---------------- image health: honest, and it heals itself first ---------
   Three situations look identical on screen - a picture that is not there - and
   only one of them is the owner's problem. So the audit asks this browser, then
   the bucket, and separates:
     missing  not on this device AND not in the cloud - genuinely gone
     pending  on this device, the upload has not landed - ours to finish
   An upload in flight, or a bucket that could not be listed, is never reported
   as missing: telling someone a picture is lost when the network was merely down
   is the one thing this banner must never do. */
var IMG_HEALTH = null, IMG_HEALTH_BUSY = false;
function allNoteImageIds(){
  const wanted = new Set();
  ((NOTES_STORE && NOTES_STORE.notes) || []).forEach(n => {
    if (!n || typeof n.content !== "string") return;
    try { imgIdsIn(n.content).forEach(i => wanted.add(i)); } catch(_){}
  });
  return wanted;
}
function noteTitlesForImage(id){
  const out = [];
  ((NOTES_STORE && NOTES_STORE.notes) || []).forEach(n => {
    if (!n || typeof n.content !== "string") return;
    let ids = [];
    try { ids = imgIdsIn(n.content); } catch(_){}
    if (ids.indexOf(id) !== -1) out.push(String(n.title || "Untitled note"));
  });
  return out;
}
async function auditImageHealth(){
  const wanted = allNoteImageIds();
  const signedIn = !!(CLOUD_ON && cloudReady());
  const missing = [], pending = [];
  let unverified = false, asked = 0;
  if (signedIn && !imgCloudIds){ try { await refreshCloudImageIds(); } catch(_){} }
  if (signedIn && !imgCloudIds) unverified = true;      // the bucket would not list
  for (const id of wanted){
    if (IMG_MAP.has(id)) continue;
    const local = await localImageBytes(id);
    if (typeof local === "string"){
      IMG_MAP.set(id, local);                            // it was only out of memory
      if (signedIn && imgCloudIds && !imgCloudIds.has(id) && !IMG_ABSENT.has(id)) pending.push(id);
      continue;
    }
    if (IMG_UPLOADS.has(id)){ pending.push(id); continue; }
    /* Signed out, there is nothing else to ask: not in this browser = missing.
       The wording below never mentions a cloud we did not check. */
    if (!signedIn){ missing.push({ id, titles: noteTitlesForImage(id) }); continue; }
    if (unverified || asked >= 40){ unverified = true; continue; }
    asked++;
    let got = false;
    try {
      const { data, error } = await SB.storage.from(CLOUD_CFG.bucket).download(PROFILE + "/" + id);
      if (!error && data){
        const uri = await blobToDataUri(data);
        if (typeof uri === "string"){
          IMG_MAP.set(id, uri); got = true;
          IMG_ABSENT.delete(id);
          if (imgCloudIds) imgCloudIds.add(id);
          try { if (imgDb) await imgIdbPut(imgDb, id, uri); } catch(_){}
        }
      }
      if (!got) IMG_ABSENT.add(id);
    } catch(_){ IMG_ABSENT.add(id); }
    if (!got) missing.push({ id, titles: noteTitlesForImage(id) });
  }
  /* "device" = only this browser was asked; "cloud" = the bucket was listed too */
  IMG_HEALTH = { missing, pending, unverified, checked: wanted.size, signedIn,
                 scope: signedIn && !unverified ? "cloud" : "device", at: Date.now() };
  return IMG_HEALTH;
}
function paintImageHealth(){
  const box = $("#home-img-warn"), txt = $("#home-img-warn-text");
  if (!box || !txt) return;
  const h = IMG_HEALTH;
  if (!h || (!h.missing.length && !h.pending.length)){ box.hidden = true; return; }
  box.hidden = false;
  const onlyPending = !h.missing.length;
  box.classList.toggle("soft", onlyPending);
  if (onlyPending){
    const n = h.pending.length;
    txt.textContent = n === 1
      ? "1 image is still on its way to your cloud storage. It is safe on this device - use Retry cloud sync when you are connected."
      : n + " images are still on their way to your cloud storage. They are safe on this device - use Retry cloud sync when you are connected.";
  } else {
    const n = h.missing.length;
    const who = h.missing[0].titles.length ? " in \u201c" + h.missing[0].titles[0] + "\u201d" : "";
    const extra = n > 1 ? ", and " + (n - 1) + " in other notes," : "";
    const where = h.scope === "cloud"
      ? " on this device or in your cloud storage"
      : " on this device";
    txt.textContent = (n === 1 ? "1 image" : n + " images") + who + extra +
      " could not be found" + where + ". Your notes and their layout are intact - " +
      "re-insert " + (n === 1 ? "that image" : "those images") + " to restore " + (n === 1 ? "it" : "them") + ".";
  }
  const retry = $("#btn-img-retry");
  if (retry) retry.hidden = !(CLOUD_ON && cloudReady());
}
async function runImageHealthAudit(){
  if (IMG_HEALTH_BUSY) return IMG_HEALTH;
  IMG_HEALTH_BUSY = true;
  try { const h = await auditImageHealth(); paintImageHealth(); return h; }
  catch(_){ return IMG_HEALTH; }
  finally { IMG_HEALTH_BUSY = false; }
}
async function retryImageSync(){
  const btn = $("#btn-img-retry");
  if (btn){ btn.disabled = true; btn.textContent = "Checking\u2026"; }
  try {
    IMG_ABSENT.clear();
    if (CLOUD_ON && cloudReady()){
      try { await refreshCloudImageIds(); } catch(_){}
      try { await pushMissingImages(true); } catch(_){}
    }
    const h = await runImageHealthAudit();
    try { if (homeIsOpen()) renderHome(); } catch(_){}
    try { renderNow().catch(reportRenderError); } catch(_){}
    if (h && !h.missing.length && !h.pending.length) toast("Every image in your notes is accounted for.");
    else if (h && h.missing.length) toast("Still missing " + h.missing.length +
      (h.missing.length === 1 ? " image." : " images."));
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = "Retry cloud sync"; }
  }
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
/* A throw anywhere in the synchronous boot used to leave a blank sheet with only a
   console message. The notes are still in localStorage, so say what happened and
   how to get at them instead. */
function reportBootFailure(err){
  try {
    const host = pagesEl || document.body;
    if (!host || host.querySelector(".fatal-error")) return;
    const d = document.createElement("div");
    d.className = "fatal-error";
    d.setAttribute("role", "alert");
    d.innerHTML = "<strong>G/note. could not finish starting.</strong>" +
      "Your notes are still saved in this browser. Reload to try again, and if it " +
      "keeps happening, export them from another device or write to the address in " +
      "the help menu." +
      "<br><small>" + escHtml(String((err && err.message) || err || "")) + "</small>";
    host.appendChild(d);
  } catch(_){}
  try { toast("Something went wrong while starting — your notes are safe in this browser."); } catch(_){}
}
try {
  applySettingsToControls(); applyCSSVars();
  initNotes();                      // notes library + content mirror (synchronous → refresh-safe)
  HIST_STORE = loadHistoryStore();
  committedBase = editor.value;
  updateHistUI();
} catch(e){ reportBootFailure(e); }
/* Cloud restore is deliberately async and after the local boot: the notes above
   are already on screen from this browser's own store, so a slow or dead network
   cannot delay or break the app. */
cloudBoot().catch(() => {});
/* The image audit is not part of boot: it needs the store open and, when signed
   in, the bucket. It runs once the app has settled, and again after every pull. */
setTimeout(() => { try { runImageHealthAudit(); } catch(_){} }, 2500);
/* Google Drive needs only the owner's client ID from storage - no network, no
   script - so the export dialog can label its button correctly from the start. */
try { loadDriveCfg(); } catch(_){}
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
  commitPendingEdit(); persistHistory(); flushNotesSave(); flushPersistSettings();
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
  if (document.visibilityState !== "visible") return;
  try { retryPendingWrites(); } catch(_){}
  /* a tab that was backgrounded mid-sync comes back with work still queued */
  try { if (CLOUD_ON && (DIRTY.size || DEAD.size)){ pushRetryDelay = PUSH_RETRY_MIN; cloudPush().catch(() => {}); } } catch(_){}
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
