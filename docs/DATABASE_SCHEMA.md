# Database schema

All objects are created by the additive migrations in `supabase/migrations/`.
Column names and table names match the original application exactly so the
ported API and existing data remain compatible. No statement drops, truncates
or rewrites existing data.

## Table map

| Table | Purpose |
|-------|---------|
| `users` | Accounts: identity, bcrypt hash, E2E key material, roles, bans, file permission |
| `messages` | Direct message ciphertext, delivery/read/edit/delete state |
| `group_messages` | Group message ciphertext and state |
| `groups` | Group metadata, creator, status, announce-only flag |
| `group_members` | Membership with role and status; unique `(group_id, user_id)` |
| `follows` | Follow requests/status; unique `(follower_id, following_id)` |
| `device_identity` | App-generated device ids and trust status |
| `typing_indicators` | Per-conversation typing freshness; unique `(conversation_id, user_id)` |
| `broadcasts` | Admin announcements |
| `audit_logs` | Administrative and security events |
| `reports` | User reports (status counted in admin stats) |
| `om_file_settings` | Single row `id=1`: enabled, max bytes, MIME allow-list |
| `om_file_attachments` | Metadata for private-bucket objects |
| `om_rate_limits` | DB-backed rate limiter used by `om_rate_limit()` RPC |
| `om_push_subscriptions` | Web Push endpoints + p256dh/auth keys per user/device |

## users

| Column | Type | Notes |
|--------|------|-------|
| `id` | text PK | UUID string generated server-side |
| `username`, `username_lower` | text, unique | display handle and lowercase lookup key |
| `email` | text nullable | never used as proof of identity |
| `password_hash` | text nullable | bcrypt; NULL for Google-only accounts |
| `recovery_phrase_hash` | text nullable | bcrypt of normalised 12-word phrase |
| `google_sub` | text unique (partial) | Google stable `sub`, never a password |
| `auth_provider` | text default `password` | `password` or `google` |
| `display_name`, `about`, `avatar_url` | text | public profile fields |
| `public_key`, `crypto_caps` | text | E2E key material |
| `role` | text default `user` | `user` or `admin` |
| `token_version` | integer default 0 | bumped to revoke all earlier tokens |
| `file_sharing_allowed` | boolean default true | per-user file permission |
| `banned_permanent`, `banned_until`, `ban_reason` | ban state | checked on every auth |
| `fcm_token`, `push_topic` | text | optional push integration |
| `last_seen`, `created_at`, `updated_at` | timestamptz | `updated_at` maintained by trigger |

Indexes: `users_google_sub_unique` (partial), `users_username_lower_idx`,
`users_role_idx` (admin only), `users_file_sharing_allowed_idx` (false only).

## messages / group_messages

`id` (text PK), `conversation_id` (text), `sender_id`, `recipient_id` (DM only),
`group_id`/`ciphertext`/`msg_type`, `reply_to`, `delivered_at`, `read_at`,
`edited_at`, `deleted_for_sender`, `deleted_for_everyone`, `created_at`.

`conversation_id` for DMs is `sort([sender, recipient]).join('_')`; for group
messages it is not used (group rows are keyed by `group_id`). Indexes cover
`(conversation_id, created_at)`, unread `(recipient_id, read_at)`, sender,
and `(group_id, created_at)`.

## groups / group_members / follows / device_identity / typing_indicators

See `0001_core_schema.sql` for the complete DDL. Notable constraints:
`group_members` unique `(group_id, user_id)`, `follows` unique
`(follower_id, following_id)`, `device_identity.device_id` unique,
`typing_indicators` unique `(conversation_id, user_id)`.

## om_file_settings / om_file_attachments

`om_file_settings`: `id integer PK` (single row 1), `enabled boolean`,
`max_bytes bigint`, `allowed_mime_types jsonb`, `updated_by`, `updated_at`.
Seed uses `ON CONFLICT DO NOTHING` so an existing admin choice survives.

`om_file_attachments`: `id text PK` (32-hex), `conversation_id`, `sender_id`,
`recipient_id`, `group_id`, `storage_path` (unique), `original_name`,
`mime_type`, `byte_size`, `created_at`. The object bytes live only in the
**private** Storage bucket `omessenger-files`; this table holds metadata.

## Storage

`storage.buckets` row `omessenger-files`, `public = false`,
`file_size_limit = 52428800`. A policy `om_files_deny_direct` explicitly denies
all `anon`/`authenticated` access to objects in that bucket. Downloads are
streamed by the Edge Function after an authorization check; browsers never
receive a direct object URL.

## RLS

`0003_rls_and_realtime.sql` enables RLS on every listed table and creates a
deny policy (`om_deny_direct`) for `anon` and `authenticated`, and revokes
their table privileges. `service_role` retains access and is the only role the
Edge Function uses. This is RLS **enabled with restrictive policies**, not RLS
disabled: even a leaked publishable key cannot read a row directly. Every
privileged decision is additionally enforced in `api.ts`.

## Realtime publication

`messages`, `group_messages`, `groups`, `group_members`, `follows` and
`om_file_attachments` are added to `supabase_realtime`. Subscriptions require
a Supabase Auth token, which this deployment does not issue, so browser
Realtime remains disabled and polling is the live delivery path.
