-- Telegram-style profile fields + privacy, with a second "public" presentation
-- under the SAME account. Additive only; no data is removed or rewritten.
alter table public.users
  add column if not exists avatar_visibility text not null default 'everyone',
  add column if not exists about_visibility text not null default 'everyone',
  add column if not exists last_seen_visibility text not null default 'contacts',
  add column if not exists online_visibility text not null default 'contacts',
  add column if not exists read_receipts_enabled boolean not null default true,
  add column if not exists active_profile text not null default 'personal',
  add column if not exists public_display_name text,
  add column if not exists public_about text,
  add column if not exists public_avatar_url text,
  add column if not exists profile_updated_at timestamptz not null default now();

create index if not exists users_active_profile_idx on public.users (active_profile)
  where active_profile <> 'personal';
