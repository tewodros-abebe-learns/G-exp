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
  readControls(); queueRender();
});
document.getElementById("controls").addEventListener("change", () => { readControls(); queueRender(); });
window.addEventListener("resize", () => { syncHeaderHeight(); applyCSSVars(); queueRepaginate(); });

/* ---------------- design panel interactions ---------------- */
function syncHeaderHeight(){
  const header = $(".app-header");
  if (header) document.documentElement.style.setProperty("--header-h", header.offsetHeight + "px");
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
    }
    return url;   // nothing helped; the caller still has the fallbacks
  } catch(_) { return url; }
}
function isTextLikeFile(file){
  if (!file) return false;
  return (file.type && file.type.startsWith("text/")) || /\.(md|markdown|txt|text)$/i.test(file.name || "");
}
async function handleMdFile(file){
  if (!file) return;
  if (!isTextLikeFile(file)){
    toast("Unsupported file: import a .md, .markdown or .txt file, or an image.");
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
$("#file-md").addEventListener("change", e => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) handleMdFile(f); });
$("#btn-image").addEventListener("click", () => $("#file-img").click());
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
