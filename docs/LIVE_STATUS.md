# Live status — verified 2026-11-30

## Frontend: LIVE ✅

| Item | Value |
|------|-------|
| Repository | https://github.com/omkareshwarsinha/omessenger-v2 |
| Pages site | **https://omkareshwarsinha.github.io/omessenger-v2/** |
| Source branch | `main` (GitHub Actions build type) |
| CI | PASS (`node scripts/check.mjs`, 30/30 tests) |
| Pages deploy workflow | PASS |
| `/` and `/app.html` | HTTP 200 |

## Backend: LIVE ✅

| Item | Value |
|------|-------|
| Supabase project | `sdvhghrcoikbepqwksvl` (OmessengeR, ap-south-1) |
| Function | `om-api`, version `2.0.0-github-pages`, `verify_jwt=false` |
| Health | `{"ok":true,"db":true,"files":{"ready":true,...}}` |
| CORS | `Access-Control-Allow-Origin: https://omkareshwarsinha.github.io` echoed; full allow-header list |
| Migrations | 0000–0004 applied via Management API; RLS enabled on all tables |
| Bucket | `omessenger-files`, `public=false` |

### Why the earlier "Network error" happened

The old `backup-edge-v1` function returned `Access-Control-Allow-Origin: null`
and didn't allow the app's headers, so the browser rejected the response.
curl worked because it ignores CORS. The deployed `om-api` now echoes the
allowed origin and lists all headers.

### Live probe (real Supabase, 2026-11-30) — 16/16 PASS

| Check | Result |
|-------|--------|
| health | PASS |
| register two throwaway accounts | PASS |
| login | PASS |
| session restore (`me`) | PASS |
| user search | PASS |
| DM blocked before accepted follow | PASS |
| follow request / incoming list / accept | PASS |
| DM send + recipient history | PASS |
| group create / add member / group message | PASS |
| file settings | PASS |
| logout_all revokes sessions | PASS |

### Fixes applied while bringing it live

- Supabase forbids secret names starting with `SUPABASE_`; server env vars are
  now `SB_URL`, `SB_SECRET_KEY`, `SB_ANON_KEY` with legacy fallbacks.
- Existing `users.username_lower` is a generated column; registration now
  retries without that field when Postgres rejects it.
- The legacy groups schema uses uuid ids / `created_by` / no `name`; migration
  `0004_legacy_schema_compat.sql` adds the missing columns additively, and
  writes include both legacy and new column names.
- Google Sign-In is now **configured**: the client ID from the existing Google
  Cloud project is set as `GOOGLE_WEB_CLIENT_ID` (function secret) and
  `PUBLIC_GOOGLE_CLIENT_ID` (GitHub Variable), and the live `google_config`
  action returns `enabled: true` with that ID. The deployed
  `assets/js/om-config.js` contains it as public config. Final user-side check
  (button appears, consent flow completes) still requires a real browser with
  the Google account added as a test user if the consent screen is in Testing.

### Credential handling

The deploy token and service-role/JWT secrets are stored ONLY as encrypted
GitHub repository Secrets and Supabase Edge Function secrets. No credential
is in the repository, the deployed browser bundle, or this document. The keys
that appeared in the original archive and in chat should be rotated before
real user data is stored.
