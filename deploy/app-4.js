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

const READ_THEMES = [
  { id:"light", name:"Light",     sub:"Warm paper" },
  { id:"dark",  name:"Dark",      sub:"Default" },
  { id:"black", name:"Full Dark", sub:"OLED black" }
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
  try { lsSet(READ_KEY, JSON.stringify(READ_PREFS)); } catch(_){}
  applyReadPrefs();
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
  return { v:1, folders, folderOf };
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
  _homeCache = st;
  try { lsSet(HOME_KEY, JSON.stringify(st)); } catch(_){}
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
function setNoteFolder(noteId, fid){
  const folderOf = { ...homeState().folderOf };
  if (fid) folderOf[noteId] = fid; else delete folderOf[noteId];
  saveHome({ folderOf });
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
/* @@align:size@@ — attach the directive to the nearest media element and clean the marker */
function findMediaForTextNode(tn){
  const sel = "img, .yt-card, [data-yt], a[href*='youtube.com'], a[href*='youtu.be']";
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
  /* identical treatment to the preview: YouTube link cards, math, cleanup */
  try { postProcess(page); } catch(_){}
  applyMediaDirectives(page);
  applyReadPrefs();
  const sc = $("#read-scroll");
  if (sc) sc.scrollTop = 0;
}
function applyReadPrefs(){
  const v = $("#view-read");
  if (!v) return;
  const def = READ_FONTS[READ_PREFS.font] || READ_FONTS[READ_DEFAULTS.font];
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
      if (a === "open-note" || a === "read-note"){ openNoteInRead(idv); }
      else if (a === "full-edit"){ openNoteFromHome(idv); }
      else if (a === "del-note"){
        const n = homeNotes().find(x => x.id === idv);
        homeConfirm('Delete "' + ((n && n.title) || "this note") + '"? This cannot be undone.').then(ok => {
          if (!ok) return;
          setNoteFolder(idv, "");
          uniCall("deleteNote", idv);          // deleteNote(id) splices, re-selects and tombstones
          renderHome();
          uniCall("renderNotesList");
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
function reInsert(text){
  const ta = $("#re-input"); if (!ta) return;
  if (ta.hidden) setRawMode(true);
  reSnapshot();
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length;
  ta.focus();
  RE_DIRTY = true;
}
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
  const row = $("#re-urlrow"); if (row) row.hidden = true;
}
function setRawMode(raw){
  const ta = $("#re-input"), pv = $("#re-preview"), btn = $("#re-raw");
  if (!ta || !pv) return;
  if (!raw){
    pv.innerHTML = "";
    const src = readMarkdownToNode(ta.value);
    while (src.firstChild) pv.appendChild(src.firstChild);
    try { postProcess(pv); } catch(_){}
    applyMediaDirectives(pv);
    applyReadPrefs();
  }
  ta.hidden = !raw;
  pv.hidden = raw;
  if (btn) btn.setAttribute("aria-pressed", raw ? "true" : "false");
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
   ["re-highlight", () => reWrap("<mark>", "</mark>")],
   ["re-math", () => reWrap("$", "$")],
   ["re-image", () => { const f = $("#re-file"); if (f) f.click(); }],
   ["re-youtube", () => { const r = $("#re-urlrow"); if (r){ r.hidden = !r.hidden; if (!r.hidden){ const u = $("#re-url"); if (u) u.focus(); } } }],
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
  const insertYt = () => {
    const u = $("#re-url"), row = $("#re-urlrow");
    const v = u ? String(u.value || "").trim() : "";
    if (!/youtu\.?be\./.test(v)){ if (u) u.setAttribute("aria-invalid", "true"); return; }
    if (u) u.removeAttribute("aria-invalid");
    reInsert("[youtube](" + v + ") @@center:medium@@" + String.fromCharCode(10));
    if (row) row.hidden = true;
    if (u) u.value = "";
  };
  [["re-url-ok", insertYt],
   ["re-url-cancel", () => { const r = $("#re-urlrow"); if (r) r.hidden = true; }]
  ].forEach(([id, fn]) => {
    const el = $("#" + id);
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";
    el.addEventListener("click", fn);
  });
  const u2 = $("#re-url");
  if (u2 && !u2.dataset.wired){
    u2.dataset.wired = "1";
    u2.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); insertYt(); } });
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
