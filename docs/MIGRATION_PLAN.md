# Migration plan (PHP → GitHub Pages + Supabase Edge Functions)

## Guiding rules

1. Inspect before replacing: both archives and every source file were read
   first; the newer 2.0 release was treated as the source of truth.
2. Preserve behaviour: all 66 public actions were mapped one-for-one; the UI
   assets, E2E crypto and responsive/theme work were kept.
3. Additive SQL only: migrations never drop existing data.
4. No privileged credential in a browser artifact.
5. Honest test reporting: mock tests are not presented as live tests.

## Phase 1 — inventory and design (done)

- Extracted both archives read-only; identified the 66 actions, the tables and
  columns, the auth/session model, RLS state, file flow and push scaffolds.
- Confirmed from the supplied docs that the two PHP hosts were suspended and
  that the original archive leaked a service-role key and JWT secret.
- Chose a single Edge Function (`om-api`) as a faithful port, because it keeps
  all authorization server-side and lets the existing static UI work with a
  single config change.

## Phase 2 — backend (done)

- Ported all 66 actions to `supabase/functions/om-api/api.ts`.
- Replaced cURL PostgREST helpers with a fetch-based client (`sb.ts`).
- Replaced PHP multipart handling with `Request.formData()`.
- Replaced PHP `password_hash` with `npm:bcryptjs` at the same cost factor and
  hash format, so existing bcrypt hashes and recovery phrases remain valid.
- Reimplemented HS256 JWT sign/verify with WebCrypto, including `tv`.
- Google verification moved from PHP JWK parsing to Google's `tokeninfo`
  endpoint; only stable `sub` is stored.
- Added explicit authorization to every privileged action.

## Phase 3 — database (done)

- `0000_google_identity_legacy.sql` — the original additive Google migration,
  preserved for existing projects.
- `0001_core_schema.sql` — full schema, indexes, updated_at triggers.
- `0002_file_sharing.sql` — the missing tables/column/bucket, idempotent.
- `0003_rls_and_realtime.sql` — RLS enabled with restrictive policies, storage
  deny policy, optional `om_rate_limit` RPC, realtime publication.

## Phase 4 — frontend wiring (done)

- Added `assets/js/om-config.js` with PUBLIC values only.
- `index.html`: API helper resolves `OM_API_BASE`; Google config through API.
- `app.html`: loads the config file; CSP Supabase origin is a deploy-time
  placeholder. No UI or logic rewrite.
- `404.html` is a static fallback page for GitHub Pages subpaths.

## Phase 5 — tests (done locally)

- 9 pure-logic unit tests and 21 handler tests against an in-memory Supabase
  emulator, covering auth, revocation, search sanitisation, follows, DMs,
  groups, file authorization, MIME/size checks, orphan cleanup, CORS, rate
  limits and secret leakage.
- An opt-in live suite (`tests/integration/live.mjs`) generates throwaway
  accounts and runs against a real Edge Function; it exits BLOCKED without
  credentials and never claims a mock result is live.

## Phase 6 — deployment (configuration required)

1. Create/keep a Supabase project; back up the database.
2. Apply migrations in order; rotate the leaked keys.
3. Set Edge Function secrets; deploy `om-api`.
4. Set GitHub Actions Variables for the public config; enable Pages with the
   GitHub Actions source.
5. Run the live suite with two throwaway accounts and complete the acceptance
   checklist in `DEPLOYMENT_GUIDE.md`.

## Deferred / documented, not hidden

- **Supabase Auth migration.** The legacy custom session is retained because
  existing bcrypt hashes and recovery phrases cannot be imported into GoTrue
  without a password reset. A future migration would: create `auth.users`
  entries, invite users to set a Supabase password, replace `requireAuth` with
  `supabase.auth.getUser(token)`, add `auth.uid()` RLS policies, and then
  enable browser Realtime. This is a separate, user-visible project — not
  something to fake silently.
- **Supabase Realtime.** Disabled until the above; polling remains the live
  path.
- **Push notifications.** Need Firebase credentials and a client integration;
  `PUSH_PROVIDER=none`.
- **AI chat.** Optional proxy; off unless `AI_API_URL`/`AI_API_KEY` are set.
