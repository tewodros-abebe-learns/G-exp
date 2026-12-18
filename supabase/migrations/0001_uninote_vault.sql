-- Uni.Note cloud vault (Supabase)
-- Notes/folders as owner-scoped rows, images in a private storage bucket,
-- atomic last-writer-wins RPCs, and Row Level Security everywhere.
-- Apply with: supabase db push  (or paste into the SQL editor)

create extension if not exists pgcrypto;

create table if not exists public.folders (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'Untitled Folder',
  parent_id text,
  level integer not null default 1,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint
);
create index if not exists folders_user_updated_idx on public.folders (user_id, updated_at desc);

create table if not exists public.notes (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  folder_id text not null default 'general',
  title text not null default 'Untitled Note',
  sections jsonb not null default '[]'::jsonb,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint
);
create index if not exists notes_user_updated_idx on public.notes (user_id, updated_at desc);
create index if not exists notes_user_folder_idx on public.notes (user_id, folder_id);

create table if not exists public.media (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  filename text,
  mime text not null default 'application/octet-stream',
  size bigint not null default 0,
  storage_path text not null,
  updated_at bigint not null,
  primary key (user_id, id)
);
create index if not exists media_user_updated_idx on public.media (user_id, updated_at desc);

alter table public.folders enable row level security;
alter table public.notes enable row level security;
alter table public.media enable row level security;

drop policy if exists folders_owner_all on public.folders;
create policy folders_owner_all on public.folders for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists notes_owner_all on public.notes;
create policy notes_owner_all on public.notes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists media_owner_all on public.media;
create policy media_owner_all on public.media for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create or replace function public.push_note(
  p_id text, p_folder_id text, p_title text, p_sections jsonb,
  p_created_at bigint, p_updated_at bigint, p_deleted_at bigint default null
) returns public.notes
language plpgsql security invoker set search_path = public as $$
declare result public.notes;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into public.notes (id, user_id, folder_id, title, sections, created_at, updated_at, deleted_at)
  values (p_id, auth.uid(), coalesce(p_folder_id, 'general'), coalesce(p_title, 'Untitled Note'), coalesce(p_sections, '[]'::jsonb), p_created_at, p_updated_at, p_deleted_at)
  on conflict (id) do update set
    folder_id = excluded.folder_id,
    title = excluded.title,
    sections = excluded.sections,
    updated_at = excluded.updated_at,
    deleted_at = excluded.deleted_at
  where public.notes.user_id = auth.uid() and public.notes.updated_at < excluded.updated_at;
  select * into result from public.notes where id = p_id and user_id = auth.uid();
  return result;
end $$;

create or replace function public.push_folder(
  p_id text, p_name text, p_parent_id text, p_level integer,
  p_created_at bigint, p_updated_at bigint, p_deleted_at bigint default null
) returns public.folders
language plpgsql security invoker set search_path = public as $$
declare result public.folders;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into public.folders (id, user_id, name, parent_id, level, created_at, updated_at, deleted_at)
  values (p_id, auth.uid(), coalesce(p_name, 'Untitled Folder'), p_parent_id, coalesce(p_level, 1), p_created_at, p_updated_at, p_deleted_at)
  on conflict (id) do update set
    name = excluded.name,
    parent_id = excluded.parent_id,
    level = excluded.level,
    updated_at = excluded.updated_at,
    deleted_at = excluded.deleted_at
  where public.folders.user_id = auth.uid() and public.folders.updated_at < excluded.updated_at;
  select * into result from public.folders where id = p_id and user_id = auth.uid();
  return result;
end $$;

insert into storage.buckets (id, name, public, file_size_limit)
values ('vault-media', 'vault-media', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists vault_media_select on storage.objects;
create policy vault_media_select on storage.objects for select to authenticated
  using (bucket_id = 'vault-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists vault_media_insert on storage.objects;
create policy vault_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'vault-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists vault_media_update on storage.objects;
create policy vault_media_update on storage.objects for update to authenticated
  using (bucket_id = 'vault-media' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'vault-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists vault_media_delete on storage.objects;
create policy vault_media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'vault-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

create or replace function public.purge_old_tombstones() returns void
language sql security definer set search_path = public as $$
  delete from public.notes where deleted_at is not null and deleted_at < (extract(epoch from now()) * 1000)::bigint - 7776000000;
  delete from public.folders where deleted_at is not null and deleted_at < (extract(epoch from now()) * 1000)::bigint - 7776000000;
$$;

revoke all on function public.purge_old_tombstones() from public, anon, authenticated;
grant execute on function public.push_note(text, text, text, jsonb, bigint, bigint, bigint) to authenticated;
grant execute on function public.push_folder(text, text, text, integer, bigint, bigint, bigint) to authenticated;
