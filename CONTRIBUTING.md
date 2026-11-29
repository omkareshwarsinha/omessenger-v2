# Contributing

1. Fork the repository and work on a branch.
2. `npm ci` to install the (development-only) test dependencies.
3. Make changes. Keep all browser-shipped files free of secrets.
4. Run the checks before opening a PR:

   ```bash
   node scripts/check.mjs
   node --test tests/unit.test.mjs
   node --test tests/api.test.mjs
   ```

5. Open a PR against `main`. CI repeats the same checks.
6. Never commit `.env`, service-role keys, JWT secrets, real account data or
   screenshots containing private conversations.

## Code layout

- `index.html` / `app.html` — the GitHub Pages frontend. Preserve the existing
  OmessengeR identity and the responsive/theme work already present.
- `assets/js/om-config.js` — PUBLIC config injected at deploy time.
- `supabase/functions/om-api/` — the Deno Edge Function (the backend).
- `supabase/migrations/` — additive, repeatable SQL.
- `tests/` — mock-backed handler tests, unit tests and an opt-in live suite.
- `docs/` — audit, architecture, security and deployment documentation.

## Adding an API action

Add it to `supabase/functions/om-api/api.ts`, keep the `{ok,data,message,
request_id}` contract, add an explicit authorization check, then add a test.
Update `docs/API_DOCUMENTATION.md` and `docs/FEATURE_PARITY.md`.
