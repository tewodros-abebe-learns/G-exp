/* Headless verification of the G/note. cloud layer against a real Supabase project.
 *
 * There is no browser here, so this exercises exactly what the browser will do:
 * it loads the SAME vendored UMD bundle the app ships (vendor/supabase.min.js),
 * signs up two throwaway accounts, and asserts the guarantees the app depends on:
 *
 *   1. email sign-up returns a usable session immediately (mailer autoconfirm on)
 *   2. Row Level Security keeps account A's notes invisible to account B
 *   3. B cannot forge a row claiming A's owner_id
 *   4. owner_id defaults to auth.uid() so the client never has to send it
 *   5. the `rev` guard makes a stale write affect 0 rows (conflict detection)
 *   6. tombstone deletes survive a round-trip instead of resurrecting
 *   7. image bytes are private per-account and come back byte-identical
 *   8. app_state upserts per account
 *
 * Run:  node tools/tests/test_cloud_schema.mjs
 * The test users are removed at the end (and can be dropped with the SQL in
 * the footer comment if a run is interrupted).
 */
import fs from "node:fs";

export const SUPABASE_URL = "https://sqknldphrozmkimneioh.supabase.co";
export const SUPABASE_KEY = "sb_publishable_OlLqCIbS5Jt7NGY-uN23Kg_5IFyf_nk";
export const BUCKET = "gnote-images";

/* Load the vendored browser bundle in node, so this tests the real artifact. */
const umd = fs.readFileSync(new URL("../../vendor/supabase.min.js", import.meta.url), "utf8");
const sb = (0, eval)(umd + "\n;supabase");
const { createClient } = sb;

let failures = 0, checks = 0;
function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log("  PASS  " + name);
  else { failures++; console.log("  FAIL  " + name + (extra ? "  -> " + extra : "")); }
}

const stamp = Date.now().toString(36);
const emailA = `a-${stamp}@gnote.test`, emailB = `b-${stamp}@gnote.test`;
const PASSWORD = "correct-horse-" + stamp;
const client = (session) => createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, ...(session ? {} : {}) },
  global: session ? { headers: { Authorization: "Bearer " + session.access_token } } : {},
});

async function signUp(email) {
  const c = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signUp({ email, password: PASSWORD });
  if (error) throw new Error("signUp " + email + ": " + error.message);
  if (!data.session) throw new Error("signUp " + email + ": no session (is mailer autoconfirm off?)");
  return { supabase: c, session: data.session, uid: data.user.id, email };
}

const A = await signUp(emailA);
const B = await signUp(emailB);
console.log("\nTwo accounts created:");
console.log("  A " + A.email + "  " + A.uid);
console.log("  B " + B.email + "  " + B.uid);

/* ---- 1. session works for data access ---------------------------------- */
const { data: me } = await A.supabase.auth.getUser();
ok("1. session resolves to a user", !!me?.user && me.user.id === A.uid);

/* ---- 2/4. insert a note, owner_id defaults to auth.uid() --------------- */
const NOTE = "n" + stamp;
const now = Date.now();
const ins = await A.supabase.from("notes").insert({
  id: NOTE, title: "Unit 4", content: "# Force\n\n$F=ma$ ![diagram](gnote-img:i1)",
  created: now, updated: now, rev: 1, deleted: false,
}).select();
ok("4. insert succeeds and defaults owner_id to auth.uid()",
  !ins.error && ins.data?.[0]?.owner_id === A.uid, ins.error?.message || JSON.stringify(ins.data?.[0]?.owner_id));

/* ---- 2. RLS: B cannot see A's note ------------------------------------- */
const bSees = await B.supabase.from("notes").select("id");
ok("2. account B sees none of A's notes", !bSees.error && bSees.data.length === 0,
  bSees.error?.message || "B saw " + bSees.data.length + " row(s)");

/* ---- 3. B cannot forge A's owner_id ------------------------------------ */
const forge = await B.supabase.from("notes").insert({
  owner_id: A.uid, id: "evil" + stamp, title: "x", content: "x", created: now, updated: now,
});
const forged = await A.supabase.from("notes").select("id").eq("id", "evil" + stamp);
ok("3. B cannot write a row claiming A's owner_id",
  (!!forge.error || forged.data.length === 0), forge.error?.message || "row was accepted");

/* ---- 5. rev guard: a stale write must affect 0 rows -------------------- */
const fresh = await A.supabase.from("notes").update({ rev: 2, title: "Unit 4 (v2)", updated: Date.now() })
  .eq("id", NOTE).eq("rev", 1).select();
ok("5a. write with the current rev is accepted", !fresh.error && fresh.data.length === 1, fresh.error?.message);
const stale = await A.supabase.from("notes").update({ rev: 3, title: "stale clobber" })
  .eq("id", NOTE).eq("rev", 1).select();
ok("5b. write with a stale rev affects 0 rows (conflict detected, nothing lost)",
  !stale.error && stale.data.length === 0, stale.error?.message || "stale write landed");
const after = await A.supabase.from("notes").select("title, rev").eq("id", NOTE).single();
ok("5c. the note kept the fresh value", after.data?.title === "Unit 4 (v2)" && after.data?.rev === 2,
  JSON.stringify(after.data));

/* ---- 7. image bytes: private per account, byte-identical round-trip ---- */
const bytes = new Uint8Array(4096);
for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 0xff;
const path = A.uid + "/i1";
const up = await A.supabase.storage.from(BUCKET).upload(path, bytes, { contentType: "image/png", upsert: true });
ok("7a. A can upload into its own folder", !up.error, up.error?.message);
const bList = await B.supabase.storage.from(BUCKET).list(A.uid);
ok("7b. B cannot list A's image folder", !bList.error && (bList.data?.length ?? 0) === 0,
  bList.error?.message || "B listed " + bList.data?.length);
const bDown = await B.supabase.storage.from(BUCKET).download(path);
ok("7c. B cannot download A's image", !!bDown.error || !bDown.data, bDown.error?.message || "download succeeded");
const aDown = await A.supabase.storage.from(BUCKET).download(path);
const got = aDown.data ? new Uint8Array(await aDown.data.arrayBuffer()) : null;
ok("7d. A downloads its image byte-identically",
  !!got && got.length === bytes.length && got.every((v, i) => v === bytes[i]),
  aDown.error?.message || (got ? `length ${got.length}` : "no data"));
/* upsert over an existing object must work (re-sync of a changed image) */
const up2 = await A.supabase.storage.from(BUCKET).upload(path, bytes.slice(0, 1024), { contentType: "image/png", upsert: true });
ok("7e. re-upload with upsert replaces the object", !up2.error, up2.error?.message);

/* ---- 8. app_state per account ----------------------------------------- */
const st = await A.supabase.from("app_state").upsert({ key: "settings", value: { columns: 3, font: "serif" }, updated: now })
  .select();
ok("8a. A can upsert app_state", !st.error && st.data?.[0]?.value?.columns === 3, st.error?.message);
const stB = await B.supabase.from("app_state").select("key");
ok("8b. B cannot read A's app_state", !stB.error && stB.data.length === 0, stB.error?.message);

/* ---- 6. tombstone delete ------------------------------------------------ */
const del = await A.supabase.from("notes").update({ deleted: true, rev: 3, updated: Date.now() })
  .eq("id", NOTE).eq("rev", 2).select("deleted");
ok("6a. tombstone delete lands", !del.error && del.data?.[0]?.deleted === true, del.error?.message);
const alive = await A.supabase.from("notes").select("id").eq("deleted", false);
ok("6b. the tombstoned note is excluded from live queries", !alive.error && alive.data.length === 0,
  alive.error?.message);

/* ---- cleanup ------------------------------------------------------------ */
await A.supabase.storage.from(BUCKET).remove([path]);
await A.supabase.from("notes").delete().eq("id", NOTE);
await A.supabase.from("app_state").delete().eq("key", "settings");
const delA = await A.supabase.auth.admin?.deleteUser?.(A.uid);
console.log("\n" + (failures === 0
  ? `ALL ${checks} CHECKS PASSED against ${SUPABASE_URL}`
  : `${failures} of ${checks} checks FAILED`));
console.log("Note: the two @gnote.test auth users remain; drop them with the SQL below.");
console.log(`  delete from auth.users where email like '%@gnote.test';`);
process.exit(failures === 0 ? 0 : 1);
