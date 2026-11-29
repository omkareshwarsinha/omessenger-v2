# Feature parity matrix

"Existing" = behaviour in the supplied `OmessengeR_2.0_release.zip`.
"New" = implementation in this repository. "Test" refers to
`docs/TEST_REPORT.md`; mock results are explicitly labelled.

| Existing functionality | Current (supplied) | New implementation | Test status | Remaining limitations |
|------------------------|--------------------|--------------------|-------------|-----------------------|
| Registration (username/password, terms) | PHP `register`, bcrypt, 12-word phrase | `api.ts register`, same bcrypt cost/phrase format | PASS (mock), BLOCKED (live) | New accounts only; see legacy-user note |
| Login / logout / logout-all | PHP + custom HS256 JWT + token_version | `jwt.ts` WebCrypto HS256, same claims | PASS (mock) | Live login not exercised |
| Session restore / refresh | `refresh` with grace period | ported, revoked tv cannot refresh | PASS (mock) | Needs real device for persistence check |
| Password recovery | 12-word phrase, bumps token_version | same phrase wordlist + normalisation | PASS (mock) | Live flow not exercised |
| Google sign-in | GIS credential, server JWK verification | `tokeninfo` verification + onboarding JWT | Ported, BLOCKED | Needs Google client id/project |
| Device identity / trust | App UUID, trust_status, revocation | ported, checked on every request | PASS (mock) | Native bridge not testable here |
| Profile + public key + caps | `update_profile`, `set_public_key` | ported, own-row only | PASS (mock) | – |
| User search | ilike, 20 results | sanitised + capped, public fields only | PASS (mock) | Live not exercised |
| Follow / accept / decline | `follow_*` | ported | PASS (mock) | – |
| Direct messages | send/list/read/edit/delete | ported, follow gate preserved | PASS (mock) | Realtime websocket disabled; polling path needs device |
| Conversation list + unread | `conversations_list` | ported | Implemented | Not separately asserted in mock suite |
| Typing indicators | 6 s freshness | ported | Implemented | Live not exercised |
| Groups (create/list/members/roles) | `group_*` | ported with admin checks | PASS (mock) | – |
| Group messages / activity | send/list/poll | ported with membership gate | PASS (mock) | – |
| File settings (global + per user) | `om_file_settings`, `file_sharing_allowed` | migrations + ported actions | PASS (mock) | Live bucket policies not exercised |
| File upload | private object + metadata + staged errors | `formData()` + Storage + same stages | PASS (mock) | PHP upload ceiling replaced by `UPLOAD_MAX_BYTES` secret |
| File authorized download | participant/member check, raw stream | binary `Response` after same check | PASS (mock) byte-exact | Live storage not exercised |
| Unauthorized file access | reject by metadata + stream | ported | PASS (mock) | – |
| Admin (users, stats, bans, broadcasts, devices, audit) | `admin_*` | ported, `requireAdmin` | Implemented | Only file-settings admin path asserted in mock suite |
| AI chat / models | server-side key proxy | optional `AI_API_URL` proxy, honest "not configured" | Implemented | Needs external provider config |
| Calls / heartbeat | signalling scaffold | `call_poll` returns honest empty result | Implemented | Call signalling out of scope |
| E2E encryption | `omcrypto_v2.js` / glue | **unchanged** | Not tested here | Needs two devices |
| Supabase Realtime | inert scaffold (empty anon key) | `realtime_info` reports disabled | Honest no-op | Requires Supabase Auth migration |
| FCM / push | Android bridge + `set_fcm_token` | action preserved; provider off | Not tested | Needs Firebase + native client |
| Four themes / accents / system mode | 2.0 release UI | **unchanged** | Not visually tested | Needs a browser |
| Mobile 320–480 px / safe areas / keyboard | 2.0 release UI | **unchanged** | Not visually tested | Needs a device |
| Discover cancellable search + states | 2.0 release UI | **unchanged**, backend sanitised | PASS (backend mock) | Visual not tested |
| Network row wrapping / actions | 2.0 release UI | **unchanged** | Not visually tested | Needs 320 px device |
| Upload progress UI (cancel/retry) | 2.0 release UI | **unchanged** | Not visually tested | Needs browser |
| PHP hosting / `api.php` | existing backend | **removed from deployment** | N/A by design | Supabase Edge Function replaces it |
| Node server / Cloudflare | not used | **not used** | N/A | Dev-only `package.json` for tests |

## Deliberate removals (documented, not silent)

- `api.php` and `config.php` are not deployed: GitHub Pages cannot execute
  PHP and the target architecture forbids it. Their entire action surface is
  reimplemented in `om-api`.
- The PHP-only `cacert.pem` TLS workaround is unnecessary: Deno/`fetch` uses
  the platform trust store, and TLS verification is never disabled.
- The inert browser Realtime scaffold is reported as disabled rather than
  enabled with insecure anon policies.

## Legacy users

Existing accounts keep working because the migration preserves usernames,
bcrypt hashes, recovery-phrase hashes, `token_version` and `google_sub`. They
do **not** become Supabase Auth users; a documented opt-in migration with a
password-reset campaign would be required for that (see `MIGRATION_PLAN.md`).
No credential or account data was included in this repository, and no test
account was hardcoded.
