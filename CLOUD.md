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

- `site_url` = `http://localhost:8000`, redirect allow-list covers `localhost`, the Arena
  preview host (`*.e2b.app`) and `https://g-note-beta.vercel.app`.
  **Tighten this once you have a permanent domain** — remove `*.e2b.app` and add your own.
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
- The imported `deploy/` bundle is **stale** relative to `index.html` (regenerating it changes
  all 8 files — the committed copy predates ~80 KB of app code). It will be regenerated when
  the cloud layer lands, so both builds agree again.
