# API documentation — `om-api` Edge Function

## Endpoint

```
POST https://<PROJECT>.supabase.co/functions/v1/om-api?action=<name>
```

Body (JSON):

```json
{ "action": "<name>", "token": "<JWT>", "device_id": "<uuid>", "...": "params" }
```

Headers: `Content-Type: application/json`, `Accept: application/json`,
optional `Authorization: Bearer <JWT>` (preferred over the body token),
optional `X-Request-ID`. For `file_upload`, send `multipart/form-data` with a
`file` part plus the same fields.

The Edge Function also sets the request id in `X-Request-ID`.

## Response

```json
{ "ok": true, "data": { }, "message": "…", "request_id": "om_…" }
```

`file_download_stream` is the only non-JSON response: raw bytes with
`Content-Type`, `Content-Length` and `Content-Disposition: attachment`.

HTTP statuses: `200` normal (including application-level `ok:false`, matching
the original contract), `400` invalid body, `404` unauthorized/empty file
stream, `405` wrong method, `413` oversized upload, `429` rate limited, `500`
unexpected server error, `503` health degraded.

## Authentication

Send the JWT returned by `register`/`login`/`refresh` in `Authorization`.
Protected actions verify signature, expiry, live `token_version`, ban state
and device revocation. Use `refresh` to renew; a token whose `token_version`
was bumped by `logout_all`, recovery or a ban cannot be refreshed.

## Public actions

| Action | Params | Returns |
|--------|--------|---------|
| `health` | – | `{status, db, version, time, files:{ready,…}}` |
| `google_config` | – | `{enabled, client_id}` |
| `register` | `username`, `email`, `password`, `accept_terms=yes` | `{user, token, recovery_phrase}` |
| `login` | `username`, `password` | `{user, token}` |
| `recover` | `username`, `recovery_phrase`, `new_password` | message |
| `google_auth` | `credential` (GIS ID token) | `{status:'signed_in', token, user}` or `{status:'needs_onboarding', onboarding_token, profile}` |
| `google_complete` | `onboarding_token`, `username`, `display_name`, `accept_terms=yes` | `{user, token, recovery_phrase}` |

## Account / profile

`me` → `{user}`. `refresh` → `{token, user}`. `logout` → message.
`logout_all` bumps `token_version` → message. `update_profile` accepts any of
`display_name`, `about`, `avatar_url`. `user_get` takes `target_id` → `{user}`.
`set_public_key`, `set_crypto_caps`, `set_fcm_token`, `set_push_topic` accept
the matching field (or `value`).

## Devices

`device_register` (`device_id`, optional `device_name`/`platform`) →
`{trust_status}`. `device_trust_status` (`device_id`) → `{trust_status}`.
`device_list` → `{devices}`. `device_revoke` (`device_id`) → message.

## Social

`users_search` (`q`) → `{users:[publicUser…]}`; query capped at 50 chars with
PostgREST metacharacters removed. `follow_request` (`target_id`) →
`{status:'pending'}`. `follow_respond` (`follow_id`, `decision:accept|reject`)
→ `{status}`. `unfollow` (`target_id`). `follow_list`
(`kind:incoming|outgoing|followers|following`) → `{items}`.

## Direct messages

- `conversations_list` → `{conversations:[{user,last_message,unread_count}]}`
- `message_send` (`recipient_id`, `ciphertext`, optional `msg_type`, `reply_to`)
  → `{message}`. Requires an accepted follow or an admin party.
- `message_list` (`with_id`, `limit` ≤ 200) → `{messages}` ascending.
- `message_read` (`with_id`) marks incoming messages read.
- `message_edit` (`message_id`, `ciphertext`) — sender only.
- `message_delete` (`message_id`, `mode:me|everyone`) — sender only.
- `typing_ping` / `typing_get` (`with_id`) — 6-second freshness.
- `broadcasts_get` → `{broadcasts}`.
- `heartbeat` → `{ok, time}`. `call_poll` → `{calls:[], supported:false}`.

`ciphertext` must match `^[A-Za-z0-9+\/=_.:-]+$` and be ≤ 100 000 chars: the
server stores E2E ciphertext, never plaintext.

## Groups

`group_create` (`name`, `announce_only`) → `{group}`. `group_list` → `{groups}`.
`group_members_list` (`group_id`) → `{members}`. `group_add_member` /
`group_remove_member` (`group_id`, `target_id`) and
`group_set_announce_only` / `group_leave` (`group_id`) require a group admin.
`group_message_send` (`group_id`, `ciphertext`) requires active membership and
respects announce-only. `group_message_list` / `group_activity_poll`
(`group_id`) → `{messages, activities}`.

## Files

- `file_settings` → `{settings:{enabled,max_bytes,allowed_mime_types,configured,server_upload_limit_bytes}}`
- `file_upload` (multipart: `recipient_id` **or** `group_id`, `file`) →
  `{attachment}`. Checks global enable, per-user permission, target validity
  and MIME/size; failures carry `data.stage`.
- `file_list` (`with_id` **or** `group_id`) → `{attachments}`
- `file_download` (`attachment_id`) → metadata + `stream_action`
- `file_download_stream` (`attachment_id`) → raw authorized bytes

Object paths are private; changing a URL/path does not grant access.

## Admin (requires `role=admin`)

`admin_stats`, `admin_users`, `admin_audit_log`, `admin_ban`, `admin_unban`,
`admin_delete_user`, `admin_broadcast`, `admin_device_list`,
`admin_device_set_trust`, `admin_file_settings`, `admin_file_user_permission`.

## Web Push

- `push_config` (public) → `{enabled, public_key}` — VAPID public key.
- `push_subscribe` (`subscription:{endpoint,keys:{p256dh,auth}}`) — stores the
  device subscription for the signed-in user.
- `push_unsubscribe` (`endpoint`) — removes it.

New direct and group messages send a push notification to every subscribed
participant. `sw.js` displays it and opens the right conversation on tap.
VAPID private key is a server-only secret and never reaches the browser.

## Rate limiting

Limits are enforced atomically by the `om_rate_limit` Postgres RPC from
migration 0003 (with an in-process fallback if the RPC is unavailable).
Limits: register 5/15 min per IP, login 8/15 min per IP plus 20/15 min per
username, recovery 5/15 min, Google 12/8 per 15 min, search 30/min per user,
messaging 30/min per user. A `429` is handled gracefully by the UI.

## Optional integrations

`ai_list_models` → `{models}` (empty when unconfigured). `ai_chat`
(`message`, `history`) proxies to `AI_API_URL` with `AI_API_KEY` when both are
set; otherwise returns an honest "not configured" error.
`realtime_info` → `{enabled:false}` (see `ARCHITECTURE.md`).

## Rate limits (per isolate)

| Action group | Limit |
|--------------|-------|
| register | 5 / 15 min / IP |
| login | 8 / 15 min / IP and 20 / 15 min / username |
| recover | 5 / 15 min / IP |
| google_auth / google_complete | 12 / 8 per 15 min / IP |
| users_search | 30 / min / user |
| message_send | 30 / min / user |
| health | 60 / min |

A DB-backed atomic limiter (`om_rate_limit`) is available in migrations for
strict multi-isolate enforcement.
