# G/note.

Paste **Markdown + LaTeX** → get a clean, print-ready A4 page → **Export PDF**.

The sheet opens as **Uni.note's clean page**: one column, 20 mm margins, 11 pt serif, 1.7 leading,
soft-black ink on white. The measured **GPAI Cheatsheet Builder** original is one preset away — **Paper**:
**Liberation Serif 6.5pt, A4, 10mm margins, 3 columns, ~4.8mm gutters, KaTeX math** — and that match is
still real: the exported PDF embeds the same LiberationSerif + KaTeX fonts as the original.

## Use it

- **Live:** **https://mi-note-taking.vercel.app** (same app, also served at https://g-note-cloud.vercel.app) — works with no account at all, and nothing you paste leaves your browser unless you sign in and ask it to. (The original, cloud-free edition still lives at https://g-note-beta.vercel.app.)
- **Offline / anywhere:** unzip `g-note.zip`, keep `index.html` and `vendor/` together, and open `index.html` in Chrome/Edge (or serve the folder with any static server, e.g. `python3 -m http.server`). All libraries and fonts are vendored — no internet needed.

The two versions run the *identical* app code. The folder version (`index.html` + `vendor/`) is fully self-contained; the deployed version loads the same pinned library versions and metric-identical fonts from CDN (see *Deployment* below).

## Notes, autosave, undo — local first

Everything is stored **in your browser** (synchronous `localStorage`, plus IndexedDB for image bytes), so work survives refreshes, tab closes and restarts — with or without an account:

- **Autosave:** every keystroke is mirrored to storage immediately; the notes library and undo history are written a beat later and force-flushed when the tab hides/closes. Nothing is ever "pending" when you refresh.
- **Notes library:** the **Notes** button (top bar) lists your notes — create, open, rename (inline, or via the name box above the editor) and delete. Deleting is reversible: a deleted note goes to **Recently deleted** for **30 days** (per signed-in account, up to 200 entries, folder included), where it can be put back or deleted forever. The open note's name also becomes the exported **PDF / .md filename**. Your existing single-note save is adopted automatically as the first note.
- **Undo / redo:** the ↶ / ↷ buttons (or **Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y**) step through up to **3 edits backwards and 3 forwards**, per note, and the stacks survive reloads. A continuous typing burst counts as one edit; inserting an image, importing, loading the sample or clearing each count as one step.
- **Images without the base64 wall:** pasted/dropped/inserted images are stored in the browser and appear in the editor as a short `![name](gnote-img:…)` tag — easy to move or delete like any line. The preview and the exported PDF still show the full image (tags are expanded right before rendering). **Save .md** writes a fully self-contained file with the image data inlined; importing such a file migrates its blobs back into tags.
- **One theme setting, three variants:** Light, Dark and **Full Dark** (true black, for OLED) recolour the chrome, the desk and Read from a single button, and the choice is remembered per account. The sheet and the PDF always keep exactly the colours you designed — the theme never leaks into print.
- Corrupt/foreign storage values are normalised or ignored safely. If storage is full or blocked, the write is **held and retried** instead of dropped: the save pill says `NOT saved` while it is pending, a `storage` event from another tab re-flushes the queue, and one throttled toast tells you to export a backup. **Save .md** works either way. Writes to the same key are also **serialised** (one lane per key), so a slow cloud push can never land on top of a newer local save.

## Home & Read — the Uni.note merge

Two things came over from [Uni.note](https://github.com/tewodros-abebe-learns/Uni-note) and were rebuilt
inside this app's zero-build, Supabase-backed architecture — no React, no second backend, no build step:

- **A Home page — and always the landing page.** Opening the URL shows Home: a hero card, a search box
  (press `/` to jump into it), **Recent notes** rows and **Folders** rows. No stored preference can pin the
  boot screen anywhere else; only an explicit `#editor` (or `#desk`) hash opens the studio directly.
  Each note row's **⋯** menu offers **Open** (the reading view), **Full edit** (the design studio), rename
  and delete. **Folders nest**: a folder can live inside another (to fifty levels), the tree expands and
  collapses per branch and remembers which branches were open, and clicking a folder filters the notes to
  it and everything under it. A **breadcrumb trail** above the list shows where you are, and every crumb is
  a way back out. Folders can be created, renamed, moved and deleted — *Move* offers every legal
  destination and refuses to put a folder inside itself or inside one of its own sub-folders, and deleting
  a folder lifts its sub-folders up to where it was and un-files its notes rather than deleting them.
- **A Read button, immediately left of Share.** It opens the note as a distraction-free page with its own
  **Preferences**: three themes (Light, Dark, and Full Dark for OLED screens), five reading faces
  (Google Sans, Source Serif, Lora, Lexend, JetBrains Mono — all bundled, so they work offline) shown as
  Uni.note-style cards with the *quick brown fox* sample and a one-line description, plus Font size /
  Weight / Measure / **Zoom level** sliders, a **storage meter** for this device, **Toggle fullscreen**,
  **Export this note or one section** — to a file, or straight to **Google Drive** — and
  **Import a .md, .json or .html file**, which lands in the folder you are standing in rather than
  silently at the top of Home. Serif faces get looser
  leading, exactly as Uni.note does. Preferences are remembered on the device and apply to every note.
- **Sections and an outline.** A note is split by its own headings, never by a stored list: `#` makes a
  section when the note has any H1, otherwise `##` does, and the text before the first heading is a section
  of its own. The reading top bar names the section you are in and lists them all in an **Outline** drawer;
  picking one scrolls there and flashes the heading, and scrolling updates the drawer in turn.
  **Alt+↑ / Alt+↓** in the editor walks section by section.
- **Editing without leaving Read.** *Edit* in the reading top bar (or **⋯ → Open** then *Edit*) swaps the
  page for Uni.note's writing surface, in five labelled groups: **undo and redo**, **insert and place
  media**, **format the selected words** (bold, italic, underline, highlight), **where you are in the
  note** (the section name, the word count and the reading time) and **view and save** (**Raw Markdown ⇄
  preview**, **Save**). Three controls open Uni.note's **pop-up editors** — *Insert*
  (photo, video, formula), *Format* and *Colour* — and a video or photo is finished in its own pop-up
  (URL field with live validation, size chips, alignment chips) or with the **gear on the media itself**. Images go through the desk's own storage pipeline (downscaled, stored,
  replaced by a short `gnote-img:` tag), and Save writes through the desk's textarea and `saveNotesStore()`,
  so multi-tab merging, history and the cloud push behave exactly as they do at the desk. Back and `Esc`
  leave the editor first and the reading view second; **Full edit in the design studio** (preferences panel)
  or **⋯ → Full edit** (Home) is the only door to the full desk.
- **`@@align:size@@` media directives.** Put `@@center:large@@` after an image or a YouTube link and the
  reading view honours it: `left|center|right` and `small|medium|large|full` = 35 / 65 / 85 / 100 % of the
  measure. Unrecognised markers are cleaned out of the text instead of being shown. The gear on each photo
  or player edits that marker **in the note's markdown**, so the choice survives a reload, another device
  and an export — and the wrapper answers on screen immediately, before the re-render.

**YouTube now plays — where a player can exist.** In Read (and only there) a YouTube link becomes a real
privacy-enhanced player (`youtube-nocookie.com`, `loading="lazy"`, `referrerpolicy`, fullscreen allowed,
and a `?t=2m5s` start time honoured as `start=125`). Everywhere the content is destined for paper — the
desk's sheet, Export and Share — the same line renders a **print card** instead: the video's title or id,
its watch URL, and "Opens at 125 seconds. A player cannot be printed, so the link is here instead."
An iframe cannot survive the print pipeline, so it is never allowed near it; gates assert both faces, and
that a URL nobody recognised stays an ordinary link.

One deliberate difference remains, to protect what already worked:

- **Folders live in the browser, per signed-in account.** Notes and images remain the cloud-synced data;
  folder grouping is device metadata, namespaced by account so switching accounts never mixes them.
  Folder names, filings and reading preferences are mirrored into the account's own `app_state` rows
  (last-writer-wins per key, and a newer local filing is never undone by an older cloud copy).

Everything is covered by `tools/tests/test_unimerge_jsdom.mjs` (**53 checks**),
`tools/tests/test_uniparity_jsdom.mjs` (**32 checks** for the inline editor, the preference-panel features
and the landing rule) and `tools/tests/test_uninative_jsdom.mjs` (**122 checks** for the Uni.note-native
design system, the media layer, the pop-ups, sections and outline, export and import, the folder tree,
Recently deleted, the storage retry lanes, the state sync, the Drive button and the installable-shell
gates), which run next to the other suites —
**380 checks across six suites**, all of which must end `CLEAN` before a deploy.

## Cloud sync (optional) — **Cloud** button, top bar

Sign in and your notes, images and links follow you to any device. Sign out — or never sign in at all — and the app is exactly the local-first app above. The browser store stays the live copy: typing, undo, rendering, Export and offline editing never wait on a network.

- **No server of ours.** The app is still a static page. Your data lives in a [Supabase](https://supabase.com) project (Postgres + Storage) on the **Free** plan, reached directly from the browser with the publishable key. That key is public by design and grants nothing on its own: **Row Level Security** limits every request to `owner_id = auth.uid()`, so each account can only ever read or write its own rows and image folder.
- **Sign in** with email + password (no confirmation email needed), or with **Continue with Google** once the one-time OAuth setup in `CLOUD.md` §4 is done. Supabase renews the session silently, so you sign in once and stay signed in.
- **Several accounts on one browser are isolated.** Every local key and the IndexedDB image store are namespaced per account, so signing out of one and into another can never show — or upload — the previous person's notes. This is verified by `tools/tests/test_cloud_local.mjs`.
- **Sync is debounced, not per keystroke.** Local storage is written on every keystroke as before; the cloud is pushed after ~2 s of idle, on reconnect, and when another device changes something (Supabase Realtime). Unsent changes are journaled locally, so closing the tab mid-sync loses nothing.
- **Conflicts cannot destroy work.** Each write carries the server revision it was based on. If another device moved first, the write affects 0 rows, the newer version wins the note, and your version is kept beside it as a separate `(unsent edits …)` note.
- **Deletes are tombstones**, so a note deleted on one device does not come back from another.
- **Images** upload as real bytes to a private `gnote-images/<account>/<id>` storage object; the `![name](gnote-img:…)` tag in the editor is unchanged, and the browser keeps its own cached copy so previews and PDFs stay instant and offline-capable.
- **Signing out does not empty the desk.** Notes written *while* signed in are copied back into this
  device's own workspace — same ids, so signing in again merges instead of duplicating — the folders merge
  exactly the way a pull merges them, and the pictures come with them. What is on this device stays here.
- **A missing picture is reported honestly, and heals itself first.** Before Home says an image could not be
  found, it asks this browser and then the cloud bucket: an image that merely fell out of memory is put back
  silently, one still on its way up is reported as *on the way* in a softer blue, and only a picture that is
  in neither place is called missing — naming the note that holds it, with a **Retry cloud sync** button.
  When the bucket cannot be listed, nothing is claimed at all.
- **Export all / Restore all** (in the Cloud panel) writes a single self-contained `.json` archive of every note and image, and reads one back. Supabase's Free plan has **no automatic backups**, so this is your insurance — and it means you are never locked in.

Free-tier limits worth knowing: **1 GB** of image storage, 5 GB/month of egress, and a project that **pauses after ~7 days of no activity** (the app says so plainly instead of failing silently; press *Resume* in the Supabase dashboard). Full details, the exact schema and the Google OAuth click-sheet are in **`CLOUD.md`**; the reasoning behind these choices is in **`PLAN.md`**.

## Save an export to Google Drive

**Export → Save to Google Drive** puts the export you just chose — one section, one note or everything, in
Markdown, JSON or a self-contained web page — straight into your own Drive, then offers a link to the file
it wrote.

- **One-time setup, about two minutes.** A static page cannot hold a secret and Google requires the origin
  to be listed against the client, so the first click opens a card that asks for an **OAuth client ID** and
  prints the exact origin to authorise. The click-sheet is in `CLOUD.md` §14. A client ID is a public
  identifier, not a password.
- **The narrowest scope that works:** `drive.file` — the app can create a file and then see only the files
  *it* created. It cannot list, read or touch anything else in your Drive. This permission is separate from
  the note-sync account: notes sync to Supabase, Drive is yours.
- **No token is ever stored.** The access token lives in memory for its hour; only the client ID is written
  to `localStorage`. An expired token is renewed once, silently, in the middle of a save.
- **Forget it** from the same card: one click removes the client ID and the button returns to
  *Set up Google Drive*.

`PLAN.md` still stands: Drive is an *export destination*, not a sync backend — it has no revisions, no
tombstones and no queries, so nothing about cloud sync changed when this button arrived.

## What you can paste

| Content | Syntax |
|---|---|
| Title / sections | `#`, `##` (ruled GPAI section), `###` sub-section — the same headings split the reading view into sections |
| Inline math | `$F=ma$`, `\(F=ma\)` |
| Display math | `$$E_k=\tfrac12mv^2$$`, `\[…\]`, `\begin{aligned}…\end{aligned}`, `cases`, `pmatrix`… (KaTeX) |
| Tables | GitHub-flavoured Markdown tables (math allowed in cells; captions and `<tfoot>` survive splitting) |
| Images | `![alt](url)`, **Image** button, or paste / drag an image file into the editor (auto-embeds) |
| Diagrams | raw inline `<svg>…</svg>` (sanitised; `<use>` may only reference local defs) |
| Links | `[text](https://…)` — clickable in the exported PDF |
| Code | `` `inline` `` and fenced blocks — `$` inside code stays literal |
| Manual breaks | `<!-- column-break -->`, `<!-- page-break -->` on their own line; `<!-- keep-topic -->` keeps the next section in one column |

A ⚠ badge lists every formula that failed to render (with the KaTeX error) instead of silently printing garbage.

## Design studio

The workspace follows the natural workflow: **Content → Design → Preview**. The Design button collapses the middle panel when you want more room; on smaller screens it becomes a drawer. Design controls style the *sheet only* — never the interface, and never your content.

Start from a preset — **Clean** (the default page), **Paper** (the measured GPAI original), **Compact**,
**Readable**, or **Spacious** — then fine-tune:

- **Layout:** columns (1/2/3/4), A4/US Letter, page margin (0–30 mm), space between columns (0–8 mm) — and **sheet background colour** (White, Cream, Butter, Sage, Mist, or any custom colour; white is the exact GPAI original and the tint prints too when *Background graphics* is ON).
- **Typography:** **font** — *Serif · GPAI* (Liberation Serif, the exact original), *Sans* (Liberation Sans), *Georgia*, or *Jakarta* (Plus Jakarta Sans; formulas always typeset in KaTeX) — font size (6–12 pt), precise line spacing (1.05–1.85×), **space between words**, **space after sentences** (0–0.6em; 0 is the GPAI original, ~0.25–0.3em is a subtle “double space”), **space after paragraphs**, and **body-text boldness (400–700)**. Under *More spacing*: letter spacing, list-item gap, list indentation, space before/after headings, first-line indent. Under *Emphasis & headings*: weight of `**bold**` text/table headers and heading weight, independently of body weight. Justify is a switch, and **Line flow** chooses *Hyphenate · GPAI* (words may break across lines, exactly like the original) or *Whole words* (never breaks a word — no “quanti-tative”).
- **Flow modes:** *Layout → Keep topics intact* moves a section that no longer fits in a column to the **top of the next column** instead of starting it at the column foot (sections taller than a column still split, so nothing is ever lost). For one specific section, put `<!-- keep-topic -->` on its own line above it (the ▤ button in the editor inserts it at your cursor line) — that topic then stays in one column even with the mode off. Both modes are off by default because the GPAI original hyphenates and splits freely; the exported PDF follows whatever the preview shows.
- **Content spacing:** breathing room around display formulas, table-cell padding, and section rules.
- **Page details:** footer text and page numbers.
- **Preview:** *Fit page* keeps the whole sheet visible as the window/panel changes; moving the zoom slider or pressing **100%** switches to manual zoom. Pagination is always measured at true print scale, so preview zoom never changes page breaks.

**Reset all design settings** (or the **Clean** preset) restores the Uni.note page exactly: white sheet,
soft-black ink, serif, one column, 20 mm margins, 11 pt / 1.7, single sentence spacing. The **Paper**
preset restores the measured GPAI original exactly: white sheet, serif, 6.5pt/1.24, three columns, 4.8 mm gutters.

Notes: word spacing sets the base space; on justified lines the browser may stretch it further to fill the column. Sentence spacing wraps only real sentence-final words (never decimals, abbreviations followed by lowercase, code, or math) and never changes the text itself. Liberation Serif ships physical 400/700 faces, so intermediate weight values are mapped/synthesised by the browser — the 400 and 700 endpoints are exact.

## Paper, text and margins

- **Page margin runs 0–30 mm** in half-millimetre steps (it used to stop at 15 mm), so a sheet can go
  edge-to-edge or leave a wide binding margin. Values outside the range are clamped, and a saved sheet from
  an older version still loads unchanged.
- **Paper and text colour are separate settings, each with a hex field.** Type `#FDF0CD`, `fdf0cd`, `#FC0` or
  `FC0` into *Paper colour* or *Text colour* and the sheet updates as you type. Five swatches and a colour
  picker sit beside each field for the mouse-only path. One parser (`hexColor`) handles every colour that
  reaches the sheet: it folds all four spellings to lowercase `#rrggbb` and returns the previous value for
  anything else, so a half-typed code is flagged in the field and never blanks the page — and an unrelated
  settings change will not erase what you are typing. Both colours persist, and Export/Share read the paper
  colour from the same token, so the PDF matches the screen (keep *Background graphics* on when exporting a
  tinted sheet).

## Cleaned-up copy

Placeholder text, explanatory hint paragraphs, the hero blurb and the chatty status sentences are gone:
every field is named by a real `<label>` or `aria-label` instead, status reads `Saved in this browser` /
`Offline`, and no control carries a tooltip that merely repeats its accessible name. `test_polish_jsdom.mjs`
asserts the copy stays gone and that nothing lost its accessible name in the process.

Developer jargon is gone from the reader's side too: the *"Continue with Google is not switched on yet …
CLOUD.md §4"* explainer, the *"open the Supabase dashboard and press Resume"* instruction, the
*"your data lives in your own Supabase project"* architecture note and the *"check that the vendor/ folder
is deployed beside index.html"* failure message. Each now reads as plain words — `Google sign-in is not
available here. Use your email and password.`, `Cloud storage is paused — your work stays safe in this
browser`, `Part of the app did not load. Refresh the page` — with the technical detail kept in the console
and in this file. Gates in `test_uniparity_jsdom.mjs` and `test_cloud_local.mjs` fail if any of those
sentences comes back.

## Downloading the PDF

**Export** (the button above the preview) → destination **Save as PDF**, paper **A4 or US Letter to match Layout**, **Margins: None**, **Scale: 100%**, **Background graphics ON**, **Headers/footers OFF**.
This uses the browser's print engine, so the PDF has **selectable text, vector-sharp math and working links** (deliberately *not* a rasterised screenshot-to-PDF). With default settings the output is a near-identical match to the original GPAI sheet: same font families, dominant 6.5pt text, and three-column geometry.

## How it works

1. Protect code fences/spans, then math, from the Markdown parser (in that order).
2. Marked (GFM) → DOMPurify → restore code, render math with **KaTeX**.
3. Post-process: tables → splittable wrappers, images/SVG → figures, links hardened, sentence spacing applied.
4. **Wait for images to decode**, then a deterministic paginator — always measuring at true print scale, regardless of preview zoom — packs blocks into fixed A4/Letter pages × N columns, splitting lists/paragraphs/tables (with repeated `thead`) at safe points, keeping headings with their following content, and auto-shrinking over-wide equations/tables. Split continuations don't acquire a false paragraph gap or first-line indent.
5. Print CSS (`@page`, exact page boxes) exports precisely what the preview showed.

## Deployment & redeployment

**Simplest path — GitHub + Vercel import (recommended):** push this folder's contents to a GitHub repo so that `index.html` and `vendor/` sit at the **repo root**, then import that repo at https://vercel.com/new with **Framework preset: Other** and **empty** build command, output directory, and install command. Vercel serves the static `index.html` directly — there is nothing to build. A complete, copy-paste handoff for anyone (human or AI) doing the GitHub push and Vercel import is in **`GITHUB_HANDOFF_PROMPT.md`**. The `deploy/` bundle and the existing project below are optional alternates.

**The live projects (this repo):** **https://mi-note-taking.vercel.app** (Vercel project **`mi-note-taking`**) and **https://g-note-cloud.vercel.app** (project **`g-note-cloud`**) — both connected to the GitHub repo **`tewodros-abebe-learns/G-exp`** and deployed from branch **`arena/9848f99c-g-exp`**. Zero-build static site: no server, no API routes, no environment variables, no install step. In the Vercel project settings the framework is recorded as *Vite* only because the API requires a non-empty preset for a project's first deployment — the build and install commands are **empty** and the output directory is `.`, so no build ever runs and Vercel simply serves the repo root. Set it to *Other* in the dashboard if you want the label to match. **https://mix-note.vercel.app**
is a third address for this same app: the hostname is attached to the `mi-note-taking` project, so all three
URLs serve one build, with no redirect and no rewrite in `vercel.json`. (The React edition on branch
`arena/526be751-g-exp` is a separate Vercel project, `uni-v3`, and is not part of this repo's deployments.)
Because `localStorage` is per hostname, each address starts as its own local workspace until you sign in and
let the cloud account carry the notes across — and Supabase's redirect allow-list still needs
`https://mix-note.vercel.app` added (`CLOUD.md` §1 says how, and why it is pending).

`supabase.co` is called directly from the browser, so there is nothing to proxy and no CORS setup: the publishable key in `index.html` plus Row Level Security is the whole access model.

The deployed files are generated from the single canonical `index.html` by **`tools/build_online.py`**, which writes `deploy/`:

- `index.html` shell + `app.css`/`sheet.css` (the one `<style>` split in original cascade order) + `app-1.js`…`app-4.js` (the one app `<script>` split at newline boundaries and reassembled by a tiny loader, so behaviour is byte-identical),
- libraries/fonts swapped to pinned CDN equivalents (KaTeX + DOMPurify hash-identical to the vendored copies; Tinos/Arimo are the metric twins of Liberation Serif/Sans),
- `manifest.json` with the SHA-1 of every file, so any deployment can be verified byte-for-byte.

**To ship an update:**

1. Edit the canonical `index.html` (and/or `vendor/`).
2. Run the no-browser suites — they are the regression gate:
   `cd tools/tests && npm install` once, then `node test_features_jsdom.mjs` (56 checks), `node test_cloud_local.mjs` (91 checks), `node test_unimerge_jsdom.mjs` (53 checks), `node test_polish_jsdom.mjs` (26 checks), `node test_uniparity_jsdom.mjs` (32 checks) and `node test_uninative_jsdom.mjs` (122 checks). All six must end `CLEAN` — each prints its own count, so these numbers cannot drift silently.
3. Run `python3 tools/build_online.py` to regenerate `deploy/` and confirm it prints `app.js reassembled == original: True`.
4. Commit and push the branch. Automatic deploy-on-push is **disabled** on this project, so then trigger the production deployment — in the Vercel dashboard open *g-note-cloud → Deployments → ⋯ → Redeploy*, or `vercel deploy --prod` from the repo root, or ask an agent with the Vercel connector to create a deployment from this branch with `target: production`.
5. Reload https://g-note-cloud.vercel.app and sanity-check: the sample renders (1 page, no ⚠ badge), and the footer pill reads *Cloud: Sign in to sync across devices.* — that line only appears when `vendor/supabase.min.js` loaded, so it doubles as a deploy check.

`deploy/` in this folder is the CDN-flavoured build produced by step 3. It is an **optional alternate** (it loads the same pinned libraries from jsDelivr/Fontsource instead of `vendor/`, so it needs internet); the live site is the self-contained repo root, which is what makes offline work.

`vercel.json` (repo root, copied into `deploy/` by the build) carries the security posture: a
Content-Security-Policy that allows only this origin, the vendored libraries, Supabase, Google's
sign-in/Drive endpoints and YouTube players (`object-src 'none'`, `base-uri 'self'`,
`frame-ancestors 'self'` plus the preview hosts), `Strict-Transport-Security`,
`Cross-Origin-Opener-Policy: same-origin-allow-popups` (so the Google pop-up keeps its opener) and
cache rules — vendor files and icons for a day or a week with `stale-while-revalidate`, everything
else (including `index.html`, `sw.js` and the manifest) `must-revalidate`, so a deploy is never pinned
by a stale browser cache. Not needed for local/offline use.

## Install it as an app (PWA)

The site is a complete progressive web app: `manifest.webmanifest` names it, gives it standalone
display and three real PNG icons in `icons/` (192, 512 and a 512 maskable whose mark stays inside
Android's safe zone), and `sw.js` (shell **v9**) precaches the manifest and icons with everything
else. After one visit the whole app — editor, preview, Export, folders — works with no connection;
navigations stay network-first so an online visit can never be pinned to an old build, and when a new
shell takes over mid-session you get one line: *G/note. updated itself*.

On Chrome, Edge and Android an **Install** button appears in the top bar exactly when the browser
offers a prompt (and disappears again in browsers that do not, where the browser's own menu installs
it instead). On iPhone and iPad: Share → *Add to Home Screen*; the apple-* tags give that shortcut the
icon and the standalone window. Already-installed windows never see the button again.

Two origin-related notes:

- Editor content and design settings live in `localStorage`, which is per-domain. They will **not** carry over between localhost, `file://`, or any two of `mix-note.vercel.app` / `mi-note-taking.vercel.app` / `g-note-cloud.vercel.app` — use **Save .md** first, then Import it at the other address.
- On the HTTPS URL, hotlinked `http://` images are blocked as mixed content (they are flagged in the ⚠ list). Paste images into the editor to embed them instead.

## The final hardening pass

- **Size and alignment in Full edit.** A photo's `@@right:small@@` used to resize it on the desk but
  leave it centred, because the sheet's `img` is a block with auto margins; alignment now drives the
  media's own margins on screen *and* in the exported sheet. The desk also gained a **Photo layout**
  button next to **Image**: it points the same size/alignment pop-up the reading view uses at the
  photo or video on the caret's line and writes the marker back into the Markdown.
- **Home.** Rows page 30 at a time with *Show N more* instead of silently stopping at 30; a search
  opens every branch that holds a match instead of hiding it inside a collapsed folder; per-note word
  counts and search haystacks are memoised; and a burst of typing renders at most once per 90 ms after
  the first keystroke.
- **Sync.** A push that fails while the connection stays up now retries itself (4 s, backing off to a
  minute), the 60 s heartbeat flushes the queue before it pulls, and returning to the tab flushes too —
  queued edits can no longer wait for the next keystroke.
- **Robustness.** Photos decode off the main thread (`decoding="async"`; pagination still awaits
  `img.decode()`), and a throw during boot leaves a readable card saying the notes are safe instead of
  a blank sheet.

## Known limits

- **Wide tables/equations** are shrunk/wrapped into a ~60mm column; there is no "span all columns" block yet. Split very wide tables, or switch to 2 columns.
- **KaTeX ≠ full LaTeX:** no TikZ, no custom macros/packages; `\ce{}` chemistry (mhchem) is not loaded. A MathJax fallback could be added later if needed.
- **Atomic blocks** (one huge image, or a single display formula taller than a column) are placed and flagged — resize the image or break the formula with `aligned`. Very long *unbreakable text* (a pasted minified-code line, a giant single token, a long URL) is now chunked and flows across columns instead of being clipped, so it is never lost in the PDF.
- **Deeply nested lists** that are taller than a column are one atomic item and get flagged; flatten the nesting or add a manual `<!-- page-break -->` if you hit that.
- **Hotlinked images** that block hotlinking or fail to load are flagged in the ⚠ list (paste the image instead to embed it).
- Column bottoms can show small white gaps where a heading/table was kept intact — the price of never slicing content mid-block.

## Files

- `index.html` — the whole app (UI + renderer + paginator + notes/autosave/undo); the canonical source.
- `vendor/` — Marked, DOMPurify, KaTeX (JS/CSS/fonts), supabase-js (UMD, for optional cloud sync), Liberation Serif + Sans, Plus Jakarta Sans, Playfair Display (woff2). Liberation fonts are freely licensed (SIL OFL / Liberation license); KaTeX/Marked/DOMPurify/supabase-js are MIT.
- `CLOUD.md` — the Supabase project record: URL and publishable key, the exact schema and RLS policies, how they were verified, the free-tier limits, the one-time Google OAuth click-sheet, and the pre-deploy bug audit.
- `supabase/migrations/` — the schema as runnable SQL, generated from the live project's catalog and parse-validated, so the backend can be rebuilt from source on a fresh Supabase project.
- `PLAN.md` — why Supabase rather than Google Drive, and the four design decisions behind the cloud edition.
- `GITHUB_HANDOFF_PROMPT.md` — copy-paste instructions for pushing this app to GitHub and importing it into Vercel (Framework: Other, no build).
- `deploy/` — the generated online build (regenerate with `tools/build_online.py`; don't hand-edit). Publish it with `vercel deploy --prod` or a dashboard drag-and-drop.
- `tools/build_online.py` — turns `index.html` into `deploy/` and prints a SHA-1 manifest.
- `tools/tests/` — Playwright suites: `test_final_audit_a.py` (multi-page, multi-image, feature-collision, hostile-content), `test_final_audit_b.py` (preference matrix, import/export edges, per-note isolation, responsive 320→1500px, storage-blocked boot), plus the persistence/undo/notes/dark/images, flow-modes/UI, new-features, and deploy-build regressions. Serve the folder over `python3 -m http.server 8000` (deploy on `:8010`) and run them from `tools/tests/`.
  Six suites need no browser and no Playwright — run them with plain `node` after `cd tools/tests && npm install` (they load the real `index.html` under jsdom):
  - `test_features_jsdom.mjs` — **56 checks** that the original app still works: note CRUD, undo/redo capped at 3, image tags, KaTeX math, GFM tables, code fences, DOMPurify (a hostile raw `<iframe>` or `onerror` is still stripped), the multi-tab merge rules, settings, flush, and the five faces of a pasted **YouTube URL**: a bare link plays in Read, a labelled link stays a link, the printed sheet shows only print cards, the directive reaches the right block, and the card names the video.
  - `test_unimerge_jsdom.mjs` — **53 checks** on the Uni.note merge: Read sits left of Share, the reading
    preferences (themes, five faces, size/weight/measure) apply and persist, legacy theme and font ids map,
    every `@@align:size@@` combination lands on the right element with the right width and no marker survives,
    **no iframe ever reaches the printed sheet**, Home renders/searches/opens/deletes, folders create, rename,
    filter and delete without losing notes, and folder state is account-scoped.
  - `test_polish_jsdom.mjs` — **26 checks** on the final polish: the 0–30 mm margin range and its clamping,
    `hexColor` across all four hex spellings, paper and text colour as independent settings that reach
    `--sheet-bg` / `--sheet-ink`, hex fields that refuse and flag a half-typed code without committing it
    or losing it to a re-sync, the declutter (no placeholders, no hint copy, every control still has an
    accessible name), and the inspector's sticky head being opaque with its group labels measured
    underneath it.
  - `test_uniparity_jsdom.mjs` — **32 checks** on Uni.note parity inside Read: the URL always lands on Home
    and no stored view preference survives, the inline editor opens with the note's text, Save commits to
    both the note and the desk, undo/redo walk the history, underline / highlight / `π` wrap the selection,
    S-M-L and the three alignments apply and persist, the YouTube pop-up rejects non-YouTube URLs, Raw Markdown
    toggles to a real rendered preview, zoom is clamped and applied, the storage meter moves with the data,
    the Export pop-up reaches every scope and format, the toolbar's five groups are all labelled with no
    loose button on the bar, and the cleaned-up copy stays clean.
  - `test_uninative_jsdom.mjs` — **112 checks** on the Uni.note-native rebuild: the palette token by token
    (and that no warm hex or per-component dark-theme fork is left anywhere in the file), the three themes
    propagating from one setting to the chrome, the desk, Read and `<meta name="theme-color">`, the clean
    default page and its five presets, a real player with its start time, print card, gear, resize and
    alignment written back into the markdown, the pop-up editors opening and closing (X, Escape, backdrop)
    without losing the reading view, Recently deleted (30 days, dedupe, restore with its folder, purge),
    the storage retry lane and its honest `NOT saved` pill, validated folder moves, the account `app_state`
    merge rules, sections derived from the note's own headings, the outline drawer and its scroll spy, a
    full export/import round trip in Markdown, JSON and self-contained HTML, the nested folder tree with
    its breadcrumbs and guarded move, where an import actually lands (the open folder on Home, the desk
    when Home is closed, an explicit destination, and never a folder left over from an earlier visit), the
    Google Drive save (the `drive.file` scope, the multipart upload, the silent token renewal, the friendly
    failures, and that no token ever reaches storage), and a desk that still boots, saves and re-renders
    after all of it.
  - `test_cloud_local.mjs` — **91 checks** on the cloud layer: per-account isolation, the signed-out no-op guarantees, image key namespacing, error mapping, Export-all/Restore-all, the conflict path, one gate per bug found in the pre-deploy audit (see `CLOUD.md` §7), the image-health audit (healed from the bucket, an upload still on its way, a bucket that will not list and therefore claims nothing), and persistence — what a reload finds in storage, and what a sign-out leaves on the desk.

  Every audit fix has a matching gate that was verified to **fail** when the fix is reverted, so none of them can silently regress.

  `tools/tests/test_cloud_schema.mjs` additionally asserts the live project's RLS, `rev` conflict guard, tombstones and private image storage over real HTTP — it needs network access to `supabase.co`, so run it from your own machine.
- `vercel.json` — static-deployment headers for Vercel; not needed for local/offline use.
- `DEMO_from_tool.pdf` / `.png` — output of the built-in Unit-4 sample at GPAI defaults, produced by this tool's own print pipeline in headless Chromium.
