-- OmessengeR additive Google Identity Services migration.
-- Run once in the Supabase SQL Editor after a backup.
-- This stores Google's stable `sub`, never a Google password or client secret.
alter table public.users add column if not exists google_sub text;
alter table public.users add column if not exists auth_provider text not null default 'password';
create unique index if not exists users_google_sub_unique on public.users(google_sub) where google_sub is not null;

-- Optional integrity check for supported providers:
-- alter table public.users add constraint users_auth_provider_check
--   check (auth_provider in ('password','google'));
