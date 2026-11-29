# API inventory and PHP → Edge Function mapping

`api.php` exposes 66 actions through `?action=<name>` (or a JSON body). Every
one is implemented in `supabase/functions/om-api/api.ts` with the same name
and response contract. Nothing was silently removed.

Response contract (both old and new):

```json
{ "ok": true|false, "data": ..., "message": "...", "request_id": "om_..." }
```

| Action | PHP source | Edge Function | Frontend caller | Auth |
|--------|-----------|---------------|-----------------|------|
| `health` | diagnostics | ported | monitoring, tests | public |
| `google_config` | config | ported | `index.html` | public |
| `google_auth` | GIS JWK verify | ported (tokeninfo + onboarding JWT) | `index.html` | public, rate limited |
| `google_complete` | onboarding | ported | `index.html` | onboarding JWT |
| `register` | bcrypt + recovery | ported | `index.html` | public, rate limited |
| `login` | bcrypt verify | ported | `index.html` | public, rate limited |
| `refresh` | JWT renew | ported | `app.html` | token |
| `me` | current user | ported | `app.html` | token |
| `recover` | phrase reset | ported | `index.html` | rate limited |
| `logout` | client-only | ported | `app.html` | token |
| `logout_all` | bump token_version | ported | `app.html` | token |
| `update_profile` | display/about/avatar | ported | `app.html` | token, own row |
| `user_get` | public profile | ported | `app.html` | token |
| `set_public_key` | E2E key | ported | `app.html` | token, own row |
| `set_crypto_caps` | caps string | ported | `app.html` | token, validated |
| `set_fcm_token` | push token | ported | native bridge | token, own row |
| `set_push_topic` | push topic | ported | `app.html` | token, own row |
| `device_register` | device UUID | ported | `app.html` | token, own device |
| `device_trust_status` | trust lookup | ported | `app.html` | token, own device |
| `device_list` | own devices | ported | `app.html` | token |
| `device_revoke` | mark revoked | ported | `app.html` | token, own device |
| `users_search` | ilike, 20 rows | ported (sanitised + capped) | Discover | token |
| `follow_request` | insert pending | ported | Discover / profile | token |
| `follow_respond` | accept/reject | ported | Network | token, target only |
| `unfollow` | delete edge | ported | Network | token, own edge |
| `follow_list` | 4 kinds | ported | Network | token |
| `conversations_list` | last msg + unread | ported | Chats | token |
| `message_send` | follow gate + insert | ported | chat composer | token, follow gate |
| `message_list` | ascending, limited | ported | chat thread | token (participant) |
| `message_read` | mark read | ported | chat thread | token (recipient) |
| `message_edit` | sender only | ported | message menu | token, sender |
| `message_delete` | sender/everyone | ported | message menu | token, sender |
| `typing_ping` | upsert freshness | ported | composer | token |
| `typing_get` | 6 s freshness | ported | chat thread | token |
| `broadcasts_get` | 10 newest | ported | home feed | token |
| `heartbeat` | keepalive | ported | pollers | token |
| `call_poll` | signalling scaffold | ported (honest empty result) | call UI | token |
| `file_settings` | settings + PHP limit | ported | file UI | token |
| `file_upload` | private object + metadata | ported (multipart via `formData()`) | file UI | token + target/membership |
| `file_list` | metadata list | ported | file UI | token + target/membership |
| `file_download` | metadata + stream hint | ported | file UI | token + participant |
| `file_download_stream` | stream bytes | ported (binary Response) | file UI | token + participant |
| `admin_file_settings` | upsert row 1 | ported | admin settings | **admin** |
| `admin_file_user_permission` | per-user flag | ported | admin settings | **admin** |
| `admin_stats` | counts | ported | admin | **admin** |
| `admin_users` | user list | ported | admin | **admin** |
| `admin_audit_log` | 100 newest | ported | admin | **admin** |
| `admin_ban` | ban + revoke tokens | ported | admin | **admin** |
| `admin_unban` | clear ban | ported | admin | **admin** |
| `admin_delete_user` | remove user | ported | admin | **admin** |
| `admin_broadcast` | insert broadcast | ported | admin | **admin** |
| `admin_device_list` | all devices | ported | admin | **admin** |
| `admin_device_set_trust` | set trust | ported (value validated) | admin | **admin** |
| `group_create` | group + admin member | ported | Groups | token |
| `group_list` | member's groups | ported | Groups | token |
| `group_members_list` | member list | ported | group info | token + member |
| `group_add_member` | admin add | ported | group info | **group admin** |
| `group_remove_member` | admin remove | ported | group info | **group admin** |
| `group_leave` | self status left | ported | group info | **group admin** |
| `group_set_announce_only` | toggle flag | ported | group info | **group admin** |
| `group_message_send` | member + announce gate | ported | group chat | token + member |
| `group_message_list` | group history | ported | group chat | token + member |
| `group_activity_poll` | activity feed | ported | group chat | token + member |
| `ai_list_models` | models from config | ported (empty when unconfigured) | Jarvis | token |
| `ai_chat` | server-side key proxy | ported (optional `AI_API_URL`) | Jarvis | token |
| `realtime_info` | anon key + channel | ported (`enabled:false`, documented) | realtime scaffold | token |

## Helper filter names (not actions)

The PHP `case 'eq' | 'gt' | 'gte' | 'ilike' | 'is' | 'lt' | 'lte' | 'neq'`
branches are PostgREST filter operators used by an internal helper, not public
API actions. They are implemented in the test emulator's filter evaluator and
are not exposed by the Edge Function router.

## Frontend call-site changes

- `index.html`: `api()` now resolves `window.OM_API_BASE` instead of the
  relative `api.php`; `google_config` goes through `api()`.
- `app.html`: already used `window.OM_API_BASE`; loading `om-config.js` is the
  only change needed. Its `api()` request-id, timeout, content-type and
  error-classification logic is unchanged.
- Multi-file and multipart uploads are sent by the existing XHR path to the
  Edge Function; `file_download_stream` still returns raw bytes.
