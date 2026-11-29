-- =============================================================================
-- OmessengeR 2.0 — file sharing (ADDITIVE / NON-DESTRUCTIVE)
-- The supplied archive had no migration for these objects, which is why file
-- sharing reported "disabled" even after an admin enabled it. This migration
-- creates them and a PRIVATE Storage bucket. Re-running is safe.
-- =============================================================================

-- Per-user permission: default true preserves already-enabled deployments.
alter table public.users
  add column if not exists file_sharing_allowed boolean not null default true;
create index if not exists users_file_sharing_allowed_idx
  on public.users (file_sharing_allowed) where file_sharing_allowed = false;

-- Global settings row (id = 1). Seed uses ON CONFLICT DO NOTHING so an
-- administrator's saved choice is never overwritten.
create table if not exists public.om_file_settings (
  id                 integer primary key,
  enabled            boolean not null default false,
  max_bytes          bigint  not null default 10485760,
  allowed_mime_types jsonb   not null default '["image/jpeg","image/png","image/gif","image/webp","application/pdf","text/plain"]'::jsonb,
  updated_by         text,
  updated_at         timestamptz not null default now()
);
insert into public.om_file_settings
  (id, enabled, max_bytes, allowed_mime_types)
values
  (1, false, 10485760,
   '["image/jpeg","image/png","image/gif","image/webp","application/pdf","text/plain"]'::jsonb)
on conflict (id) do nothing;

-- Attachment metadata. The object lives in the private bucket; only metadata
-- is in this table. IDs are 32-char hex (text), not uuid.
create table if not exists public.om_file_attachments (
  id              text primary key,
  conversation_id text not null,
  sender_id       text not null,
  recipient_id    text,
  group_id        text,
  storage_path    text not null unique,
  original_name   text not null,
  mime_type       text not null,
  byte_size       bigint not null default 0,
  created_at      timestamptz not null default now()
);
create index if not exists om_file_attachments_conversation_idx
  on public.om_file_attachments (conversation_id, created_at);
create index if not exists om_file_attachments_group_idx
  on public.om_file_attachments (group_id, created_at);
create index if not exists om_file_attachments_sender_idx
  on public.om_file_attachments (sender_id);

-- Private bucket. public = false. Browser clients never receive a direct
-- object URL; downloads are authorised and streamed by the Edge Function.
insert into storage.buckets (id, name, public, file_size_limit)
values ('omessenger-files', 'omessenger-files', false, 52428800)
on conflict (id) do nothing;
