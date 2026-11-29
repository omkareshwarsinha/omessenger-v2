/**
 * OmessengeR 2.0 — shared server-side utilities.
 * Runs unchanged in Deno (Edge Functions) and Node (tests): only Web APIs and
 * ambient globals are used.
 */

export function env(name: string, fallback = ''): string {
  const g: any = globalThis as any;
  if (g.Deno && g.Deno.env) return g.Deno.env.get(name) || fallback;
  if (g.process && g.process.env) return g.process.env[name] || fallback;
  return fallback;
}

export const nowIso = () => new Date().toISOString();
export const enc = encodeURIComponent;

/** Strip markup and trim. Used on user-controlled text before persistence. */
export function clean(value: any): string {
  if (typeof value !== 'string') return value == null ? '' : String(value);
  return value.trim().replace(/<[^>]*>/g, '');
}

/** The deterministic DM conversation id used by the original application. */
export function convId(a: any, b: any): string {
  return [String(a), String(b)].sort().join('_');
}

/** Recovery phrases must be exactly 12 words (the web app enforces this). */
export const WORDLIST = ('abacus anchor anvil apple arrow autumn banjo basil beacon beetle ' +
  'birch blanket blossom boulder bramble breeze bridge bronze bubble candle ' +
  'canyon cedar cinder clover cobalt comet compass copper coral cotton ' +
  'crater cradle crimson crystal dahlia dawn delta desert dolphin dragon ' +
  'drift dune eagle ember falcon feather fern fiddle fjord flame ' +
  'flint forest fountain frost galaxy garden gazelle ginger glacier globe ' +
  'granite grove harbor harvest hazel heron hollow honey hurdle iguana ' +
  'indigo island ivory jasmine jungle kestrel kettle lagoon lantern laurel ' +
  'lemon lentil lilac linen lotus lumber lynx magnet maple marble ' +
  'meadow mint mirage mosaic mountain myrtle nectar nimbus nomad nutmeg ' +
  'oak oasis ocean olive onyx opal orbit orchard osprey otter ' +
  'panda papaya parsley pebble pelican pepper petal pillow pine planet ' +
  'plum pond poppy prairie quartz quill rabbit raven reef ribbon ' +
  'ridge river robin rocket rosemary saffron sage sailor salmon sandal ' +
  'sapling satin savanna sequoia shadow shell shore silver skylark sleet ' +
  'sonic sorrel sparrow spice spruce starling summit sunrise swallow tangerine ' +
  'thicket thistle thunder tidal timber topaz trellis tulip tundra turtle ' +
  'umber valley velvet venture violet voyage walnut warbler willow winter ' +
  'yonder zephyr zenith amber aster basalt cactus coyote dewdrop egret').split(/\s+/);

export function randomInt(max: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}

export function generateRecoveryPhrase(): string {
  const words: string[] = [];
  for (let i = 0; i < 12; i++) words.push(WORDLIST[randomInt(WORDLIST.length)]);
  return words.join(' ');
}

/** Same normalisation as the original PHP backend, so old phrases still work. */
export function normalizePhrase(phrase: any): string {
  return String(phrase || '').trim().toLowerCase().replace(/\s+/g, ' ').trim();
}

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
}

export function newRid(): string {
  return 'om_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function validRid(value: any): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** Bounded, filter-safe search term (PostgREST metacharacters removed). */
export function safeSearchTerm(value: any): string {
  return clean(value).toLowerCase().slice(0, 50).replace(/[,()%*\\]/g, '');
}

/** Ciphertext is base64-ish (plus the E2E envelope separators the app uses). */
export const CIPHER_RE = /^[A-Za-z0-9+\/=_.:-]+$/;

export function publicUser(u: any): any {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name || u.username,
    about: u.about || '',
    avatar_url: u.avatar_url || '',
    role: u.role || 'user',
    last_seen: u.last_seen || null,
    public_key: u.public_key || null,
    crypto_caps: u.crypto_caps || null,
    file_sharing_allowed: u.file_sharing_allowed === true,
    auth_provider: u.auth_provider || 'password',
    created_at: u.created_at || null,
  };
}

/**
 * In-memory fixed-window limiter. Edge Function isolates keep this in memory;
 * it is best-effort and intentionally paired with server-side authorization.
 * For multi-region strict limits, swap for the DB-backed `om_rate_limit` RPC
 * included in migrations/0003_rls_and_realtime.sql.
 */
const buckets = new Map<string, { start: number; count: number }>();
export function rateLimit(key: string, limit: number, windowSeconds: number): boolean {
  const now = Date.now();
  const win = windowSeconds * 1000;
  const cur = buckets.get(key);
  if (!cur || now - cur.start >= win) {
    buckets.set(key, { start: now, count: 1 });
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (now - v.start >= win) buckets.delete(k);
    }
    return true;
  }
  cur.count += 1;
  return cur.count <= limit;
}

export function parseSize(value: any): number {
  const s = String(value || '').trim();
  const unit = s.slice(-1).toLowerCase();
  let n = parseFloat(s) || 0;
  if (unit === 'g') n *= 1073741824;
  else if (unit === 'm') n *= 1048576;
  else if (unit === 'k') n *= 1024;
  return Math.floor(n);
}

/** Consistent API response contract — identical to the original api.php. */
export function apiResponse(ok: boolean, data: any, message: string, status = 200, rid = ''): Response {
  return new Response(JSON.stringify({
    ok: !!ok,
    data: data === undefined ? null : data,
    message: String(message || ''),
    request_id: rid,
  }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Request-ID': rid,
    },
  });
}
