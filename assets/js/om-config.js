/* OmessengeR 2.0 — PUBLIC client configuration.
 *
 * This file is intentionally public. It contains ONLY values that are safe to
 * ship in a browser: the project URL, the publishable (anon) key and the URL
 * of the Edge Function that implements the API.
 *
 * NEVER put a service-role key, a JWT signing secret, or a private OAuth
 * client secret here. Those belong in Supabase Edge Function secrets.
 *
 * Replace YOUR_PROJECT before deploying. scripts/configure.mjs does this for
 * you from GitHub Actions Variables (public) or a local .env.public file.
 */
window.OM_API_BASE = 'https://YOUR_PROJECT.supabase.co/functions/v1/om-api';
window.OM_PUBLIC_CONFIG = {
  supabaseUrl: 'https://YOUR_PROJECT.supabase.co',
  anonKey: 'sb_publishable_REPLACE_WITH_YOUR_ANON_KEY',
  googleClientId: '',
  edgeFunction: 'om-api'
};
