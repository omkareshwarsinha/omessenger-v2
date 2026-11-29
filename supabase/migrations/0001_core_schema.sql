-- =============================================================================
-- OmessengeR 2.0 — core schema (ADDITIVE / IDEMPOTENT)
-- Preserves every table and column name used by the original application and
-- its api.php backend. Safe to run on an existing Supabase project: every
-- object uses IF NOT EXISTS and no data is dropped, truncated or rewritten.
-- =============================================================================

-- Helper for updated_at triggers ----------------------------------------------
create or replace function public.om_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- users ----------------------------------------------------------------------
create table if not exists public.users (
  id                     text primary key,
  username               text not null unique,
  username_lower         text unique,
  email                  text,
  password_hash          text,                 -- bcrypt; NULL for Google accounts
  recovery_phrase_hash   text,                 -- bcrypt of the normalised phrase
  google_sub             text unique,          -- Google's stable `sub`, never a password
  auth_provider          text not null default 'password',
  display_name           text,
  about                  text not null default '',
  avatar_url             text,
  public_key             text,                 -- E2E public key material
  crypto_caps            text,
  role                   text not null default 'user',
  token_version          integer not null default 0,
  file_sharing_allowed   boolean not null default true,
  banned_permanent       boolean not null default false,
  banned_until           timestamptz,
  ban_reason             text,
  fcm_token              text,
  push_topic             text,
  last_seen              timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
-- Backward compatibility with the supplied archive's Google migration.
alter table public.users add column if not exists google_sub text;
alter table public.users add column if not exists auth_provider text not null default 'password';
alter table public.users add column if not exists file_sharing_allowed boolean not null default true;
alter table public.users add column if not exists crypto_caps text;
create unique index if not exists users_google_sub_unique
  on public.users (google_sub) where google_sub is not null;
create index if not exists users_username_lower_idx on public.users (username_lower);
create index if not exists users_role_idx on public.users (role) where role = 'admin';

-- messages (direct) -----------------------------------------------------------
create table if not exists public.messages (
  id                    text primary key,
  conversation_id       text not null,
  sender_id             text not null,
  recipient_id          text not null,
  ciphertext            text not null default '',
  msg_type              text not null default 'text',
  reply_to              text,
  delivered_at          timestamptz,
  read_at               timestamptz,
  edited_at             timestamptz,
  deleted_for_sender    boolean not null default false,
  deleted_for_everyone  boolean not null default false,
  created_at            timestamptz not null default now()
);
create index if not exists messages_conversation_created_idx
  on public.messages (conversation_id, created_at);
create index if not exists messages_recipient_unread_idx
  on public.messages (recipient_id, read_at) where read_at is null;
create index if not exists messages_sender_idx on public.messages (sender_id);

-- groups ---------------------------------------------------------------------
create table if not exists public.groups (
  id            text primary key,
  name          text not null,
  creator_id    text,
  status        text not null default 'active',
  announce_only boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.group_members (
  id         text primary key,
  group_id   text not null,
  user_id    text not null,
  role       text not null default 'member',
  status     text not null default 'active',
  added_by   text,
  joined_at  timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (group_id, user_id)
);
create index if not exists group_members_user_idx
  on public.group_members (user_id, status);

create table if not exists public.group_messages (
  id            text primary key,
  group_id      text not null,
  sender_id     text not null,
  ciphertext    text not null default '',
  msg_type      text not null default 'text',
  reply_to      text,
  read_at       timestamptz,
  edited_at     timestamptz,
  deleted_for_sender   boolean not null default false,
  deleted_for_everyone boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists group_messages_group_created_idx
  on public.group_messages (group_id, created_at);

-- follows --------------------------------------------------------------------
create table if not exists public.follows (
  id            text primary key,
  follower_id   text not null,
  following_id  text not null,
  status        text not null default 'pending',
  created_at    timestamptz not null default now(),
  responded_at  timestamptz,
  unique (follower_id, following_id)
);
create index if not exists follows_follower_idx on public.follows (follower_id, status);
create index if not exists follows_following_idx on public.follows (following_id, status);

-- device identity -------------------------------------------------------------
create table if not exists public.device_identity (
  id           text primary key,
  device_id    text not null unique,
  user_id      text not null,
  device_name  text,
  platform     text,
  trust_status text not null default 'unknown',
  created_at   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  revoked_at   timestamptz
);
create index if not exists device_identity_user_idx on public.device_identity (user_id);

-- typing indicators ----------------------------------------------------------
create table if not exists public.typing_indicators (
  id              text primary key,
  conversation_id text not null,
  user_id         text not null,
  updated_at      timestamptz not null default now(),
  unique (conversation_id, user_id)
);

-- broadcasts / audit / reports -----------------------------------------------
create table if not exists public.broadcasts (
  id         text primary key,
  admin_id   text,
  text       text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id         text primary key,
  actor_id   text,
  target_id  text,
  action     text not null,
  details    jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

create table if not exists public.reports (
  id          text primary key,
  reporter_id text,
  target_id   text,
  reason      text,
  status      text not null default 'open',
  created_at  timestamptz not null default now()
);

-- updated_at maintenance (idempotent) ----------------------------------------
drop trigger if exists trg_users_updated_at on public.users;
create trigger trg_users_updated_at before update on public.users
  for each row execute function public.om_set_updated_at();
drop trigger if exists trg_groups_updated_at on public.groups;
create trigger trg_groups_updated_at before update on public.groups
  for each row execute function public.om_set_updated_at();
drop trigger if exists trg_group_members_updated_at on public.group_members;
create trigger trg_group_members_updated_at before update on public.group_members
  for each row execute function public.om_set_updated_at();
