# G/note. → cloud edition (3–4 accounts, $0, non-technical owner)

Status: **analysis + plan, revised**. Four decisions are pending (section 3). Nothing is
coded yet.

Revised constraints from the owner:

- **3–4 Google accounts total**, signing in and out of each other — not a public user base.
- **"Viewing" happens in the app.** The cloud store is invisible plumbing; nobody needs to
  browse notes inside Drive's or Supabase's UI.
- Content is **notes + images + YouTube links**.
- **$0 budget**, non-technical owner, and a prior bad experience with "complicated,
  ungenerous databases".
- A Supabase project may already exist and could be connected.

---

## 1. What g-note is today (measured from the repo)

A **single-file, zero-backend static app**. `index.html` (243 KB) is the whole thing — UI,
Markdown/LaTeX renderer, paginator, print pipeline, notes library. `vendor/` holds Marked,
DOMPurify, KaTeX + fonts, html2canvas, jsPDF. No `package.json`, no build, no API route;
Vercel serves it as *Framework: Other*. `tools/build_online.py` mechanically splits that
one file into `deploy/` (2 CSS + 4 JS parts + a fetch-and-concat loader), so **all new code
goes into the canonical `index.html`** and both builds stay in lockstep.

Persistence today — all per-browser, all synchronous, **and with no concept of who owns it**:

| Store | Contents |
|---|---|
| `cs-studio:content:v1` | live mirror of the open note, `{v,id,text}`, written per keystroke |
| `cs-studio:notes:v1` | **the entire library as one ~5 MB-capped string** |
| `cs-studio:history:v1`, `cs-studio:settings:v1` | undo/redo (3 steps), design settings |
| `cs-studio:images:v1` (LS fallback) | base64 image dump |
| IndexedDB `gnote-images` | `{id, data}` where `data` is a full base64 data URI |

Images are referenced as `![alt](gnote-img:<id>)` and expanded to data URIs right before
Markdown runs. `imgEnsure(ids)` already lazy-loads only the images the open note needs,
with a ~48 M-char memory cap and re-read from IndexedDB on eviction.

Assets worth preserving (they are the reason this project is cheap to do well):

- Honest save-state footer; `Save .md` writes a **fully self-contained** file with images
  inlined, and Import migrates blobs back into tags → a ready-made escape hatch.
- `mergeNotesStore()` folds foreign writes in by `updated` timestamp instead of clobbering;
  `storage` / `pageshow` / `pagehide` / `visibilitychange` all wired; `flushEverything()`.
- `sw.js` precaches shell + vendor + fonts and **already ignores cross-origin requests**, so
  cloud API calls can't be cache-poisoned. `online`/`offline` banner exists.
- Corrupt/foreign storage is normalised or ignored, never thrown; storage-blocked boot works.
- `tools/tests/` Playwright suites (764 lines) incl. storage-blocked boot and hostile content.

---

## 2. Plan

**Architecture: local-first, cloud as a debounced mirror.** localStorage/IndexedDB stay the
*live* store so typing, undo, render, PDF export and offline keep working exactly as now;
the cloud is a background sync target. This is what keeps a free tier from ever being
approached, and it means a sleeping or expired backend degrades to "offline mode", never to
"a broken app".

1. **Auth layer.** One interface, two interchangeable implementations (Supabase session, or
   Google Identity Services token model). Sign-in must be click-driven (popup blockers),
   credentials cleared *before* any hanging network call on sign-out, and all cloud writes
   refused while signed out.
2. **Account-scoped local cache.** Every local key becomes `…:v1:<accountId>`; per-account
   IndexedDB image stores. This is a correctness fix, not a feature (see decision 2).
3. **Storage layer.** Notes as rows/records; image bytes as objects/files; a local id map so
   booting never needs a full listing. Optimistic concurrency (Supabase: `updated_at` +
   per-row update; Drive: `ifGenerationNotMatch`). Bounded exponential backoff with jitter.
4. **Sync engine.** Dirty-queue keyed by note id, hooked into the existing `saveNotesStore()`;
   flush after ~2–5 s idle, best-effort on `visibilitychange`/`pagehide` (a network write
   **cannot** be awaited there), and on the existing `online` event. Offline edits journal
   locally and push on reconnect. Supabase gets **Realtime push**; Drive can only **poll**
   (no browser-usable change feed — push channels need a public webhook).
5. **Migration.** One-time upload of the existing library (notes + IndexedDB images) on first
   connect; adopt cloud-only notes on later sign-ins instead of overwriting.
6. **Media pipeline.** Client-side downscale/compress on paste, hash-dedupe, IndexedDB render
   cache, no re-download of bytes already cached. `gnote-img:<id>` tag format unchanged.
7. **UI.** Sign-in button → account chip (name + photo) → sync status in the existing footer
   line (`Saved locally · Synced 12:04` / `Syncing…` / `Reconnect` / `Offline — 3 queued`).
   Conflicts get a visible banner, never a silent overwrite. A distinct, actionable banner if
   the backend is asleep or over quota.
8. **Escape hatch.** `Export all` / `Restore all` as a single dated archive, on top of the
   existing per-note `.md`.
9. **Tests.** Extend `tools/tests/` with an intercepted/mocked backend: auth refusal and
   cancel, token/session expiry, offline queue + flush, conflict, rate-limit backoff,
   **account switching leaves no trace of the previous account**, and the regression that
   matters most — signed-out and storage-blocked boots still work.

---

## 3. The four decisions

1. **Backend: Supabase vs Google Drive.** At 3–4 accounts the generosity argument for Drive
   mostly evaporates, while its structural flaw stays: a static page **cannot hold a refresh
   token**, so Drive sign-in lapses roughly hourly. Supabase Auth renews its session
   silently. Supabase's real costs: 1 GB file storage, 5 GB egress/month, 500 MB database,
   no automatic backups, and **automatic pause after ~7 days of low activity**.
2. **Account isolation.** Today's single global localStorage blob + merge-foreign-writes
   logic would leak account A's notes into account B's session on the same browser. Choose
   hard wipe on sign-out vs. per-account local profiles; and decide now whether notes are
   strictly private per account or ever **shared** between the 3–4 accounts.
3. **Media.** Image downscale cap and dedupe (the thing that keeps you inside a free tier),
   and how YouTube links behave: printable thumbnail/title cards vs. real `<iframe>` embeds
   (which cannot survive the PDF print pipeline).
4. **Operations.** Which Google account owns the cloud project; whether to add a keep-alive
   ping and a "storage went to sleep → click Resume" banner; and whether `Export all` /
   `Restore all` ships in v1 (recommended — it is what makes leaving cheap).
