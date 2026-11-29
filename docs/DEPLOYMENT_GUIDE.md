# Deployment guide

This guide assumes: a GitHub account, a Supabase project, and the final ZIP
extracted into a new repository. No existing PHP host is used.

## 0. Before you start

1. **Back up** the existing Supabase database (Dashboard → Database → Backups).
2. **Rotate compromised credentials.** The originally supplied archive exposed
   a service-role key and JWT secret. Generate a new Supabase secret key and a
   new random `JWT_SECRET` (≥32 chars). Expect all users to be signed out —
   that is the safe outcome.
3. Do not upload `api.php`, `config.php` or any `.env` to GitHub Pages.

## 1. Create the repository

```bash
unzip omessenger-2.0-github.zip -d omessenger-2.0
cd omessenger-2.0
git init
git add . && git commit -m "OmessengeR 2.0 GitHub + Supabase migration"
git remote add origin https://github.com/<user>/<repo>.git
git push -u origin main
```

Enable **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## 2. Supabase database

Install the Supabase CLI locally (optional but recommended), link the project,
and apply migrations in order:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

Or paste each file into the SQL Editor in this order:

1. `supabase/migrations/0000_google_identity_legacy.sql` — skip if your
   project already has `google_sub`/`auth_provider` (it is idempotent).
2. `supabase/migrations/0001_core_schema.sql`
3. `supabase/migrations/0002_file_sharing.sql`
4. `supabase/migrations/0003_rls_and_realtime.sql`

Verify:

```sql
select id, enabled, max_bytes, allowed_mime_types from public.om_file_settings;
select id, name, public from storage.buckets where id = 'omessenger-files';
select relname, relrowsecurity from pg_class
  where relname in ('users','messages','group_members','om_file_attachments');
```

All `relrowsecurity` values must be `true`.

## 3. Edge Function secrets

Set **server-only** secrets (never in GitHub frontend variables):

```bash
supabase secrets set \
  SUPABASE_URL=https://<PROJECT>.supabase.co \
  SUPABASE_SECRET_KEY=<service-role-or-secret-key> \
  JWT_SECRET=<long-random-secret> \
  SUPABASE_ANON_KEY=<publishable-key> \
  ALLOWED_ORIGINS=https://<user>.github.io,https://<user>.github.io/<repo> \
  ADMIN_USERNAME=om@admin \
  ADMIN_EMAIL=<your-admin-email> \
  FILE_STORAGE_BUCKET=omessenger-files \
  UPLOAD_MAX_BYTES=10485760 \
  REQUIRE_TERMS_ACCEPT=true
```

Optional: `GOOGLE_WEB_CLIENT_ID`, `AI_API_URL`, `AI_API_KEY`, `AI_MODELS`.
Leave `GOOGLE_WEB_CLIENT_ID` empty to disable Google Sign-In cleanly.

Deploy:

```bash
supabase functions deploy om-api --no-verify-jwt
```

`config.toml` sets `verify_jwt = false`; the function authenticates requests
itself with the legacy session JWT. Do **not** expose the service-role key to
the browser.

Confirm:

```bash
curl -s "https://<PROJECT>.supabase.co/functions/v1/om-api?action=health" | head -c 500
```

Expect `"ok":true`, `"files":{"ready":true,...}`.

## 4. GitHub Actions Variables (public)

In **Settings → Secrets and variables → Actions → Variables**, add:

| Variable | Value |
|----------|-------|
| `PUBLIC_SUPABASE_URL` | `https://<PROJECT>.supabase.co` |
| `PUBLIC_SUPABASE_ANON_KEY` | publishable/anon key |
| `PUBLIC_EDGE_FUNCTION_URL` | `https://<PROJECT>.supabase.co/functions/v1/om-api` |
| `PUBLIC_GOOGLE_CLIENT_ID` | OAuth client id (or empty) |

These are **Variables**, not Secrets: they are public by design. Never put a
service-role key, JWT secret or OAuth client secret here.

Push to `main`. The deploy workflow runs `npm run configure`, stages only
browser files into `site/`, and publishes them with the official Pages action.

## 5. Local build (optional)

```bash
cp .env.example .env.public    # fill PUBLIC_* values
npm ci
npm run configure              # writes public config into index/app/404
npm run check                  # static safety checks
npm test                       # unit + mock-backed tests
```

Serve the repository root with any static file server; for a repo subpath,
serve with the matching base path. The app resolves its API from
`window.OM_API_BASE` and its assets relatively, so a subpath works.

## 6. Google Sign-In (optional)

1. In Google Cloud Console, create an OAuth **client ID** of type *Web*.
2. Authorised JavaScript origins: `https://<user>.github.io` (and the repo
   subpath origin if applicable).
3. Put the client id in BOTH `GOOGLE_WEB_CLIENT_ID` (Edge Function secret) and
   `PUBLIC_GOOGLE_CLIENT_ID` (GitHub Variable).
4. Verify the verification file if your project uses one: keep
   `google712c01d55487d6f3.html` at the site root.
5. No Google client secret is needed for the GIS ID-token flow, and none is
   stored in this repository.

## 7. Push notifications

`PUSH_PROVIDER=none` by default. FCM requires Firebase project credentials and
a native Android client that calls `window.OM_registerFcmToken`. A static
GitHub Pages build alone cannot deliver background push. Do not claim push
works until that integration is configured and tested on a device.

## 8. Test

```bash
npm run test:live
```

with `OM_LIVE_EDGE_URL` and `OM_LIVE_ANON_KEY` exported. This generates
throwaway accounts and exercises health, registration, session restore,
anon-RLS denial, follows, DM gating, group permissions and revocation. It
prints PASS/FAIL and exits non-zero on failure. Without those variables it
prints **BLOCKED** and makes no live claim.

## 9. Acceptance checklist

- [ ] Migrations applied; all sensitive tables show `relrowsecurity = true`.
- [ ] `omessenger-files` bucket exists and is private.
- [ ] Edge Function `health` returns `files.ready = true`.
- [ ] `OM_API_BASE` in the deployed `assets/js/om-config.js` points at your function.
- [ ] Register/login/logout/recovery with two throwaway accounts.
- [ ] Follow accept, DM send/receive, group create/member/message.
- [ ] File upload, authorized download, unauthorized download rejected.
- [ ] Anon key cannot read `users` over PostgREST.
- [ ] UI at 360/384/393/430 px and on tablet/desktop; keyboard in composer.
- [ ] Edge Function logs have no leaked secret and carry request ids.

## Troubleshooting

- **"Server returned an unexpected response"** — the API base is wrong or the
  function is not deployed; check `assets/js/om-config.js` and the CSP origin.
- **CORS error in console** — add the exact GitHub Pages origin (including
  subpath origin) to `ALLOWED_ORIGINS` and redeploy the function.
- **"File sharing is disabled"** — apply `0002_file_sharing.sql`, then enable
  it as admin; confirm `health.files.ready`.
- **"Account storage is not ready"** — apply `0000`/`0001` migrations.
- **All users signed out** — expected after `JWT_SECRET` rotation or
  `token_version` bumps; users log in again or use their recovery phrase.
