-- Schema for the portfolio's blog. Run once in the Supabase SQL editor (steps in the README, "Writing posts").
-- Safe to re-run: every statement is idempotent.
--
-- Model
--   posts.draft      what the writer autosaves. Never visible to the public.
--   posts.published  the live version. Only changes when you press Publish / Update.
--   public_posts     the only thing anonymous readers can query: published fields, nothing else.
--
-- Who can write
--   Only users listed in blog_admins, and only after two-factor sign-in (JWT aal = 'aal2').

create extension if not exists pgcrypto;

-- Admins ---------------------------------------------------------------------------------------------
create table if not exists public.blog_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.blog_admins enable row level security;
revoke all on public.blog_admins from anon, authenticated;

-- True only for a listed admin who has completed MFA in this session.
create or replace function public.is_blog_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
     and exists (select 1 from public.blog_admins a where a.user_id = auth.uid());
$$;
revoke all on function public.is_blog_admin() from public;
revoke execute on function public.is_blog_admin() from anon;
grant execute on function public.is_blog_admin() to authenticated;

-- Posts ----------------------------------------------------------------------------------------------
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  draft jsonb not null default '{}'::jsonb,
  published jsonb,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Keeps a runaway paste from bloating the table; media lives in Storage, not inline.
  constraint draft_size check (pg_column_size(draft) < 2000000),
  constraint published_size check (published is null or pg_column_size(published) < 2000000)
);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists posts_touch on public.posts;
create trigger posts_touch before update on public.posts
for each row execute function public.touch_updated_at();

alter table public.posts enable row level security;
-- Supabase grants ALL on new tables to anon and authenticated by default (including TRUNCATE, which
-- ignores RLS). Start from nothing and grant only what the policies below need.
revoke all on public.posts from anon, authenticated;

drop policy if exists "admins read posts" on public.posts;
drop policy if exists "admins insert posts" on public.posts;
drop policy if exists "admins update posts" on public.posts;
drop policy if exists "admins delete posts" on public.posts;
create policy "admins read posts" on public.posts for select to authenticated using ((select public.is_blog_admin()));
create policy "admins insert posts" on public.posts for insert to authenticated with check ((select public.is_blog_admin()));
create policy "admins update posts" on public.posts for update to authenticated using ((select public.is_blog_admin())) with check ((select public.is_blog_admin()));
create policy "admins delete posts" on public.posts for delete to authenticated using ((select public.is_blog_admin()));
grant select, insert, update, delete on public.posts to authenticated;

-- Public view: published fields only. Owned by postgres, so it reads past RLS, but it can only ever
-- return the published copy of published posts.
create or replace view public.public_posts as
  select id, slug, published, published_at
  from public.posts
  where published is not null and published_at is not null;
revoke all on public.public_posts from anon, authenticated;
grant select on public.public_posts to anon, authenticated;

-- Media ----------------------------------------------------------------------------------------------
-- Public bucket, raster images and video only (no SVG: an SVG file is a document that can run script),
-- 60 MB per file.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'blog-media', 'blog-media', true, 62914560,
  array['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
        'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "admins read blog media" on storage.objects;
drop policy if exists "admins upload blog media" on storage.objects;
drop policy if exists "admins update blog media" on storage.objects;
drop policy if exists "admins delete blog media" on storage.objects;
create policy "admins upload blog media" on storage.objects for insert to authenticated
  with check (bucket_id = 'blog-media' and (select public.is_blog_admin()));
create policy "admins update blog media" on storage.objects for update to authenticated
  using (bucket_id = 'blog-media' and (select public.is_blog_admin()));
create policy "admins delete blog media" on storage.objects for delete to authenticated
  using (bucket_id = 'blog-media' and (select public.is_blog_admin()));
-- Storage's insert returns the new row, which needs SELECT. Admins only: the public still reads files by
-- URL through the public bucket, but can't list them.
create policy "admins read blog media" on storage.objects for select to authenticated
  using (bucket_id = 'blog-media' and (select public.is_blog_admin()));

-- Comments & reader profiles -------------------------------------------------------------------------
-- Reader profiles store only a chosen display name (syncs across devices; emails stay private in auth.users).
create table if not exists public.comment_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (length(trim(display_name)) between 1 and 60),
  updated_at timestamptz not null default now()
);
drop trigger if exists comment_profiles_touch on public.comment_profiles;
create trigger comment_profiles_touch before update on public.comment_profiles
for each row execute function public.touch_updated_at();

alter table public.comment_profiles enable row level security;
revoke all on public.comment_profiles from anon, authenticated;

drop policy if exists "public read comment profiles" on public.comment_profiles;
drop policy if exists "users insert own comment profile" on public.comment_profiles;
drop policy if exists "users update own comment profile" on public.comment_profiles;
create policy "public read comment profiles" on public.comment_profiles for select to anon, authenticated using (true);
create policy "users insert own comment profile" on public.comment_profiles for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "users update own comment profile" on public.comment_profiles for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
grant select on public.comment_profiles to anon, authenticated;
grant insert, update on public.comment_profiles to authenticated;

-- Comments require a verified Supabase Auth account (email magic link / OTP). Authors can edit/delete
-- their own comments; blog_admins (aal2) can moderate/delete any comment.
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  post_slug text not null check (post_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(post_slug) <= 80),
  user_id uuid not null references auth.users (id) on delete cascade,
  author_name text not null check (length(trim(author_name)) between 1 and 60),
  body text not null check (length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists comments_post_slug_created_at_idx on public.comments (post_slug, created_at asc);
create index if not exists comments_user_id_idx on public.comments (user_id);

drop trigger if exists comments_touch on public.comments;
create trigger comments_touch before update on public.comments
for each row execute function public.touch_updated_at();

alter table public.comments enable row level security;
revoke all on public.comments from anon, authenticated;

drop policy if exists "public read comments" on public.comments;
drop policy if exists "authenticated insert own comments" on public.comments;
drop policy if exists "users update own comments" on public.comments;
drop policy if exists "users or admins delete comments" on public.comments;
create policy "public read comments" on public.comments for select to anon, authenticated using (true);
create policy "authenticated insert own comments" on public.comments for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "users update own comments" on public.comments for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "users or admins delete comments" on public.comments for delete to authenticated using ((select auth.uid()) = user_id or (select public.is_blog_admin()));
grant select on public.comments to anon, authenticated;
grant insert, update, delete on public.comments to authenticated;
