# Test report — OmessengeR 2.0 (GitHub + Supabase migration)

**Legend:** PASS = verified in this environment · FAIL = verified broken ·
BLOCKED = external access/credentials missing · NOT TESTED = not run here.

## Live verification (2026-11-30) — 16/16 PASS

Once real Supabase access was provided, the real function was deployed and a
live probe ran against `https://sdvhghrcoikbepqwksvl.supabase.co` with two
throwaway accounts. **This is a real live test, not a mock.** All 16 checks
passed: health (with `files.ready=true`), registration, login, session restore,
user search, follow gating, follow request/list/accept, direct message
send/history, group create/add-member/message, file settings and
`logout_all` revocation. CORS was verified to echo the GitHub Pages origin.

Google authentication remains **BLOCKED** (no Google client ID configured);
the other "BLOCKED/NOT TESTED" rows below describe the build environment
before live access was granted and are kept for the record. See
`LIVE_STATUS.md` for the current state.

Build environment: Termux/Android, Node 26, Python 3.14. **No** PHP runtime,
**no** Deno runtime, **no** Supabase project credentials, **no** hosting/FTP
access, **no** Android emulator, **no** browser engine session. The Edge
Function is written in Deno-compatible TypeScript but is exercised here by
importing the *actual handler module* into Node and serving it a `Request`
against an in-memory Supabase emulator. This verifies logic and authorization;
it is **not** a live integration test.

## A. Static checks — `node scripts/check.mjs`

| Check | Result |
|-------|--------|
| Inline scripts in `index.html` / `app.html` parse | PASS |
| No direct `fetch('api.php')` remains in frontend | PASS |
| Both entry pages load public config | PASS |
| Frontend action names all exist in Edge Function | PASS (66 actions) |
| No credential-looking strings in browser files | PASS |
| Migrations contain no destructive statements | PASS |
| All required documentation files exist | PASS |

## B. Unit tests — `node --test tests/unit.test.mjs`

| # | Test | Result |
|---|------|--------|
| 1 | Symmetric deterministic conversation ids | PASS |
| 2 | Markup stripping / trimming | PASS |
| 3 | 12-word recovery phrase from the known wordlist + normalisation | PASS |
| 4 | Search term PostgREST metacharacter removal and length cap | PASS |
| 5 | HS256 round-trip, tamper rejection, expiry | PASS |
| 6 | bcrypt salted hashes verify correctly | PASS |
| 7 | API response envelope | PASS |
| 8 | Fixed-window rate limiter | PASS |
| 9 | PHP-style size shorthand parsing | PASS |

**9/9 PASS.**

## C. Handler tests (real handler + mock Supabase) — `node --test tests/api.test.mjs`

| # | Test | Result |
|---|------|--------|
| 1 | Health reports db/files without secrets | PASS |
| 2 | Unknown action structured failure | PASS |
| 3 | Registration: 12-word phrase, no hashes returned | PASS |
| 4 | Wrong password rejected, correct password logs in | PASS |
| 5 | Session restore via `me`; tampered token rejected | PASS |
| 6 | `logout_all` revokes existing sessions | PASS |
| 7 | Recovery phrase required; token_version bumped | PASS |
| 8 | Google config honestly disabled | PASS |
| 9 | Search excludes self, strips filter syntax, no hashes | PASS |
| 10 | Messaging gated by accepted follow; send/list work after | PASS |
| 11 | Only sender may edit a message | PASS |
| 12 | Invalid ciphertext payload rejected | PASS |
| 13 | Group create, membership validation, group-admin permissions | PASS |
| 14 | File sharing disabled until admin enables | PASS |
| 15 | Admin enable → upload → list → byte-exact authorized download | PASS |
| 16 | Unauthorized third party cannot download | PASS |
| 17 | Server-side MIME and size rejection | PASS |
| 18 | Metadata failure deletes the orphaned private object | PASS |
| 19 | CORS allow-list and preflight | PASS |
| 20 | Message rate limit after 30/min | PASS |
| 21 | Health leaks neither service key nor JWT secret | PASS |

**21/21 PASS.** (Mock-backed; not a live Supabase test.)

## D. Required acceptance tests — honest status

| # | Acceptance test | Status | Notes |
|---|-----------------|--------|-------|
| 1 | New user registration | PASS (mock) / BLOCKED (live) | C3; live suite ready |
| 2 | Login and logout | PASS (mock) / BLOCKED (live) | includes revocation |
| 3 | Session restoration | PASS (mock) / BLOCKED (live) | `me` + refresh path |
| 4 | Google authentication | BLOCKED | Needs client id + Google project; server verification ported but never exercised live |
| 5 | User profile creation | PASS (mock) | registration initializes public profile |
| 6 | User search | PASS (mock) | sanitisation + self-exclusion |
| 7 | Direct messaging between two accounts | PASS (mock) / BLOCKED (live) | follow gate enforced |
| 8 | Realtime message delivery | NOT TESTED | Browser realtime disabled by design; polling path needs a device |
| 9 | Group creation | PASS (mock) | |
| 10 | Group membership permissions | PASS (mock) | non-admin and non-member rejected |
| 11 | Group messaging | PASS (mock) | |
| 12 | File upload | PASS (mock) | multipart through real handler |
| 13 | Authorized file download | PASS (mock) | byte-exact comparison |
| 14 | Unauthorized file access rejection | PASS (mock) | metadata + stream both rejected |
| 15 | RLS enforcement | PARTIAL | SQL policies written and reviewed; live anon probe is in `test:live` but needs a project |
| 16 | Mobile responsiveness | NOT TESTED | CSS from the 2.0 release preserved; no browser/device available |
| 17 | Network failure handling | PASS (static/mock) | frontend classification unchanged; no live host failure injected |
| 18 | Invalid API input | PASS (mock) | ciphertext, MIME, size, filter metacharacters |
| 19 | Unauthorized API requests | PASS (mock) | tampered token, revoked token, admin/group/participant checks |
| 20 | GitHub Pages deployment | BLOCKED | No repo/Pages access from this environment; workflow provided |

## E. Not verified / known gaps

- No live Supabase project was available, so **no test in this report is a
  production integration test**. The mock is explicit about this.
- Deno itself was not installed, so `supabase functions deploy` was not run.
  The code uses only standard Web APIs plus `npm:bcryptjs` and was imported
  and executed successfully in Node for the handler tests.
- Google OAuth, FCM/Web Push, Android native bridge, E2E crypto between two
  devices, and visual rendering at multiple viewports were not exercised.
- Supabase Realtime is intentionally disabled; see `SECURITY_AUDIT.md`.
- The PHP hosts from the supplied docs were reported suspended; this
  migration does not depend on them.

## F. How to close the gaps

1. Apply migrations and set Edge Function secrets (`DEPLOYMENT_GUIDE.md`).
2. Deploy the function; confirm `health.files.ready === true`.
3. Run `OM_LIVE_EDGE_URL=… OM_LIVE_ANON_KEY=… npm run test:live`.
4. Configure the GitHub Variables and deploy Pages; open the site at 360,
   384, 393 and 430 px and with the on-screen keyboard.
5. Configure Google and repeat the sign-in flow with two real accounts.
6. Record live PASS/FAIL in a new `docs/TEST_REPORT_LIVE.md`, marked as live.
