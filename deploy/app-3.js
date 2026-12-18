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
  /* a new size, font or zoom reflows the page: hold the reader on the same block
     instead of letting the reflow slide them somewhere else */
  const sc = $("#read-scroll"), page = $("#read-page");
  const off = (sc && !sc.hidden) ? anchorOffsetOf(sc, page) : null;
  applyReadPrefs();
  if (off != null){
    const restore = () => { try { scrollToOffset(sc, page, off); } catch(_){} };
    restore();
    try { requestAnimationFrame(restore); } catch(_){}
    try { setTimeout(restore, 220); } catch(_){}
  }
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
    const parent = f.parentId == null ? null : String(f.parentId).slice(0, 64);
    folders.push({ id, name: nm || "Untitled folder", order: Number.isFinite(+f.order) ? +f.order : i,
                   parentId: parent });
  });
  folders.sort((a, b) => a.order - b.order);
  /* A folder tree has to survive bad data: an unknown or self parent becomes the
     top level, a loop is cut at the folder that closes it, and nothing may sit
     deeper than the limit. All three are fixed here, once, so no caller has to
     defend itself. */
  const byId = {};
  folders.forEach(f => { byId[f.id] = f; });
  folders.forEach(f => { if (f.parentId && !byId[f.parentId]) f.parentId = null; });
  folders.forEach(f => {
    if (!f.parentId) return;
    let cur = f.parentId, steps = 0;
    const seen = {};
    seen[f.id] = true;
    while (cur){
      if (seen[cur] || steps >= FOLDER_MAX_DEPTH){ f.parentId = null; return; }
      seen[cur] = true;
      cur = byId[cur] ? byId[cur].parentId : null;
      steps++;
    }
  });
  const folderOf = {};
  const map = (src.folderOf && typeof src.folderOf === "object" && !Array.isArray(src.folderOf)) ? src.folderOf : {};
  Object.keys(map).forEach(k => {
    const v = String(map[k] || "");
    if (v && folders.some(f => f.id === v)) folderOf[String(k).slice(0, 64)] = v;
  });
  return { v:1, folders, folderOf, updated: Number.isFinite(+src.updated) ? +src.updated : 0 };
}
/* Folders nest. These are the only functions that walk the tree, so the guards
   live in one place and every caller sees the same answer. FOLDER_MAX_DEPTH is
   declared with the other early state, because boot() reaches normalizeHome()
   long before this line is evaluated. */
function folderById(fid){
  if (!fid) return null;
  return homeState().folders.find(f => f.id === fid) || null;
}
function folderChildren(fid){
  const want = fid || null;
  return homeState().folders.filter(f => (f.parentId || null) === want);
}
function folderParentId(fid){
  const f = folderById(fid);
  return f && f.parentId ? f.parentId : null;
}
function folderAncestors(fid){
  /* root first, so the list reads as a breadcrumb trail */
  const out = [];
  let cur = folderParentId(fid), steps = 0;
  const seen = {};
  while (cur && steps++ < FOLDER_MAX_DEPTH){
    if (seen[cur]) break;
    seen[cur] = true;
    out.unshift(cur);
    cur = folderParentId(cur);
  }
  return out;
}
function folderDepth(fid){ return folderAncestors(fid).length; }
function folderDescendants(fid){
  const out = [];
  const walk = id => {
    folderChildren(id).forEach(c => {
      if (out.indexOf(c.id) !== -1) return;
      out.push(c.id); walk(c.id);
    });
  };
  if (fid) walk(fid);
  return out;
}
/* Moving a folder into itself or into one of its own descendants would detach
   the whole branch, so it is refused; moving to the top level always works. */
function canMoveFolder(fid, newParentId){
  const id = String(fid || "");
  const target = newParentId ? String(newParentId) : null;
  if (!id || !folderById(id)) return false;
  if (!target) return true;
  if (target === id) return false;
  if (!folderById(target)) return false;
  if (folderDescendants(id).indexOf(target) !== -1) return false;
  /* the branch below the folder keeps its own depth, so measure the whole thing */
  const below = folderDescendants(id).reduce((deep, d) => {
    let n = 0, cur = d;
    const seen = {};
    while (cur && cur !== id && n < FOLDER_MAX_DEPTH){ if (seen[cur]) break; seen[cur] = true; cur = folderParentId(cur); n++; }
    return Math.max(deep, n);
  }, 0);
  return folderAncestors(target).length + 1 + below <= FOLDER_MAX_DEPTH;
}
function moveFolder(fid, newParentId){
  const target = newParentId ? String(newParentId) : null;
  if (!canMoveFolder(fid, target)) return false;
  saveHome({ folders: homeState().folders.map(f =>
    f.id === fid ? Object.assign({}, f, { parentId: target }) : f) });
  return true;
}
function folderNoteCount(fid, deep){
  const ids = deep ? [fid].concat(folderDescendants(fid)) : [fid];
  return homeNotes().filter(n => ids.indexOf(noteFolder(n.id)) !== -1).length;
}
/* Which folders a search should reveal: a match, or an ancestor of a match. */
function foldersVisibleToQuery(q){
  if (!q) return null;
  const keep = {};
  homeState().folders.forEach(f => {
    if (f.name.toLowerCase().indexOf(q) !== -1) keep[f.id] = true;
  });
  Object.keys(keep).slice().forEach(id => folderAncestors(id).forEach(a => { keep[a] = true; }));
  homeNotes().forEach(n => {
    if (!homeMatches(n, q)) return;
    const fid = noteFolder(n.id);
    if (fid) folderAncestors(fid).concat([fid]).forEach(a => { keep[a] = true; });
  });
  return keep;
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
/* A new folder is created inside whatever folder Home is showing, so building a
   tree does not mean moving things afterwards. */
function createFolder(name, parentId){
  const nm = String(name || "").trim().slice(0, 80) || "Untitled folder";
  const st = homeState();
  const id = uid("fld");
  const order = st.folders.length ? Math.max(...st.folders.map(f => f.order)) + 1 : 0;
  const parent = parentId && st.folders.some(f => f.id === String(parentId)) ? String(parentId) : null;
  saveHome({ folders: st.folders.concat([{ id, name: nm, order, parentId: parent }]) });
  if (parent) HOME_OPEN.add(parent);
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
  /* its sub-folders move up to where it was rather than falling to the top, so
     deleting one folder cannot flatten a tree */
  const gone = st.folders.find(f => f.id === fid);
  const parent = gone && gone.parentId ? gone.parentId : null;
  saveHome({
    folders: st.folders.filter(f => f.id !== fid)
      .map(f => f.parentId === fid ? Object.assign({}, f, { parentId: parent }) : f),
    folderOf,
  });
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
/* Home re-renders on every keystroke of its search field, and each row used to
   strip markdown punctuation out of the whole note to count its words while the
   filter lowercased every note's content again. Both are pure functions of a
   note's own text, so they are memoised on id + updated + length and the cache is
   dropped wholesale when it grows past the library it serves. */
const HOME_MEMO_MAX = 600;
const NOTE_WORDS_MEMO = new Map();
const NOTE_HAY_MEMO = new Map();
function noteMemoKey(n){
  return String((n && n.id) || "") + "|" + Number((n && n.updated) || 0) + "|" +
         String((n && n.content) || "").length;
}
function noteWords(n){
  const key = noteMemoKey(n);
  const hit = NOTE_WORDS_MEMO.get(key);
  if (hit !== undefined) return hit;
  if (NOTE_WORDS_MEMO.size >= HOME_MEMO_MAX) NOTE_WORDS_MEMO.clear();
  const t = String((n && n.content) || "").replace(/[#>*_`~\-\[\]()!]/g, " ");
  const w = t.split(/\s+/).filter(Boolean).length;
  NOTE_WORDS_MEMO.set(key, w);
  return w;
}
function noteHay(n){
  const key = noteMemoKey(n);
  const hit = NOTE_HAY_MEMO.get(key);
  if (hit !== undefined) return hit;
  if (NOTE_HAY_MEMO.size >= HOME_MEMO_MAX) NOTE_HAY_MEMO.clear();
  const hay = (String((n && n.title) || "") + " " + String((n && n.content) || "")).toLowerCase();
  NOTE_HAY_MEMO.set(key, hay);
  return hay;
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
/* Home shows one page of rows and offers the rest, rather than either rendering
   a thousand rows at once or silently hiding everything past the first 30. */
const HOME_PAGE = 30, HOME_STEP = 60;
let homeLimit = HOME_PAGE;
let homeRenderTimer = null, lastHomeRenderAt = 0;
/* Which branches are open. Kept beside the view rather than in the synced home
   state: it is this reader's own preference, not part of the library. Both the
   set and its key live with the other early state for the same reason. */
try {
  JSON.parse(localStorage.getItem(HOME_TREE_KEY) || "[]").forEach(id => HOME_OPEN.add(String(id)));
} catch(_){}
function saveHomeTree(){
  try { lsSet(HOME_TREE_KEY, JSON.stringify(Array.from(HOME_OPEN).slice(0, 400))); } catch(_){}
}
function toggleFolderOpen(fid){
  const id = String(fid || "");
  if (!id) return;
  if (HOME_OPEN.has(id)) HOME_OPEN.delete(id); else HOME_OPEN.add(id);
  saveHomeTree();
}

function homeNotes(){
  const list = (NOTES_STORE && Array.isArray(NOTES_STORE.notes)) ? NOTES_STORE.notes.slice() : [];
  return list.sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
}
function homeMatches(n, q){
  if (!q) return true;
  return noteHay(n).indexOf(q) !== -1;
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

/* One folder row of the tree. Depth becomes an indent, a branch that has
   children gets a twisty, and the count says plainly how many notes are here
   and how many are further down, so a collapsed branch never looks empty. */
function folderRowHtml(f, q, depth, keep){
  const kids = folderChildren(f.id);
  const own = folderNoteCount(f.id, false);
  const below = folderNoteCount(f.id, true) - own;
  /* While a search is on, every branch that survived the filter is shown open:
     the match is often a note three levels down, and a collapsed row hid it while
     still claiming the folder matched. */
  const open = q ? true : HOME_OPEN.has(f.id);
  if (keep && !keep[f.id]) return "";
  const twisty = kids.length
    ? `<button class="row-twisty" type="button" data-act="toggle-folder" data-id="${escHtml(f.id)}"
        aria-expanded="${open ? "true" : "false"}" aria-label="${open ? "Collapse" : "Expand"} ${escHtml(f.name)}">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
      </button>`
    : '<span class="row-twisty none" aria-hidden="true"></span>';
  const meta = [own + (own === 1 ? " note" : " notes")]
    .concat(below ? [below + (below === 1 ? " more below" : " more in sub-folders")] : [])
    .concat(kids.length ? [kids.length + (kids.length === 1 ? " sub-folder" : " sub-folders")] : [])
    .join(" · ");
  const active = homeFolderFilter === f.id;
  return `<div class="row folder-row${active ? " active" : ""}" data-row="${escHtml(f.id)}" data-depth="${depth}"
      style="--row-indent:${depth * 16}px" aria-level="${depth + 1}"${kids.length ? ' aria-expanded="' + (open ? "true" : "false") + '"' : ""}>
    ${twisty}
    <span class="row-ico" aria-hidden="true">${ICO_FOLDER}</span>
    <span class="row-main" data-act="open-folder" data-id="${escHtml(f.id)}" role="button" tabindex="0">
      <span class="row-title">${highlight(f.name, q)}</span>
      <span class="row-meta">${escHtml(meta)}</span>
    </span>
    <span class="row-acts">
      <button class="btn small ghost" type="button" data-act="open-folder" data-id="${escHtml(f.id)}" title="Show the notes in ${escHtml(f.name)}"><span class="btn-label">Open</span></button>
      <button class="btn small ghost" type="button" data-act="move-folder" data-id="${escHtml(f.id)}" title="Move this folder into another folder"><span class="btn-label">Move</span></button>
      <button class="btn small ghost" type="button" data-act="rename-folder" data-id="${escHtml(f.id)}" title="Rename this folder"><span class="btn-label">Rename</span></button>
      <button class="row-del" type="button" data-act="del-folder" data-id="${escHtml(f.id)}" aria-label="Delete ${escHtml(f.name)}">
        <svg class="icon" viewBox="0 0 24 24" style="width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </span>
  </div>` + (open ? kids.map(c => folderRowHtml(c, q, depth + 1, keep)).join("") : "");
}
function homeCrumbsHtml(fid){
  const trail = folderAncestors(fid).concat([fid]);
  const parts = ['<button class="crumb" type="button" data-act="clear-folder" title="Show every note">All notes</button>'];
  trail.forEach((id, i) => {
    const last = i === trail.length - 1;
    parts.push('<span class="crumb-sep" aria-hidden="true">/</span>');
    parts.push(last
      ? `<span class="crumb here" aria-current="true">${escHtml(folderName(id) || "folder")}</span>`
      : `<button class="crumb" type="button" data-act="open-folder" data-id="${escHtml(id)}" title="Show the notes in ${escHtml(folderName(id))}">${escHtml(folderName(id) || "folder")}</button>`);
  });
  return parts.join("");
}
function renderHome(){
  const recent = $("#home-recent"), folders = $("#home-folders");
  if (!recent || !folders) return;
  try { paintImageHealth(); } catch(_){}   // the last audit result, if there is one
  const q = homeQuery.trim().toLowerCase();
  const st = homeState();
  const all = homeNotes();
  /* a filter that no longer exists (deleted here or on another device) is dropped
     rather than showing an empty page with no way back */
  if (homeFolderFilter && !folderById(homeFolderFilter)) homeFolderFilter = "";

  /* recent notes, optionally narrowed to one folder */
  let notes = all.filter(n => homeMatches(n, q));
  if (homeFolderFilter) notes = notes.filter(n => noteFolder(n.id) === homeFolderFilter);
  const label = $("#home-recent-label");
  if (label){
    label.innerHTML = homeFolderFilter
      ? `<span class="home-crumbs">${homeCrumbsHtml(homeFolderFilter)}</span>`
      : "Recent notes";
  }
  if (!notes.length){
    recent.innerHTML = `<div class="home-empty">${
      all.length ? "Nothing matches that search." : "No notes yet."
    }</div>`;
  } else {
    const shown = notes.slice(0, homeLimit);
    const left = notes.length - shown.length;
    recent.innerHTML = shown.map(n => {
      const w = noteWords(n), fld = folderName(noteFolder(n.id));
      const meta = [fmtWhen(n.updated), w + (w === 1 ? " word" : " words")].concat(fld ? [fld] : []).join(" · ");
      return rowHtml({
        id: n.id, icon: ICO_NOTE, openAct: "open-note", deleteAct: "del-note", deletable: true,
        title: highlight(String(n.title || "Untitled note").slice(0, 90), q),
        meta: escHtml(meta),
        actions: [{ act:"open-note", label:"Open" }, { act:"full-edit", label:"Full edit" }]
      });
    }).join("") + (left > 0
      ? `<button class="btn small ghost home-more" type="button" data-act="home-more">Show ${
          left > HOME_STEP ? HOME_STEP : left} more of ${notes.length} notes</button>`
      : "");
  }

  /* folders, as a tree: top level first, each branch's children under it */
  const keep = foldersVisibleToQuery(q);
  const roots = folderChildren(null).filter(f => !keep || keep[f.id]);
  if (!roots.length){
    folders.innerHTML = `<div class="home-empty">${
      st.folders.length ? "No folder matches that search." : "No folders yet."
    }</div>`;
  } else {
    folders.innerHTML = roots.map(f => folderRowHtml(f, q, 0, keep)).join("")
      || `<div class="home-empty">No folder matches that search.</div>`;
  }
  const secLabel = $("#home-folders-label");
  if (secLabel){
    const total = st.folders.length;
    secLabel.textContent = q ? "Folders matching that search"
      : total ? "Folders - " + total + (total === 1 ? " folder" : " folders") + ", nested"
              : "Folders";
  }
}
/* At most one Home render per burst of typing: the first keystroke paints at once
   (so a single tap never feels lagged and nothing reads a stale list), then a
   fast typist gets one render per 90 ms plus one when they stop — instead of a
   full re-render, word count and search pass on every single key. */
const HOME_RENDER_GAP = 90;
function queueHomeRender(){
  const now = Date.now();
  const due = HOME_RENDER_GAP - (now - lastHomeRenderAt);
  if (due <= 0){
    clearTimeout(homeRenderTimer); homeRenderTimer = null;
    lastHomeRenderAt = now;
    if (homeIsOpen()) renderHome();
    return;
  }
  clearTimeout(homeRenderTimer);
  homeRenderTimer = setTimeout(() => {
    homeRenderTimer = null; lastHomeRenderAt = Date.now();
    if (homeIsOpen()) renderHome();
  }, due);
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
    /* A shared link sometimes carries a second question mark - watch?v=ID?t=90s -
       which any URL parser reads as part of the value, so the id fails its shape
       check and a video the reader can plainly see is refused. Split it back
       apart instead. */
    const q = String(videoId).indexOf("?");
    if (q >= 0){
      const tail = String(videoId).slice(q + 1);
      videoId = String(videoId).slice(0, q);
      if (!start){
        const m = /(?:^|&)(?:t|start)=([^&]*)/.exec(tail);
        if (m) start = ytParseStart(m[1]);
      }
    }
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
    try { renderReadKeeping(); } catch(_){}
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
  if (MEDIA_TARGET){ try { syncDeskMediaUi(null); } catch(_){} }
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

/* =================================================================== *
 * Segment anchors: reading, editing and previewing stay in one place
 * ---------------------------------------------------------------------
 * The reading view, its inline editor and the editor's preview all show the same
 * markdown. Switching between them used to throw the reader back to the top of the
 * note, so every rendered block now learns which span of the source produced it, and
 * each surface hands the next one an offset to land on. The mapping is derived from
 * the markdown (blank-line blocks, fence- and LaTeX-aware) rather than stored, so it
 * can never disagree with the note.
 * =================================================================== */
function mdBlocks(md){
  const src = String(md == null ? "" : md);
  const lines = [];
  let p = 0;
  src.split("\n").forEach(text => { lines.push({ text, start: p, end: p + text.length }); p += text.length + 1; });
  const out = [];
  let cur = null, fence = null, latexClose = null, envs = 0;
  const flush = () => { if (cur){ out.push(cur); cur = null; } };
  lines.forEach((ln, i) => {
    const t = ln.text.trim();
    const fm = /^(`{3,}|~{3,})/.exec(t);
    if (fm && !fence){                       // a fence always starts its own block
      flush();
      cur = { start: ln.start, end: ln.end, line: i, text: ln.text };
      fence = fm[1];
      return;
    }
    if (fence){
      cur.end = ln.end; cur.text = src.slice(cur.start, ln.end);
      if (fm && fm[1][0] === fence[0] && fm[1].length >= fence.length){ fence = null; flush(); }
      return;
    }
    const inside = envs > 0 || !!latexClose;
    if (!inside && t === ""){ flush(); return; }
    if (!inside && !cur){
      if (t.startsWith("$$") && !(t.length > 2 && t.endsWith("$$"))) latexClose = "$$";
      else if (t.startsWith("\\[") && !t.endsWith("\\]")) latexClose = "\\]";
    }
    for (const m of ln.text.matchAll(/\\(begin|end)\{([^}]+)\}/g)){
      if (m[1] === "begin") envs++; else if (envs > 0) envs--;
    }
    if (latexClose === "$$" && (t === "$$" || (t.length > 2 && t.endsWith("$$")))) latexClose = null;
    else if (latexClose === "\\]" && t.endsWith("\\]")) latexClose = null;
    if (!cur) cur = { start: ln.start, end: ln.end, line: i, text: ln.text };
    else { cur.end = ln.end; cur.text = src.slice(cur.start, ln.end); }
  });
  flush();
  return out;
}
/* Which block holds a character offset? Pure, so it can be tested without layout. */
function blockAtOffset(blocks, offset){
  const list = Array.isArray(blocks) ? blocks : [];
  const at = Number(offset) || 0;
  for (let i = 0; i < list.length; i++){
    const b = list[i];
    if (at >= (b.start || 0) && at <= (b.end || 0)) return b;
    if ((b.start || 0) > at) return list[Math.max(0, i - 1)];
  }
  return list.length ? list[list.length - 1] : null;
}
/* Stamp every top-level rendered block with the source span it came from. */
function stampBlocks(root, md){
  if (!root || !root.children) return 0;
  const blocks = mdBlocks(md);
  if (!blocks.length) return 0;
  const norm = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const kids = Array.from(root.children);
  let bi = 0, done = 0;
  kids.forEach(el => {
    if (bi >= blocks.length) return;
    const b = blocks[bi];
    /* a media wrapper's text is the print card's, not the source's, so its own
       line stamp decides; everything else is matched on its first words and falls
       back to document order */
    const lineStamp = el.getAttribute && el.getAttribute("data-src-line");
    let hit = b;
    if (lineStamp != null){
      const byLine = blocks.find(x => x.line === Number(lineStamp));
      if (byLine) hit = byLine;
    } else {
      const want = norm(el.textContent).slice(0, 28);
      if (want && norm(hit.text).indexOf(want) !== 0 && !el.querySelector("img,iframe,svg")){
        const ahead = blocks.slice(bi, bi + 4).findIndex(x => norm(x.text).indexOf(want) === 0);
        if (ahead > 0){ bi += ahead; hit = blocks[bi]; }
      }
    }
    el.setAttribute("data-blk-start", String(hit.start));
    el.setAttribute("data-blk-end", String(hit.end));
    el.setAttribute("data-blk-line", String(hit.line));
    if (hit !== b) bi = blocks.indexOf(hit);
    bi++; done++;
  });
  return done;
}
/* Geometry of the stamped blocks inside one scroller, in document order. */
function anchorItems(scroller, root){
  if (!scroller || !root || !root.children) return [];
  let base = 0;
  try { base = scroller.getBoundingClientRect().top || 0; } catch(_){}
  const top = scroller.scrollTop || 0;
  return Array.from(root.children)
    .filter(el => el.getAttribute && el.getAttribute("data-blk-start") != null)
    .map(el => {
      let r = { top: 0, height: 0 };
      try { r = el.getBoundingClientRect(); } catch(_){}
      return { top: (r.top || 0) - base + top, height: r.height || 0,
               start: Number(el.getAttribute("data-blk-start")),
               end: Number(el.getAttribute("data-blk-end")) };
    })
    .filter(it => Number.isFinite(it.start));
}
/* The first block still on screen. Pure so it can be tested without a browser. */
function pickAnchor(items, viewportTop){
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return null;
  const at = Number(viewportTop) || 0, tol = 6;
  for (const it of list) if ((it.top || 0) + (it.height || 0) > at + tol) return it;
  return list[list.length - 1];
}
function anchorOffsetOf(scroller, root){
  const items = anchorItems(scroller, root);
  if (!items.length) return null;
  const hit = pickAnchor(items, scroller ? scroller.scrollTop || 0 : 0);
  return hit ? hit.start : null;
}
/* Land a scroller on a source offset. Never moves when the offset cannot be
   mapped, so a failed lookup keeps the reader where they were. */
function scrollToOffset(scroller, root, offset){
  if (!scroller || !root || offset == null) return false;
  const kids = Array.from(root.children || []);
  const el = kids.find(e => Number(e.getAttribute("data-blk-start")) === Number(offset))
    || kids.find(e => {
         const s = Number(e.getAttribute("data-blk-start")), x = Number(e.getAttribute("data-blk-end"));
         return Number.isFinite(s) && s <= Number(offset) && Number(offset) <= x;
       });
  if (!el) return false;
  let base = 0, top = 0;
  try { base = scroller.getBoundingClientRect().top || 0; } catch(_){}
  try { top = el.getBoundingClientRect().top || 0; } catch(_){}
  const y = Math.max(0, top - base + (scroller.scrollTop || 0) - 6);
  try { scroller.scrollTop = y; } catch(_){ return false; }
  return true;
}
/* Where a character offset sits inside a wrapping textarea, measured with a mirror
   (a textarea has no line-index to pixel mapping of its own). */
function caretPixelTop(ta, offset){
  if (!ta) return 0;
  let mirror = document.getElementById("re-mirror");
  if (!mirror){
    mirror = document.createElement("div");
    mirror.id = "re-mirror";
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.cssText = "position:absolute;top:-9999px;left:-9999px;visibility:hidden;white-space:pre-wrap;word-break:break-word;pointer-events:none";
    document.body.appendChild(mirror);
  }
  try {
    const cs = window.getComputedStyle(ta);
    ["fontFamily","fontSize","fontWeight","fontStyle","lineHeight","letterSpacing","paddingTop","paddingRight","paddingBottom","paddingLeft","borderTopWidth","borderRightWidth","borderBottomWidth","borderLeftWidth","tabSize"].forEach(k => {
      try { mirror.style[k] = cs[k]; } catch(_){}
    });
    mirror.style.width = (ta.clientWidth || 600) + "px";
    const value = String(ta.value || "");
    const at = Math.max(0, Math.min(value.length, Number(offset) || 0));
    mirror.textContent = value.slice(0, at);
    const mark = document.createElement("span");
    mark.textContent = value.slice(at) || ".";
    mirror.appendChild(mark);
    return Math.max(0, mark.offsetTop || 0);
  } catch(_){ return 0; }
}
/* The toolbar's status group: which section is open, and how long the note is.
   Uni.note counts reading time at 180 words a minute, and so do we. */
function paintEditStats(){
  const secEl = $("#re-stat-section"), wordEl = $("#re-stat-words");
  const ta = $("#re-input");
  const text = ta ? String(ta.value || "") : String((curNote && curNote.content) || "");
  if (secEl){
    const many = READ_SECTIONS.length > 1;
    const sec = currentSection();
    secEl.textContent = many && sec ? sec.text : "Whole note";
    secEl.classList.toggle("strong", !!(many && sec));
    secEl.title = many && sec
      ? "Editing section " + (SECTION_INDEX + 1) + " of " + READ_SECTIONS.length + ": " + sec.text
      : "This note has no sections yet - add a heading with # to split it";
  }
  if (wordEl){
    const words = String(text).replace(/[#>*_`~\-\[\]()!]/g, " ").split(/\s+/).filter(Boolean).length;
    const mins = Math.max(1, Math.ceil(words / 180));
    wordEl.textContent = words.toLocaleString() + (words === 1 ? " word" : " words") + " · " +
      mins + " min read";
    wordEl.title = words.toLocaleString() + " words, about " + mins + " minute" + (mins === 1 ? "" : "s") + " to read";
  }
}
/* Put the caret on a source offset and bring it to the top of the textarea. */
function placeCaretAt(ta, offset){
  if (!ta) return false;
  const value = String(ta.value || "");
  const at = Math.max(0, Math.min(value.length, Number(offset) || 0));
  try { ta.setSelectionRange(at, at); } catch(_){}
  const y = caretPixelTop(ta, at);
  if (y > 0){ try { ta.scrollTop = Math.max(0, y - 8); } catch(_){} }
  return true;
}
/* ===================================================================
 * Sections: one note, split at the heading level it actually uses
 * ---------------------------------------------------------------------
 * Uni.note treats a note as a set of sections - "one page, as long as you
 * want". Here the note stays ONE markdown string, because the desk, the PDF
 * export, the cloud sync, undo and the multi-tab merge all work on that string
 * and none of them need to know about sections. The sections are DERIVED from
 * the headings every time they are asked for: H1 splits the note when the note
 * uses H1s, otherwise H2 splits it, and a note with neither is a single
 * section. Nothing is stored, so nothing can disagree with the note.
 * =================================================================== */
var READ_SECTIONS = [];      // [{index,level,text,line,start,end,blockStart,headings[]}]
var SECTION_INDEX = 0;       // the section the reader is on
var SECTION_LEVEL = 0;       // 0 = the note has no split headings at all
var READ_OUTLINE_OPEN = false;

/* Every heading in the source, with its character offset. Fence-aware, and it
   understands setext headings too, so a heading inside a code block never
   becomes a section. */
function mdHeadings(md){
  const src = String(md == null ? "" : md);
  const lines = src.split("\n");
  const out = [];
  let offset = 0, fence = null;
  for (let i = 0; i < lines.length; i++){
    const line = lines[i];
    if (fence){ if (line.trim().startsWith(fence)) fence = null; }
    else {
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (f) fence = f[1];
      else {
        const atx = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
        if (atx){
          out.push({ level: atx[1].length,
                     text: atx[2].replace(/\s+#*\s*$/, "").trim(),
                     line: i, offset });
        } else if (i + 1 < lines.length && line.trim()
                   && !/^\s{0,3}([-*+]|\d+\.)\s/.test(line)
                   && /^\s{0,3}(=+|-+)\s*$/.test(lines[i + 1])){
          out.push({ level: lines[i + 1].trim().charAt(0) === "=" ? 1 : 2,
                     text: line.trim(), line: i, offset });
        }
      }
    }
    offset += line.length + 1;
  }
  return out;
}
/* Derive the section list. Pure: same markdown in, same sections out. */
function parseSections(md, fallbackTitle){
  const src = String(md == null ? "" : md);
  const hs = mdHeadings(src);
  const level = hs.some(h => h.level === 1) ? 1 : (hs.some(h => h.level === 2) ? 2 : 0);
  const blocks = mdBlocks(src);
  const cuts = level ? hs.filter(h => h.level === level) : [];
  const secs = [];
  if (!cuts.length){
    secs.push({ index: 0, level: 0, text: String(fallbackTitle || "").trim() || "Whole note",
                line: 0, start: 0, end: src.length, blockStart: 0, headings: hs.slice() });
    return secs;
  }
  cuts.forEach((h, i) => {
    const start = h.offset;
    const end = i + 1 < cuts.length ? cuts[i + 1].offset : src.length;
    const blk = blockAtOffset(blocks, start);
    secs.push({ index: i, level: h.level, text: h.text || ("Section " + (i + 1)),
                line: h.line, start, end, blockStart: blk ? blk.start : start, headings: [] });
  });
  /* markdown before the first cut heading is its own section, so nothing is
     hidden by the switcher */
  if (secs[0].start > 0){
    const blk = blockAtOffset(blocks, 0);
    secs.unshift({ index: 0, level: level, text: String(fallbackTitle || "").trim() || "Introduction",
                   line: 0, start: 0, end: secs[0].start, blockStart: blk ? blk.start : 0, headings: [] });
  }
  hs.forEach(h => {
    const at = secs.findIndex(sec => h.offset >= sec.start && h.offset < sec.end);
    if (at >= 0) secs[at].headings.push(h);
  });
  return secs.map((sec, i) => Object.assign({}, sec, { index: i }));
}
function sectionOfOffset(offset){
  const at = Number(offset) || 0;
  for (let i = READ_SECTIONS.length - 1; i >= 0; i--) if (at >= READ_SECTIONS[i].start) return READ_SECTIONS[i];
  return READ_SECTIONS.length ? READ_SECTIONS[0] : null;
}
function sectionIndexOfOffset(offset){
  const sec = sectionOfOffset(offset);
  return sec ? sec.index : 0;
}
/* The markdown of one section, as its own document. */
function sectionMarkdown(i){
  const sec = READ_SECTIONS[i] || READ_SECTIONS[SECTION_INDEX];
  if (!sec) return "";
  const src = curNote ? String(curNote.content || "") : "";
