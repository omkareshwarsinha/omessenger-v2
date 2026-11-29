# Project audit — OmessengeR 2.0

## Scope and method

Two archives were supplied:

| Archive | Contents | Size |
|---------|----------|------|
| `OmessengeR_2.0_release.zip` | 36 files; includes `docs/`, `migrations/003_file_sharing.sql`, `screenshots/`; newer `api.php` (155 KB), `app.html` (280 KB), redacted `config.php` | 436 KB |
| `OmessengeR full code_ (1).zip` | 21 files; earlier `api.php` (144 KB) and `app.html` (252 KB); no docs/migrations | 327 KB |

The 2.0 release is a strictly newer superset and was used as the source of
truth. Both were extracted read-only into a temporary directory; the originals
were never modified. Every file was inspected: the PHP router, the single-file
app, the four bundled JS assets, both SQL files, and all supplied docs.

## What the application actually is

A single-file static UI (`app.html` + `index.html` landing/login) talking to a
single PHP file (`api.php`) that acts as a router over Supabase **PostgREST**
using a **service-role key**. It does not use Supabase Auth: it issues its own
HS256 JWTs signed with `$JWT_SECRET` in `config.php`. Passwords are bcrypt
hashes in `public.users`. A 12-word recovery phrase (bcrypt-hashed) provides
password reset. Sessions carry a `tv` (token_version) claim checked against
the live user row on every request, which makes logout-all/recovery/ban
instantly invalidate older tokens. Device identity uses an app-generated UUID
(not IMEI/serial) with a `trust_status` of `unknown|trusted|revoked`.

End-to-end encryption lives in `assets/omcrypto_v2.js` and `om_v2_glue.js`.
The server stores only ciphertext. `assets/om_realtime.js` is an optional
websocket nudge layer; it was **inert** in the supplied app because its
`anonKey` was empty and the anon-role RLS reads it needed had been tightened
to deny access. The app's real live path is its existing pollers.

## Findings

### Architecture / deployment
- **A1** GitHub Pages cannot execute PHP. The supplied hosting architecture is
  therefore incompatible with the target. The prior deployment report also
  found **both configured PHP hosts suspended** (redirect to
  `suspended-domain.net` behind an anti-bot challenge), so the live API was
  unreachable regardless of code correctness.
- **A2** `config.php` in the originally distributed archive contained a **live
  service-role key and JWT secret**. The release copy redacts them, but the
  real values must be considered compromised and rotated.
- **A3** No Edge Functions, no versioned core schema migration. Only
  `002_google_identity.sql` and (in the newer release) `003_file_sharing.sql`
  existed; the rest of the schema was implicit in a live database.

### File sharing (the critical reported bug)
- **F1** `om_file_settings`, `om_file_attachments`, `users.file_sharing_allowed`
  and the private bucket were queried on every upload but had no migration —
  so the UI reported "file sharing is disabled" even after an admin enabled it.
- **F2** Storage cURL helpers did not use the bundled CA bundle that the DB
  helpers used, so on hosts with a stale trust store uploads/downloads failed
  with cURL 60 while DB calls worked. Verification was correctly never disabled.
- **F3** The PHP upload ceiling was invisible to the client, so oversized
  multipart bodies produced an opaque failure.
- **F4–F8** Opaque errors without request ids, relative API URLs, ineffective
  orphan cleanup, HTML error pages parsed as JSON, and no client-side
  size/MIME pre-check. These were already addressed in the 2.0 release UI and
  are preserved here.

### Discover / Network
- Search fired on every keystroke with no cancellation/sequence guard, could
  inject PostgREST filter metacharacters through `q`, and returned HTML error
  pages as "unexpected response". Follow actions toasted success without
  checking `res.ok`. The 2.0 release fixed these client-side; the Edge Function
  now also caps and sanitises `q`.

### UI/UX
- The 2.0 release already added four design languages, dark/light/system,
  custom accents, 320–480 px touch targets, ellipsis/wrapping and a
  visualViewport composer layer. This migration deliberately **preserves**
  that work rather than rewriting it.

### Realtime / notifications
- `SUPABASE_REALTIME.anonKey` was empty — no websocket was ever opened. The
  note in `app.html` explicitly says the old anon `SELECT` policies were wide
  open and were tightened to deny anon reads. FCM is Android-bridge based
  (`window.OM_registerFcmToken`, `set_fcm_token`) and cannot be verified from
  a static build.

## Decisions taken

1. Port `api.php` action-for-action into one Deno Edge Function (`om-api`) with
   an identical `{ok,data,message,request_id}` contract, so the existing UI
   works with a one-line config change.
2. Keep the custom session for compatibility with existing bcrypt accounts and
   recovery phrases; document this explicitly rather than silently switching
   auth providers.
3. Create version-controlled, additive migrations for the full schema, RLS and
   the private bucket; enable RLS with **no** anon/authenticated grants.
4. Preserve all frontend assets and CSS; change only API wiring and CSP origin.
5. Verify logic with a mock-backed handler test suite; clearly separate live
   tests that cannot run here.

See `MIGRATION_PLAN.md`, `FEATURE_PARITY.md` and `SECURITY_AUDIT.md`.
