# Security audit

## Verdict summary

| Area | Before (supplied release) | After (this migration) |
|------|---------------------------|------------------------|
| Secret exposure | Live service-role key + JWT secret shipped in the original archive | Placeholders only; server secrets are Edge Function secrets |
| Browser access to DB | Service key only in `config.php`; RLS anon reads had been tightened | RLS on every table, no anon/authenticated grants, explicit deny policies |
| File access | Private bucket + metadata checks; CA trust-store bug broke it | Same rules, ported; binary streamed only after participant/membership check |
| Auth | Custom HS256 + bcrypt + token_version + device trust | Preserved verbatim in Deno, server-side only |
| TLS | Verification never disabled; bundled CA retry | fetch() with standard TLS; no verification bypass anywhere |
| Input validation | Partial | Central validation + length caps + PostgREST metacharacter stripping |
| Error handling | Request ids added in 2.0 | Same contract; details logged server-side only |

## Credential handling

`config.php` in the *originally supplied* archive contained a live Supabase
service-role key and JWT secret. Those values are compromised by publication.
The release copy redacts them. In this repository:

- `.env.example`, `supabase/config.toml`, `docs/` and all browser files contain
  placeholders only.
- `scripts/check.mjs` scans browser-shipped files for credential-looking
  strings and fails CI on a hit.
- `scripts/configure.mjs` writes only `PUBLIC_*` values to the browser; it
  never reads or writes service-role keys or JWT secrets.
- GitHub Pages deploy workflow passes public values as **Variables**, never
  Secrets, for the frontend build.

If a real key was ever published, rotate it (see `SECURITY.md`) before using
this project with real data.

## Authorization checks (Edge Function)

`requireAuth` verifies the HS256 signature (constant-time comparison via
WebCrypto), `exp`, live `token_version`, ban state and device revocation on
every protected action. `requireAdmin` and `requireAdminOfGroup` add role and
group-admin checks. Data-layer rules:

- DM send requires an accepted follow (either direction) or an admin party.
- DM history is keyed by the caller's own id, so a third id yields only the
  caller's own conversation id.
- Message edit/delete checks `sender_id === user.id`.
- Group send/list/membership checks an active `group_members` row.
- File upload checks global enable, per-user permission and an accepted follow
  or active group membership; it rejects ambiguous targets.
- File download checks that `conversation_id` matches the recorded pair, that
  the requester is one of the two participants (or an active group member),
  and that follow/membership is still valid.

## RLS

Every sensitive table has RLS enabled with an `om_deny_direct` policy for
`anon` and `authenticated` using `false` (and `with check (false)`), and their
table privileges are revoked. `service_role` keeps access. Storage objects in
`omessenger-files` have an explicit deny policy. No policy was disabled to
make a feature work.

Consequence: browser clients cannot read or write tables directly. All access
is via the Edge Function, which performs the authorization above. This is a
deliberate "trusted server-side execution" architecture allowed by the target
design. A future switch to Supabase Auth could add `auth.uid()`-based
policies and enable browser Realtime; it is documented in `MIGRATION_PLAN.md`.

## Session security

- Tokens are 7-day HS256 JWTs; `refresh` extends within a bounded grace period.
- `logout_all`, recovery and admin ban bump `token_version`, invalidating all
  older tokens. A revoked token cannot be refreshed back to life.
- Tokens are read from `Authorization: Bearer` or the JSON body — never from a
  URL, so they are not written to access logs or browser history.
- The token lives in `localStorage` (not a cookie), so CSRF does not apply;
  XSS is mitigated by output escaping and the CSP meta policies.
- Device ids are app-generated UUIDs, never IMEI/serial/phone number.

## Rate limits / abuse

In-process fixed windows cover register (5/15 min per IP), login (8/15 min per
IP and 20/15 min per username), recovery (5/15 min), Google (12/15 min),
onboarding (8/15 min), search (30/min per user) and messaging (30/min per
user), plus health (60/min). Edge isolates are ephemeral; for strict global
limits, migrations provide an atomic `om_rate_limit(key, limit, window)`
Postgres RPC and the function can be switched to it. Admin actions are not
rate limited separately but require an admin token.

## Input / output safety

- `clean()` strips markup; ciphertext is restricted to a base64-like charset;
  usernames, group names, reasons and text fields are length-capped.
- Search strips `,()%*` before building an `ilike` filter and caps length.
- CORS is an exact origin allow-list; `Vary: Origin` is emitted; no wildcard
  unless explicitly configured (never in production).
- Responses set `nosniff`, `no-store`, `X-Frame-Options: DENY` and a request id.
- Upload MIME is allow-listed and validated server-side; filenames are
  sanitised and `Content-Disposition` cannot inject headers.

## Known limitations / open items

1. Supabase Realtime is disabled: it needs a Supabase Auth token, while this
   deployment intentionally keeps the legacy custom session. Polling is the
   live path. No insecure anon policy was enabled to fake realtime.
2. FCM/Web Push requires Firebase credentials and a native client; not
   verifiable from a static GitHub Pages build. `PUSH_PROVIDER=none`.
3. In-memory rate limits are per-isolate; adopt the DB RPC for multi-region
   strictness.
4. Migrating existing users to Supabase Auth would require a password-reset
   campaign (bcrypt hashes are not directly importable into GoTrue). See
   `MIGRATION_PLAN.md`.
