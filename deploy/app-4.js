  return src.slice(sec.start, sec.end).replace(/^\n+/, "").replace(/\s+$/, "");
}
function currentSection(){ return READ_SECTIONS[SECTION_INDEX] || READ_SECTIONS[0] || null; }

/* ---- the chrome: section switcher, position badge, outline ---- */
function paintSectionChrome(){
  const sel = $("#rd-section"), pos = $("#rd-pos"), wrap = $("#rd-section-wrap");
  const many = READ_SECTIONS.length > 1;
  if (wrap) wrap.hidden = !many;
  if (pos) pos.hidden = !many;
  if (!sel) return;
  if (SECTION_INDEX >= READ_SECTIONS.length) SECTION_INDEX = Math.max(0, READ_SECTIONS.length - 1);
  if (many){
    /* rebuild only when the option set actually changed: the select can be the
       element the reader is interacting with */
    const sig = READ_SECTIONS.map(sec => sec.level + "|" + sec.text).join("\u0001");
    if (sel.dataset.sig !== sig){
      sel.dataset.sig = sig;
      sel.innerHTML = READ_SECTIONS.map(sec =>
        '<option value="' + sec.index + '">' + escHtml(sec.text.slice(0, 60)) + "</option>").join("");
    }
    sel.value = String(SECTION_INDEX);
  }
  if (pos) pos.textContent = (SECTION_INDEX + 1) + " / " + Math.max(1, READ_SECTIONS.length);
}
/* The outline marks the deepest heading at or above what is on screen. */
function paintOutlineCurrent(off){
  const list = $("#rd-out-list");
  if (!list) return;
  let at = Number(off);
  if (!Number.isFinite(at)){
    const sc = $("#read-scroll"), page = $("#read-page");
    const seen = (sc && page && !sc.hidden) ? anchorOffsetOf(sc, page) : null;
    const sec = currentSection();
    at = seen != null ? seen : (sec ? sec.start : 0);
  }
  const btns = Array.from(list.querySelectorAll(".rd-out-btn"));
  let cur = null;
  btns.forEach(b => { if (Number(b.dataset.off) <= at) cur = b; });
  btns.forEach(b => b.setAttribute("aria-current", b === cur ? "true" : "false"));
}
function renderReadSections(){
  const n = curNote;
  READ_SECTIONS = n ? parseSections(String(n.content || ""), n.title) : [];
  SECTION_LEVEL = READ_SECTIONS.length ? READ_SECTIONS[0].level : 0;
  if (SECTION_INDEX >= READ_SECTIONS.length) SECTION_INDEX = 0;
  paintSectionChrome();
  const list = $("#rd-out-list"), countEl = $("#rd-out-count");
  const hs = [];
  READ_SECTIONS.forEach(sec => sec.headings.forEach(h => hs.push(h)));
  hs.sort((a, b) => a.offset - b.offset);
  if (countEl) countEl.textContent = hs.length
    ? hs.length + (hs.length === 1 ? " heading" : " headings")
    : "No headings yet";
  if (list){
    list.innerHTML = hs.length ? hs.map(h =>
      '<button class="rd-out-btn" type="button" data-lv="' + h.level + '" data-off="' + h.offset + '"' +
      ' data-line="' + h.line + '" title="' + escHtml(h.text) + '">' + escHtml(h.text || "(untitled)") + "</button>"
    ).join("") : '<div class="rd-out-empty">Add a heading with # or ## and the outline fills in.</div>';
  }
  paintOutlineCurrent();
  const out = $("#read-outline"), btn = $("#btn-read-outline");
  if (out) out.hidden = !READ_OUTLINE_OPEN;
  if (btn) btn.setAttribute("aria-expanded", READ_OUTLINE_OPEN ? "true" : "false");
}
function setReadOutline(open){
  READ_OUTLINE_OPEN = !!open;
  const out = $("#read-outline"), btn = $("#btn-read-outline");
  if (out) out.hidden = !READ_OUTLINE_OPEN;
  if (btn) btn.setAttribute("aria-expanded", READ_OUTLINE_OPEN ? "true" : "false");
  try { lsSet("cs-studio:readoutline:v1", READ_OUTLINE_OPEN ? "1" : "0"); } catch(_){}
}
/* Jump to a section: the reader lands on its heading, and the switcher, the
   badge and the outline all follow. */
function selectSection(i, opts){
  const want = Math.max(0, Math.min(READ_SECTIONS.length - 1, Number(i) || 0));
  const moved = want !== SECTION_INDEX;
  SECTION_INDEX = want;
  paintSectionChrome();
  paintOutlineCurrent();
  const sec = READ_SECTIONS[want];
  if (!sec) return moved;
  /* jumping is the point of the switcher, so it happens unless a caller
     explicitly asks for a silent selection */
  if (!opts || opts.jump !== false){
    const sc = $("#read-scroll"), page = $("#read-page");
    READ_NAV.keep = sec.blockStart;
    if (sc && page && !sc.hidden) scrollToOffset(sc, page, sec.blockStart);
  }
  return moved;
}
/* Jump to one heading, in either surface: reading scrolls to it and flashes it,
   editing puts the caret on its line. */
function jumpToHeading(offset, line){
  const ed = $("#read-edit");
  if (ed && !ed.hidden){
    const ta = $("#re-input");
    if (ta) placeCaretAt(ta, offset);
    SECTION_INDEX = sectionIndexOfOffset(offset);
    paintSectionChrome(); paintOutlineCurrent();
    return true;
  }
  const sc = $("#read-scroll"), page = $("#read-page");
  if (!sc || !page) return false;
  READ_NAV.keep = offset;
  scrollToOffset(sc, page, offset);
  SECTION_INDEX = sectionIndexOfOffset(offset);
  paintSectionChrome();
  const kids = Array.from(page.children);
  const el = kids.find(e => Number(e.getAttribute("data-blk-start")) === Number(offset));
  if (el){
    el.classList.remove("rd-flash");
    void el.offsetWidth;
    el.classList.add("rd-flash");
    setTimeout(() => { try { el.classList.remove("rd-flash"); } catch(_){} }, 1800);
  }
  paintOutlineCurrent();
  return true;
}
/* Keep the switcher honest while the reader scrolls. */
function readScrollSpy(){
  if (!READ_SECTIONS.length) return;
  const sc = $("#read-scroll"), page = $("#read-page");
  if (!sc || !page || sc.hidden) return;
  const off = anchorOffsetOf(sc, page);
  if (off == null) return;
  const i = sectionIndexOfOffset(off);
  if (i !== SECTION_INDEX){ SECTION_INDEX = i; paintSectionChrome(); }
  paintOutlineCurrent();
}
function wireReadNav(){
  const sc = $("#read-scroll");
  if (sc && !sc.dataset.navWired){
    sc.dataset.navWired = "1";
    let raf = 0;
    sc.addEventListener("scroll", () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; try { readScrollSpy(); } catch(_){} });
    }, { passive: true });
  }
  const sel = $("#rd-section");
  if (sel && !sel.dataset.navWired){
    sel.dataset.navWired = "1";
    sel.addEventListener("change", () => { try { selectSection(sel.value); } catch(_){} });
  }
  const ob = $("#btn-read-outline"), cb = $("#btn-read-outline-close");
  if (ob && !ob.dataset.navWired){
    ob.dataset.navWired = "1";
    ob.addEventListener("click", () => { try { setReadOutline(!READ_OUTLINE_OPEN); } catch(_){} });
  }
  if (cb && !cb.dataset.navWired){
    cb.dataset.navWired = "1";
    cb.addEventListener("click", () => { try { setReadOutline(false); } catch(_){} });
  }
  const list = $("#rd-out-list");
  if (list && !list.dataset.navWired){
    list.dataset.navWired = "1";
    list.addEventListener("click", ev => {
      const b = ev.target && ev.target.closest ? ev.target.closest(".rd-out-btn") : null;
      if (!b) return;
      try { jumpToHeading(Number(b.dataset.off), Number(b.dataset.line)); } catch(_){}
    });
  }
  /* Alt+ArrowUp/Down steps section to section while editing, as in Uni.note */
  const ta = $("#re-input");
  if (ta && !ta.dataset.navWired){
    ta.dataset.navWired = "1";
    ta.addEventListener("keydown", ev => {
      if (!ev.altKey || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
      if (!READ_SECTIONS.length) return;
      ev.preventDefault();
      const secs = parseSections(String(ta.value || ""), curNote && curNote.title);
      const caret = ta.selectionStart || 0;
      /* the section the caret is IN is the last one that starts at or before it */
      let at = 0;
      for (let k = secs.length - 1; k >= 0; k--) if (caret >= secs[k].start){ at = k; break; }
      const next = ev.key === "ArrowDown" ? Math.min(secs.length - 1, at + 1) : Math.max(0, at - 1);
      placeCaretAt(ta, secs[next].start);
      READ_SECTIONS = secs;
      SECTION_INDEX = next;
      paintSectionChrome(); paintOutlineCurrent(); paintEditStats();
    });
  }
}
try {
  const savedOutline = String(localStorage.getItem("cs-studio:readoutline:v1") || "");
  READ_OUTLINE_OPEN = savedOutline === "1";
} catch(_){}

/* Re-render the reading view and land back on the same block. */
function renderReadKeeping(){
  const sc = $("#read-scroll"), page = $("#read-page");
  const off = anchorOffsetOf(sc, page);
  if (off != null) READ_NAV.keep = off;
  try { renderRead(); } catch(_){ return false; }
  return true;
}
function renderRead(){
  const page = $("#read-page"), titleEl = $("#read-title");
  if (!page) return;
  const n = curNote;
  if (titleEl) titleEl.textContent = (n && n.title) ? String(n.title) : "Reading";
  page.innerHTML = "";
  if (!n){
    page.innerHTML = '<div class="read-empty">No note is open.<br>Go back and pick a note first.</div>';
    READ_SECTIONS = []; SECTION_INDEX = 0;
    try { paintSectionChrome(); renderReadSections(); } catch(_){}
    return;
  }
  const src = readMarkdownToNode(String(n.content || ""));
  while (src.firstChild) page.appendChild(src.firstChild);
  /* identical treatment to the sheet, plus the players, wrappers and gears that
     only a reading surface gets (postProcess now runs the directive pass too) */
  try { postProcess(page, String(n.content || "")); } catch(_){}
  applyReadPrefs();
  /* sections and the outline are derived from the same string, so they are
     rebuilt with the view rather than kept beside it */
  try { wireReadNav(); renderReadSections(); } catch(_){}
  const sc = $("#read-scroll");
  if (sc){
    /* a different note starts at the top; the same note keeps the reader exactly
       where they were, across a save, a preference change or a media resize */
    if (READ_NAV.note !== (n && n.id)){ sc.scrollTop = 0; READ_NAV.note = n && n.id; READ_NAV.keep = null; }
    else if (READ_NAV.keep != null){ scrollToOffset(sc, page, READ_NAV.keep); READ_NAV.keep = null; }
  }
}
function applyReadPrefs(){
  const v = $("#view-read");
  if (!v) return;
  const def = READ_FONTS[READ_PREFS.font] || READ_FONTS[READ_DEFAULTS.font];
  /* the reading preferences are the single source for the app theme: the chrome,
     the desk and the reading view all follow it */
  APP_THEME = normalizeReadTheme(READ_PREFS.theme);
  try { applyCSSVars(); } catch(_){}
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
  const sub = $("#folderdlg-sub");
  if (mode === "rename"){
    if (title) title.textContent = "Rename folder";
    if (input) input.value = folderName(id) || "";
    if (ok) ok.textContent = "Save";
    if (sub) sub.textContent = "";
  } else {
    const inside = folderById(id);
    if (title) title.textContent = inside ? "New sub-folder" : "New folder";
    if (sub) sub.textContent = inside
      ? 'It will be created inside "' + inside.name + '".'
      : "It will sit at the top level of Home.";
    if (input) input.value = "";
    if (ok) ok.textContent = "Create";
  }
  try { dlg.showModal(); } catch(_){ try { dlg.setAttribute("open",""); } catch(__){} }
  if (input) setTimeout(() => { try { input.focus(); input.select(); } catch(_){} }, 30);
}

/* ---------- move a folder ----------
   The list offers the top level and every folder that is legal: the folder
   itself and anything below it are left out, because moving a branch inside
   itself would detach it from the tree. */
let moveDlgId = "";
function moveTargets(fid){
  const out = [{ id: "", name: "Top level (no folder)", depth: 0 }];
  const blocked = [String(fid)].concat(folderDescendants(fid));
  const walk = (parentId, depth) => {
    folderChildren(parentId).forEach(f => {
      if (blocked.indexOf(f.id) !== -1) return;
      out.push({ id: f.id, name: f.name, depth });
      walk(f.id, depth + 1);
    });
  };
  walk(null, 0);
  return out;
}
function openMoveDlg(fid){
  const dlg = $("#movedlg");
  if (!dlg || !folderById(fid)) return;
  moveDlgId = String(fid);
  const sel = $("#move-target"), sub = $("#move-sub");
  const targets = moveTargets(fid);
  const here = folderParentId(fid) || "";
  if (sel){
    sel.innerHTML = targets.map(t =>
      '<option value="' + escHtml(t.id) + '"' + (t.id === here ? " selected" : "") + ">" +
      escHtml((t.depth ? "\u00a0\u00a0".repeat(t.depth) + "\u21b3 " : "") + t.name) + "</option>").join("");
  }
  if (sub){
    const kids = folderChildren(fid).length;
    sub.textContent = 'Move "' + folderName(fid) + '"' +
      (kids ? " and its " + kids + (kids === 1 ? " sub-folder" : " sub-folders") : "") +
      " (its notes stay with it).";
  }
  try { dlg.showModal(); } catch(_){ try { dlg.setAttribute("open", ""); } catch(__){} }
}
function wireMoveDlg(){
  const form = $("#move-form");
  if (form && !form.dataset.wired){
    form.dataset.wired = "1";
    form.addEventListener("submit", e => {
      const btn = e.submitter || document.activeElement;
      const val = btn && btn.value ? btn.value : "cancel";
      if (val !== "ok") return;
      const sel = $("#move-target");
      const target = sel ? sel.value : "";
      if (moveFolder(moveDlgId, target || null)){
        folderAncestors(moveDlgId).concat([moveDlgId]).forEach(id => HOME_OPEN.add(id));
        saveHomeTree();
        if (homeFolderFilter && !folderById(homeFolderFilter)) homeFolderFilter = "";
        try {
          toast(target ? 'Moved into "' + folderName(target) + '"' : "Moved to the top level");
        } catch(_){}
        renderHome();
      } else {
        try { toast("That folder cannot be moved there."); } catch(_){}
      }
    });
  }
}

/* ---------- wiring ---------- */
function initUniMerge(){
  try { wireMoveDlg(); } catch(_){}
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
    /* a folder created while you are inside one is created inside it */
    newFolder.addEventListener("click", () => openFolderDlg("create", homeFolderFilter || ""));
    /* Import belongs on Home too: that is where you are standing in a folder, and
       an import aimed at a folder has to be reachable from there. */
    const homeImport = document.getElementById("btn-home-import");
    if (homeImport && !homeImport.dataset.wired){
      homeImport.dataset.wired = "1";
      homeImport.addEventListener("click", () => {
        const f = $("#file-md"); if (f){ try { f.click(); } catch(_){} }
      });
    }
  }
  const imgRetry = $("#btn-img-retry");
  if (imgRetry && !imgRetry.dataset.wired){
    imgRetry.dataset.wired = "1";
    imgRetry.addEventListener("click", () => { retryImageSync(); });
  }
  const imgClose = $("#btn-img-warn-close");
  if (imgClose && !imgClose.dataset.wired){
    imgClose.dataset.wired = "1";
    imgClose.addEventListener("click", () => { const b = $("#home-img-warn"); if (b) b.hidden = true; });
  }
  const trashBtn = $("#btn-home-trash");
  if (trashBtn && !trashBtn.dataset.wired){
    trashBtn.dataset.wired = "1";
    trashBtn.addEventListener("click", () => openTrashPop());
  }
  const trashList = $("#trash-list");
  if (trashList && !trashList.dataset.wired){
    trashList.dataset.wired = "1";
    trashList.addEventListener("click", e => {
      const back = e.target.closest("[data-trash-restore]");
      const gone = e.target.closest("[data-trash-purge]");
      if (back){
        const note = restoreFromTrash(back.getAttribute("data-trash-restore"));
        if (note){
          try { toast('"' + (note.title || "Untitled note") + '" is back.'); } catch(_){}
          renderHome();
          try { uniCall("renderNotesList"); } catch(_){}
        } else { try { toast("That note could not be put back."); } catch(_){} }
        renderTrashPop();
        return;
      }
      if (gone){
        const id = gone.getAttribute("data-trash-purge");
        homeConfirm("Delete this note forever? This cannot be undone.").then(ok => {
          if (!ok) return;
          removeFromTrash(id);
          renderTrashPop();
        });
      }
    });
  }
  const trashClear = $("#trash-clear");
  if (trashClear && !trashClear.dataset.wired){
    trashClear.dataset.wired = "1";
    trashClear.addEventListener("click", () => {
      homeConfirm("Delete everything in Recently deleted, forever?").then(ok => {
        if (!ok) return;
        clearTrash();
        renderTrashPop();
      });
    });
  }
  const search = $("#home-search");
  if (search && !search.dataset.wired){
    search.dataset.wired = "1";
    search.addEventListener("input", () => {
      homeQuery = search.value || ""; homeLimit = HOME_PAGE; queueHomeRender();
    });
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
      if (a === "open-note" || a === "read-note"){
        /* a note can be gone by the time it is tapped — deleted here, or deleted
           on another device and pulled in. Say so instead of showing nothing. */
        if (!openNoteInRead(idv)){
          try { toast("That note is not here any more. It may have been deleted on another device."); } catch(_){}
          try { uniCall("renderNotesList"); } catch(_){}
          renderHome();
        }
      }
      else if (a === "full-edit"){
        if (!openNoteFromHome(idv)){
          try { toast("That note is not here any more. It may have been deleted on another device."); } catch(_){}
          try { uniCall("renderNotesList"); } catch(_){}
          renderHome();
        }
      }
      else if (a === "del-note"){
        const n = homeNotes().find(x => x.id === idv);
        homeConfirm('Delete "' + ((n && n.title) || "this note") + '"? It stays in Recently deleted for 30 days.').then(ok => {
          if (!ok) return;
          setNoteFolder(idv, "");
          uniCall("deleteNote", idv);          // copies to Recently deleted, splices, tombstones
          renderHome();
          uniCall("renderNotesList");
          try { toast("Deleted. Put it back from Recently deleted within 30 days."); } catch(_){}
        });
      }
      else if (a === "home-more"){ homeLimit += HOME_STEP; renderHome(); }
      else if (a === "open-folder"){
        homeFolderFilter = idv; homeQuery = ""; homeLimit = HOME_PAGE; if (search) search.value = "";
        /* opening a folder also opens its branch, so its sub-folders are visible */
        HOME_OPEN.add(idv); saveHomeTree();
        renderHome();
      }
      else if (a === "toggle-folder"){ toggleFolderOpen(idv); renderHome(); }
      else if (a === "clear-folder"){ homeFolderFilter = ""; homeLimit = HOME_PAGE; renderHome(); }
      else if (a === "rename-folder"){ openFolderDlg("rename", idv); }
      else if (a === "move-folder"){ openMoveDlg(idv); }
      else if (a === "del-folder"){
        const kids = folderChildren(idv).length;
        homeConfirm('Delete the folder "' + (folderName(idv) || "") + '"? Its notes are kept' +
          (kids ? ", and its " + kids + (kids === 1 ? " sub-folder moves up" : " sub-folders move up") + " to where it was." : ".")).then(ok => {
          if (!ok) return;
          deleteFolder(idv);
          if (homeFolderFilter === idv) homeFolderFilter = folderParentId(idv) || "";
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
        const parent = folderById(folderDlgId) ? folderDlgId : null;
        if (parent && folderDepth(parent) + 1 >= FOLDER_MAX_DEPTH){
          try { toast("Folders cannot nest deeper than " + FOLDER_MAX_DEPTH + " levels."); } catch(_){}
          return;
        }
        createFolder(name, parent);
        if (parent) homeFolderFilter = parent;
        try { toast(parent ? "Sub-folder created" : "Folder created"); } catch(_){}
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
/* ================= Pop-up wiring: Insert, Layout, Colour, YouTube =================
   One rule for all of them: the pop-up owns the choice, the toolbar stays short,
   and applying a choice writes straight into the markdown and saves. */
const HL_COLORS = ["#fde047", "#a7f3d0", "#bfdbfe", "#fbcfe8", "#fed7aa", "#e9d5ff"];
let YT_DRAFT = null;
let HL_COLOR = HL_COLORS[0];

function insertIntoTextarea(ta, text){
  if (!ta) return;
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  try { ta.selectionStart = ta.selectionEnd = s + text.length; } catch(_){}
  try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
  try { ta.focus(); } catch(_){}
}
/* Inserts at the cursor of whichever writing surface is open: the reading view's
   editor when it is open, otherwise the desk's editor. */
function reInsert(text){
  const reEd = $("#read-edit"), ta = $("#re-input");
  if (reEd && !reEd.hidden && ta){
    if (ta.hidden) setRawMode(true);
    try { reSnapshot(); } catch(_){}
    insertIntoTextarea(ta, text);
    RE_DIRTY = true;
    return;
  }
  const ed = $("#editor");
  if (ed){ insertIntoTextarea(ed, text); return; }
  if (ta){ if (ta.hidden) setRawMode(true); insertIntoTextarea(ta, text); }
}
/* Which media would Uni.note's magic format hit? The line the cursor is on
   first, then the first photo or player in the note. */
function cursorMediaLine(){
  const s = activeTextSurface();
  if (!s) return NaN;
  const text = surfaceText(s);
  const pos = s.el ? (s.el.selectionStart || 0) : text.length;
  return String(text).slice(0, pos).split("\n").length - 1;
}
function detectMediaTarget(){
  if (MEDIA_TARGET && document.contains(MEDIA_TARGET)) return MEDIA_TARGET;
  const scope = $("#read-page") || $("#re-preview") || document;
  const line = cursorMediaLine();
  if (Number.isFinite(line) && scope.querySelector){
    const hit = scope.querySelector('.media-embed-wrapper[data-src-line="' + line + '"]');
    if (hit) return selectMedia(hit);
  }
  const first = scope.querySelector ? scope.querySelector(".media-embed-wrapper") : null;
  return first ? selectMedia(first) : null;
}
/* ---------- Full edit: size and alignment with no wrapper to point at ----------
   The sheet is a print surface: it deliberately carries no gears and no
   `.media-embed-wrapper`, so `detectMediaTarget()` found nothing there and the
   size buttons answered "Add a photo or a video first" on a page full of photos.
   The only way to resize in Full edit was to type `@@right:small@@` by hand.
   These helpers point the very same pop-up at the markdown line the caret is on
   and write the marker there, so the desk and the reading view edit one source of
   truth and a resize still survives reload, export and sync. */
var DESK_MEDIA = null;
function deskMediaHint(){
  const ed = $("#editor");
  if (!ed) return null;
  const text = String(ed.value || "");
  let tokens = [];
  try { tokens = mediaTokensByLine(text) || []; } catch(_){ tokens = []; }
  if (!tokens.length) return null;
  const pos = Number(ed.selectionStart) || 0;
  const caret = text.slice(0, pos).split("\n").length - 1;
  let best = null, above = null, below = null;
  tokens.forEach(t => {
    if (t.line === caret && !best) best = t;
    if (t.line <= caret && (!above || t.line > above.line)) above = t;
    if (t.line > caret && (!below || t.line < below.line)) below = t;
  });
  best = best || above || below;
  if (!best) return null;
  const line = String(text.split("\n")[best.line] || "");
  const m = /@@\s*([a-zA-Z]*)\s*(?::\s*([a-zA-Z]*)\s*)?@@/.exec(line);
  let align = "center", size = "medium";
  if (m){
    const a = String(m[1] || "").toLowerCase(), b = String(m[2] || "").toLowerCase();
    if (YT_ALIGNS.indexOf(a) >= 0) align = a;
    if (YT_SIZES.indexOf(b) >= 0) size = b;
    else if (YT_SIZES.indexOf(a) >= 0) size = a;
  }
  const ref = String(best.ref || "");
  const video = ref.indexOf("gnote-img:") !== 0 && !!extractYouTubeId(ref);
  return { line: best.line, src: ref, align, size, video };
}
function syncDeskMediaUi(hint){
  DESK_MEDIA = hint ? { align: hint.align, size: hint.size, line: hint.line, src: hint.src, video: !!hint.video } : null;
  const badge = $("#re-media-badge");
  if (badge){
    if (!hint) badge.hidden = true;
    else {
      badge.hidden = false;
      const b = badge.querySelector("b");
      if (b) b.textContent = (hint.video ? "Video" : "Photo") + " · " + hint.align + " · " +
                             (YT_SIZE_PCT[hint.size] || 100) + "%";
    }
  }
  [["#fmt-sizes", "media-size", "size"], ["#fmt-aligns", "media-align", "align"],
   ["#mp-sizes", "mp-size", "size"], ["#mp-aligns", "mp-align", "align"]].forEach(([sel, attr, from]) => {
    const box = $(sel); if (!box) return;
    const want = hint ? hint[from] : null;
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
    c.textContent = hint
      ? (hint.video ? "Video player" : "Photo") + " on line " + (hint.line + 1) + " — " +
        (YT_SIZE_PCT[hint.size] || 100) + "% · " + hint.align
      : "Nothing selected — put the cursor on a photo or a video";
    chip.appendChild(c);
  }
  const sub = $("#media-pop-sub");
  if (sub) sub.textContent = !hint
    ? "Applies to the photo or player you tapped."
    : "Applies to the " + (hint.video ? "video" : "photo") + " on the line your cursor is on.";
}
function applyDeskMediaLayout(align, size){
  const hint = deskMediaHint();
  if (!hint){ syncDeskMediaUi(null); return false; }
  const a = YT_ALIGNS.indexOf(align) >= 0 ? align : hint.align;
  const k = YT_SIZES.indexOf(size) >= 0 ? size : hint.size;
  const ed = $("#editor"), text = String(ed.value || "");
  const next = updateMediaMarker(text, hint, a, k);
  syncDeskMediaUi({ align: a, size: k, line: hint.line, src: hint.src, video: hint.video });
  if (next === null){
    try { toast("That photo's line could not be found — the note may have changed."); } catch(_){}
    return false;
  }
  if (next !== text) setSurfaceText({ kind: "desk", el: ed }, next);
  return true;
}
function openDeskMediaPop(){
  const hint = deskMediaHint();
  if (!hint){
    try { toast("Put the cursor on a line with a photo or a video first."); } catch(_){}
    return false;
  }
  MEDIA_TARGET = null;
  syncDeskMediaUi(hint);
  popOpen("media-pop");
  return true;
}
function mediaLayoutChoice(attr, value){
  /* Full edit first: a stale wrapper left over in the hidden reading view must
     never be what the desk's size buttons write to. */
  const surface = activeTextSurface();
  if (surface && surface.kind === "desk" && !MEDIA_TARGET && deskMediaHint()){
    applyDeskMediaLayout(attr === "size" ? null : value, attr === "size" ? value : null);
    return;
  }
  const target = detectMediaTarget();
  if (!target){
    const msg = surface && surface.kind === "desk"
      ? "Put the cursor on a line with a photo or a video first."
      : "Add a photo or a video first — then its size buttons work.";
    try { toast(msg); } catch(_){}
    return;
  }
  if (attr === "size") setMediaLayout(target, null, value);
  else setMediaLayout(target, value, null);
}
function openYouTubePop(){
  YT_DRAFT = null;
  const u = $("#yt-url");
  if (u) u.value = "";
  [["#yt-sizes", "yt-size", "medium"], ["#yt-aligns", "yt-align", "center"]].forEach(([sel, attr, dflt]) => {
    const box = $(sel); if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll("[data-" + attr + "]"), b =>
      b.setAttribute("aria-checked", b.getAttribute("data-" + attr) === dflt ? "true" : "false"));
  });
  ytValidate();
  popOpen("re-youtube-pop");
  if (u) setTimeout(() => { try { u.focus(); } catch(_){} }, 0);
}
/* Live validation, exactly like Uni.note's video pop-up: the field turns green
   with a thumbnail when the link resolves, red with plain words when it does not,
   and Insert stays disabled until there is a real video. */
function ytValidate(){
  const u = $("#yt-url"), hint = $("#yt-hint"), thumb = $("#yt-thumb"),
        img = $("#yt-thumb-img"), chips = $("#yt-chips"), ok = $("#yt-insert");
  const raw = u ? String(u.value || "").trim() : "";
  const info = extractYouTubeId(raw);
  YT_DRAFT = info;
  if (thumb) thumb.hidden = !info;
  if (chips) chips.hidden = !info;
  if (ok) ok.disabled = !info;
  if (u){ if (info) u.setAttribute("aria-invalid", "false"); else if (raw) u.setAttribute("aria-invalid", "true"); else u.removeAttribute("aria-invalid"); }
  if (!raw){ if (hint){ hint.textContent = "Paste a watch link, a Short, or an 11-character video ID."; hint.className = "pop-hint"; } return null; }
  if (!info){
    if (hint){ hint.textContent = "That is not a YouTube video. Paste a watch link, a Short, or an 11-character video ID."; hint.className = "pop-hint bad"; }
    return null;
  }
  if (hint){ hint.textContent = "Ready to insert."; hint.className = "pop-hint good"; }
  if (img) img.src = "https://img.youtube.com/vi/" + info.videoId + "/mqdefault.jpg";
  if (chips){
    chips.textContent = "";
    [["Video ID", info.videoId], info.startTime ? ["Starts at", info.startTime + "s"] : ["Plays", "from the start"]]
      .forEach(([k, v]) => {
        const c = document.createElement("span");
        c.className = "pop-chip";
        c.textContent = k + ": " + v;
        chips.appendChild(c);
      });
  }
  return info;
}
function popRadioValue(sel, attr, dflt){
  const box = $(sel);
  if (!box) return dflt;
  const hit = box.querySelector('[data-' + attr + '][aria-checked="true"]');
  return hit ? hit.getAttribute("data-" + attr) : dflt;
}
function insertYouTubeFromPop(){
  const info = YT_DRAFT || ytValidate();
  if (!info){
    const u = $("#yt-url");
    if (u){ u.setAttribute("aria-invalid", "true"); try { u.focus(); } catch(_){} }
    return;
  }
  const size = popRadioValue("#yt-sizes", "yt-size", "medium");
  const align = popRadioValue("#yt-aligns", "yt-align", "center");
  /* the canonical watch URL is what gets written, so the same note renders the
     same player on every device and after every export */
  reInsert("[youtube](" + ytWatchUrl(info) + ") " + mediaMarker(align, size) + "\n");
  popClose("re-youtube-pop");
  try { toast("Video added. Tap its gear to resize it."); } catch(_){}
}
function openColorPop(){
  const box = $("#re-swatches");
  if (box && !box.childElementCount){
    HL_COLORS.concat(["custom"]).forEach(c => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pop-swatch";
      b.setAttribute("data-hl", c);
      if (c !== "custom") b.style.background = c;
      b.setAttribute("aria-label", c === "custom" ? "Your own colour" : "Highlight " + c);
      b.setAttribute("aria-pressed", c === HL_COLOR ? "true" : "false");
      box.appendChild(b);
    });
  }
  if (box) Array.prototype.forEach.call(box.querySelectorAll("[data-hl]"), b =>
    b.setAttribute("aria-pressed", b.getAttribute("data-hl") === HL_COLOR ? "true" : "false"));
  popOpen("re-color-pop");
}
function applyHighlight(){
  const custom = $("#re-color-custom");
  const color = HL_COLOR === "custom" && custom ? custom.value : HL_COLOR;
  reWrap('<mark style="background:' + color + '">', "</mark>");
  popClose("re-color-pop");
}
function removeHighlight(){
  const ta = $("#re-input") && !$("#read-edit").hidden ? $("#re-input") : $("#editor");
  if (!ta) return;
  const s = ta.selectionStart || 0, e = ta.selectionEnd || 0;
  const scope = e > s ? [s, e] : (() => {
    const before = ta.value.slice(0, s), after = ta.value.slice(s);
    const ls = before.lastIndexOf("\n") + 1;
    const le = s + (after.indexOf("\n") === -1 ? after.length : after.indexOf("\n"));
    return [ls, le];
  })();
  const picked = ta.value.slice(scope[0], scope[1]);
  const cleaned = picked.replace(/<\/?mark[^>]*>/g, "");
  if (cleaned === picked){ try { toast("Nothing highlighted there yet."); } catch(_){} return; }
  ta.value = ta.value.slice(0, scope[0]) + cleaned + ta.value.slice(scope[1]);
  try { ta.selectionStart = ta.selectionEnd = scope[0] + cleaned.length; } catch(_){}
  try { ta.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
  popClose("re-color-pop");
}
function wirePopControls(){
  [["re-insert", () => popOpen("re-insert-pop")],
   ["re-layout", () => { detectMediaTarget(); popOpen("re-format-pop"); }],
   ["re-highlight", () => openColorPop()],
   ["re-youtube", () => { popClose("re-insert-pop"); openYouTubePop(); }],
   ["re-image", () => { popClose("re-insert-pop"); const f = $("#re-file"); if (f) f.click(); }],
   ["re-math", () => { popClose("re-insert-pop"); reWrap("$", "$"); }],
   ["yt-insert", () => insertYouTubeFromPop()],
   ["yt-cancel", () => popClose("re-youtube-pop")],
   ["re-color-ok", () => applyHighlight()],
   ["re-color-none", () => removeHighlight()]
  ].forEach(([id, fn]) => {
    const el = $("#" + id);
    if (!el || el.dataset.popWired) return;
    el.dataset.popWired = "1";
    el.addEventListener("click", fn);
  });
  const u = $("#yt-url");
  if (u && !u.dataset.popWired){
    u.dataset.popWired = "1";
    u.addEventListener("input", () => ytValidate());
    u.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); insertYouTubeFromPop(); } });
  }
  [["#yt-sizes", "yt-size"], ["#yt-aligns", "yt-align"], ["#fmt-sizes", "media-size"], ["#fmt-aligns", "media-align"],
   ["#mp-sizes", "mp-size"], ["#mp-aligns", "mp-align"]].forEach(([sel, attr]) => {
    const box = $(sel);
    if (!box || box.dataset.popWired) return;
    box.dataset.popWired = "1";
    box.addEventListener("click", e => {
      const b = e.target.closest("[data-" + attr + "]");
      if (!b) return;
      Array.prototype.forEach.call(box.querySelectorAll("[data-" + attr + "]"), x =>
        x.setAttribute("aria-checked", x === b ? "true" : "false"));
      const value = b.getAttribute("data-" + attr);
      if (attr.indexOf("size") >= 0) mediaLayoutChoice("size", value);
      else mediaLayoutChoice("align", value);
    });
  });
  const sw = $("#re-swatches");
  if (sw && !sw.dataset.popWired){
    sw.dataset.popWired = "1";
    sw.addEventListener("click", e => {
      const b = e.target.closest("[data-hl]");
      if (!b) return;
      HL_COLOR = b.getAttribute("data-hl");
      if (HL_COLOR === "custom"){ const c = $("#re-color-custom"); if (c) HL_COLOR = c.value; }
      Array.prototype.forEach.call(sw.querySelectorAll("[data-hl]"), x =>
        x.setAttribute("aria-pressed", x === b ? "true" : "false"));
    });
  }
  const cc = $("#re-color-custom");
  if (cc && !cc.dataset.popWired){
    cc.dataset.popWired = "1";
    cc.addEventListener("input", () => { HL_COLOR = cc.value; });
  }
}
try { wirePopControls(); } catch(_){}

let RE_ANCHOR = 0;
function readEditOpen(){ const ed = $("#read-edit"); return !!(ed && !ed.hidden); }
function openReadEdit(){
  const ed = $("#read-edit"), sc = $("#read-scroll"), ta = $("#re-input");
  if (!ed || !ta || !curNote) return;
  /* where the reader was looking is where the editor opens */
  const off = anchorOffsetOf(sc, $("#read-page"));
  RE_ANCHOR = off == null ? 0 : off;
  /* opening the editor on a segment also selects that segment's section */
  try {
    SECTION_INDEX = sectionIndexOfOffset(RE_ANCHOR);
    paintSectionChrome(); paintOutlineCurrent();
  } catch(_){}
  ta.value = String(curNote.content || "");
  RE_UNDO = [ta.value]; RE_REDO = []; RE_DIRTY = false;
  ed.hidden = false;
  if (sc) sc.hidden = true;
  setRawMode(true);
  applyReadPrefs();
  placeCaretAt(ta, RE_ANCHOR);
  try { paintEditStats(); } catch(_){}
  try { ta.focus({ preventScroll: true }); } catch(_){ try { ta.focus(); } catch(__){} }
}
function closeReadEdit(){
  const ed = $("#read-edit"), sc = $("#read-scroll"), ta = $("#re-input");
  if (ed) ed.hidden = true;
  if (sc) sc.hidden = false;
  /* leaving the editor returns to the segment that was being edited, not the top */
  if (sc && !sc.hidden && ta && typeof ta.selectionStart === "number"){
    const blocks = mdBlocks(ta.value);
    const hit = blockAtOffset(blocks, ta.selectionStart);
    if (hit){
      READ_NAV.keep = hit.start;
      try { SECTION_INDEX = sectionIndexOfOffset(hit.start); paintSectionChrome(); paintOutlineCurrent(); } catch(_){}
    }
  }
  ["re-insert-pop", "re-format-pop", "re-color-pop", "re-youtube-pop", "media-pop"].forEach(popClose);
  selectMedia(null);
}
function setRawMode(raw){
  const ta = $("#re-input"), pv = $("#re-preview"), btn = $("#re-raw");
  if (!ta || !pv) return;
  if (!raw){
    /* the caret's block is the block the preview lands on */
    const hit = blockAtOffset(mdBlocks(ta.value), ta.selectionStart || 0);
    pv.innerHTML = "";
    const src = readMarkdownToNode(ta.value);
    while (src.firstChild) pv.appendChild(src.firstChild);
    try { postProcess(pv, ta.value); } catch(_){}
    applyReadPrefs();
    ta.hidden = true; pv.hidden = false;
    if (hit) scrollToOffset(pv, pv, hit.start);
  } else {
    /* and coming back to raw returns to the block that was on screen */
    const off = anchorOffsetOf(pv, pv);
    ta.hidden = false; pv.hidden = true;
    if (off != null) placeCaretAt(ta, off);
  }
  ta.hidden = !raw;
  pv.hidden = raw;
  if (btn){
    btn.setAttribute("aria-pressed", raw ? "true" : "false");
    btn.textContent = raw ? "Preview" : "Raw Markdown";
  }
  try { paintEditStats(); } catch(_){}
}
function readEditSave(){
  const ta = $("#re-input"); if (!ta || !curNote) return false;
  editor.value = ta.value;          // the desk's textarea stays the single source
  saveNotesStore();                 // merges other tabs, stamps updated, persists
  uniCall("schedulePush");
  uniCall("queueRender");
  RE_UNDO = [ta.value]; RE_REDO = []; RE_DIRTY = false;
  const hit = blockAtOffset(mdBlocks(ta.value), ta.selectionStart || 0);
  if (hit) READ_NAV.keep = hit.start;
  /* the section list is stale the moment the text changes, so re-derive it
     before the view repaints and let the switcher follow the caret */
  try {
    READ_SECTIONS = parseSections(ta.value, curNote && curNote.title);
    SECTION_LEVEL = READ_SECTIONS.length ? READ_SECTIONS[0].level : 0;
    SECTION_INDEX = sectionIndexOfOffset(hit ? hit.start : 0);
  } catch(_){}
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
/* ===================================================================
 * Export: one section, one note, or everything - as .md, .json or .html
 * ---------------------------------------------------------------------
 * Markdown and JSON carry the note's own source, so they come back exactly.
 * The web page carries the rendered note AND its source in a data block, so it
 * reads in any browser, plays its videos, and still imports without a loss.
 * Stored images are expanded to data URLs on the way out (an exported file must
 * never point at something only this device has) and stored again on the way in.
 * =================================================================== */
var EXPORT_SCOPE = "note";
var EXPORT_FORMAT = "md";
var IMPORT_LIMITS = { notes: 2000, folders: 500, depth: 50, bytes: 50 * 1024 * 1024 };
var EXPORT_BYTES_GUARD = 50 * 1024 * 1024;

function safeFileName(s, dflt){
  const cleaned = String(s == null ? "" : s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ").trim().slice(0, 80);
  return cleaned || dflt || "export";
}
function expandForExport(md){
  let out = String(md == null ? "" : md);
  try { out = expandRefs(out); } catch(_){}
  return out;
}
function storeAllNotes(){ return (NOTES_STORE && NOTES_STORE.notes) || []; }
/* The markdown of whatever is being exported, images included. */
function exportScopeText(scope){
  if (scope === "vault") return null;
  if (!curNote) return "";
  if (scope === "section" && READ_SECTIONS.length > 1){
    const sec = currentSection();
    if (sec) return expandForExport(sectionMarkdown(sec.index));
  }
  return expandForExport(curNote.content);
}
function exportLabel(scope){
  if (scope === "vault") return "Everything";
  if (!curNote) return "Untitled note";
  const base = String(curNote.title || "").trim() || "Untitled note";
  if (scope === "section" && READ_SECTIONS.length > 1){
    const sec = currentSection();
    if (sec && sec.text) return base + " - " + sec.text;
  }
  return base;
}
function exportWordCount(scope){
  const text = scope === "vault"
    ? storeAllNotes().reduce((sum, n) => sum + String(n.content || "").length, 0)
    : String(exportScopeText(scope) || "").length;
  const words = String(scope === "vault"
      ? storeAllNotes().map(n => n.content || "").join(" ")
      : (exportScopeText(scope) || "")).trim().split(/\s+/).filter(Boolean).length;
  return { words, chars: text };
}
/* Every note as one readable Markdown file. The marker at the top is what makes
   it importable again as the same set of notes. */
function vaultMarkdown(){
  const notes = storeAllNotes();
  const parts = notes.map(n => {
    const title = String(n.title || "").trim() || "Untitled note";
    const body = expandForExport(n.content).replace(/\s+$/, "");
    return (/^\s{0,3}#\s+/.test(body) ? body : "# " + title + "\n\n" + body);
  });
  return "<!-- gnote-vault 1 -->\n\n" + parts.join("\n\n---\n\n") + "\n";
}
function noteJsonPayload(scope){
  const text = exportScopeText(scope);
  const exported = new Date().toISOString();
  if (scope === "section" && READ_SECTIONS.length > 1){
    const sec = currentSection();
    return { app: "G/note.", kind: "note-section", version: 1, exported,
             title: exportLabel(scope), noteTitle: String(curNote.title || ""),
             section: sec ? sec.text : "", sectionIndex: sec ? sec.index : 0,
             folderId: noteFolder(curNote.id) || null, content: text };
  }
  const base = curNote ? Object.assign({}, curNote) : { title: "Untitled note", content: "" };
  base.app = "G/note."; base.kind = "note"; base.version = 1; base.exported = exported;
  base.content = text;
  base.folderId = (curNote && noteFolder(curNote.id)) || base.folderId || null;
  return base;
}
function vaultJsonPayload(){
  return { app: "G/note.", kind: "vault", version: 1, exported: new Date().toISOString(),
           notes: storeAllNotes().map(n => Object.assign({}, n, { content: expandForExport(n.content) })),
           folders: homeState().folders };
}

/* ---- the standalone web page ---- */
function exportTokenBlock(){
  /* the exported page is themed from the tokens in force right now, so it looks
     like the note the reader is looking at, and the generator itself carries no
     hard-coded colours */
  const cs = window.getComputedStyle ? window.getComputedStyle(document.documentElement) : null;
  const want = ["--bg-main", "--bg-surface", "--bg-hover", "--text-main", "--text-muted", "--text-dim",
                "--border-subtle", "--accent", "--on-accent", "--radius-card",
                "--rf-serif", "--rf-sans", "--rf-mono"];
  const lines = [];
  want.forEach(k => {
    let v = "";
    try { v = (cs.getPropertyValue(k) || "").trim(); } catch(_){}
    if (v) lines.push("  " + k + ":" + v + ";");
  });
  return lines.join("\n");
}
var EXPORT_PAGE_CSS = [
  "*{box-sizing:border-box}",
  "html{background:var(--bg-main)}",
  "body{margin:0;padding:0 20px 80px;background:var(--bg-main);color:var(--text-main);",
  "  font-family:var(--rf-serif,Georgia,serif);font-size:19px;line-height:1.7;-webkit-text-size-adjust:100%}",
  "main,.doc-head,.doc-foot{max-width:760px;margin-left:auto;margin-right:auto}",
  ".doc-head{padding:30px 0 16px;border-bottom:1px solid var(--border-subtle);font-family:var(--rf-sans,system-ui,sans-serif)}",
  ".doc-head h1{margin:0;font-size:25px;line-height:1.25;color:var(--text-main)}",
  ".doc-head p{margin:7px 0 0;font-size:12.5px;color:var(--text-dim)}",
  ".doc-body{padding-top:24px}",
  ".doc-body>:first-child{margin-top:0}",
  "h1,h2,h3,h4,h5,h6{font-family:var(--rf-sans,system-ui,sans-serif);line-height:1.28;margin:1.5em 0 .55em;color:var(--text-main)}",
  "h1{font-size:1.62em}h2{font-size:1.36em}h3{font-size:1.17em}h4{font-size:1.05em}",
  "p{margin:0 0 1.05em}",
  "a{color:var(--accent);text-decoration:underline;text-underline-offset:2px}",
  "strong{font-weight:700}",
  "blockquote{margin:1.2em 0;padding:.2em 0 .2em 1em;border-left:3px solid var(--accent);color:var(--text-muted)}",
  "ul,ol{margin:0 0 1.05em;padding-left:1.5em}li{margin:.34em 0}",
  "code{font-family:var(--rf-mono,ui-monospace,monospace);font-size:.86em;background:var(--bg-surface);",
  "  border:1px solid var(--border-subtle);border-radius:5px;padding:.12em .38em}",
  "pre{background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:12px;padding:13px;",
  "  overflow-x:auto;margin:1.2em 0}pre code{background:transparent;border:0;padding:0;font-size:1em}",
  "hr{border:0;border-top:1px solid var(--border-subtle);margin:2.4em 0}",
  "table{border-collapse:collapse;width:100%;margin:1.3em 0;font-size:.9em;display:block;overflow-x:auto}",
  "th,td{border:1px solid var(--border-subtle);padding:7px 9px;text-align:left}",
  "th{background:var(--bg-surface);font-weight:700}",
  "img{max-width:100%;height:auto;border-radius:10px;border:1px solid var(--border-subtle)}",
  "figure{margin:1.3em 0}figcaption{font-size:.82em;color:var(--text-dim);margin-top:6px;",
  "  font-family:var(--rf-sans,system-ui,sans-serif)}",
  ".katex-display{overflow-x:auto;overflow-y:hidden;padding:2px 0;margin:1.2em 0}",
  ".media-embed-wrapper{position:relative;margin:22px 0;max-width:100%}",
  '.media-embed-wrapper[data-align="center"]{margin-left:auto;margin-right:auto}',
  '.media-embed-wrapper[data-align="right"]{margin-left:auto;margin-right:0}',
  '.media-embed-wrapper[data-align="left"]{margin-left:0;margin-right:auto}',
  '.md-media[data-align="left"] img,.md-media[data-align="left"] svg{margin-left:0;margin-right:auto}',
  '.md-media[data-align="right"] img,.md-media[data-align="right"] svg{margin-left:auto;margin-right:0}',
  '.md-media[data-align="center"] img,.md-media[data-align="center"] svg{margin-left:auto;margin-right:auto}',
  '.media-embed-wrapper[data-size="small"]{width:35%}',
  '.media-embed-wrapper[data-size="medium"]{width:65%}',
  '.media-embed-wrapper[data-size="large"]{width:85%}',
  '.media-embed-wrapper[data-size="full"]{width:100%}',
  '.media-embed-wrapper[data-media-type="video"][data-size="small"]{min-width:min(280px,100%)}',
  '.media-embed-wrapper[data-media-type="video"][data-size="medium"]{min-width:min(360px,100%)}',
  '.media-embed-wrapper[data-media-type="video"][data-size="large"]{min-width:min(480px,100%)}',
  '.media-embed-wrapper[data-media-type="video"][data-size="full"]{min-width:100%}',
  '.media-embed-wrapper[data-media-type="image"][data-size="small"]{min-width:min(200px,100%)}',
  '.media-embed-wrapper[data-media-type="image"][data-size="medium"]{min-width:min(300px,100%)}',
  '.media-embed-wrapper[data-media-type="image"][data-size="large"]{min-width:min(400px,100%)}',
  '.media-embed-wrapper[data-media-type="image"][data-size="full"]{min-width:100%}',
  ".youtube-embed-wrapper{aspect-ratio:16/9;border-radius:1rem;overflow:hidden;background:var(--bg-surface);",
  "  border:1px solid var(--border-subtle)}",
  ".youtube-embed-wrapper iframe{position:absolute;inset:0;width:100%;height:100%;border:0;display:block}",
  ".image-embed-wrapper img{display:block;width:100%;height:auto;border-radius:var(--radius-card,12px)}",
  ".yt-print-card{display:none}",
  ".doc-foot{padding:26px 0 0;margin-top:34px;border-top:1px solid var(--border-subtle);",
  "  font-size:11.5px;color:var(--text-dim);font-family:var(--rf-sans,system-ui,sans-serif)}",
  "@media print{body{padding:0;font-size:11.5pt}.doc-head,.doc-foot{border:0}",
  "  .youtube-embed-wrapper{display:none}.yt-print-card{display:block;font-size:9.5pt;color:var(--text-main)}",
  "  .yt-print-card b{display:block;font-size:10pt;margin-bottom:2px}",
  "  .yt-print-card .yt-print-url{word-break:break-all;color:var(--text-muted)}",
  "  .yt-print-card .yt-print-note{display:block;margin-top:3px;color:var(--text-dim);font-size:8.5pt}}",
].join("\n");

/* Render markdown the way the reading view does, then lift the HTML out. The
   stage lives inside .read-view so it is treated as a reading surface and gets
   real players; everything interactive is stripped before it is serialised. */
function renderForExport(markdown){
  const host = $("#view-read") || document.body;
  const stage = document.createElement("div");
  stage.className = "read-page export-stage";
  stage.setAttribute("hidden", "");
  host.appendChild(stage);
  let html = "";
  try {
    const node = readMarkdownToNode(String(markdown == null ? "" : markdown));
    while (node.firstChild) stage.appendChild(node.firstChild);
    try { postProcess(stage, String(markdown || "")); } catch(_){}
    stage.querySelectorAll(".media-adjust-trigger,[data-pop-for],button,.active-media-selected").forEach(el => {
      try { el.remove(); } catch(_){}
    });
    stage.querySelectorAll("*").forEach(el => {
      ["data-blk-start", "data-blk-end", "data-blk-line", "data-src-line", "data-src-ref"].forEach(a => {
        try { el.removeAttribute(a); } catch(_){}
      });
      el.classList.remove("rd-flash");
    });
    stage.removeAttribute("hidden");
    html = stage.innerHTML;
  } finally { try { stage.remove(); } catch(_){} }
  return html;
}
async function katexCssForExport(){
  try {
    const res = await fetch("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css", { cache: "force-cache" });
    if (!res || !res.ok) return null;
    const css = await res.text();
    /* the vendored sheet points at fonts beside it; an exported page has no
       vendor folder, so the faces come from the same release on a CDN */
    return css.replace(/url\(fonts\//g, "url(https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/fonts/");
  } catch(_){ return null; }
}
async function htmlExportDocument(opts){
  const o = opts || {};
  const exported = o.exported || new Date().toISOString();
  const title = String(o.title || "Untitled note");
  const katex = await katexCssForExport();
  const mathCss = katex ? "<style>\n" + katex + "\n</style>"
    : '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">';
  const bodyHtml = o.bodyHtml != null ? o.bodyHtml : renderForExport(o.markdown);
  const source = JSON.stringify({
    app: "G/note.", kind: o.kind || "note-html", version: 1, exported,
    title, noteId: o.noteId || null, scope: o.scope || "note",
    markdown: o.markdown != null ? o.markdown : null,
    notes: o.notes || null, folders: o.folders || null,
  }).replace(/</g, "\\u003c");
  const when = exported.replace("T", " ").slice(0, 16) + " UTC";
  return "<!doctype html>\n" +
    '<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
    '<meta name="generator" content="G/note.">\n' +
    "<title>" + escHtml(title) + "</title>\n" +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    "style-src 'unsafe-inline' https://cdn.jsdelivr.net; " +
    "img-src data: blob: https:; media-src https: blob:; " +
    'frame-src https://www.youtube-nocookie.com; font-src https://cdn.jsdelivr.net; ' +
    "connect-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'\">\n" +
    "<style>\n:root{\n" + exportTokenBlock() + "\n}\n" + EXPORT_PAGE_CSS + "\n</style>\n" +
    mathCss + "\n</head>\n<body>\n" +
    '<header class="doc-head"><h1>' + escHtml(title) + "</h1>" +
    "<p>Exported from G/note. on " + escHtml(when) + " &middot; " + escHtml(String(o.scopeLabel || "whole note")) + "</p></header>\n" +
    '<main class="doc-body">\n' + bodyHtml + "\n</main>\n" +
    '<footer class="doc-foot">This page keeps the note\'s own source in the data block below, so it can be ' +
    "imported straight back into G/note. without losing anything.</footer>\n" +
    '<script type="application/json" id="gnote-source">' + source + "<" + "/script>\n" +
    "</body>\n</html>\n";
}
/* One entry point: scope x format -> { name, mime, text } or { error }. */
async function buildExport(scope, format){
  const sc = ["section", "note", "vault"].indexOf(scope) >= 0 ? scope : "note";
  const fmt = ["md", "json", "html"].indexOf(format) >= 0 ? format : "md";
  if (sc !== "vault" && !curNote) return { error: "Open a note first." };
  if (sc === "vault" && !storeAllNotes().length) return { error: "There is nothing to export yet." };
  if (sc === "section" && READ_SECTIONS.length < 2){
    /* a note with no split headings has one section: exporting it is exporting
       the note, and the reader is told so instead of getting an empty file */
    return { error: "This note has no sections yet. Add a heading with # to split it." };
  }
  const exported = new Date().toISOString();
  const label = exportLabel(sc);
  if (sc === "vault"){
    if (fmt === "md"){
      const text = vaultMarkdown();
      return { name: "gnote-vault.md", mime: "text/markdown", text, scope: sc, format: fmt, label: "Everything" };
    }
    if (fmt === "json"){
      const payload = vaultJsonPayload();
      return { name: "gnote-vault.json", mime: "application/json",
               text: JSON.stringify(payload, null, 2), scope: sc, format: fmt, label: "Everything" };
    }
    const notes = storeAllNotes();
    const combined = notes.map(n => {
      const t = String(n.title || "").trim() || "Untitled note";
      const body = expandForExport(n.content);
      return (/^\s{0,3}#\s+/.test(body) ? body : "# " + t + "\n\n" + body);
    }).join("\n\n---\n\n");
    const html = await htmlExportDocument({
      title: "G/note. library", kind: "vault-html", scope: "vault", scopeLabel: notes.length + " notes",
      exported, markdown: combined,
      notes: notes.map(n => Object.assign({}, n, { content: expandForExport(n.content) })),
      folders: homeState().folders,
    });
    return { name: "gnote-vault.html", mime: "text/html", text: html, scope: sc, format: fmt, label: "Everything" };
  }
  const text = exportScopeText(sc);
  const base = safeFileName(label, sc === "section" ? "section" : "note");
  if (fmt === "md") return { name: base + ".md", mime: "text/markdown", text, scope: sc, format: fmt, label };
  if (fmt === "json"){
    const payload = noteJsonPayload(sc);
    return { name: base + ".json", mime: "application/json",
             text: JSON.stringify(payload, null, 2), scope: sc, format: fmt, label };
  }
  const html = await htmlExportDocument({
    title: label, kind: sc === "section" ? "section-html" : "note-html", scope: sc,
    scopeLabel: sc === "section" ? "one section" : "whole note",
    exported, markdown: text, noteId: curNote ? curNote.id : null,
  });
  return { name: base + ".html", mime: "text/html", text: html, scope: sc, format: fmt, label };
}
async function runExport(scope, format){
  const built = await buildExport(scope, format);
  if (built.error){ try { toast(built.error); } catch(_){} return false; }
  if (built.text.length > EXPORT_BYTES_GUARD){
    try { toast("That export is over 50 MB, so images stay as internal references."); } catch(_){}
  }
  const ok = downloadText(built.text, built.name, built.mime);
  if (ok){
    const wc = exportWordCount(scope);
    try { toast("Exported " + built.label + " as " + built.name + " (" + wc.words.toLocaleString() + " words)"); } catch(_){}
  } else { try { toast("The browser blocked that download."); } catch(_){} }
  return ok;
}
/* the three shortcuts that existed before the dialog keep working */
function exportVault(){ return downloadText(JSON.stringify(vaultJsonPayload(), null, 2), "gnote-vault.json", "application/json"); }
function exportNoteMd(){
  if (!curNote) return false;
  return downloadText(expandForExport(curNote.content), safeFileName(curNote.title, "note") + ".md", "text/markdown");
}
function exportNoteJson(){
  if (!curNote) return false;
  return downloadText(JSON.stringify(noteJsonPayload("note"), null, 2),
                      safeFileName(curNote.title, "note") + ".json", "application/json");
}
function paintExportPop(){
  const hint = $("#ex-hint"), nm = $("#ex-scope-name");
  const secBtn = document.querySelector('#ex-scope [data-ex-scope="section"]');
  if (nm) nm.textContent = READ_SECTIONS.length > 1
    ? (currentSection() ? currentSection().text.slice(0, 34) : "This section")
    : "No sections yet";
  if (secBtn) secBtn.disabled = READ_SECTIONS.length < 2;
  if (EXPORT_SCOPE === "section" && READ_SECTIONS.length < 2) EXPORT_SCOPE = "note";
  document.querySelectorAll("#ex-scope [data-ex-scope]").forEach(b =>
    b.setAttribute("aria-checked", b.dataset.exScope === EXPORT_SCOPE ? "true" : "false"));
  document.querySelectorAll("#ex-format [data-ex-format]").forEach(b =>
    b.setAttribute("aria-checked", b.dataset.exFormat === EXPORT_FORMAT ? "true" : "false"));
  if (!hint) return;
  const wc = exportWordCount(EXPORT_SCOPE);
  const ext = EXPORT_FORMAT === "md" ? ".md" : EXPORT_FORMAT === "json" ? ".json" : ".html";
  const nNotes = storeAllNotes().length, nFolders = homeState().folders.length;
  const what = EXPORT_SCOPE === "vault"
    ? nNotes + (nNotes === 1 ? " note" : " notes") + " and " +
      nFolders + (nFolders === 1 ? " folder" : " folders")
    : exportLabel(EXPORT_SCOPE);
  hint.textContent = what + " - " + wc.words.toLocaleString() + " words, about " +
    Math.max(1, Math.round(wc.chars / 1024)) + " KB - written as " +
    safeFileName(EXPORT_SCOPE === "vault" ? "gnote-vault" : what, "export") + ext;
  try { paintDriveRow(); } catch(_){}
}
function wireExportPop(){
  const scope = $("#ex-scope"), fmt = $("#ex-format"), go = $("#ex-go");
  if (scope && !scope.dataset.popWired){
    scope.dataset.popWired = "1";
    scope.addEventListener("click", ev => {
      const b = ev.target && ev.target.closest ? ev.target.closest("[data-ex-scope]") : null;
      if (!b || b.disabled) return;
      EXPORT_SCOPE = b.dataset.exScope; paintExportPop();
    });
  }
  if (fmt && !fmt.dataset.popWired){
    fmt.dataset.popWired = "1";
    fmt.addEventListener("click", ev => {
      const b = ev.target && ev.target.closest ? ev.target.closest("[data-ex-format]") : null;
      if (!b) return;
      EXPORT_FORMAT = b.dataset.exFormat; paintExportPop();
    });
  }
  if (go && !go.dataset.popWired){
    go.dataset.popWired = "1";
    go.addEventListener("click", async () => {
      const sc = EXPORT_SCOPE, fm = EXPORT_FORMAT;
      try { popClose("export-pop"); } catch(_){}
      await runExport(sc, fm);
    });
  }
  const drive = $("#ex-drive");
  if (drive && !drive.dataset.popWired){
    drive.dataset.popWired = "1";
    drive.addEventListener("click", () => {
      if (!DRIVE.clientId){ openDriveDlg(); return; }
      const sc = EXPORT_SCOPE, fm = EXPORT_FORMAT;
      runDriveExport(sc, fm);                 // the popover stays open: it reports what happened
    });
  }
}

/* ===================================================================
 * Google Drive: save the export you just chose straight into your Drive
 * ---------------------------------------------------------------------
 * Deliberately independent of the note-sync account. Notes sync to the app's own
 * Supabase project; Drive is the reader's own storage, so it uses Google's own
 * OAuth with the narrowest scope that works - drive.file, which can create a file
 * and then see only the files this client created. Nothing is stored here except
 * the owner's client ID (a public identifier): the access token lives in memory
 * for its hour and is never written to localStorage.
 * Setup is one paste of a client ID, because a static site cannot hold a secret
 * and Google requires the origin to be listed on the client.
 * =================================================================== */
const LS_DRIVE = "cs-studio:gdrive:v1";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GIS_SRC = "https://accounts.google.com/gsi/client";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart";
let DRIVE = { clientId: "", token: "", expires: 0, last: null };
let gisLoad = null;
function loadDriveCfg(){
  try {
    const raw = JSON.parse(lsGet(LS_DRIVE) || "null");
    DRIVE.clientId = raw && typeof raw.clientId === "string" ? raw.clientId.trim() : "";
  } catch(_){ DRIVE.clientId = ""; }
  return DRIVE.clientId;
}
function saveDriveCfg(){
  try { lsSet(LS_DRIVE, JSON.stringify({ clientId: DRIVE.clientId }), false); } catch(_){}
}
function driveConnected(){
  return !!(DRIVE.token && Date.now() < DRIVE.expires - 30000);
}
function loadGis(){
  if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve(true);
  if (gisLoad) return gisLoad;
  gisLoad = new Promise((resolve, reject) => {
    let done = false;
    const ok = () => !!(window.google && window.google.accounts && window.google.accounts.oauth2);
    const s = document.createElement("script");
    s.src = GIS_SRC; s.async = true;
    s.onload = () => { done = true; ok() ? resolve(true) : reject(new Error("gis unavailable")); };
    s.onerror = () => { done = true; gisLoad = null; reject(new Error("gis script failed to load")); };
    document.head.appendChild(s);
    setTimeout(() => {
      if (done) return;
      if (ok()){ resolve(true); return; }
      gisLoad = null; reject(new Error("gis timeout"));
    }, 12000);
  });
  return gisLoad;
}
/* One call to Google's token client. `consent` forces the account chooser, which
   is what a silent renewal that came back "interaction_required" needs. */
function driveRequestToken(consent){
  return new Promise((resolve, reject) => {
    try {
      const tc = window.google.accounts.oauth2.initTokenClient({
        client_id: DRIVE.clientId,
        scope: DRIVE_SCOPE,
        callback: resp => {
          if (resp && resp.access_token){
            DRIVE.token = String(resp.access_token);
            DRIVE.expires = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
            resolve(DRIVE.token);
          } else reject(new Error((resp && resp.error) || "access_denied"));
        },
        error_callback: err => reject(new Error((err && err.type) || "popup_failed")),
      });
      tc.requestAccessToken({ prompt: consent ? "consent" : "" });
    } catch(e){ reject(e); }
  });
}
async function driveEnsureToken(){
  if (driveConnected()) return true;
  await loadGis();
  try { return await driveRequestToken(false); }
  catch(e){
    /* an expired session is not a failure - ask once, properly */
    if (/interaction_required|access_denied|invalid_request/i.test(String((e && e.message) || e)))
      return await driveRequestToken(true);
    throw e;
  }
}
function driveHttpError(status, body){
  const why = body && body.error ? (body.error.message || body.error.status || "") : "";
  const e = new Error(status + (why ? " " + why : ""));
  e.status = status;
  return e;
}
/* The multipart body Drive's upload endpoint expects: a JSON part with the name
   and type, then the file itself. Built as text so it works in every browser. */
function driveMultipart(name, mime, text){
  const boundary = "gnote" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const meta = JSON.stringify({ name: String(name).slice(0, 200), mimeType: mime || "text/plain" });
  const body = "--" + boundary + "\r\n" +
    "Content-Type: application/json; charset=UTF-8\r\n\r\n" + meta + "\r\n" +
    "--" + boundary + "\r\n" +
    "Content-Type: " + (mime || "text/plain") + "\r\n\r\n" + text + "\r\n" +
    "--" + boundary + "--";
  return { boundary, body };
}
async function driveSave(name, mime, text){
  const { boundary, body } = driveMultipart(name, mime, text);
  let r;
  try {
    r = await fetch(DRIVE_UPLOAD, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + DRIVE.token,
        "Content-Type": "multipart/related; boundary=" + boundary,
      },
      body,
    });
  } catch(e){ throw new Error("Failed to fetch"); }
  let json = null;
  try { json = await r.json(); } catch(_){ json = null; }
  if (!r.ok || !json || json.error) throw driveHttpError(r.status || 0, json);
  return {
    id: String(json.id || ""),
    name: String(json.name || name),
    link: String(json.webViewLink || (json.id ? "https://drive.google.com/file/d/" + json.id + "/view" : "")),
  };
}
function friendlyDriveError(e){
  const m = String((e && (e.message || e)) || "");
  if (/popup_closed|user_logged_out/i.test(m)) return "Google sign-in was closed. Nothing was saved.";
  if (/access_denied/i.test(m)) return "Google sign-in was declined. Nothing was saved.";
  if (/popup_failed|interaction_required|gis|Failed to fetch|NetworkError/i.test(m))
    return "Google could not be reached for sign-in. Allow pop-ups, check the connection, then try again.";
  if (/origin_mismatch/i.test(m))
    return "This address is not on the client ID's authorised origins. Add " + location.origin + " in the Google Cloud console.";
  if (/invalid_client|unauthorized_client/i.test(m))
    return "Google did not accept that client ID. Check it is a Web application client for this project.";
  if (/^401|invalid_credentials|Invalid Credentials/i.test(m))
    return "The Drive permission expired. Choose Save to Google Drive again to renew it.";
  if (/^403|accessNotConfigured|Daily Limit/i.test(m))
    return "Drive refused the save. The Google Drive API must be enabled for that client ID's project.";
  if (/^404/i.test(m)) return "Drive's upload address was not found.";
  if (/^413/i.test(m)) return "That export is too large for a single Drive upload.";
  if (/^5\d\d/i.test(m)) return "Google Drive is having a moment. Try again in a minute.";
  return m || "Drive could not save that file.";
}
/* Errors go where the reader is looking: the setup card when it is open,
   otherwise the export popover's own status line. */
function driveNote(msg){
  const err = $("#drive-err");
  if (popIsOpen("drivedlg") && err){
    err.textContent = msg || "";
    err.hidden = !msg;
    return;
  }
  const hint = $("#ex-hint");
  if (hint && msg) hint.textContent = msg;
}
function driveButtonLabel(){
  return DRIVE.clientId ? "Save to Google Drive" : "Set up Google Drive";
}
function paintDriveRow(){
  const btn = $("#ex-drive");
  if (btn && !btn.disabled) btn.textContent = driveButtonLabel();
  const link = $("#ex-drive-link");
  if (!link) return;
  const last = DRIVE.last;
  if (!last || !last.link){ link.hidden = true; return; }
  link.hidden = false;
  link.href = last.link;
  link.textContent = "Open " + last.name + " in Google Drive";
}
async function runDriveExport(scope, format){
  const btn = $("#ex-drive");
  if (!DRIVE.clientId){ openDriveDlg(); return false; }
  if (btn) btn.disabled = true;
  try {
    const built = await buildExport(scope, format);
    if (built.error){ driveNote(built.error); try { toast(built.error); } catch(_){} return false; }
    if (btn) btn.textContent = "Connecting\u2026";
    try { await driveEnsureToken(); }
    catch(e){ driveNote(friendlyDriveError(e)); return false; }
    if (btn) btn.textContent = "Saving\u2026";
    let file = null;
    try { file = await driveSave(built.name, built.mime, built.text); }
    catch(e){
      /* exactly one silent retry: an hour-old token expires mid-session */
      DRIVE.token = ""; DRIVE.expires = 0;
      try {
        await driveEnsureToken();
        file = await driveSave(built.name, built.mime, built.text);
      } catch(e2){ driveNote(friendlyDriveError(e2)); return false; }
    }
    DRIVE.last = { name: file.name, link: file.link, at: Date.now() };
    paintDriveRow();
    driveNote("");
    const hint = $("#ex-hint");
    if (hint) hint.textContent = "Saved " + built.label + " to Google Drive as " + file.name + ".";
    try { toast("Saved to Google Drive as " + file.name + "."); } catch(_){}
    return true;
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = driveButtonLabel(); }
  }
}
function validClientId(v){
  return /^[0-9a-zA-Z-]+\.apps\.googleusercontent\.com$/.test(String(v || "").trim());
}
function wireDriveDlg(){
  const dlg = $("#drivedlg");
  if (!dlg || dlg.dataset.wired) return;
  dlg.dataset.wired = "1";
  const input = $("#drive-client"), save = $("#drive-save"), close = $("#drive-close"),
        forget = $("#drive-forget"), origin = $("#drive-origin");
  if (origin) origin.textContent = location.origin;
  if (close) close.addEventListener("click", () => { popClose("drivedlg"); driveNote(""); });
  if (forget) forget.addEventListener("click", () => {
    DRIVE.clientId = ""; DRIVE.token = ""; DRIVE.expires = 0;
    saveDriveCfg();
    if (input) input.value = "";
    paintDriveRow();
    const who = $("#drive-who"); if (who){ who.hidden = true; who.textContent = ""; }
    forget.hidden = true;
    driveNote("");
    try { toast("Google Drive is no longer set up on this browser."); } catch(_){}
  });
  if (save) save.addEventListener("click", async () => {
    const v = input ? String(input.value || "").trim() : "";
    if (!v){ driveNote("Paste the client ID from the Google Cloud console."); return; }
    if (!validClientId(v)){
      driveNote("That does not look like a client ID. It ends in .apps.googleusercontent.com.");
      return;
    }
    DRIVE.clientId = v;
    saveDriveCfg();
    paintDriveRow();
    save.disabled = true; save.textContent = "Connecting\u2026";
    try {
      await driveEnsureToken();
      driveNote("");
      popClose("drivedlg");
      try { toast("Google Drive is connected. Exports can now be saved there."); } catch(_){}
    } catch(e){
      driveNote(friendlyDriveError(e));
      /* the client ID is kept: the paste was right, the connection was not */
    } finally {
      save.disabled = false; save.textContent = "Save and connect";
      paintDriveRow();
    }
  });
}
function openDriveDlg(lede){
  wireDriveDlg();
  const input = $("#drive-client"), forget = $("#drive-forget"), who = $("#drive-who"),
        origin = $("#drive-origin"), l = $("#drive-lede");
  if (origin) origin.textContent = location.origin;
  if (input) input.value = DRIVE.clientId || "";
  if (forget) forget.hidden = !DRIVE.clientId;
  if (l && lede) l.textContent = lede;
  if (who){
    if (DRIVE.clientId){
      who.hidden = false;
      who.textContent = driveConnected()
        ? "Connected for this hour. Saving an export renews the permission automatically."
        : "Client ID saved. The next save asks Google to sign you in.";
    } else { who.hidden = true; who.textContent = ""; }
  }
  driveNote("");
  popOpen("drivedlg");
  try { if (input && input.focus) input.focus(); } catch(_){}
}

/* ===================================================================
 * Import: .md, .json and .html all come back as working notes
 * ---------------------------------------------------------------------
 * Nothing is written until the whole file has been planned: it is parsed,
 * checked against the limits, and its ids are remapped, so a bad or hostile file
 * cannot half-land in the library. Uni.note's own vault (notes made of stored
 * sections) folds back into the single markdown string this app keeps.
 * =================================================================== */
function uidFor(prefix){
  return String(prefix) + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
function sectionsToMarkdown(note){
  const secs = Array.isArray(note && note.sections)
    ? note.sections.filter(x => x && typeof x === "object") : [];
  if (!secs.length) return String(note && note.content != null ? note.content
                                : (note && note.markdown != null ? note.markdown : ""));
  return secs.map(sec => {
    const title = String(sec.title || "").trim();
    const body = String(sec.content == null ? "" : sec.content).replace(/^\s+|\s+$/g, "");
    return (title ? "## " + title + "\n\n" : "") + body;
  }).join("\n\n").replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/g, "");
}
/* A web page we did not export ourselves: keep the structure that carries
   meaning and drop the rest. The result is ordinary editable markdown. */
function htmlInlineMarkdown(node){
  const out = [];
  Array.from(node.childNodes).forEach(kid => {
    if (kid.nodeType === 3){ out.push(kid.nodeValue.replace(/\s+/g, " ")); return; }
    if (kid.nodeType !== 1) return;
    const tag = kid.tagName.toLowerCase();
    if (tag === "br"){ out.push("  \n"); return; }
    if (tag === "script" || tag === "style" || tag === "noscript") return;
    const inner = htmlInlineMarkdown(kid);
    if (tag === "strong" || tag === "b") out.push(inner.trim() ? "**" + inner.trim() + "**" : inner);
    else if (tag === "em" || tag === "i") out.push(inner.trim() ? "*" + inner.trim() + "*" : inner);
    else if (tag === "code") out.push("`" + inner.replace(/\s+/g, " ").trim() + "`");
    else if (tag === "del" || tag === "s") out.push("~~" + inner.trim() + "~~");
    else if (tag === "u") out.push("<u>" + inner + "</u>");
    else if (tag === "a"){
      const href = kid.getAttribute("href") || "";
      out.push(href && !href.startsWith("#") ? "[" + (inner.trim() || href) + "](" + href + ")" : inner);
    } else if (tag === "img"){
      const src = kid.getAttribute("src") || "";
      if (src) out.push("![" + (kid.getAttribute("alt") || "") + "](" + src + ")");
    } else if (tag === "iframe"){
      const src = kid.getAttribute("src") || "";
      const id = /\/embed\/([\w-]{11})/.exec(src);
      const st = /[?&]start=(\d+)/.exec(src);
      /* a player becomes the link form this app writes, start time included */
      if (id) out.push("[youtube](https://www.youtube.com/watch?v=" + id[1] +
                       (st ? "?t=" + st[1] + "s" : "") + ")");
      else if (src) out.push("[" + src + "](" + src + ")");
    } else out.push(inner);
  });
  return out.join("");
}
function htmlToMarkdown(root){
  if (!root) return "";
  const blocks = [];
  const walk = node => {
    Array.from(node.children).forEach(el => {
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)){
        blocks.push("#".repeat(Number(tag.slice(1))) + " " + htmlInlineMarkdown(el).trim());
      } else if (tag === "p"){
        const text = htmlInlineMarkdown(el).trim();
        if (text) blocks.push(text);
      } else if (tag === "ul" || tag === "ol"){
        Array.from(el.children).forEach((li, i) => {
          if (li.tagName.toLowerCase() !== "li") return;
          blocks.push((tag === "ol" ? (i + 1) + ". " : "- ") + htmlInlineMarkdown(li).trim());
        });
      } else if (tag === "pre"){
        blocks.push("```\n" + el.textContent.replace(/\n+$/, "") + "\n```");
      } else if (tag === "blockquote"){
        blocks.push(htmlToMarkdown(el).split("\n").map(l => "> " + l).join("\n"));
      } else if (tag === "hr"){ blocks.push("---");
      } else if (tag === "table"){
        const rows = Array.from(el.querySelectorAll("tr"));
        rows.forEach((tr, r) => {
          const cells = Array.from(tr.querySelectorAll("th,td")).map(c => htmlInlineMarkdown(c).trim());
          blocks.push("| " + cells.join(" | ") + " |");
          if (r === 0) blocks.push("|" + cells.map(() => " --- |").join(""));
        });
      } else if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template"){
        return;                                  // a foreign page's code is not content
      } else if (tag === "iframe"){
        /* a player on someone else's page becomes the link form this app writes,
           so it plays again once it is back here */
        const src = el.getAttribute("src") || "";
        const id = /\/embed\/([\w-]{11})/.exec(src);
        const st = /[?&](?:t|start)=(\d+)/.exec(src);
        if (id) blocks.push("[youtube](https://www.youtube.com/watch?v=" + id[1] + (st ? "?t=" + st[1] + "s" : "") + ")");
        else if (src) blocks.push("[" + src + "](" + src + ")");
      } else if (tag === "img"){
        const src = el.getAttribute("src") || "";
        if (src) blocks.push("![" + (el.getAttribute("alt") || "") + "](" + src + ")");
      } else if (tag === "figure" || tag === "div" || tag === "section" || tag === "article" || tag === "main"){
        const own = Array.from(el.children);
        if (own.length) walk(el);
        else { const t = htmlInlineMarkdown(el).trim(); if (t) blocks.push(t); }
      } else {
        const t = htmlInlineMarkdown(el).trim();
        if (t) blocks.push(t);
      }
    });
  };
  walk(root);
  return blocks.join("\n\n").replace(/\n{3,}/g, "\n\n");
}
function importTitleFrom(text, fallback){
  const h = /^\s{0,3}#\s+(.+)$/m.exec(String(text || ""));
  const t = (h ? h[1] : "").replace(/\s+#*\s*$/, "").trim();
  return (t || String(fallback || "")).slice(0, 120) || "Imported note";
}
function planImport(text, fileName){
  const plan = { ok: false, kind: "", notes: [], folders: [], errors: [], warnings: [] };
  const raw = String(text == null ? "" : text);
  const stem = String(fileName || "").replace(/\.[^.]+$/, "").trim() || "Imported note";
  const ext = ((/\.([a-z0-9]+)$/i.exec(String(fileName || "")) || [, ""])[1] || "").toLowerCase();
  if (!raw.trim()){ plan.errors.push("That file is empty."); return plan; }
  if (raw.length > IMPORT_LIMITS.bytes){
    plan.errors.push("That file is bigger than 50 MB."); return plan;
  }

  /* ---- a web page ---- */
  if (ext === "html" || ext === "htm" || /^\s*<!doctype html/i.test(raw) || /^\s*<html[\s>]/i.test(raw)){
    let doc = null;
    try { doc = new DOMParser().parseFromString(raw, "text/html"); } catch(e){ doc = null; }
    if (!doc){ plan.errors.push("That HTML could not be read."); return plan; }
    const block = doc.getElementById("gnote-source");
    if (block){
      let payload = null;
      try { payload = JSON.parse(String(block.textContent || "").replace(/\\u003c/g, "<")); } catch(e){ payload = null; }
      if (payload) return planFromPayload(payload, plan, stem);
      plan.warnings.push("Its embedded source could not be read, so the page was converted instead.");
    }
    plan.kind = "html";
    const t = doc.querySelector("title");
    const main = doc.querySelector(".doc-body") || doc.body;
    const content = htmlToMarkdown(main);
    if (!content.trim()){ plan.errors.push("That page has no text in it."); return plan; }
    plan.notes.push({ title: importTitleFrom(content, (t && t.textContent || stem).trim() || stem), content });
    plan.ok = true;
    return plan;
  }

  /* ---- JSON ---- */
  if (ext === "json" || /^\s*[[{]/.test(raw)){
    let payload = null;
    try { payload = JSON.parse(raw); } catch(e){
      if (ext === "json"){ plan.errors.push("That is not valid JSON."); return plan; }
      payload = null;   // a markdown file is allowed to start with a brace
    }
    if (payload != null) return planFromPayload(payload, plan, stem);
  }

  /* ---- markdown or plain text ---- */
  plan.kind = "markdown";
  if (/^\s*<!--\s*gnote-vault\s+1\s*-->/.test(raw)){
    plan.kind = "vault";
    const body = raw.replace(/^\s*<!--\s*gnote-vault\s+1\s*-->\s*/, "");
    body.split(/\n\s*---\s*\n/).forEach(part => {
      const text = part.replace(/^\s+|\s+$/g, "");
      if (!text) return;
      const h = /^\s{0,3}#\s+(.+)$/m.exec(text);
      const title = h ? h[1].replace(/\s+#*\s*$/, "").trim() : stem;
      const content = h ? (text.slice(0, h.index) + text.slice(h.index + h[0].length)).replace(/^\s+/, "") : text;
      plan.notes.push({ title: (title || stem).slice(0, 120), content: content.replace(/\s+$/, "") });
    });
    if (!plan.notes.length) plan.errors.push("That vault file has no notes in it.");
    plan.ok = plan.notes.length > 0;
    return plan;
  }
  plan.notes.push({ title: importTitleFrom(raw, stem), content: raw.replace(/\s+$/, "") });
  plan.ok = true;
  return plan;
}
function planFromPayload(payload, plan, stem){
  const p = payload && typeof payload === "object" ? payload : null;
  if (!p){ plan.errors.push("That file does not contain a note."); return plan; }
  const list = Array.isArray(p) ? p
    : Array.isArray(p.notes) ? p.notes
    : (p.note && typeof p.note === "object") ? [p.note]
    : (p.title != null || p.content != null || p.sections != null || p.markdown != null) ? [p]
    : null;
  if (!list){ plan.errors.push("No notes were found in that file."); return plan; }
  if (!list.length){ plan.errors.push("That file has no notes in it."); return plan; }
  if (list.length > IMPORT_LIMITS.notes){
    plan.errors.push("That file has more than " + IMPORT_LIMITS.notes + " notes."); return plan;
  }
  const rawFolders = Array.isArray(p.folders) ? p.folders.filter(f => f && typeof f === "object") : [];
  if (rawFolders.length > IMPORT_LIMITS.folders){
    plan.errors.push("That file has more than " + IMPORT_LIMITS.folders + " folders."); return plan;
  }
  plan.kind = (rawFolders.length || list.length > 1) ? "vault" : "note";

  /* folders first: new ids, and a depth/cycle guard so a folder can never end
     up inside itself */
  const bySource = Object.create(null);
  rawFolders.forEach(f => {
    const sid = f.id != null ? String(f.id) : "";
    if (!sid || bySource[sid]){ if (sid) plan.warnings.push("A duplicate folder id was skipped."); return; }
    bySource[sid] = { id: uidFor("fld"), name: String(f.name || "Folder").trim().slice(0, 80) || "Folder",
                      parentId: null, sourceId: sid,
                      sourceParent: f.parentId == null ? null : String(f.parentId) };
  });
  Object.keys(bySource).forEach(sid => {
    const f = bySource[sid];
    if (f.sourceParent == null || !bySource[f.sourceParent]){ return; }
    /* walk up: a cycle or a chain deeper than the limit is cut at the root */
    let cur = f.sourceParent, depth = 1, seen = Object.create(null);
    seen[sid] = true;
    while (cur != null && bySource[cur]){
      if (seen[cur] || depth > IMPORT_LIMITS.depth){
        f.sourceParent = null;
        plan.warnings.push("A folder loop was cut, so some folders landed at the top level.");
        return;
      }
      seen[cur] = true;
      cur = bySource[cur].sourceParent;
      depth++;
    }
    f.parentId = f.sourceParent != null && bySource[f.sourceParent] ? bySource[f.sourceParent].id : null;
  });
  plan.folders = Object.keys(bySource).map(k => bySource[k]);

  list.forEach(n => {
    if (!n || typeof n !== "object") return;
    let content = "";
    if (typeof n.markdown === "string") content = n.markdown;
    else if (Array.isArray(n.sections)) content = sectionsToMarkdown(n);
    else content = String(n.content == null ? "" : n.content);
    if (typeof content !== "string") content = "";
    const title = String(n.title || "").trim().slice(0, 120) || importTitleFrom(content, stem);
    const srcFolder = n.folderId != null ? String(n.folderId) : null;
    const folder = srcFolder && bySource[srcFolder] ? bySource[srcFolder].id : null;
    plan.notes.push({ id: uidFor("note"), title, content: content.replace(/\s+$/, ""),
                      folderId: folder, isImported: true });
  });
  if (!plan.notes.length) plan.errors.push("No notes were found in that file.");
  plan.ok = plan.notes.length > 0;
  return plan;
}
/* Commit a plan. Notes are added to the library, folders to Home, and the first
   note opens in the editor so the reader sees what arrived. */
/* Where imported notes land. A file that carries its own folders decides for
   itself; anything without one goes into the folder Home is showing, exactly as
   "New note" already does. Without that rule an import done from inside a folder
   looks like it did nothing: the note is filed at the top level, and the list on
   screen is filtered to the folder you are standing in. */
function importDestination(opts){
  const o = opts || {};
  let wanted = o.folderId;
  if (wanted === undefined || wanted === null){
    /* the folder Home is showing - but only while Home is really on screen.
       homeFolderFilter outlives the view, so without this a desk import lands in
       whatever folder was last visited on Home, which looks like the app filing
       notes behind the reader's back. */
    try { wanted = homeIsOpen() ? (homeFolderFilter || "") : ""; } catch(_){ wanted = ""; }
  }
  const id = String(wanted || "");
  if (!id) return "";
  try { return folderById(id) ? id : ""; } catch(_){ return ""; }
}
async function applyImport(plan, opts){
  if (!plan || !plan.ok || !plan.notes.length) return false;
  if (!NOTES_STORE) NOTES_STORE = { v: 1, current: "", notes: [] };
  /* stored images: an imported data URL becomes a stored tag, exactly as a paste
     does, so the file stays inside the storage budget */
  for (const n of plan.notes){
    try { n.content = await extractInlineImages(String(n.content || "")); } catch(_){}
  }
  const dest = importDestination(opts);
  const st = homeState();
  /* every imported folder gets its own order value: one shared value left them
     tied, so their sequence in the tree depended on nothing at all */
  let nextOrder = st.folders.length ? Math.max.apply(null, st.folders.map(x => x.order || 0)) + 1 : 0;
  const addedFolders = (plan.folders || []).map(f => ({ id: f.id, name: f.name,
    /* an imported tree keeps its own shape; only its roots join the folder here */
    parentId: f.parentId || dest || null, order: nextOrder++ }));
  if (addedFolders.length) saveHome({ folders: st.folders.concat(addedFolders) });
  const now = Date.now();
  const made = plan.notes.map((n, i) => ({
    id: n.id, title: n.title, content: n.content,
    created: now + i, updated: now + i, isImported: true,
  }));
  NOTES_STORE.notes = NOTES_STORE.notes.concat(made);
  const folderOf = Object.assign({}, homeState().folderOf);
  plan.notes.forEach(n => { const fid = n.folderId || dest; if (fid) folderOf[n.id] = fid; });
  saveHome({ folderOf });
  saveNotesStore();
  const first = made[0];
  /* Stay on Home when the import was aimed at a folder: opening the desk hides
     the very thing that just arrived, which reads as "the import failed". */
  if (first && !(dest && homeIsOpen())){
    try { switchToNote(first.id); } catch(_){}
  }
  try { uniCall("schedulePush"); } catch(_){}
  try { if (homeIsOpen()) renderHome(); } catch(_){}
  try {
    const bits = [];
    bits.push(made.length + (made.length === 1 ? " note" : " notes"));
    if (addedFolders.length) bits.push(addedFolders.length + (addedFolders.length === 1 ? " folder" : " folders"));
    let msg = "Imported " + bits.join(" and ")
      + (dest ? " into \u201c" + (folderName(dest) || "that folder") + "\u201d." : ".");
    if (plan.warnings && plan.warnings.length) msg += " " + plan.warnings[0];
    toast(msg);
  } catch(_){}
  return true;
}
async function handleImportFile(file){
  if (!file) return false;
  let text = "";
  try { text = await file.text(); } catch(e){
    try { toast("Could not read that file."); } catch(_){}
    return false;
  }
  const plan = planImport(text, file.name || "");
  if (!plan.ok){
    try { toast(plan.errors[0] || "That file could not be imported."); } catch(_){}
    return false;
  }
  /* One plain markdown file lands in the editor only when the editor is what you
     are looking at. From Home or from Read this used to write into a hidden
     textarea and appear to do nothing at all, so there it becomes a note instead,
     filed into the folder Home is showing like any other import. */
  let deskVisible = true;
  try { deskVisible = !homeIsOpen() && !readIsOpen(); } catch(_){ deskVisible = true; }
  if (plan.kind === "markdown" && plan.notes.length === 1 && deskVisible){
    const body = plan.notes[0].content;
    const replaced = !(editor.value || "").trim() || await askConfirm(
      "Replace what is in the editor with this file? Choose Cancel to insert it at the cursor instead.",
      { title: "Replace the editor?", okLabel: "Replace" });
    if (replaced){
      const stored = await extractInlineImages(body).catch(() => body);
      applyContentEdit(() => { editor.value = stored; });
      saveContent(); queueRender();
      if (curNote && curNote.title === "Untitled note"){
        const t = plan.notes[0].title;
        if (t){ curNote.title = t.slice(0, 120); const el = $("#note-title"); if (el) el.value = curNote.title; saveNotesStore(); }
      }
      try { toast("Loaded " + (file.name || "file")); } catch(_){}
      return true;
    }
    insertAtCursor("\n\n" + body);
    return true;
  }
  return applyImport(plan);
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
   ["re-bold", () => reWrap("**", "**")],
   ["re-italic", () => reWrap("*", "*")],
   ["re-underline", () => reWrap("<u>", "</u>")],
   /* highlight, formula, photo and video now live in the Insert and Colour
      pop-ups — see wirePopControls(), bound once at start-up */
   ["re-raw", () => setRawMode($("#re-input") ? $("#re-input").hidden : true)],
   ["re-save", () => readEditSave()],
   ["pf-fullscreen", () => toggleFullscreen()],
   ["pf-export", () => { try { wireExportPop(); paintExportPop(); popOpen("export-pop"); } catch(_){} }],
   ["pf-import", () => { const f = $("#file-md"); if (f) { try { f.click(); } catch(_){} } }],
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
      try { paintEditStats(); } catch(_){}
      clearTimeout(RE_TYPE_TIMER);
      RE_TYPE_TIMER = setTimeout(() => reSnapshot(), 700);
    });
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
