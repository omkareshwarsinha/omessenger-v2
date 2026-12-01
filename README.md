# OmessengeR 2.0 — GitHub Pages + Supabase

**Your conversations. Your control.** — OmniIntell Technologies

A working migration of the supplied OmessengeR 2.0 release from PHP hosting to
a static frontend on GitHub Pages with a Supabase Edge Function backend. The
existing UI (including its responsive/mobile and four-theme work) and the
existing E2E crypto assets are preserved; the backend is reimplemented as
server-side Deno code with the same action contract.

## Architecture

```
GitHub Pages (static HTML/CSS/JS)
        │  POST {action, token, ...}  (publishable config only)
        ▼
Supabase Edge Function  om-api        ← service-role key + JWT secret as SERVER secrets
        │  PostgREST / Storage (service role, RLS enabled)
        ▼
Supabase PostgreSQL + private Storage bucket
```

- **No PHP on GitHub Pages.** `api.php` is not deployed and is not required.
- **No Node.js server.** `package.json` is dev tooling for tests only.
- **No Cloudflare.** Nothing here depends on Workers or Pages.
- **No fake backend.** Users share real rows in Supabase. `localStorage` holds
  only the session token, cached profile and preferences, exactly as before.
- **No privileged credentials in the browser.** The anon/publishable key and
  the Edge Function URL are public by design; the service-role key and JWT
  signing secret exist only as Edge Function secrets.

## What is included

| Area | Status |
|------|--------|
| Auth: register, login, logout, refresh/session restore, recovery, Google | Implemented |
| Profiles, user search, follow/accept/decline | Implemented |
| Direct messages, ordering, edit/delete/read/typing, pagination | Implemented |
| Groups, membership permissions, announce-only, group messages | Implemented |
| Private file storage, upload, list, authorized streaming, MIME/size checks | Implemented |
| RLS enabled on every sensitive table, private bucket, Postgres policies | Implemented |
| CORS allow-list, rate limits, input validation, response contract | Implemented |
| Supabase Realtime websocket | **Disabled by design** (see below) |
| FCM/Web Push | Not configured (requires external credentials) |
| AI chat | Optional proxy, off unless explicitly configured |

Live delivery uses the app's existing polling backstop. Supabase Realtime
`postgres_changes` needs a real Supabase Auth session; this deployment keeps
the original custom HS256 session for compatibility with existing accounts, so
browser Realtime is deliberately disabled rather than insecurely enabled.
See `docs/SECURITY_AUDIT.md` and `docs/FEATURE_PARITY.md`.

## Quick start

```bash
npm ci
npm run check                 # static checks
npm test                      # unit + mock-backed handler tests
```

Full deployment steps: `docs/DEPLOYMENT_GUIDE.md`.
Architecture: `docs/ARCHITECTURE.md`. Audits: `docs/PROJECT_AUDIT.md`.
Test evidence (PASS/FAIL/BLOCKED/NOT TESTED): `docs/TEST_REPORT.md`.

## Configuration summary

**Public (safe in the browser)** — set as GitHub Actions *Variables*, or in
`.env.public`, then run `npm run configure`:

- `PUBLIC_SUPABASE_URL`
- `PUBLIC_SUPABASE_ANON_KEY` (publishable/anon key)
- `PUBLIC_EDGE_FUNCTION_URL`
- `PUBLIC_GOOGLE_CLIENT_ID` (optional)

**Private (Edge Function secrets only)** — `supabase secrets set ...`:

- `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (service-role), `JWT_SECRET`
- `ALLOWED_ORIGINS`, `ADMIN_USERNAME`, `ADMIN_EMAIL`, `GOOGLE_WEB_CLIENT_ID`
- optional: `AI_API_URL`, `AI_API_KEY`

See `.env.example` and `docs/SECURITY.md`. Never put private values in
GitHub Actions frontend build variables — they end up in published JavaScript.

## Honest status

Code is implemented and verified locally with 30 automated tests (9 unit, 21
handler tests against an in-memory Supabase emulator). No live Supabase
project, credentials, or Android device were available in the build
environment, so production integration, Google OAuth and visual device checks
are reported as **BLOCKED / NOT TESTED** in `docs/TEST_REPORT.md`. Run
`npm run test:live` with real values to close those gaps.
