-- =============================================================================
-- OmessengeR 2.0 — compatibility with the pre-existing production schema.
-- The live project was created by an older version of the app: some tables
-- use uuid ids and different column names. Every statement below is ADDITIVE
-- (add column / drop NOT NULL). No data is dropped, renamed or rewritten.
-- Apply on existing projects; harmless on a fresh install.
-- =============================================================================

-- Groups: legacy table has created_by (uuid, NOT NULL) and no name.
alter table public.groups add column if not exists name text not null default '';
alter table public.groups add column if not exists creator_id text;
alter table public.groups add column if not exists created_by text;
alter table public.groups alter column created_by drop not null;

-- group_members: legacy table has no surrogate id; typing_indicators either.
alter table public.group_members add column if not exists id text;
alter table public.typing_indicators add column if not exists id text;

-- Broadcasts / audit logs used different column names in the legacy schema.
alter table public.broadcasts add column if not exists text text not null default '';
alter table public.broadcasts add column if not exists content text;
alter table public.audit_logs add column if not exists actor_id text;
alter table public.audit_logs add column if not exists admin_id text;

-- Profile / message fields used by the API but absent in the legacy schema.
alter table public.users add column if not exists fcm_token text;
alter table public.messages add column if not exists edited_at timestamptz;
