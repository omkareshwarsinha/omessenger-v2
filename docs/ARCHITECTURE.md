# Architecture

## Request flow

```
Browser (GitHub Pages, static)
  │  fetch(OM_API_BASE + '?action=...', { Authorization: Bearer <JWT> })
  ▼
Supabase Edge Function  /functions/v1/om-api
  │  parse JSON or multipart, generate/propagate request id
  │  requireAuth / requireAdmin / requireAdminOfGroup / conversation checks
  ▼
Supabase REST (service-role key, server secret only)
  ├─ PostgREST  /rest/v1/*
  └─ Storage    /storage/v1/object/omessenger-files/*
  ▼
PostgreSQL (RLS enabled, restrictive policies) + private bucket
```

The frontend never talks to PostgREST or Storage directly. The publishable
key is shipped only because public clients may use it for static Supabase JS
features; RLS denies it all row access. The service-role key never leaves the
Edge Function.

## Deployment topology

| Layer | Host | Runtime |
|-------|------|---------|
| UI | GitHub Pages (repo root or `/<repo>/`) | static HTML/CSS/JS |
| API | Supabase Edge Function `om-api` | Deno |
| Data | Supabase PostgreSQL | PostgREST |
| Files | Supabase Storage, private bucket | signed server access only |
| CI | GitHub Actions | Node 22 for tests, Pages action for deploy |

No PHP, Node server, Cloudflare Worker or server-side rewrite is used.

## Routing on GitHub Pages

GitHub Pages serves `index.html` for `/` and uses `404.html` for unknown paths.
The app uses **relative** links and resolves API URLs against
`document.baseURI`, so it works both at a custom-domain root and at
`https://<user>.github.io/<repo>/` without rewrite rules. There is no SPA
history rewriting: navigation is hash/state based inside `app.html`, with
`window.location.href = 'app.html'` from the landing page.

## Modules

- `assets/js/om-config.js` — injected public config (`OM_API_BASE`, anon key,
  Google client id).
- `assets/omcrypto_v2.js`, `om_v2_glue.js` — E2E crypto (unchanged).
- `assets/om_realtime.js`, `assets/supabase.js` — optional realtime scaffold
  (unchanged; inactive because `realtime_info` reports `enabled:false`).
- `supabase/functions/om-api/bcrypt.ts` — password hashing adapter (bcryptjs).
- `.../jwt.ts` — HS256 sign/verify using WebCrypto.
- `.../sb.ts` — fetch-based PostgREST + Storage client.
- `.../util.ts` — validation, ids, phrases, rate limit, response envelope.
- `.../api.ts` — all 66 actions and authorization.
- `.../index.ts` — CORS, body parsing, handler export and Deno bootstrap.

## Environment separation

| Value | Browser | Edge Function secret |
|-------|---------|----------------------|
| Supabase URL | yes | yes |
| Publishable/anon key | yes | yes |
| Edge Function URL | yes | no |
| Google client id | yes (public id) | yes (verification) |
| Service-role key | **no** | yes |
| JWT signing secret | **no** | yes |
| Google client secret | n/a (GIS flow) | no |
| AI API key | **no** | optional |

## Data consistency

The frontend's pollers remain the primary live-delivery mechanism; the
optional websocket scaffold is a nudge layer only. This avoids a hard
dependency on a transport that cannot authenticate under the legacy session,
and was the behaviour of the supplied application (its realtime key was empty).

## Failure handling

- API responses are always JSON with a request id; the frontend distinguishes
  network errors, HTTP/MIME errors and genuine `ok:false` API rejections.
- File failures are stage-tagged (`disabled`, `authorization`, `size`, `mime`,
  `storage`, `metadata`, …) with details server-side only.
- Metadata-write failure after an upload triggers deletion of the orphaned
  private object; the test suite verifies this.
- Unknown actions, bad JSON and method mismatches return structured errors.
