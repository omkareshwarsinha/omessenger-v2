# Live status — verified 2026-11-29

## Frontend: LIVE ✅

| Item | Value |
|------|-------|
| Repository | https://github.com/omkareshwarsinha/omessenger-v2 |
| Pages site | **https://omkareshwarsinha.github.io/omessenger-v2/** |
| Source branch | `main` (GitHub Actions build type) |
| CI | PASS (`node scripts/check.mjs`, 30/30 tests) |
| Pages deploy workflow | PASS |
| `/` and `/app.html` | HTTP 200 |
| Deployed API base | `https://sdvhghrcoikbepqwksvl.supabase.co/functions/v1/om-api` |
| Deployed CSP origin | same Supabase host (configured) |

## Backend: BLOCKED ⚠️

### Why the browser shows "Network error" while online

The deployed `backup-edge-v1` function sends:

```
Access-Control-Allow-Origin: null
Access-Control-Allow-Headers: authorization,content-type,x-auth-token
```

for requests from `https://omkareshwarsinha.github.io`. It also does not allow
the `X-Request-ID`/`Accept` headers the app sends, so the browser's preflight
fails and `fetch()` rejects. curl "works" because curl ignores CORS — that is
why the API looked alive from the shell but the login screen reported a network
error on a real phone. Our `om-api` function implements the correct origin
echo and full allow-header list, but it is not deployed yet (see below).

`google_config` returns `Unauthorized` on the old function, which is why the
login screen showed "Google Sign-In setup is pending". The UI now reports the
real situation instead of that misleading text.

The Supabase project has an **older, partial** Edge Function deployed that
reports `version: "backup-edge-v1"`. It is not our `om-api` implementation.
Live probe against it (13 checks):

| Check | Result |
|-------|--------|
| health | PASS |
| register (two throwaway accounts) | PASS |
| login | PASS |
| session restore (`me`) | PASS |
| user search | PASS |
| DM blocked before follow | PASS |
| follow request / list / accept | **FAIL** — "Action not yet ported to backup API" |
| DM send / history | **FAIL** — "Accepted connection required" (no follow API) |
| group create / member / message | **FAIL** — "Action not yet ported to backup API" |
| file settings | **FAIL** — action not implemented |
| logout_all | **FAIL** — action not implemented |

**6/13 live checks passed.** The full platform cannot work until our
`om-api` function is deployed.

### Why it is blocked

No Supabase personal access token or CLI login exists in this environment:
- `supabase` CLI not installed and not authenticated;
- no `SUPABASE_ACCESS_TOKEN` in the environment or any repository secret;
- service-role key cannot call the Management API (verified: HTTP 401).

The service-role key and JWT secret are also the ones leaked in the original
archive and should be rotated before production use.

### What unblocks it (one action from the owner)

Add two **repository Secrets** to `omkareshwarsinha/omessenger-v2`:

- `SUPABASE_ACCESS_TOKEN` — personal access token from
  https://supabase.com/dashboard/account/tokens
- `SUPABASE_PROJECT_REF` — `sdvhghrcoikbepqwksvl` (or your new project ref)

Then run the `Deploy Supabase backend` workflow. It will:
`supabase link` → `supabase db push` (all 4 migrations) →
`supabase functions deploy om-api --no-verify-jwt` → live `health` check.

Function secrets must also be set (Dashboard → Edge Functions → Secrets, or
`supabase secrets set`): `SUPABASE_SECRET_KEY`, `JWT_SECRET`,
`SUPABASE_ANON_KEY`, `SUPABASE_URL`, `ALLOWED_ORIGINS` (add the Pages origin
`https://omkareshwarsinha.github.io`), `ADMIN_USERNAME`, `ADMIN_EMAIL`.

## Live test artifacts

Two throwaway accounts were created during the probe:
`om_probe_a_nd4hgw` and `om_probe_b_nd4hgw`. They contain no personal data;
delete them once the full backend is deployed (admin → delete user).

No credentials, tokens or account passwords are stored in this repository.
This file reports only what was actually observed.
