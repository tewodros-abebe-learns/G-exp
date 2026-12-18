# Cloud setup for the G/note. Supabase edition

Everything below is **already done** except section 4 (Google sign-in), which needs your
Google account. Nothing here costs anything: the project is on Supabase's **Free** plan.

---

## 1. The project (created and configured already)

| | |
|---|---|
| Project name | `g-note` |
| Project ref | `sqknldphrozmkimneioh` |
| API URL | `https://sqknldphrozmkimneioh.supabase.co` |
| **Live app** | **https://mix-note.vercel.app** — the same build is also served at https://mi-note-taking.vercel.app and https://g-note-cloud.vercel.app |
| Region | `eu-west-1` (London — closest low-latency Supabase region to Addis Ababa) |
| Plan | Free ($0) |
| Dashboard | https://supabase.com/dashboard/project/sqknldphrozmkimneioh |
| Publishable key | `sb_publishable_OlLqCIbS5Jt7NGY-uN23Kg_5IFyf_nk` |

The publishable key is **public by design** — it ships inside the app's HTML, exactly like
an anon key. It grants nothing on its own: every row is protected by Row Level Security, so
it can only ever touch data belonging to whoever is signed in.

The **secret** key and the database password are *not* in this repository and are not used by
the app. If you ever want to change the database password: Dashboard → Project Settings →
Database → *Reset database password*.

Auth settings already applied:

- `site_url` = **`https://mi-note-taking.vercel.app`** (the live site). The redirect allow-list
  covers that domain and its account-scoped alias, the earlier `g-note-cloud.vercel.app` domain and
  its alias (both still serve the same app), the Arena preview host (`*.e2b.app`) and
  `localhost:8000`/`localhost:3000` for local development.
  **Tighten this if the site ever moves** — and drop `*.e2b.app` once you stop using the preview.
- **Still to add: `https://mix-note.vercel.app`** (the third address of this same app, §14.5). Until it is on
  the allow-list, auth redirects and confirmation links opened from that origin are refused by Supabase —
  sign in from `mi-note-taking.vercel.app` or `g-note-cloud.vercel.app` meanwhile; the notes are the same
  account either way. One click in the dashboard: *Authentication → URL Configuration → Redirect URLs →
  add `https://mix-note.vercel.app`*. It was not done from here because the connected Supabase account
  stopped having access to this project (`sqknldphrozmkimneioh`, eu-west-1) on 2026-12-18: `list_projects`
  now returns only `ntynmvzzeftwajmuzxrr` ("uni-note", eu-central-1 — the *other* app's project) and reading
  this project's auth config returns 403. Reconnect an account in this project's organisation, or add the URL
  by hand; do not point the app at `ntynmvzzeftwajmuzxrr`, which is a different schema and a different
  bucket.
- **Email auto-confirm is ON**, so email + password sign-up works instantly with no SMTP and
  no confirmation email. This matters: Supabase's built-in mailer only sends 2 emails/hour.
- Session lifetime 1 h with refresh-token rotation — `supabase-js` renews it silently, so you
  sign in once and stay signed in. This is the thing Google Drive could not give a static app.

## 2. Database schema (migration `gnote_cloud_schema_v1`, applied)

```
public.notes       (owner_id uuid, id text, title, content, created bigint, updated bigint,
                    rev integer, deleted boolean, server_updated timestamptz)
                    PK (owner_id, id)   — one row per note per account
public.app_state   (owner_id uuid, key text, value jsonb, updated bigint)
                    PK (owner_id, key)  — design settings, which note was open, sync cursors
storage bucket     gnote-images  (private, 10 MB per file)
                    objects at  gnote-images/<account uid>/<image id>
```

Design notes:

- `updated` is the **client's** millisecond clock — the same value the app already uses in
  `mergeNotesStore()`, so the existing merge logic carries over unchanged.
- `rev` is an optimistic lock: a write that carries a stale `rev` affects **0 rows**, which is
  how the app detects "another device changed this note" instead of silently clobbering it.
- `deleted` is a **tombstone**. Deleting a note must propagate; without a tombstone the other
  device would simply re-upload its copy and the note would come back.
- Images are stored as **real bytes**, not base64 — 33% smaller than the current IndexedDB
  data URIs, and they do not bloat the 500 MB database (they live in the 1 GB storage bucket).

## 3. Security (verified, not assumed)

Every table has Row Level Security enabled with a single rule: `owner_id = auth.uid()`.
Storage policies key off the first path folder, `(storage.foldername(name))[1] = auth.uid()`.

Verified through SQL by simulating a signed-in JWT (`set local role authenticated` +
`request.jwt.claims`): with account A's token, `select … from notes` returned **only A's
row** while B's row existed in the table. All six policies were confirmed in `pg_policies`.
This is what makes 3–4 accounts sharing one project safe: each can only ever see its own
notes and images, and cannot forge a row claiming someone else's `owner_id`.

`tools/tests/test_cloud_schema.mjs` re-runs the same guarantees over the real HTTP API
(two throwaway accounts, RLS isolation, forged-owner rejection, `rev` conflict detection,
tombstones, private image round-trip, per-account `app_state`). It loads the **same vendored
`vendor/supabase.min.js` the browser uses**. Run it with `node tools/tests/test_cloud_schema.mjs`
from any machine with normal internet access. (The agent sandbox cannot reach `supabase.co` —
outbound is restricted to github/npm/pypi — so this suite is for your machine or the browser.)

## 4. What only you can do: enable "Continue with Google" (~10 minutes, $0)

Email + password sign-in works **right now** with no further setup, so the app is usable
before you do any of this. Google sign-in is the nicer door, and it needs one Google Cloud
OAuth client — I cannot create it because it requires your Google account.

1. https://console.cloud.google.com → pick or create a project (name it `g-note`).
   **Use a Google account you will keep forever** — if this account is lost, sign-in breaks
   for everyone.
2. **Google Auth Platform → Branding**: app name `G/note.`, your support email,
   Audience = **External**, scopes left at the defaults (`email`, `profile`).
   You may leave the publishing status at **Testing**: because the only scopes are
   email/profile, Google's documented exception applies — no test-user list, no
   "unverified app" warning, and no 7-day authorization expiry. (Clicking *Publish app* is
   also free and needs no verification for these scopes.)
3. **Clients → Create client → Web application**
   - *Authorized JavaScript origins*: `http://localhost:8000`, plus your deployed URL.
   - *Authorized redirect URIs*: paste **exactly**
     `https://sqknldphrozmkimneioh.supabase.co/auth/v1/callback`
     This is Supabase's callback, **not** your app's URL. Getting this wrong is the single
     most common failure (`redirect_uri_mismatch`). No trailing slash, `https`, exact ref.
4. Copy the **Client ID** and **Client secret** → Supabase Dashboard →
   **Authentication → Sign In / Providers → Google** → enable → paste both → Save.
   The secret stays inside Supabase; never put it in this repo or in chat.
5. Tell me when it's done and I'll switch the Google button on in the app.

## 5. Free-tier limits that actually apply to 3–4 people

| Limit | Free | What it means here |
|---|---|---|
| Database | 500 MB | Notes are text; effectively unlimited for this use |
| File storage | **1 GB** (10 MB/file cap set by us) | The real budget — images are downscaled on paste before upload |
| Egress | 5 GB + 5 GB cached / month | Fine *because* the app caches locally and never re-downloads an image it already has |
| Realtime | 200 connections, 2 M messages/month | Plenty for 3–4 accounts |
| Backups | **none automatic** | This is why `Export all` / `Restore all` ships in v1 |
| **Inactivity pause** | **paused after ~7 days of low activity** | A free project that nobody touches for a week goes to sleep and the app can't reach it until you click *Resume* in the dashboard (restorable for up to a year). A few requests a day prevents it. The app will detect this and show a "your storage went to sleep — click to wake it" banner instead of failing silently. |

Going over a quota on Free never charges you; Supabase restricts the project (402 / read-only)
until the cycle resets.

## 6. Repo notes

- `index.html` remains the **canonical single source**; all cloud code goes inside it, and
  `tools/build_online.py` keeps splitting it into `deploy/` as before.
- `vendor/supabase.min.js` is supabase-js **2.120.1** (`dist/umd/supabase.js` from npm),
  vendored exactly like KaTeX/Marked/DOMPurify so the offline copy keeps working. It needs a
  matching CDN swap in `build_online.py` and an entry in `sw.js`'s precache list.
- `deploy/` is regenerated from `index.html` and the two builds agree again (`app.js`
  reassembles byte-identically). Regenerate it after any edit to `index.html`.
- `supabase/migrations/20261217000000_gnote_cloud_schema_v1.sql` is the running schema written
  out as SQL — generated from the live project's catalog (`pg_attribute`, `pg_policies`,
  `pg_indexes`, `storage.buckets`) and parse-validated with `libpg_query`. To rebuild the
  backend from scratch: create a project, run that file, then paste the new URL and publishable
  key into `CLOUD_CFG` in `index.html`.

## 7. Pre-deploy bug audit (all fixed, all gated by a test)

Every item below was found by reading the code against the live Supabase catalog, then fixed,
then given a regression check in `tools/tests/test_cloud_local.mjs`. Each check was verified to
**fail** when its fix is reverted, so none of them is a test that passes either way.

| # | Bug | Effect before the fix |
|---|-----|----------------------|
| 1 | `writeMirror()` did not maintain `lastWrittenValue` (**present upstream too**) | After switching or creating a note the tab looked like it had unsaved edits, so a second tab's changes were *refused* ("your unsaved edits will overwrite it") instead of adopted — two tabs could stop converging |
| 2 | Duplicate DOM id `cloud-email` (sign-in `<input>` vs. account `<span>`) | The signed-in email never rendered; `$("#cloud-email")` always returned the input |
| 3 | `resolveConflict()` left the losing id in `DIRTY` | `applyRemoteNote()` only writes the winner to the editor when the note is clean, so the screen kept showing the losing text while the store held the winner |
| 4 | `cloudBoot()` switched the profile before calling `adoptSession()` | `adoptSession`'s "first load for this account" block looked already-done and skipped `seedProfileFromCloud()` — a restored session on a fresh device never pulled the account's notes down before `initNotes()` ran |
| 5 | Nothing re-queued an image that missed its upload | A picture pasted while signed out, while offline, or a beat before the session finished adopting never reached the bucket and showed as broken on every other device |
| 6 | `LS_IMGCACHE` was written but never read | Dead code; the cloud image list was rebuilt from scratch on every load |
| 7 | `refreshCloudImageIds()` listed only one 1000-object page | The 1001st picture was invisible to `cloudEnsureImages()` and never downloaded — permanently broken on a second device |
| 8 | No handling of the bucket's 10 MB per-file limit | `fitImageData()` only shrinks for *local* storage headroom, so a large paste stored fine locally and then failed to upload with a generic "Cloud unreachable" |
| 9 | A dead session left the 60 s heartbeat and the Realtime channel running | Wasted work and repeated 401s after the token expired |
| 10 | `attempt()` only restored button labels on failure | A *successful* sign-in closed the dialog with the button still reading "Working…" and disabled — after signing out again, Sign in was dead |
| 11 | A pull could run while a push was in flight | Our own write echoes back down Realtime and schedules a pull ~900 ms later; the pull rewrites `REV` for every row it reads, so the running push's rev guard fails and can spawn a spurious "(unsent edits …)" duplicate note |
| 12 | `cloudRestoreAll()` indexed `notes[0]` on a possibly empty array | A backup whose notes were all unusable threw inside the click handler |
| 13 | A photo avatar replaced the initial chip without its CSS class | The avatar rendered as an uncropped rectangle |
| 14 | The migration's `insert into storage.buckets` omitted `name` | `storage.buckets.name` is `NOT NULL` with no default — the file would have failed on any brand-new project |

Also confirmed correct while auditing, and now covered by tests rather than assumed: YouTube
links (bare `watch?v=`, `youtu.be`, playlists) are recognised and neutralised into safe markup —
**no iframe in 2026-12-17's build; since the Uni.note-native rebuild a recognised link plays in
Read and prints as a link card, see §12** — and `javascript:` URIs are neutralised; `deleteNote()` tombstones after
any note switch, so the right id is marked; the three DOM ids that have no static element
(`pageinfo`, `pagesize-style`, `pdf-busy`) are created at runtime or null-guarded, and are
absent from upstream too — not regressions.

## 8. Hosting (deployed)

| | |
|---|---|
| **Live URL** | **https://mi-note-taking.vercel.app** |
| Second URL, same app | https://g-note-cloud.vercel.app (kept alive; the Supabase allow-list covers both) |
| Third URL, same app | https://mix-note.vercel.app (added 2026-12-18, §14.5 — allow-list entry still pending) |
| Vercel projects | `mi-note-taking` (`prj_1UBnHvQot6XVntU7C9HFOmpGNIED`) and `g-note-cloud` (`prj_mchGS7EW8fQmI2R0YEg5kzoS7hDr`), team `tewodros-abebe`, Hobby ($0) |
| Source | GitHub `tewodros-abebe-learns/G-exp`, branch `arena/9848f99c-g-exp` |
| First deployment | `dpl_62PZxNnirCcPr5YTx4BVvkiMPZZa` — READY, promoted to production, 2.4 s |
| Uni.note merge deployment | `dpl_D56DqRthirNfCVwNfQsyNy2nKk6i` @ `4c7d4d6` — READY, promoted to production, 2.3 s |
| Uni.note-native rebuild | app code `8134722`: `dpl_F1kJAUuaVAYGQsfJZCaJhpkBGeHe` (mi-note-taking, READY in 3.7 s) and `dpl_E4dcFSDwZ31WzL5WiRFL9A5i3aYp` (g-note-cloud, READY in 3.0 s) — both created with the explicit `project_settings` JSON, both PROMOTED with their clean aliases assigned |
| Read-view parity deployment | app code `79e87d9`: `dpl_Fh5ZeN5PtCd9cTU9pdrUoMhPoVdb` (mi-note-taking) and `dpl_ECZAjmEjHxTFfJUADBEkgWYGyE4w` (g-note-cloud) |
| **Live now** | `dpl_F1kJAUuaVAYGQsfJZCaJhpkBGeHe` (mi-note-taking) and `dpl_E4dcFSDwZ31WzL5WiRFL9A5i3aYp` (g-note-cloud), both @ `8134722` — READY, promoted, clean aliases on both URLs |
| Aliases | `mi-note-taking.vercel.app` (clean), `mi-note-taking-tewodros-abebe.vercel.app`, `mix-note.vercel.app`, plus a per-branch alias |

**About the requested `mi-note.taking.com`.** A name like that is a *custom domain*: it only works if you
own the `taking.com` domain and point its DNS at Vercel. Nothing in this account owns it, so the closest
free equivalent — the same words as one Vercel subdomain — is **`mi-note-taking.vercel.app`**, which is
what is live. If you ever buy a domain, Vercel → project → Settings → Domains adds it in one step and the
Supabase allow-list needs the new origin appended.

Both projects deploy the **repo root** of the same branch, so they can never drift: run one
`create_deployment` per ship, or two if you want both URLs on the newest commit.

Two things worth knowing about this project's settings:

- **The framework is recorded as *Vite*, which is a label and nothing more.** Vercel's API has no
  `"other"` preset — the dashboard's "Other" is `framework: null` — and it refuses a first
  deployment whose `projectSettings.framework` is null, because that means "auto-detect", which
  needs a query parameter this tooling cannot send. So the first deployment carries a preset name
  with **empty build and install commands** and output directory `.`. No build runs; the build log
  is `vercel build` → `Build Completed in /vercel/output [60ms]`. Change the label to *Other* in
  the dashboard if you want it to read honestly; it does not affect the site.
- **`mi-note-taking`'s saved build command can revert to null — check it before every ship.** A deployment
  created with `project_settings: null` inherits the project's saved settings; on 2026-12-17 those had
  `buildCommand: null`, so Vercel auto-detected *Vite* and ran `vite build`, which does not exist here:
  `dpl_8gzMXwQxMT4hHMbjNw2MNotqgju6` ended `ERROR` / `ENOENT` / `Command "vite build" exited with 127`.
  The fix was `update_project` with `build_command: ""`, `install_command: ""`, `output_directory: "."`,
  `name: null` and `root_directory: null` (an empty `root_directory` is rejected, and passing the existing
  `name` is rejected as a rename conflict), then a redeploy that also sends
  `project_settings: {"framework":"vite","buildCommand":"","installCommand":"","outputDirectory":"."}`
  explicitly. `dpl_Fh5ZeN5PtCd9cTU9pdrUoMhPoVdb` went READY in 2.5 s. **Rule: always send
  `project_settings` on a `create_deployment` for these two projects** — never rely on the saved copy.
- **Deploy-on-push is disabled** (`gitProviderOptions.createDeployments: "disabled"`), so pushing
  the branch does *not* publish. Trigger a deployment explicitly: dashboard → *Deployments → ⋯ →
  Redeploy*, `vercel deploy --prod`, or an agent with the Vercel connector. This is deliberate —
  it means an accidental push can never replace the live site.

The original cloud-free edition remains untouched at https://g-note-beta.vercel.app (a different
project, `g-note-site`, linked to the `g-note` repo). Nothing here deploys to it.

**Verified after deploying**, from the live URL rather than assumed:

- `/` renders the sample sheet with KaTeX math intact.
- The footer pill reads *Cloud: Sign in to sync across devices.* That string is
  produced by `setCloudStatus("off")` and the pill is hidden unless `cloudReady()` is true — so its
  presence proves `vendor/supabase.min.js` was fetched, parsed and built a client in production.
- `/sw.js` serves VERSION `6` with `vendor/supabase.min.js` in the precache list, so the offline
  shell (and therefore the rest of `vendor/`) deployed. VERSION `6` exists only in `8134722`, so fetching
  it from both live URLs is also proof that the new `index.html` — served from the same commit's repo
  root — is what both sites are running. Checked after this ship on 2026-12-18:
  `https://mi-note-taking.vercel.app/sw.js` and `https://g-note-cloud.vercel.app/sw.js` both return
  `const VERSION = "6";`.
- The site is publicly reachable with no Vercel Authentication wall, despite the account-level
  `ssoProtection: all_except_custom_domains` — confirmed against the existing project first.
- Supabase `site_url` and the redirect allow-list were repointed at the production domain, and a
  re-read confirmed nothing else in the auth config was reset by the update.

Still to do by hand, because only the owner can: **`CLOUD.md` §4** (Google sign-in) — flip
`CLOUD_CFG.google` to `true` afterwards. Email + password works right now with no further setup.

## 9. The Uni.note merge (Home page + Read mode)

The owner asked for [Uni.note](https://github.com/tewodros-abebe-learns/Uni-note) to be folded into this app:
a **Read** button to the left of **Share**, a **Home** page, and one harmonised design — without breaking
either app.

**Why it is a port, not a source merge.** Uni.note is React 19 + Vite 6 + Tailwind 4 with Firebase auth and
sync plus an Express dev server. This app is a single zero-build `index.html` with Supabase as its only
backend. Merging the trees would have added a build step *and* a second cloud/auth provider — two ways to
lose notes. So Uni.note's behaviour was ported into the existing file and Supabase stayed the only backend.

| Ported | How it maps here |
| --- | --- |
| Home page (hero, search with `/`, Recent notes, Folders) | `#view-home`, shown on boot; `#editor` in the URL goes straight to the desk |
| Read view | `#view-read`, opened by `#btn-read` (immediately left of `#btn-share`) |
| Themes light / dark / black (OLED), default dark | `data-rdtheme` + `--rd-*` tokens; legacy ids mapped (paper→light, nord→dark, obsidian→black) |
| Five reading faces | Source Serif, Lora, Lexend, JetBrains Mono added to the offline shell (Google Sans was already here); `sw.js` bumped to v4 and precaches all 50 woff2 files |
| Font size / weight / zoom preferences | Font size, Weight and Measure sliders, clamped, weights snapped to 50, persisted in `cs-studio:readprefs:v1` |
| `@@align:size@@` media directives | Applied in the DOM after render: 35 / 65 / 85 / 100 % of the measure, stray markers removed |
| Folders | `cs-studio:home:v1`, added to `ACCOUNT_SCOPED` so each signed-in account gets its own |

**Deliberate deviations (both protect existing functionality).**
1. YouTube rendered as a **link card, never an iframe** — Export/Share rasterise the page to PDF, which an
   iframe cannot survive. `test_unimerge_jsdom.mjs` asserted the reading view contains no `<iframe>`.
   **Superseded by §12**: players are now allowed in Read, and the *printed* surfaces keep the card.
2. Folders are **device metadata**, not cloud rows: notes and images stay the synced data, and no schema
   migration was needed. The key is account-scoped, so 3–4 accounts on one browser never share folders.

**Bug found and fixed while porting.** The first draft called the desk's own functions through a helper that
trimmed arguments to `fn.length`. With a wrapped `switchToNote` that silently dropped the note id, so the app
switched to (or created) the wrong note, and `deleteNote.length >= 1` could take a branch that deleted the
*current* note instead of the row that was clicked. Replaced by `uniCall(name, ...args)`, which passes every
argument and looks the function up by name — no arity sniffing. The instrumentation that exposed it is the
reason the delete gate exists.

**Gates.** `test_unimerge_jsdom.mjs` — 49 checks; four mutants were run against it (Read moved right of Share,
`large` rendering at 35 %, marker cleanup disabled, theme preference ignored) and all four were caught.
The two existing suites still pass unchanged: 48 features, 63 cloud.

## 10. Final polish pass

Owner request: scan for bugs, fix them, strip redundant labels/placeholders/messages, and add a wider page
margin plus separate hex colour fields for paper and text.

**Static scan of the whole file** (duplicate element ids, JS references to ids that do not exist, stray
`console.*`, TODO markers, CSS variables used but never defined): clean. The three ids with no static element
(`pageinfo`, `pagesize-style`, `pdf-busy`) are created at runtime and were already reviewed in §7.

**Bugs found and fixed**

| # | Bug | Fix |
|---|---|---|
| 1 | Three hidden file inputs (`file-md`, `file-img`, `cloud-restore-file`) had **no accessible name** — invisible to a screen reader and to password managers | `aria-label` on each |
| 2 | Six controls carried a `title` that repeated their `aria-label` verbatim, so assistive tech read the same words twice | tooltip dropped, accessible name kept |
| 3 | A colour re-sync (any settings change calls `applyCSSVars`) overwrote the hex field the owner was typing in and cleared its invalid flag | a field flagged `aria-invalid` is left alone until it loses focus; leaving it restores the committed value |
| 4 | Sheet text colour was a hard-coded `color:#000` with no setting behind it | new `sheetInk` setting → `--sheet-ink`, normalised by the same `hexColor` parser as paper |

**Features added:** page margin `8–15 mm` → **`0–30 mm`** (slider, clamping and the `mm` readout all updated);
**paper and text colour each get a hex field** accepting `#rgb`, `#rrggbb`, `rgb`, `rrggbb`, plus swatches and
a picker. Colours are independent settings, both persist, and Export/Share read paper from the same token.

**Copy removed:** all 7 `placeholder` attributes, all 9 `field-hint` paragraphs, the Home hero eyebrow and
blurb, the Read preferences prose, the notes-dialog hint, the folder dialog's helper line, and the chatty
status sentences. Nothing lost its accessible name — a gate walks every input, textarea and select to prove it.

**Gates:** new `tools/tests/test_polish_jsdom.mjs`, 24 checks. Four mutants run against it (margin range
restored to 8–15, 3-digit hex expansion removed, the mid-typing guard removed, `--sheet-ink` no longer
applied) — all four caught. The three existing suites still pass untouched: 48 features, 63 cloud, 49 merge.
`build_online.py` still reassembles `app.js` byte-identically.

## 11. Uni.note parity inside the reading view

Owner request (three mobile screenshots): make the Read preview feel like Uni.note — edit inside it with
Uni.note's toolbar, carry Uni.note's preference-panel content, export from there, land on Home every time,
and remove the jargon.

**Always Home.** The boot sequence no longer reads or writes a stored view preference
(`cs-studio:homeview:v1` is gone from the file). Opening the URL shows Home; only `#editor` or `#desk`
in the hash opens the design studio directly. A gate greps the shipped file for `homeview`, so the
preference cannot quietly come back.

**Home row menu.** `⋯ → Open` reads the note in the reading view (`openNoteInRead`: switch to the note,
re-render the list, open Read). `⋯ → Full edit` opens the design studio (`openNoteFromHome`), which is the
only door to the desk besides *Open editor* and the hash.

**Inline editor (`#read-edit`).** Uni.note's toolbar, in its order: undo, redo, **S M L**, align
left/centre/right, underline (`<u>`), highlight (`<mark>`), `π` (`$…$`), image, YouTube, **Raw Markdown**,
**Save**. Implementation notes that matter for maintenance:

| Piece | Behaviour |
|---|---|
| `reSnapshot` / `reUndo` / `reRedo` | `RE_UNDO` always holds the *current* value on top, so undo pops one entry and restores the new top; typing snapshots after a 700 ms pause, capped at 60 entries |
| `reWrap` / `reInsert` | operate on `#re-input`, switching back to Raw mode first if the preview is showing |
| `setRawMode(false)` | renders through the same `readMarkdownToNode` + `postProcess` + `applyMediaDirectives` chain as the page, so YouTube behaves exactly as it does on the page (link card there, player in Read — see §12), and no iframe can appear |
| image picker | mirrors the desk: `askPersistentStorage` → `fileToDataURL` → `fitImageData` → `extractInlineImages`, so the textarea gets a short `gnote-img:` tag, not megabytes of base64 |
| YouTube row | rejects anything that is not a YouTube URL (`aria-invalid`), otherwise inserts `[youtube](url) @@center:medium@@`. **Since §12** this row lives in its own pop-up (`#re-youtube-pop`) with size and alignment chips, reached from the *Insert* pop-up |
| `readEditSave` | **sets `editor.value` first**, then calls `saveNotesStore()` — the desk's textarea is still the single source, so the multi-tab merge, history stamping and `schedulePush()` all behave as at the desk |
| Back / `Esc` | close the editor first (re-rendering the page), and only then the reading view |

**Preference panel (`#read-prefs`)** gained: **Zoom level** (70–160 %, clamped, applied as `zoom` on both
the page and the editor preview), a **storage meter** (`refreshUsageMeter` counts every `cs-studio:*`
localStorage entry — keys keep their prefix through `nsKey`, so account-scoped keys are included — against
the 5 MB budget), **Toggle fullscreen**, **Export this note or one section**, **Import a .md, .json or
.html file** — the three separate export buttons became one pop-up with a scope and a format, see §13 — and
**Full edit in the design studio**. Font cards now show Uni.note's
*`Name — The quick brown fox jumps over the lazy dog`* line plus a description of what each face is for.
`READ_DEFAULTS` gained `zoom:100, align:"left", editSize:"m"` and `normalizeReadPrefs` clamps/validates all
three, so an older saved preference object still loads.

**Copy removed (owner rule: no jargon in the UI)**

| Was | Now |
|---|---|
| `“Continue with Google” is not switched on yet (it needs the one-time step in CLOUD.md §4). Email sign-in works right now.` | paragraph and its JS deleted — the hidden `#cloud-google` button stays, with no explainer |
| `Google sign-in is not switched on for this project yet — it needs the one-time, free setup in CLOUD.md §4. Email + password works right now.` | `Google sign-in is not available here. Use your email and password.` |
| `Cloud storage is asleep — open the Supabase dashboard and press Resume` | `Cloud storage is paused — your work stays safe in this browser` |
| `Cloud storage is asleep or over its free quota.` | `Cloud storage is paused. Your work stays safe in this browser.` |
| `There is no server of ours — your data lives in your own Supabase project, and the app keeps working…` | `The app keeps working with no connection at all.` (the architecture stays documented here) |
| `Required library failed to load: marked, DOMPurify, katex. Check that the vendor/ folder is deployed beside index.html.` | `Part of the app did not load. Refresh the page — if it is still missing, the app files are incomplete.` + the same detail via `console.error` |
| `Cloud library did not load.` | `Cloud sync is unavailable.` |

Google OAuth itself is unchanged and still needs the owner's one-time step in §4; only the sentences that
explained that to readers were removed.

**Gates:** new `tools/tests/test_uniparity_jsdom.mjs` (**28 checks**). Seven mutants run against the new
gates — boot preference restored, `editor.value` no longer written on save, zoom clamp removed, Raw-mode
preview left empty, vault export reduced to the current note, undo made a no-op, and the Google explainer
sentence restored — **all seven caught**. The four existing jsdom suites still pass: 48 features, 63 cloud,
49 merge, 24 polish. `test_cloud_schema.mjs` needs live network access to `supabase.co` and could not run in
the agent sandbox; run it from your own machine. `sw.js` `VERSION` bumped to `"5"` so cached shells refresh,
and `build_online.py` still reassembles `app.js` byte-identically (the new CSS sits above the
`/* ===== Preview canvas` split marker).

## 12. The Uni.note-native rebuild (2026-12-18)

§9–§11 ported Uni.note's *features*. This pass ports its **look and its forgiving behaviour**, and removes
the last places where this app still felt like a different product. Everything below is gated by
`tools/tests/test_uninative_jsdom.mjs` (**52 checks**, since grown to **93** by §13) plus new gates in the
existing suites; the whole set was **277 checks across six suites** (now **323**), all `CLEAN`, and 19
deliberate regressions (mutants) were each verified to be caught by at least one gate.

**Design system — one theme, three variants, no warm palette left.**

| | |
|---|---|
| Tokens | `:root` is now Uni.note's light palette (`#f8f9fa` canvas, `#ffffff` panel, `#1f1f1f` ink, `#dadce0` lines, `#1a73e8` accent, `#d93025` danger, `#188038` ok); `:root[data-theme="dark"]` and `[data-theme="black"]` carry the dark (`#131314`/`#1e1f20`, accent `#8ab4f8`) and true-black (`#000`/`#0a0a0a`) variants. Legacy names (`--ink`, `--canvas`, `--brand`, `--line`, `--panel`, `--field`, `--panel-2`, `--brand-soft`, `--radius`) are aliases of the new tokens, so no component had to be rewritten. |
| New | `--radius-pill:28px`, `--radius-card:20px`, `--font-ui`, `--glass`, `--scrim`, `--selection`, `--shadow`, `--shadow-lg`, and `--bg-wash` (the page's radial accent wash). |
| Removed | Every warm mustard/cream/sepia UI hex — a gate lists them and fails if one comes back. The **sheet's** paper swatches (Cream, Butter, Sage, Sepia ink) are print choices and stay. |
| Forks | The per-component `[data-theme=…]` overrides are gone: `--bg-wash` is `none` in true black, so one rule paints all three variants. Chrome colour follows the theme (`#f8f9fa` / `#131314` / `#000000`) through `applyCSSVars`, which also writes `<meta name="theme-color">` and the theme button's `aria-pressed`, `title` and `aria-label` — so the button tells the truth even when the theme changed from Read's preferences. |

**The sheet defaults to Uni.note's clean page.** `defaultSettings` is one column, A4, 20 mm margins,
11 pt serif, 1.7 leading, white paper, `#1f1f1f` ink, no rules, no justify, no hyphens. The measured GPAI
original is the **Paper** preset, unchanged; the chips are now Clean · Paper · Compact · Readable ·
Spacious. To let a clean page exist at all, three desk ranges widened — font **6–12 pt** (was 6–9),
line height **1.05–1.85×** (was 1.05–1.6), column gap **0–8 mm** (was 3–8) — and `normalizeSettings`
clamps to the same ranges, so an old saved sheet still loads inside them.

**Media: a real player where a player can live, a card where it cannot.**

| Piece | Behaviour |
|---|---|
| `extractYouTubeId(url)` | `watch?v=`, `m.youtube.com`, `youtu.be`, `/shorts/`, `/embed/` and a bare 11-character id; honours `t=`/`start=` in `90`, `2m5s` and `1h2m3s` forms; returns `null` for playlists, channels, other hosts and near-miss ids. |
| `ytEmbedSrc(info)` | `https://www.youtube-nocookie.com/embed/ID?start=N&rel=0&modestbranding=1` — privacy-enhanced, and the start time survives. |
| `embedYouTubePlayers(root, live)` | called from `postProcess`; `live` is `isReadSurface(root)`, so **only the reading view gets iframes**. The desk's sheet, Export and Share get `.yt-print-card` with the title/id, the watch URL (`&t=125s`) and "Opens at 125 seconds. A player cannot be printed, so the link is here instead." |
| iframe attributes | `loading="lazy"`, `allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"`, `allowfullscreen`, `referrerpolicy="strict-origin-when-cross-origin"`, `title="YouTube video player"`. |
| Wrapper | `.media-embed-wrapper` carries `data-media-type`, `data-video-id`, `data-raw-url`, `data-yt`, `data-start`, `data-align`, `data-size`, `data-src-line`, `data-src-ref`, plus the gear button. `data-start` is what lets a re-render rebuild the same player at the same second. |
| Security | Players are built **after** `DOMPurify.sanitize` (the iframe is not in the allow-list, and `ALLOW_DATA_ATTR:false`), so a reader can never inject one: raw `<iframe>` and `onerror=` typed into a note are still stripped, and only an id that passed `extractYouTubeId` becomes a player. Verified end-to-end under jsdom with the real marked + DOMPurify. |
| `setMediaLayout(wrap, align, size)` | answers on the element immediately, then rewrites the `@@align:size@@` marker in the note's markdown (`setSurfaceText` also mirrors it into the desk's textarea, which is the store's source), re-renders and re-selects the same media by identity. |
| `mediaTokensByLine(md)` | counts **exactly** what the render turns into a wrapper, in render order — images, `[youtube](…)`/`[video](…)`, a bare video link alone on its line, and a labelled link only when a directive on that line says it is media. Counting a labelled link without a directive used to shift every later photo onto the wrong line. |
| Print CSS | `.youtube-embed-wrapper iframe{display:none!important}`, `.yt-print-card{display:block}` in print and `{display:none}` on screen, `.media-adjust-trigger{display:none!important}`. |

**Pop-up editors.** Uni.note's dialogs replace the inline rows: `#re-insert-pop` (photo · video ·
formula), `#re-format-pop`, `#re-color-pop` (six highlight colours + custom), `#re-youtube-pop`
(URL validation, thumbnail, size and alignment chips) and `#media-pop` (the gear's own editor), plus
`#trash-pop`. The toolbar stayed **eight controls on one row** — three carry `data-pop-for` and
`aria-expanded`; none of the old S/M/L/align buttons moved into a pop-up. (§13 has since grouped the bar
into five labelled groups of ten, adding Bold and Italic and a status read-out.) `wirePopControls()` is
idempotent (`dataset.popWired`), runs after every dialog exists, and closing works by X, Escape,
backdrop click and *Cancel* — never by leaving the reading view open behind a dismissed pop-up.
jsdom has no `dialog.showModal`, so the gates open pop-ups through `setAttribute("open","")` and drive
everything else with real clicks.

**Deleting is reversible.** `cs-studio:trash:v1` holds up to **200** entries for **30 days**
(`TRASH_RETENTION_MS`), each with its note, its folder id and a timestamp; `normalizeTrash` drops junk
and expired rows on read, `addToTrash` dedupes by note id, and `restoreFromTrash` re-files the folder,
marks the cloud copy dirty and mints a fresh id on collision. Every delete promise in the app now says
*"It stays in Recently deleted for 30 days."* — the only "cannot be undone" left is the **Delete forever**
button inside Recently deleted, where it is true.

**Storage that fails honestly.** `writeLocalValue` holds a failed write in `PENDING_WRITES`, one serial
lane per key (`WRITE_LANES` via `enqueueWrite(key, task)`), and `retryPendingWrites()` re-flushes on a
timer and on a cross-tab `storage` event. `hasPendingLocalWrites()` drives the save pill, which reads
`NOT saved` with a red dot while anything is pending and `Saved in this browser` once it lands.
`reportStorageFailure()` is throttled to 20 s and says: *"Browser storage is unavailable or full. Latest
changes remain in this tab only. Export a backup before closing or reloading."* `lsSet` stays
**synchronous** and returns a boolean — the retry lane lives inside `writeLocalValue`, so no caller had
to become async.

**Account state sync (no migration needed).** `public.app_state` already existed (§2), so folders and
reading preferences now mirror into two rows per account — `home` and `readprefs` — upserted with
`onConflict: "key"` through `scheduleStatePush()` (1.2 s debounce, only while signed in) and read back by
`statePull()` on sign-in and *Sync now*. `mergeHomeState(local, cloud)` unions folder ids, lets the newer
`updated` win a name, drops a filing that points at a folder neither side has, and — for a filing both
sides know about — **follows the newer side**, so un-filing a note on this device is never undone by an
older cloud copy. `cs-studio:readprefs:v1` joined `ACCOUNT_SCOPED`.

**Other honest-behaviour fixes.** `switchToNote(id)` on an id that no longer exists toasts *"That note is
not here any more. It may have been deleted on another device."* and re-renders Home instead of opening a
blank editor; a failed open never pretends to succeed; `setNoteFolder` returns `false` for an unknown
folder or note and unfiles on `""`; the app's last `placeholder=` attribute is gone (hint lines use
`aria-describedby`); no tooltip merely repeats its control's accessible name; and `decorateMedia` upgrades
an ancestor `.md-media` box — including an inline `SPAN` produced by a directive, which is turned into a
block so it can carry a width.

## 13. Sections, a real export/import, nested folders, and the last of the jank (2026-12-18)

§12 made the app *look* like Uni.note. This round makes it *behave* like it where the behaviour was still
missing, and fixes the two things that felt broken on screen. Nothing here needed a migration: sections are
derived, folders stay in `app_state`'s `home` row, and exports are files.

**Sections are derived from the note, never stored.** The owner's rule was explicit: no `sections[]` in the
store. `mdHeadings(md)` finds ATX and setext headings while ignoring anything inside a fence, and
`parseSections(md, fallbackTitle)` turns them into contiguous spans — `level` is 1 when the note has any H1,
otherwise 2 when it has any H2, otherwise 0 ("Whole note"); text before the first heading is a section of its
own. Each section carries `{index, level, text, line, start, end, blockStart, headings[]}`, and slicing the
source by `start`/`end` gives the markdown back byte for byte, which is what makes *Export this section*
honest. `paintSectionChrome()` rebuilds the `<option>` list only when a `level|text` pair actually changed
(so typing does not throw the dropdown away), hides the whole chrome for a one-section note, and writes
"3 / 7". The **Outline** drawer (`#read-outline`) lists every heading at its own indent, `readScrollSpy()`
marks the current one from the block under the viewport top, and `jumpToHeading()` scrolls, flashes
`.rd-flash` for 1800 ms and puts the caret on the source offset. `selectSection(i, opts)` jumps **unless**
`opts.jump === false`, which is what lets the editor open on the right section without yanking the page.
`Alt+↑/↓` walks sections from the caret — a reverse loop, because the forward scan landed on the section the
caret was already in. Open/closed state persists in `cs-studio:readoutline:v1`.

**Export and import are one pop-up each, and they round-trip.** The three dead-end buttons (vault `.json`,
note `.md`, note `.json`) became `#export-pop` with a scope (**this section / the whole note / everything**)
and a format (**Markdown / JSON / Web page**), plus `#pf-import` for a file. `buildExport(scope, format)`
returns `{name, mime, text, scope, format, label}` or `{error}` — section scope on a note with no sections
says *"This note has no sections yet. Add a heading with # to split it."* rather than silently exporting
everything. JSON carries `{app:"G/note.", version:1, kind:"note|note-section|vault", …}`; the vault form adds
`notes[]` and `folders`. Markdown for a vault starts `<!-- gnote-vault 1 -->` and joins notes with
`\n\n---\n\n`, prefixing `# title` when the note has no H1. The HTML export is a **self-contained page**:
a CSP that allows no script and no connect, `:root` rebuilt from `exportTokenBlock()`'s thirteen computed
tokens, KaTeX's CSS with `url(fonts/…)` rewritten to the pinned jsDelivr path, the same `.doc-head/-body/-foot`
chrome, and the source markdown in a `<script type="application/json" id="gnote-source">` with `<` escaped as
`\u003c` so the block cannot be closed early. `renderForExport(md)` builds a hidden `.export-stage`, runs the
real `readMarkdownToNode` + `postProcess` chain and then strips every editing affordance
(`.media-adjust-trigger`, `[data-pop-for]`, buttons, `data-blk-*`), so the page shows what Read shows minus
the controls. On the way back, `htmlToMarkdown` skips `script|style|noscript|template` **at block level** and
converts a block-level `iframe` to `[youtube](…?t=Ns)` (or `[src](src)`) and an `img` to `![alt](src)` —
without that, importing someone else's page buried live script tags in the note. `planImport(text, fileName)`
returns `{ok, kind, notes[], folders[], errors[], warnings[]}` for `markdown|vault|note|html`, refuses with
exactly *"That file is empty." / "That is not valid JSON." / "No notes were found in that file." / "That file
has more than 2000 notes."*, and warns (never fails) on a duplicate id. `applyImport(plan)` awaits
`extractInlineImages`, adds folders at `order = max+1`, appends notes with fresh `uidFor("note")` ids and
`isImported:true`, writes the filings, saves, switches to the first note, schedules the cloud push and
re-renders Home. A Uni.note vault (`{format:"uninote-vault", version:2}`) imports too, with a nested parent
remapped to the new ids.

**Folders nest.** `homeState()` is now `{folders:[{id, name, order, parentId}], folderOf:{noteId:fid}}` in
the same `HOME_KEY`, so an existing store loads unchanged. `normalizeHome` is the only place that defends
against bad data, and it defends against all of it: an unknown or self parent becomes the top level, a cycle
is cut at the folder that closes it, anything deeper than `FOLDER_MAX_DEPTH = 50` is flattened to the limit
(all 60 folders of a 60-deep chain survive), the list caps at 200 and names at 80 characters. Helpers:
`folderChildren` (sorted by `order`), `folderParentId`, `folderAncestors` (root-first), `folderDepth`,
`folderDescendants`, `canMoveFolder(fid, target)` — false for self, for any descendant, for an unknown
folder, for an empty id, and also false when the branch below would exceed the depth limit — `moveFolder`,
`folderNoteCount(fid, deep)`, `foldersVisibleToQuery(q)` and `folderRowHtml(f, depth, q, keep)`.
`createFolder(name, parentId)` opens the branch it just made; `deleteFolder` re-parents children upward and
un-files its notes, never deleting one. Branch state is a `HOME_OPEN` Set persisted in
`cs-studio:hometree:v1`. **Breadcrumbs** (`homeCrumbsHtml`) sit above the list — `All notes / Maths /
Algebra / Quadratics` — and each crumb is a filter. *Move* opens `#movedlg`, whose `<select>` is built by
`moveTargets(fid)`: top level first, then every folder indented by depth with `↳`, **excluding the folder and
everything under it**, with the current parent pre-selected. Filing still runs through the same account-scoped
`app_state` mirror, so `mergeHomeState` needed no change.

**The inspector stopped gliding.** `.inspector-head` was `position:sticky` with translucent glass and a
backdrop blur, so every slider scrolled visibly *through* the sidebar's own title — the settings appeared to
slide under it. A sticky header has to hide what passes behind it: the head is opaque `var(--panel-2)` now.
Each group's label is sticky too, at `top:var(--insp-head-h,0px)`, so a long group keeps the heading that
says what its settings belong to; `syncHeaderHeight()` measures the head into that variable next to
`--header-h`, on resize, on open/close, and on any group `toggle` (capture phase, because `toggle` does not
bubble), since the head re-wraps on a narrow sidebar.

**Dragging a slider costs one repaint, not sixty.** Profiling found `readControls()` running on every
`input` event: nineteen sliders read back, every range fill and output label rewritten, preset chips
re-marked, the theme button restyled, ~40 custom properties set on `<html>` and the settings written to
storage — 5.4 ms of DOM churn per event before the browser had recalculated style or laid out a page, with
sixty events a second on a drag. The sheet still follows the thumb (`applyCSSVars()` stays synchronous, and
the dragged control keeps its own fill and readout), but the panel repaint is coalesced to one per animation
frame (`applySettingsToControlsSoon`), the storage write to one per drag (`persistSettingsSoon`, 260 ms), and
`change` — which fires when you let go — flushes both, as does `flushEverything()` on `pagehide`. The same
drag now costs 2.5 ms a tick and writes once.

**Gates.** `test_uninative_jsdom.mjs` grew to **93 checks** (§8 sections and outline, §9 export, §10 import,
§11 the folder tree), `test_features_jsdom.mjs` to **56** (drag coalescing, the sticky offset being
re-measured on a group toggle), `test_polish_jsdom.mjs` to **26** (the head is opaque and its group labels
stick below it — a CSS-text gate, because jsdom has no layout to show the gliding), `test_uniparity_jsdom.mjs`
rewrote its two toolbar gates for the five labelled groups (**32**), and `test_unimerge_jsdom.mjs` rewrote its
flat-folder gate for breadcrumbs (**53**). **323 checks across six suites, all `CLEAN`.** Twenty deliberate
regressions were run against them and nineteen were caught; the survivor is provably equivalent —
`moveTargets()` lists a folder's descendants in `blocked`, but `walk()` never descends into a blocked folder,
so they cannot be offered either way, confirmed by diffing both builds' output.

**Also in this round:** two product bugs found by probing rather than by reading. A shared YouTube link with
a second `?` (`watch?v=ID?foo=1`) parsed `v` as `"ID?foo=1"` and produced a dead player — `extractYouTubeId`
now splits the tail. And the reading editor's word count claimed *"0 min read"* for an empty note; it is
`max(1, ceil(words / 180))`, because a reader is never told there is nothing to read while they are looking
at the page.

## 14. Import lands where you are standing, images heal themselves, sign-out keeps the desk, and Drive (2026-12-18)

Four reports from the owner, one round. Each is recorded here with the rule the app now follows, the copy it
shows, and the gate that holds it.

**Where the reports actually lived.** Two of them — the *"N image(s) … could not be found in this browser or
in your cloud vault"* banner and the missing-folder import — were seen on `mi-note-taking.vercel.app`, which
serves this `index.html` app. The exact banner wording, however, is not in this file at all: it is
`checkMediaHealth()` in `src/App.tsx:326` of the **React** edition on branch `arena/526be751-g-exp`
(Vercel project `uni-v3`, Supabase project `ntynmvzzeftwajmuzxrr`). A grep of this repo's working tree, of
every tracked file and of `git rev-list --all` finds no such string — the branch had to be fetched before it
could be searched. The owner's decision was explicit: **harden this app**, leave the React edition alone.
So the image work below is this app's own audit, written to the same standard the complaint implies: never
blame the reader for something the app can fetch.

### 14.1 Import: the folder you are standing in

`applyImport(plan, opts)` used to file everything at the top level, and a lone `.md` always took over the
editor — so importing two files into *Maths* from Home produced two loose notes and an editor full of
somebody's markdown. The rules now:

| Where you are | What an import does |
|---|---|
| Home, a folder open | every note without a folder of its own is filed **into that folder**; imported folder *roots* are parented to it; Home stays on screen; the toast names the folder |
| Home, no folder open | top level, as before |
| The desk (or Read) | a lone `.md` still replaces the editor — that is what *Import* means there — and a vault still opens its first note |
| Anywhere, `opts.folderId` given | that folder wins, and the first note is opened, because Home is not the one asking |

`importDestination(opts)` resolves the target: an explicit `opts.folderId` first, otherwise
`homeFolderFilter` — **but only while `homeIsOpen()`**. That guard is the bug the probe found: the filter is
a module global that outlives the view, so a desk import inherited the last folder Home had shown and filed
notes into it behind the reader's back. Imported folders each get a **distinct `order`** (`nextOrder++` from
the highest order already present), because a tree whose siblings all share `order: 0` renders in whatever
order the file happened to list them. Toast copy: `Imported 3 notes and 2 folders into “Maths”.` /
`Imported 1 note into “Maths”.` / `Imported 2 notes and 1 folder.` Home also grew an **Import** button in
its hero row (`#btn-home-import`, wired to the existing `#file-md` input), so the destination is visible
while you choose the file.

### 14.2 Image health: ask the browser, then the bucket, and only then speak

`auditImageHealth()` walks every `gnote-img:<id>` reference in every note and classifies it:

1. **in memory** → nothing to say.
2. **in this browser's store** (IndexedDB, or the `localStorage` dump where there is no IndexedDB) → put
   back into memory silently. If the bucket listing says the cloud has never had it, it is *pending*, not
   missing.
3. **upload in flight** (`IMG_UPLOADS`) → *pending*.
4. **signed out** → not in this browser means missing, and the wording says *on this device* only. It never
   mentions a cloud it did not ask.
5. **signed in** → download `gnote-images/<account>/<id>`. If it arrives, it is stored (memory + IndexedDB +
   the listing) and the note heals. If it 404s, the id goes into `IMG_ABSENT` so the next render does not pay
   for the same dead request, and only then is it *missing*.
6. **the bucket would not list** → `unverified`: **no verdict at all**. Telling someone a picture is lost
   because the network was down is the one thing this banner must never do.

Asking is capped at 40 downloads per audit so a 500-note vault cannot fire 500 requests at a page load. The
banner (`#home-img-warn`, `role="status"`, above *Recent notes* on Home) is red for loss and blue
(`.home-warn.soft`) for *on the way*, offers **Retry cloud sync** (`IMG_ABSENT.clear()` → re-list →
`pushMissingImages` → re-audit → re-render) and a **Hide** button, and names the note that holds the first
missing picture. Loss copy: `1 image in “Field notes” could not be found on this device or in your cloud
storage. Your notes and their layout are intact - re-insert that image to restore it.` In-flight copy:
`1 image is still on its way to your cloud storage. It is safe on this device - use Retry cloud sync when you
are connected.` The audit runs 2.5 s after boot, at the end of every `cloudPull()`, and on sign-out (where it
must re-run: the cloud can no longer be asked, so a red claim from the signed-in session has to come down).

**A stale listing could veto a download.** `cloudEnsureImages()` only fetched ids that `imgCloudIds`
contained — but that set is a snapshot from the last `list()`, so an image uploaded on another device
*afterwards* was skipped until someone pressed *Sync now*, and the reader saw a hole. The filter is now
"anything not in memory and not proven absent"; a genuine 404 is remembered per session.

### 14.3 Persistence: refresh, reload, and sign-out

The contract is that whatever is on the device survives. Three paths were verified, not assumed:

- **Reload.** `saveContent()` writes an immediate mirror before the throttled library write, so text typed a
  second before the tab died is restored from the mirror at the next boot even though the notes store never
  saw it. Folders, filings, images and reading preferences are all in `localStorage`, keyed per account.
- **Sign-out.** Adoption already *copied* pre-sign-in notes into the account and left the originals alone,
  so those survived; notes written *while* signed in did not — they only ever existed under
  `cs-studio:notes:v1::<account>`, and signing out dropped the desk to whatever was there before, which reads
  as "my notes disappeared". `keepWorkOnSignOut()` now runs **before** `setProfile("")` (afterwards the keys
  and image rows belong to the device, not to the account being left) and copies the account's notes into the
  device workspace with **their ids intact**, so a later sign-in merges instead of duplicating. Folders are
  merged with the same `mergeHomeState()` a pull uses — a device that already has its own folders keeps them
  — reading preferences are copied only into an empty slot, images are rewritten into the device's own
  namespace (`keepImagesOnDevice()` flips `PROFILE` for the write, because the IndexedDB row key and the
  `localStorage` key are both profile-scoped), and the built-in sample sheet is **not** copied when the device
  already has one, since every profile is seeded with its own and two identical Unit-4 sheets look like the
  copy went wrong. Toast: `Signed out of me@example.com. The notes stay on this device, and in the cloud.`
- **Isolation** is unchanged: `ACCOUNT_SCOPED` covers `content`, `notes`, `history`, `images`, `readprefs`,
  the pending queue, the image-cache, `HOME_KEY` and `TRASH_KEY`.

The gates for this drop every in-memory copy (`NOTES_STORE`, `curNote`, `IMG_MAP`, `HIST_STORE`, the home
cache, `lastNotesRaw`) and re-run the app's own boot sequence, so only durable storage can answer.

### 14.4 Google Drive: the click-sheet

**In the app:** Export → **Save to Google Drive** (in the export pop-up's footer, next to *Export*). The
first click opens `#drivedlg`, which prints the origin to authorise and asks for an OAuth client ID.

**One-time setup (Google Cloud console, ~2 minutes, free):**

1. Open **APIs & Services → Credentials** → **Create credentials → OAuth client ID**.
2. Application type **Web application**. Under **Authorised JavaScript origins** add every address you use:
   `https://mix-note.vercel.app`, `https://mi-note-taking.vercel.app`, `https://g-note-cloud.vercel.app`,
   and `http://localhost:8000` for local runs. (The card prints the current one for you, so whichever
   address you are on is the one you copy.)
3. **APIs & Services → Library** → enable the **Google Drive API** in the same project. Without it every
   upload returns 403 `accessNotConfigured`, which the app reports as *"Drive refused the save. The Google
   Drive API must be enabled for that client ID's project."*
4. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`) into the card → **Save and connect**.
   Google's window opens, you pick an account, and the button becomes *Save to Google Drive*.

Publishing the OAuth consent screen is **not** required while the only user is the project's own owner
(Testing mode allows the owner's account); add test users for anyone else.

**What the code does.** `loadGis()` injects `https://accounts.google.com/gsi/client` **on demand** — never in
the shell, so an offline or `file://` session is unaffected and the service worker (which ignores
cross-origin requests entirely) never caches it. `driveEnsureToken()` asks for
`https://www.googleapis.com/auth/drive.file` — the narrowest scope that can create a file and then see only
the files *this client* created. `driveSave()` posts a `multipart/related` body (JSON part with `name` and
`mimeType`, then the export text) to
`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`, and the pop-up then shows
*Open \<name\> in Google Drive* pointing at the `webViewLink` Drive returned. The token is **never** written
to storage — `cs-studio:gdrive:v1` holds `{clientId}` and nothing else — and a 401 costs exactly one silent
renewal before the save is retried. Failures are mapped to sentences the reader can act on
(`friendlyDriveError`): pop-up blocked → *allow pop-ups*, `origin_mismatch` → *add this origin in the
console*, `invalid_client` → *that is not a Web application client for this project*, 413 → *too large for one
upload*.

Drive is deliberately independent of the Supabase account: notes sync to the app's own project (with
revisions, tombstones and RLS); Drive is the reader's own storage and an export destination. Google OAuth for
*sign-in* remains disabled in our Supabase project (§4) and this does not change that.

### 14.5 `mix-note.vercel.app` — and a wrong turn, reversed

The owner asked for that address. An earlier answer in this session said to get it by renaming the existing
React project `uni-v3`, so that is what was done — and it was wrong: opening the link landed on *Uni.Note*, a
different app on a different branch with its own Supabase project. `uni-v3` belongs to that work and should
never have been touched.

**Reversed, completely, on 2026-12-18:**

1. `mix-note.vercel.app` was removed from project `prj_rgS3hao9IPhaj8hqtAu2Isexa4Xy`
   (`remove_project_domain` → `success: true`); its domain list is back to exactly the two it had before
   (`uni-note-vl.vercel.app`, `uni-v3-murex.vercel.app`), with their original `created_at` timestamps.
2. The project was renamed back to **`uni-v3`** with every setting passed back unchanged (framework `vite`,
   `outputDirectory: dist`, build/install commands `null`, `rootDirectory: null`, node 26.x, iad1).
3. Nothing else about it was ever modified: no deployment was created, cancelled or deleted, no environment
   variable touched, and branch `arena/526be751-g-exp` has no commits from this session. Its production
   deployment `dpl_6k2uyc4H18zUA89neY2pxC8kccFo` (sha `803827c`) is still READY/PROMOTED, and its alias
   `uni-v3-tewodros-abebe.vercel.app` still resolves — it answers with that project's own Vercel
   Authentication wall (`ssoProtection: all_except_custom_domains`), which is how it was configured before
   this round, not a break.

**Then given to the right app.** `mix-note.vercel.app` was added to *this* app's project
`prj_1UBnHvQot6XVntU7C9HFOmpGNIED` (`mi-note-taking`), which already serves the same deployment as
`mi-note-taking.vercel.app` — so the three addresses are one build, one storage origin per hostname, no
redirect and no rewrite. Verified live: `https://mix-note.vercel.app/` returns
*G/note. — Markdown + LaTeX → GPAI-style cheat-sheet PDF* with the Unit-4 sample sheet rendered and the
footer pill reading *Cloud: Sign in to sync across devices.*, and `https://mix-note.vercel.app/sw.js`
returns this app's shell at `const VERSION = "8"`.

Two consequences worth stating plainly. `localStorage` and IndexedDB are per origin, so notes typed on
`mix-note.vercel.app` are a separate local workspace from `mi-note-taking.vercel.app` until the owner signs
in and lets the cloud account carry them across — that is the profile model in §2, not a new bug. And
Supabase's redirect allow-list does not yet include the new origin (see §1); the entry could not be added
from here because the connected Supabase account no longer has access to project `sqknldphrozmkimneioh`
(403 on `get_auth_config`; `list_projects` returns only the other app's `ntynmvzzeftwajmuzxrr`).

**Gates.** `test_cloud_local.mjs` grew 63 → **91** (§12 image health, §13 persistence),
`test_uninative_jsdom.mjs` 93 → **122** (§12 import destinations, §13 Drive, §15 hardening); `test_features_jsdom.mjs` (56),
`test_unimerge_jsdom.mjs` (53), `test_polish_jsdom.mjs` (26) and `test_uniparity_jsdom.mjs` (32) are
unchanged. **380 checks across six suites (56 + 91 + 53 + 26 + 32 + 122), all `CLEAN`.** Twenty-seven deliberate regressions were run against
the new code and **all 27 were caught**: the stale-folder leak, imports that never open a note, sibling
folders sharing one `order`, a lone `.md` eating the editor on Home, unfiled imports, unparented folder
roots, each of the six image-health verdicts (including the two that must stay silent), the sign-out copy and
its sample dedupe, its image namespace and its folder merge, and seven Drive mutants — the broad scope, a
token on disk, no silent renewal, a mismatched multipart boundary, any string accepted as a client ID, the
button label inverted, and a link that points nowhere.

---

## 15. The final hardening pass (sync, media layout, Home, PWA, security)

One pass over everything the owner reported as rough, each fix proved by a gate before it landed.

### 15.1 Image size and alignment in Full edit

The sheet sets `img{display:block;margin:.35em auto}`, so an `@@right:small@@` directive resized a
photo on the desk but could never move it: a block with auto margins is centred whatever its box says.
Alignment now also drives the media element's own margins, on screen and in the exported sheet's style
block (both are gated, and both mutants are caught). The desk gained a **Photo layout** button beside
**Image**: `deskMediaHint()` finds the media token on the caret's line (nearest above, then below),
`openDeskMediaPop()` points the reading view's own size/alignment pop-up at it, and
`applyDeskMediaLayout()` writes the marker back through `updateMediaMarker()`, so the Markdown stays
the single source of truth and a resize still survives reload, export and sync. A stale wrapper left in
the hidden reading view can no longer be what the desk's buttons write to — the desk path runs first.

### 15.2 Home: paging, honest search, and a render budget

Rows were capped at 30 with no way to see the rest; now the list pages (`HOME_PAGE` 30, `HOME_STEP` 60)
and a *Show N more of M notes* button raises the page, resetting whenever the query or folder changes.
A search opens every branch that survived the filter, because a match three levels down inside a
collapsed folder used to be invisible while its root still claimed to match. `noteWords()` and the
search haystack are memoised per note (`id + updated + length`, dropped wholesale past 600 entries) and
the search field renders on a leading edge plus at most one render per 90 ms, so typing in a large
library costs one render per burst instead of one per key.

### 15.3 Sync that finishes what it started

A push that failed while the connection stayed up (a 500, a dropped socket, a waking laptop) sat in the
queue until the next edit: the heartbeat only pulled. Now `cloudPush()` arms its own retry on failure —
4 s doubling to a 60 s ceiling, cleared on success and on sign-out — the 60 s heartbeat flushes the
queue before it pulls, and returning to a backgrounded tab flushes immediately. All three are gated,
including a live wait that watches the armed retry fire.

### 15.4 A real PWA

`manifest.webmanifest` (standalone display, three PNG icons in `icons/`: 192, 512 and a 512 maskable
whose mark stays inside Android's 66 % safe zone — drawn from scratch by `/tmp/mkicons.py`, no network),
apple-* tags for iOS, and shell **v9**, which precaches the manifest and icons and lets them ride the
cache-first lane. `registerOfflineShell()` says *G/note. updated itself* once when a new shell takes
over mid-session, and `wireInstallPrompt()` shows the header **Install** button only when the browser
actually offers `beforeinstallprompt`, hiding it again on `appinstalled` or in an already-standalone
window. Safari and Firefox never fire the event, so the button stays hidden there and their own menus
do the installing.

### 15.5 Security and caching posture

`vercel.json` now sends a Content-Security-Policy (`default-src 'self'`; inline styles/scripts, the
vendored libraries, Supabase over https and wss, Google's sign-in and Drive endpoints, YouTube players;
`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'` plus the preview
hosts so the owner's own tooling still embeds it), `Strict-Transport-Security`,
`Cross-Origin-Opener-Policy: same-origin-allow-popups` (the Google pop-up keeps its opener, everyone
else loses it) and `Cross-Origin-Resource-Policy: same-origin`. Cache-Control: vendor files and icons
for a day or a week with `stale-while-revalidate`; `index.html`, `sw.js`, the manifest and everything
else `must-revalidate`, so no deploy is ever pinned by a stale browser cache.

### 15.6 Robustness

Photos decode with `decoding="async"` — `imagesReady()` already awaits `img.decode()` before
pagination, so the sheet measures identically while the main thread stays free for typing — and a
throw anywhere in the synchronous boot now leaves a readable `.fatal-error` card (*your notes are
still saved in this browser*) instead of a blank sheet.

### 15.7 Gates

`test_uninative_jsdom.mjs` 112 → **122**: alignment on screen and in the export, the desk's
caret-line resize (marker written, line kept, sheet figure re-rendered), the stale-wrapper refusal,
Home paging and its *Show more* button, search opening the holding branch, the memo actually being
read (the cache is poisoned and the next answer must come from it), the installable shell (manifest,
icons on disk, sw v9, button hidden), the install prompt lifecycle, the armed push retry with a live
4 s wait plus the heartbeat flush, and the boot guard. **380 checks across six suites, all `CLEAN`.**
Thirteen deliberate regressions were run against the new code and **all 13 were caught** — the screen
and export alignment rules removed, the desk branch removed, the paging button removed, the search
expansion removed, each memo's read removed, the install wiring removed, synchronous decoding
restored, the boot guard made to rethrow and to swallow, and the retry left unarmed.
