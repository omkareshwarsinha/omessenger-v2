# Existing features (from the supplied source)

Inventored from `api.php` action cases and `app.html` call sites. "Fixed in
2.0 release" refers to work already present in the supplied
`OmessengeR_2.0_release.zip` and preserved by this migration.

## Authentication and account

| Feature | Implementation in the supplied app |
|---------|------------------------------------|
| Registration | `register` — username 3–32, `[a-zA-Z0-9_.@]`, password ≥ 8, explicit terms acceptance, bcrypt hash, 12-word recovery phrase |
| Reserved admin | `om@admin` username reserved for `ADMIN_EMAIL`; first account becomes `role=admin` |
| Login | `login` — bcrypt verify, per-IP and per-username throttles, dummy hash for unknown users to equalise timing |
| Session | Custom HS256 JWT (`sub`, `username`, `role`, `tv`, `exp` 7d); `refresh` allows a grace period but refuses revoked `tv` |
| Logout | `logout` (client-only), `logout_all` (bump `token_version`) |
| Recovery | `recover` — 12-word phrase verify, new bcrypt hash, `token_version + 1` |
| Google | `google_config`, `google_auth` (GIS `credential`, server-side JWK signature verification), `google_complete` (onboarding JWT, username pick) |
| Device trust | `device_register`, `device_trust_status`, `device_list`, `device_revoke`; app-generated UUID, never IMEI/serial |
| Profile | `me`, `update_profile`, `user_get`, `set_public_key`, `set_crypto_caps` |

## Social and messaging

| Feature | Notes |
|---------|-------|
| User search | `users_search`, 20 results, `ilike` on `username_lower` |
| Follow graph | `follow_request`, `follow_respond`, `unfollow`, `follow_list` (`incoming/outgoing/followers/following`) |
| Conversations | `conversations_list` — last message per peer + unread count |
| Direct messages | `message_send`, `message_list` (ascending, paginated), `message_read`, `message_edit`, `message_delete` (sender/everyone) |
| Messaging gate | Accepted follow in either direction, or either party admin |
| Typing | `typing_ping` / `typing_get` with a 6 s freshness window |
| Broadcasts | `broadcasts_get` (admin broadcast feed) |
| Calls | `call_poll`, `heartbeat` (signalling scaffold) |

## Groups

`group_create`, `group_list`, `group_members_list`, `group_add_member`,
`group_remove_member`, `group_leave`, `group_set_announce_only`,
`group_message_send`, `group_message_list`, `group_activity_poll`. Group roles
are `admin|member`, member status `active|left|removed`; announce-only limits
posting to admins.

## Files

Seven actions: `file_settings`, `file_upload`, `file_list`, `file_download`,
`file_download_stream`, `admin_file_settings`, `admin_file_user_permission`.
Private bucket `omessenger-files`, per-user `file_sharing_allowed`, global
`om_file_settings` row, `om_file_attachments` metadata, MIME allow-list, size
caps, staged failures with request ids (fixed in the 2.0 release).

## Admin

`admin_stats`, `admin_users`, `admin_audit_log`, `admin_ban`, `admin_unban`,
`admin_delete_user`, `admin_broadcast`, `admin_device_list`,
`admin_device_set_trust`, plus the two file settings actions and AI model
listing.

## Crypto / realtime / push

- E2E keys and message encryption: bundled assets, untouched by this migration.
- Supabase Realtime: optional nudge scaffold, **inert** (empty anon key).
- FCM/ntfy: Android bridge receives tokens and foreground push events.
- AI chat: server-side key proxy (`ai_chat`, `ai_list_models`).

## UI/UX already present and preserved

- Four selectable design languages (`data-style`: liquid/glass/clay/minimal),
  `data-theme` dark/light/system with live OS following, custom accents.
- Responsive 320–480 px rules, ≥44 px touch targets, 16 px composer text,
  safe-area-aware modals, scrollable tab strips, truncating long names.
- Persistent upload UI with cancel/retry/success/error and a sequential queue.
- Cancellable, debounced Discover search with sequence guard and inline states.
- Network rows that wrap actions below 520 px and truncate long names.
- Smooth transitions, empty/loading/error states, and reduced-motion support.
