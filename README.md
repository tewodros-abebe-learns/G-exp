# Uni.Note

Academic notes with Markdown, LaTeX, images and video — stored **on your device first**, mirrored to a **folder on your phone**, and synced privately to **your own Supabase cloud account**.

Built from the open-source [Uni-note](https://github.com/tewodros-abebe-learns/Uni-note) project, with the Firebase/Firestore storage layer replaced end to end.

## Storage model (two options, both yours)

| Layer | What it does | Where the data lives |
| --- | --- | --- |
| **1. Device (always on)** | Every save lands here first. Notes are one IndexedDB record each; images are blobs. No 5 MB quota, no network wait. | Your browser's database on this device |
| **2. Phone folder (optional)** | Mirrors each note as a readable `.json` file and each image as a binary file into a folder you choose, plus a `vault.json` manifest. Restore from it at any time. | A folder you pick (File System Access API) or the app's private persistent device folder (OPFS) where the platform has no folder picker |
| **3. Cloud (optional)** | Notes, folders and images sync to Supabase. Row Level Security, private storage bucket, last-writer-wins RPCs, per-note sync queue. | Your Supabase project |

There is **no Google sign-in**. Accounts are email + password (Supabase Auth), and the app is fully usable without any account.

## Why this is more reliable than the original

- **No Firestore 1 MB document limit / media chunking.** Notes are Postgres rows; images are real objects in a private bucket (up to 50 MB each, compressed client-side first).
- **No localStorage quota failures.** The vault moved to IndexedDB, written per note instead of rewriting the whole vault JSON on every keystroke.
- **Saves never wait for the network.** Cloud writes are queued durably (IndexedDB outbox) and replayed automatically.
- **Deletes are tombstones** that cannot be resurrected by a stale device.
- **Large vaults stay fast:** incremental pulls with a cursor, pagination in 500-row pages, throttled/background refresh, one bucket listing for media health instead of one request per image, and device mirroring that only rewrites changed files.
- **XSS-hardened rendering** (DOMPurify + KaTeX), a strict CSP on the deployed app, and RLS on every table and storage object.

## Local development

```sh
npm ci
npm run dev      # http://localhost:3000
```

```sh
npm run lint     # TypeScript
npm test         # unit + persistence tests
npm run build    # production bundle in dist/
npm run check    # all of the above
```

Node 20.19+ or 22.12+. No server secrets are required.

## Deployment

Live at **https://uni-note-vl.vercel.app** (preferred) — the legacy host https://uni-v3-murex.vercel.app keeps serving the same deployment (Vercel project `uni-v3`, linked to this repository, build `npm ci` → `npm run build` → `dist`).

Environment variables are optional because the public Supabase URL and anon key are compiled in as defaults. To point at another Supabase project, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in Vercel and run `supabase/migrations/0001_uninote_vault.sql` on that project.

## Using the phone folder

1. Open **Account & Settings → On-device copy**.
2. **Choose folder** (Chromium browsers): pick any folder; the app writes `Uni.Note/<vault>/notes/*.json`, `media/*` and `vault.json` there. Access is re-confirmed by the browser after restarts.
3. If the device has no folder picker (common on Android/iOS browsers), use **Use device storage**: the same files are written to the app's private, persistent origin folder (OPFS).
4. **Restore from this folder** merges a backup back into the vault and re-imports its images.

The app also gives you a regular JSON/Markdown/HTML export, which is the safest way to move a vault to another phone.

## Project layout

```
src/lib/localVault.ts   IndexedDB vault + memory mirror + legacy migration
src/lib/deviceFolder.ts phone/OPFS folder mirror, restore
src/lib/backend.ts      Supabase auth + cloud sync + media + outbox
src/lib/trash.ts        IndexedDB-backed 30-day trash
src/components/account.tsx  sign-in and device-storage UI
supabase/migrations/    cloud schema, RLS policies and RPCs
```
