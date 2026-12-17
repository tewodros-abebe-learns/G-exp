-- G/note. cloud schema — version 1
--
-- This is the exact schema running in project sqknldphrozmkimneioh (it was
-- applied through the Supabase MCP as migration "gnote_cloud_schema_v1").
-- It is committed here so the backend can be rebuilt from source: create a new
-- project, run this file, then paste the project URL + publishable key into
-- CLOUD_CFG near the bottom of index.html. See CLOUD.md for the full runbook.
--
-- Design notes:
--   * owner_id defaults to auth.uid(), so a client never has to send it and can
--     never send someone else's. Row Level Security is the whole access model —
--     the publishable key in index.html grants nothing on its own.
--   * updated is the CLIENT clock in ms, which is what mergeNotesStore() already
--     compares locally; server_updated is the server's own timestamp and exists
--     only for debugging and for ordering by arrival.
--   * rev is an optimistic lock. A write that carries a stale rev affects 0 rows
--     instead of clobbering the newer version, and the client then reconciles.
--   * deleted is a tombstone, not a removal. Without it, the other device would
--     simply re-upload its copy and the note would come back.

-- ---------------------------------------------------------------- notes

create table if not exists public.notes (
  owner_id       uuid        not null default auth.uid(),
  id             text        not null,
  title          text        not null default 'Untitled note',
  content        text        not null default '',
  created        bigint      not null,
  updated        bigint      not null,
  rev            integer     not null default 1,
  deleted        boolean     not null default false,
  server_updated timestamptz not null default now(),
  primary key (owner_id, id)
);

-- the pull query is "my live notes, newest first"
create index if not exists notes_owner_alive_updated_idx
  on public.notes (owner_id, deleted, updated desc);

alter table public.notes enable row level security;
alter table public.notes replica identity full;   -- so Realtime emits the new row

drop policy if exists "notes owner only" on public.notes;
create policy "notes owner only" on public.notes
  for all to public
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ------------------------------------------------------------- app_state
-- Small per-account UI/state values (the notes library itself lives in notes).

create table if not exists public.app_state (
  owner_id uuid   not null default auth.uid(),
  key      text   not null,
  value    jsonb  not null,
  updated  bigint not null,
  primary key (owner_id, key)
);

alter table public.app_state enable row level security;
alter table public.app_state replica identity full;

drop policy if exists "app_state owner only" on public.app_state;
create policy "app_state owner only" on public.app_state
  for all to public
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ---------------------------------------------------------------- grants

grant usage on schema public to anon, authenticated, service_role;
grant all on public.notes     to anon, authenticated, service_role;
grant all on public.app_state to anon, authenticated, service_role;

-- ---------------------------------------------------------------- images
-- Private bucket. Objects live at gnote-images/<account uid>/<image id>, so the
-- folder check below is what keeps one account from reading another's pictures.
-- file_size_limit matches CLOUD_MAX_BYTES in index.html: a larger picture is
-- downscaled client-side before upload rather than failing.

-- storage.buckets.name is NOT NULL with no default, so it must be supplied
-- explicitly — omitting it makes this migration fail on a brand-new project.
insert into storage.buckets (id, name, public, file_size_limit)
values ('gnote-images', 'gnote-images', false, 10485760)
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit;

drop policy if exists "gnote images read"   on storage.objects;
drop policy if exists "gnote images insert" on storage.objects;
drop policy if exists "gnote images update" on storage.objects;
drop policy if exists "gnote images delete" on storage.objects;

create policy "gnote images read" on storage.objects
  for select to public
  using (bucket_id = 'gnote-images' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "gnote images insert" on storage.objects
  for insert to public
  with check (bucket_id = 'gnote-images' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "gnote images update" on storage.objects
  for update to public
  using (bucket_id = 'gnote-images' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'gnote-images' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "gnote images delete" on storage.objects
  for delete to public
  using (bucket_id = 'gnote-images' and (storage.foldername(name))[1] = auth.uid()::text);

-- ------------------------------------------------------------- realtime
-- Another device's write should arrive without waiting for the next poll.

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public' and tablename = 'notes'
  ) then
    alter publication supabase_realtime add table public.notes;
  end if;
end $$;
