/**
 * OmessengeR 2.0 — API router (Deno Edge Function).
 *
 * Faithful, server-side port of the original api.php action surface. Every
 * privileged operation is authorized here, using the service-role key held
 * ONLY in Edge Function secrets. No privileged credential is ever sent to a
 * browser. Response shape is unchanged: { ok, data, message, request_id }.
 */
import * as sb from './sb.ts';
import * as jwt from './jwt.ts';
import * as bc from './bcrypt.ts';
import * as push from './push.ts';
import {
  env, nowIso, enc, clean, convId, generateRecoveryPhrase, normalizePhrase,
  newId, newRid, validRid, safeSearchTerm, CIPHER_RE, publicUser, rateLimit,
  parseSize, apiResponse,
} from './util.ts';

const UPLOAD_HARD_CAP = 52428800; // 50 MB
const DEFAULT_MAX = 10485760;
const DEFAULT_MIMES = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf', 'text/plain', 'text/csv', 'application/rtf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip', 'application/x-zip-compressed', 'application/x-rar-compressed',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm',
  'video/mp4', 'video/webm', 'video/quicktime',
];
const VERSION = '2.0.0-github-pages';
const bucket = () => env('FILE_STORAGE_BUCKET', 'omessenger-files');

export interface ApiFile {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
}
export interface ApiContext {
  body: any;
  query: Record<string, string>;
  rid: string;
  file: ApiFile | null;
  authHeader: string;
  clientIp: string;
}
export interface BinaryResult {
  binary: true;
  bytes: Uint8Array;
  headers: Record<string, string>;
  status?: number;
}

class ApiStop extends Error {
  response: Response;
  constructor(response: Response) {
    super('API stopped');
    this.response = response;
  }
}

const ok = (data: any, msg = '', status = 200, rid = '') => apiResponse(true, data, msg, status, rid);
const fail = (msg: string, data: any = null, status = 200, rid = '') => apiResponse(false, data, msg, status, rid);

function stageFail(ctx: ApiContext, stage: string, publicMessage: string, detail = '', status = 200): never {
  console.error('[OM ' + ctx.rid + '] ' + stage + ' — ' + detail);
  throw new ApiStop(fail(publicMessage, { stage }, status, ctx.rid));
}

function getBearer(ctx: ApiContext): string | null {
  const a = String(ctx.authHeader || '');
  if (/^bearer\s+/i.test(a)) return a.replace(/^bearer\s+/i, '').trim();
  if (ctx.body && typeof ctx.body.token === 'string' && ctx.body.token) return ctx.body.token;
  return null;
}

async function getUser(id: any): Promise<any | null> {
  const [okRead, rows] = await sb.strictQuery('users', 'id=eq.' + enc(id) + '&select=*&limit=1');
  return okRead && rows.length ? rows[0] : null;
}

/**
 * Some existing deployments define users.username_lower as a GENERATED column
 * (lower(username)); a fresh install created by our migration uses a plain
 * column. Try with the field, then without it when Postgres rejects it.
 */
/** Apply backend-enforced profile visibility before any profile data leaves
 *  the server. `viewer` is the authenticated user row (or null). */
function visibleProfile(viewer: any, u: any, isContact = false): any {
  if (!u) return null;
  const out = publicUser(u);
  const isSelf = !!(viewer && viewer.id === u.id);
  const contact = isContact || isSelf || !!(viewer && (viewer.role === 'admin' || u.role === 'admin'));
  const allowed = (v: any) => v === 'everyone' || (v === 'contacts' && (contact || isSelf)) || isSelf;
  const active = u.active_profile === 'public' ? 'public' : 'personal';
  out.active_profile = active;
  out.profile_updated_at = u.profile_updated_at || null;
  if (active === 'public') {
    out.display_name = u.public_display_name || u.username;
    out.about = allowed(u.about_visibility) ? (u.public_about || '') : '';
    out.avatar_url = allowed(u.avatar_visibility) ? (u.public_avatar_url || '') : '';
  } else {
    out.about = allowed(u.about_visibility) ? (u.about || '') : '';
    out.avatar_url = allowed(u.avatar_visibility) ? (u.avatar_url || '') : '';
  }
  if (!allowed(u.last_seen_visibility)) out.last_seen = null;
  if (!allowed(u.online_visibility)) out.online = null;
  out.read_receipts_enabled = u.read_receipts_enabled !== false;
  return out;
}

/** The signed-in user's own row. Includes every editable profile field and
 *  privacy setting so the settings screen survives a reload; this shape is
 *  only ever returned to the account itself. */
function selfProfile(u: any): any {
  const out = publicUser(u);
  out.display_name = u.display_name || u.username;
  out.about = u.about || '';
  out.avatar_url = u.avatar_url || '';
  out.active_profile = u.active_profile === 'public' ? 'public' : 'personal';
  out.personal_display_name = u.display_name || u.username;
  out.personal_about = u.about || '';
  out.personal_avatar_url = u.avatar_url || '';
  out.public_display_name = u.public_display_name || '';
  out.public_about = u.public_about || '';
  out.public_avatar_url = u.public_avatar_url || '';
  out.avatar_visibility = u.avatar_visibility || 'everyone';
  out.about_visibility = u.about_visibility || 'everyone';
  out.last_seen_visibility = u.last_seen_visibility || 'contacts';
  out.online_visibility = u.online_visibility || 'contacts';
  out.read_receipts_enabled = u.read_receipts_enabled !== false;
  out.profile_updated_at = u.profile_updated_at || null;
  out.email = u.email || '';
  return out;
}

async function insertUser(row: any): Promise<[boolean, any[]]> {
  let r = await sb.insert('users', row);
  if (r.status >= 400 && /generated column|non-DEFAULT value/i.test(String(r.error))) {
    const copy = Object.assign({}, row);
    delete copy.username_lower;
    r = await sb.insert('users', copy);
  }
  return [
    r.status >= 200 && r.status < 300 && Array.isArray(r.data) && r.data.length > 0,
    Array.isArray(r.data) ? r.data : [],
  ];
}

function banned(user: any): string | null {
  if (user.banned_permanent) return user.ban_reason || 'banned by an administrator';
  if (user.banned_until && new Date(user.banned_until) > new Date()) return user.ban_reason || 'temporarily suspended';
  return null;
}

async function requireAuth(ctx: ApiContext): Promise<any> {
  const payload = await jwt.verify(getBearer(ctx));
  if (!payload || !payload.sub) {
    throw new ApiStop(fail('Not authenticated. Please log in again.', null, 200, ctx.rid));
  }
  const user = await getUser(payload.sub);
  if (!user) throw new ApiStop(fail('Account not found.', null, 200, ctx.rid));
  const ban = banned(user);
  if (ban) throw new ApiStop(fail('Your account is banned: ' + ban, { banned: true }, 200, ctx.rid));
  if ((Number(payload.tv) || 0) !== (Number(user.token_version) || 0)) {
    throw new ApiStop(fail('Session was revoked. Please log in again.', null, 200, ctx.rid));
  }
  const deviceId = clean(ctx.body.device_id || '');
  if (deviceId) {
    const [, devs] = await sb.strictQuery('device_identity',
      'device_id=eq.' + enc(deviceId) + '&user_id=eq.' + enc(user.id) + '&select=trust_status&limit=1');
    if (devs.length && devs[0].trust_status === 'revoked') {
      throw new ApiStop(fail('This device has been revoked.', { deviceRevoked: true }, 200, ctx.rid));
    }
  }
  return user;
}

async function requireAdmin(ctx: ApiContext): Promise<any> {
  const user = await requireAuth(ctx);
  if (user.role !== 'admin') throw new ApiStop(fail('Admin access required.', null, 200, ctx.rid));
  return user;
}

async function requireAdminOfGroup(ctx: ApiContext, gid: string): Promise<any> {
  const user = await requireAuth(ctx);
  if (!gid) throw new ApiStop(fail('Missing group id.', null, 200, ctx.rid));
  const [, rows] = await sb.strictQuery('group_members',
    'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=role&limit=1');
  if (!rows.length || (user.role !== 'admin' && rows[0].role !== 'admin')) {
    throw new ApiStop(fail('Only group admins can do this.', null, 200, ctx.rid));
  }
  return user;
}

async function hasAcceptedFollow(a: any, b: any): Promise<boolean> {
  const [, rows] = await sb.strictQuery('follows',
    'or=(and(follower_id.eq.' + enc(a) + ',following_id.eq.' + enc(b) + ',status.eq.accepted),' +
    'and(follower_id.eq.' + enc(b) + ',following_id.eq.' + enc(a) + ',status.eq.accepted))&select=id&limit=1');
  return rows.length > 0;
}

/** One query for every accepted connection of a user, used to enforce
 *  "contacts only" profile visibility without an N+1 query per row. */
async function contactIdsFor(userId: string): Promise<Set<string>> {
  const [, rows] = await sb.strictQuery('follows',
    'or=(follower_id.eq.' + enc(userId) + ',following_id.eq.' + enc(userId) + ')&status=eq.accepted&select=follower_id,following_id');
  const out = new Set<string>();
  for (const r of rows) out.add(r.follower_id === userId ? r.following_id : r.follower_id);
  return out;
}

async function canMessage(a: any, b: any): Promise<boolean> {
  if (!a || !b || a.id === b.id) return false;
  if (a.role === 'admin' || b.role === 'admin') return true;
  return hasAcceptedFollow(a.id, b.id);
}

/**
 * Strict, shared rate limiting via the atomic Postgres RPC from migration 0003.
 * Falls back to the in-process limiter if the RPC is unavailable, so a limiter
 * outage never becomes an availability outage.
 */
async function allow(ctx: ApiContext, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  try {
    const r = await sb.rpc('om_rate_limit', {
      p_key: key,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (r.status >= 200 && r.status < 300) {
      if (typeof r.data === 'boolean') return r.data;
      if (Array.isArray(r.data) && typeof r.data[0] === 'boolean') return r.data[0];
    }
  } catch (e) {
    console.error('[OM ' + ctx.rid + '] rate-limit RPC failed — ' + e);
  }
  return rateLimit(key, limit, windowSeconds);
}


/** Claim and return every undelivered notification for a user. The UPDATE
 *  re-checks `delivered_at=is.null`, so a concurrent consumer cannot
 *  double-deliver the same row. */
async function drainNotifications(userId: string): Promise<any[]> {
  const r = await sb.query('om_notifications',
    'recipient_id=eq.' + enc(userId) + '&delivered_at=is.null&select=id,actor_id,type,title,body,url,tag,created_at&order=created_at.asc&limit=30');
  const rows = Array.isArray(r.data) ? r.data : [];
  if (!rows.length) return [];
  // ATOMIC CLAIM: the UPDATE re-checks `delivered_at=is.null`, and
  // PostgREST returns only the rows it actually updated. Two consumers
  // polling at the same instant cannot both receive the same notification.
  const upd = await sb.update('om_notifications',
    'recipient_id=eq.' + enc(userId) + '&delivered_at=is.null&id=in.(' + rows.map((x: any) => enc(x.id)).join(',') + ')',
    { delivered_at: nowIso() });
  if (upd.status >= 400) return [];
  const claimed = Array.isArray(upd.data) ? upd.data : [];
  return claimed.map((x: any) => ({
    id: x.id, actor_id: x.actor_id, type: x.type, title: x.title, body: x.body,
    url: x.url, tag: x.tag, created_at: x.created_at,
  }));
}
/** Write a first-party notification for the first-party Android/web relay. */
async function createNotification(
  recipientId: string,
  actorId: string,
  type: string,
  title: string,
  body: string,
  url: string,
  tag: string,
): Promise<void> {
  if (!recipientId || recipientId === actorId) return;
  await sb.insert('om_notifications', {
    id: newId(),
    recipient_id: recipientId,
    actor_id: actorId,
    type: String(type).slice(0, 40),
    title: String(title).slice(0, 160),
    body: String(body).slice(0, 300),
    url: String(url).slice(0, 300),
    tag: String(tag).slice(0, 160),
    created_at: nowIso(),
  });
}

async function logAudit(actor: any, target: any, action: string, details: any): Promise<void> {
  await sb.insert('audit_logs', {
    id: newId(), actor_id: actor, admin_id: actor, target_id: target || null, action,
    details: details || null, created_at: nowIso(),
  });
}

// ---------------- file helpers ----------------
async function fileSettings(): Promise<any> {
  const [okRead, rows] = await sb.strictQuery('om_file_settings', 'id=eq.1&select=*&limit=1');
  const fallback = {
    enabled: false, max_bytes: DEFAULT_MAX, allowed_mime_types: DEFAULT_MIMES,
    configured: false, server_upload_limit_bytes: 0,
  };
  if (!okRead || !rows.length) return fallback;
  const r = rows[0];
  let m = r.allowed_mime_types;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { m = []; } }
  if (!Array.isArray(m)) m = [];
  m = [...new Set(m.filter((x: any) => typeof x === 'string'))];
  if (!m.length) m = DEFAULT_MIMES;
  return {
    enabled: !!r.enabled,
    max_bytes: Math.max(1, Number(r.max_bytes) || DEFAULT_MAX),
    allowed_mime_types: m,
    configured: true,
    server_upload_limit_bytes: 0,
  };
}

async function fileUserAllowed(userId: string): Promise<boolean> {
  const u = await getUser(userId);
  // Admins are never blocked by a stale per-user flag; enabling file sharing
  // globally must work immediately for the administrator who enabled it.
  if (!u) return false;
  if (u.role === 'admin') return true;
  return u.file_sharing_allowed === true;
}

async function fileMemberAllowed(user: any, recipientId: string, groupId: string): Promise<boolean> {
  if (recipientId) return recipientId !== user.id && hasAcceptedFollow(user.id, recipientId);
  if (groupId) {
    const [, rows] = await sb.strictQuery('group_members',
      'group_id=eq.' + enc(groupId) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=user_id&limit=1');
    return rows.length === 1;
  }
  return false;
}

async function authorizeAttachmentTarget(user: any, recipientId: string, groupId: string): Promise<boolean> {
  if ((recipientId && groupId) || (!recipientId && !groupId)) return false;
  return fileMemberAllowed(user, recipientId, groupId);
}

async function attachmentAccess(user: any, row: any): Promise<boolean> {
  if (!row || !row.id || !row.sender_id || !row.conversation_id) return false;
  if (row.group_id) {
    if (row.conversation_id !== 'group_' + String(row.group_id)) return false;
    const [, m] = await sb.strictQuery('group_members',
      'group_id=eq.' + enc(row.group_id) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=user_id&limit=1');
    return m.length === 1;
  }
  if (!row.recipient_id || row.sender_id === row.recipient_id) return false;
  if (row.conversation_id !== convId(row.sender_id, row.recipient_id)) return false;
  if (user.id !== row.sender_id && user.id !== row.recipient_id) return false;
  return fileMemberAllowed(user, user.id === row.sender_id ? row.recipient_id : row.sender_id, '');
}

// ---------------- Google ----------------
async function verifyGoogleToken(idToken: string): Promise<any | null> {
  // Comma-separated: web GIS client ID + Android client ID, both from the
  // same Google Cloud project. ID tokens carry `aud` equal to the client ID
  // that requested them, so any configured audience is accepted.
  const clientIds = env('GOOGLE_WEB_CLIENT_ID', '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!clientIds.length || !idToken) return null;
  try {
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), {
      signal: AbortSignal.timeout(10000),
    });
    const info = await res.json();
    if (!res.ok || !clientIds.includes(String(info.aud || ''))) return null;
    if (!/^https:\/\/accounts\.google\.com$/.test(info.iss || '')) return null;
    if (info.email_verified !== true && info.email_verified !== 'true') return null;
    return info;
  } catch {
    return null;
  }
}

// ---------------- router ----------------
export async function handle(ctx: ApiContext): Promise<Response | BinaryResult> {
  const A = String(ctx.query.action || ctx.body.action || '');
  const p = (k: string, d: any = '') => (ctx.body && ctx.body[k] !== undefined ? ctx.body[k] : d);

  try {
    // ---- client crash report (admin sees it in Audit log) ----
    if (A === 'client_crash') {
      if (!await allow(ctx, 'crash_' + ctx.clientIp, 20, 900)) return ok(null, '', 200, ctx.rid);
      const message = String(p('message') || '').slice(0, 600);
      const stack = String(p('stack') || '').slice(0, 2500);
      if (message) {
        await sb.insert('audit_logs', {
          id: newId(), actor_id: null, admin_id: null, target_id: null,
          action: 'client_crash', details: { message, stack, platform: clean(p('platform')) || 'web' },
          created_at: nowIso(),
        });
      }
      return ok(null, '', 200, ctx.rid);
    }

    // ---- public / diagnostics ----
    if (A === 'health') {
      const r = await sb.query('users', 'select=id&limit=1');
      const dbOk = r.status >= 200 && r.status < 300;
      const b = await sb.bucketInfo(bucket());
      return ok({
        status: dbOk ? 'ok' : 'degraded', db: dbOk, version: VERSION, time: nowIso(),
        files: {
          ready: dbOk && b.status >= 200 && b.status < 300,
          settings_table: (await sb.query('om_file_settings', 'select=id&limit=1')).status < 400,
          attachments_table: (await sb.query('om_file_attachments', 'select=id&limit=1')).status < 400,
          private_bucket: b.status >= 200 && b.status < 300,
          upload_limit_bytes: Math.min(UPLOAD_HARD_CAP, parseSize(env('UPLOAD_MAX_BYTES', '10485760'))),
        },
      }, '', dbOk ? 200 : 503, ctx.rid);
    }

    if (A === 'google_config') {
      // Backend verifies a comma-separated audience list (web + Android), but
      // GIS must receive exactly ONE Web client ID or it throws invalid_client.
      const clientId = env('GOOGLE_WEB_CLIENT_ID', '').split(',')[0].trim();
      return ok({ enabled: !!clientId, client_id: clientId || null }, '', 200, ctx.rid);
    }

    if (A === 'realtime_info') {
      await requireAuth(ctx);
      // Supabase Realtime requires a Supabase Auth token. This deployment uses
      // the compatible custom HS256 session, so browser Realtime stays OFF and
      // the app's polling backstop delivers live updates. See SECURITY.md.
      return ok({ enabled: false }, '', 200, ctx.rid);
    }

    // ---- Web Push ----
    if (A === 'push_config') {
      return ok({ enabled: push.isConfigured(), public_key: push.publicKey() }, '', 200, ctx.rid);
    }
    if (A === 'push_subscribe') {
      const user = await requireAuth(ctx);
      const written = await push.subscribe(user.id, ctx.body.subscription || ctx.body);
      return written
        ? ok(null, 'Notifications enabled.', 200, ctx.rid)
        : fail('Could not save this notification device.', null, 200, ctx.rid);
    }
    if (A === 'push_unsubscribe') {
      const user = await requireAuth(ctx);
      await push.unsubscribe(user.id, String(p('endpoint') || ''));
      return ok(null, 'Notifications disabled.', 200, ctx.rid);
    }
    if (A === 'push_test') {
      const user = await requireAuth(ctx);
      const row = await sb.query('users', 'id=eq.' + enc(user.id) + '&select=push_topic&limit=1');
      const sent = await push.notifyNtfy(user.id, {
        type: 'message', from_username: 'OmessengeR test', tag: 'test-' + newId(),
      });
      return ok({ sent, topic: row.data && row.data[0] && row.data[0].push_topic, status: row.status, error: push.lastNtfyError },
        sent ? 'Test notification published.' : 'No notification topic configured.', 200, ctx.rid);
    }

    // ---- first-party notification relay ----
    if (A === 'notification_poll') {
      const user = await requireAuth(ctx);
      return ok({ notifications: await drainNotifications(user.id) }, '', 200, ctx.rid);
    }
    /**
     * REAL-TIME long-poll. Returns immediately if something is pending;
     * otherwise holds the request open (server-side, 1s checks) for up to
     * `timeout_ms` (max 25s) and returns as soon as a notification lands.
     * Sub-second delivery with ONE request at a time per client — no webhook,
     * no Firebase, no Realtime dependency. Rows are still marked delivered
     * atomically (delivered_at is.null filter), so only one consumer wins.
     */
    if (A === 'notification_wait') {
      const user = await requireAuth(ctx);
      const timeoutMs = Math.min(25000, Math.max(1000, Number(p('timeout_ms')) || 20000));
      const started = Date.now();
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const rows = await drainNotifications(user.id);
        if (rows.length) return ok({ notifications: rows }, '', 200, ctx.rid);
        if (Date.now() - started >= timeoutMs) return ok({ notifications: [] }, '', 200, ctx.rid);
        await sleep(800);
      }
    }
    if (A === 'notification_ack') {
      const user = await requireAuth(ctx);
      const ids = Array.isArray(ctx.body.ids) ? ctx.body.ids.slice(0, 30).map((x: any) => enc(x)) : [];
      if (ids.length) {
        await sb.update('om_notifications',
          'recipient_id=eq.' + enc(user.id) + '&id=in.(' + ids.join(',') + ')', { read_at: nowIso() });
      }
      return ok(null, '', 200, ctx.rid);
    }

    // ---- auth ----
    if (A === 'register') {
      if (!await allow(ctx, 'register_' + ctx.clientIp, 5, 900)) return fail('Too many attempts. Try again in a few minutes.', null, 200, ctx.rid);
      if (env('REQUIRE_TERMS_ACCEPT', 'true') !== 'false' && p('accept_terms') !== 'yes') {
        return fail('Please accept the Terms of Service and Privacy Policy to create an account.', null, 200, ctx.rid);
      }
      const username = clean(p('username'));
      const email = clean(p('email'));
      const password = String(p('password') || '');
      if (username.length < 3 || username.length > 32) return fail('Username must be 3-32 characters.', null, 200, ctx.rid);
      if (!/^[a-zA-Z0-9_.@]+$/.test(username)) return fail('Username can only contain letters, numbers, dot, underscore, @.', null, 200, ctx.rid);
      if (password.length < 8) return fail('Password must be at least 8 characters.', null, 200, ctx.rid);
      const lower = username.toLowerCase();
      const [, existing] = await sb.strictQuery('users', 'username_lower=eq.' + enc(lower) + '&select=id&limit=1');
      if (existing.length) return fail('That username is already taken.', null, 200, ctx.rid);
      const adminName = env('ADMIN_USERNAME', 'om@admin').toLowerCase();
      const adminEmail = env('ADMIN_EMAIL', '').toLowerCase();
      if (lower === adminName && email.toLowerCase() !== adminEmail) return fail('This username is reserved.', null, 200, ctx.rid);
      const [, adminExists] = await sb.strictQuery('users', 'role=eq.admin&select=id&limit=1');
      if (lower === adminName && adminExists.length) return fail('The admin account has already been created.', null, 200, ctx.rid);
      const phrase = generateRecoveryPhrase();
      const row = {
        id: newId(), username, username_lower: lower, email: email || null,
        password_hash: await bc.hash(password, 10),
        recovery_phrase_hash: await bc.hash(normalizePhrase(phrase), 10),
        role: lower === adminName ? 'admin' : 'user',
        display_name: username, about: '', avatar_url: '',
        token_version: 0, file_sharing_allowed: true, auth_provider: 'password',
        crypto_caps: null, public_key: null, last_seen: nowIso(), created_at: nowIso(),
      };
      const [written, inserted] = await insertUser(row);
      if (!written) return fail('Registration failed. Please try again.', null, 200, ctx.rid);
      await logAudit(row.id, row.id, 'terms_accepted', { version: VERSION, auth_provider: 'password' });
      const token = await jwt.sign({ sub: row.id, username, role: row.role }, 0);
      return ok({ user: selfProfile(inserted[0]), token, recovery_phrase: phrase }, 'Account created.', 200, ctx.rid);
    }

    if (A === 'login') {
      if (!await allow(ctx, 'login_' + ctx.clientIp, 8, 900)) return fail('Too many login attempts. Try again in a few minutes.', null, 200, ctx.rid);
      const username = clean(p('username')).toLowerCase();
      const password = String(p('password') || '');
      if (!await allow(ctx, 'loginu_' + username, 20, 900)) return fail('Too many login attempts. Try again in a few minutes.', null, 200, ctx.rid);
      const [, rows] = await sb.strictQuery('users', 'username_lower=eq.' + enc(username) + '&select=*&limit=1');
      const candidate = rows[0] || { password_hash: '$2a$10$8kgaQbp4K0dtoRQg9R457OcNx7P.qB7Q28O4UR2gjVU8s37q9WJ1e' };
      const matched = await bc.compare(password, candidate.password_hash || '');
      if (!rows.length || !matched) return fail('Invalid username or password.', null, 200, ctx.rid);
      const user = rows[0];
      const ban = banned(user);
      if (ban) return fail('Your account is banned: ' + ban, { banned: true }, 200, ctx.rid);
      await sb.update('users', 'id=eq.' + enc(user.id), { last_seen: nowIso() });
      const token = await jwt.sign({ sub: user.id, username: user.username, role: user.role }, Number(user.token_version) || 0);
      return ok({ user: selfProfile(user), token }, 'Welcome back.', 200, ctx.rid);
    }

    if (A === 'refresh' || A === 'me') {
      const user = await requireAuth(ctx);
      const token = A === 'refresh'
        ? await jwt.sign({ sub: user.id, username: user.username, role: user.role }, Number(user.token_version) || 0)
        : undefined;
      return ok(A === 'refresh' ? { token, user: selfProfile(user) } : { user: selfProfile(user) }, '', 200, ctx.rid);
    }

    if (A === 'recover') {
      if (!await allow(ctx, 'recover_' + ctx.clientIp, 5, 900)) return fail('Too many attempts. Try again later.', null, 200, ctx.rid);
      const username = clean(p('username')).toLowerCase();
      const phrase = String(p('recovery_phrase') || '');
      const newPassword = String(p('new_password') || '');
      if (newPassword.length < 8) return fail('New password must be at least 8 characters.', null, 200, ctx.rid);
      const [, rows] = await sb.strictQuery('users', 'username_lower=eq.' + enc(username) + '&select=*&limit=1');
      if (!rows.length || !(await bc.compare(normalizePhrase(phrase), rows[0].recovery_phrase_hash || ''))) {
        return fail('Invalid username or recovery phrase.', null, 200, ctx.rid);
      }
      const user = rows[0];
      const newTv = (Number(user.token_version) || 0) + 1;
      await sb.update('users', 'id=eq.' + enc(user.id), {
        password_hash: await bc.hash(newPassword, 10), token_version: newTv,
      });
      await logAudit(user.id, user.id, 'account_recovered', { method: 'recovery_phrase' });
      return ok(null, 'Password updated. All other sessions have been signed out. You can log in now.', 200, ctx.rid);
    }

    if (A === 'logout' || A === 'logout_all') {
      const user = await requireAuth(ctx);
      if (A === 'logout_all') {
        await sb.update('users', 'id=eq.' + enc(user.id), { token_version: (Number(user.token_version) || 0) + 1 });
      }
      return ok(null, 'Logged out.', 200, ctx.rid);
    }

    if (A === 'google_auth') {
      if (!await allow(ctx, 'google_auth_' + ctx.clientIp, 12, 900)) return fail('Too many Google sign-in attempts. Try again later.', null, 200, ctx.rid);
      const idToken = String(p('credential') || p('id_token') || '');
      if (!env('GOOGLE_WEB_CLIENT_ID', '')) return fail('Google sign-in is not configured.', null, 200, ctx.rid);
      const info = await verifyGoogleToken(idToken);
      if (!info) return fail('Google token could not be verified.', null, 200, ctx.rid);
      const [, rows] = await sb.strictQuery('users', 'google_sub=eq.' + enc(String(info.sub)) + '&select=*&limit=1');
      if (rows.length) {
        const user = rows[0];
        const ban = banned(user);
        if (ban) return fail('Your account is banned: ' + ban, { banned: true }, 200, ctx.rid);
        await sb.update('users', 'id=eq.' + enc(user.id), { last_seen: nowIso() });
        const token = await jwt.sign({ sub: user.id, username: user.username, role: user.role }, Number(user.token_version) || 0);
        return ok({ status: 'signed_in', token, user: selfProfile(user) }, 'Welcome back.', 200, ctx.rid);
      }
      const onboarding = await jwt.sign({
        purpose: 'google_onboarding',
        google_sub: String(info.sub),
        email: String(info.email || '').toLowerCase(),
        name: clean(String(info.name || '')),
        picture: /^https:\/\//.test(String(info.picture || '')) ? String(info.picture) : null,
      }, 0, 600);
      return ok({
        status: 'needs_onboarding', onboarding_token: onboarding,
        profile: {
          email: String(info.email || '').toLowerCase(),
          name: clean(String(info.name || '')),
          picture: /^https:\/\//.test(String(info.picture || '')) ? String(info.picture) : null,
        },
      }, 'Finish setting up your OMESSENGER account.', 200, ctx.rid);
    }

    if (A === 'google_complete') {
      if (!await allow(ctx, 'google_complete_' + ctx.clientIp, 8, 900)) return fail('Too many attempts. Try again later.', null, 200, ctx.rid);
      const onboarding = await jwt.verify(p('onboarding_token'));
      if (!onboarding || onboarding.purpose !== 'google_onboarding' || !onboarding.google_sub) {
        return fail('Google onboarding session expired. Start again.', null, 200, ctx.rid);
      }
      if (env('REQUIRE_TERMS_ACCEPT', 'true') !== 'false' && p('accept_terms') !== 'yes') {
        return fail('Please accept the Terms of Service and Privacy Policy.', null, 200, ctx.rid);
      }
      const username = clean(p('username'));
      if (!/^[a-zA-Z0-9_.@]{3,32}$/.test(username)) return fail('Username must be 3-32 characters and use only letters, numbers, dot, underscore, or @.', null, 200, ctx.rid);
      const [, byName] = await sb.strictQuery('users', 'username_lower=eq.' + enc(username.toLowerCase()) + '&select=id&limit=1');
      if (byName.length) return fail('That username is already taken.', null, 200, ctx.rid);
      const [, bySub] = await sb.strictQuery('users', 'google_sub=eq.' + enc(String(onboarding.google_sub)) + '&select=id&limit=1');
      if (bySub.length) return fail('This Google account is already linked. Try signing in again.', null, 200, ctx.rid);
      const phrase = generateRecoveryPhrase();
      const row = {
        id: newId(), username, username_lower: username.toLowerCase(),
        email: clean(onboarding.email) || null,
        password_hash: null,
        recovery_phrase_hash: await bc.hash(normalizePhrase(phrase), 10),
        role: 'user', display_name: clean(p('display_name')) || onboarding.name || username,
        about: '', avatar_url: onboarding.picture || '', google_sub: String(onboarding.google_sub),
        auth_provider: 'google', token_version: 0, file_sharing_allowed: true,
        created_at: nowIso(), last_seen: nowIso(),
      };
      const [written, inserted] = await insertUser(row);
      if (!written) return fail('Could not create the Google-linked account.', null, 200, ctx.rid);
      await logAudit(row.id, row.id, 'terms_accepted', { version: VERSION, auth_provider: 'google' });
      const token = await jwt.sign({ sub: row.id, username, role: 'user' }, 0);
      return ok({ status: 'created', token, user: selfProfile(inserted[0]), recovery_phrase: phrase }, 'Account created. Save your recovery phrase.', 200, ctx.rid);
    }

    // ---- profile / devices ----
    if (A === 'avatar_upload') {
      const user = await requireAuth(ctx);
      const which = clean(p('profile')) === 'public' ? 'public' : 'personal';
      const field = which === 'public' ? 'public_avatar_url' : 'avatar_url';
      const raw = String(p('data_url') || '');
      const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(raw);
      if (!m) return fail('Choose a PNG, JPEG or WebP image.', null, 200, ctx.rid);
      const mime = m[1];
      let bytes: Uint8Array;
      try {
        const bin = atob(m[2].replace(/\s/g, ''));
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } catch (_) {
        return fail('That image could not be read. Try another photo.', null, 200, ctx.rid);
      }
      if (!bytes.length) return fail('That image is empty.', null, 200, ctx.rid);
      if (bytes.length > 2097152) return fail('That image is too large. Please choose a smaller photo.', null, 200, ctx.rid);
      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      const path = user.id + '/' + Date.now() + '.' + ext;
      const up = await sb.storageUpload('avatars', path, bytes, mime);
      let url = '';
      if (up.status >= 200 && up.status < 300) {
        url = sb.storagePublicUrl('avatars', path);
      } else {
        // Storage can be temporarily unavailable. Keep profiles working with a
        // bounded inline fallback instead of silently losing the photo.
        if (raw.length > 700000) {
          return fail('Photo storage is unavailable right now. Try a smaller image.', null, 200, ctx.rid);
        }
        url = raw;
      }
      const [saved] = await sb.strictUpdate('users', 'id=eq.' + enc(user.id), {
        [field]: url, profile_updated_at: nowIso(),
      });
      if (!saved) {
        if (up.status >= 200 && up.status < 300) await sb.storageDelete('avatars', path);
        return fail('Could not save the profile photo. Please try again.', null, 200, ctx.rid);
      }
      return ok({ avatar_url: url, profile: which }, 'Profile photo updated.', 200, ctx.rid);
    }

    if (A === 'update_profile') {
      const user = await requireAuth(ctx);
      const patch: any = {};
      for (const [k, f] of [['display_name', 'display_name'], ['about', 'about'], ['avatar_url', 'avatar_url'],
        ['public_display_name', 'public_display_name'], ['public_about', 'public_about'], ['public_avatar_url', 'public_avatar_url']]) {
        if (ctx.body[k] !== undefined) {
          const value = clean(ctx.body[k]);
          // Guard the row against multi-megabyte inline images. Real photo
          // uploads go through avatar_upload (Supabase Storage) instead.
          if ((f === 'avatar_url' || f === 'public_avatar_url') && value.length > 700000) {
            return fail('That photo is too large. Use the photo picker to upload it.', null, 200, ctx.rid);
          }
          patch[f] = value;
        }
      }
      for (const k of ['avatar_visibility', 'about_visibility', 'last_seen_visibility', 'online_visibility']) {
        const v = clean(p(k));
        if (['everyone', 'contacts', 'nobody'].includes(v)) patch[k] = v;
      }
      if (ctx.body.read_receipts_enabled !== undefined) patch.read_receipts_enabled = !!ctx.body.read_receipts_enabled;
      const active = clean(p('active_profile'));
      if (active === 'personal' || active === 'public') patch.active_profile = active;
      if (!Object.keys(patch).length) return fail('Nothing to update.', null, 200, ctx.rid);
      patch.profile_updated_at = nowIso();
      const [saved] = await sb.strictUpdate('users', 'id=eq.' + enc(user.id), patch);
      if (!saved) return fail('Could not update the profile. Please try again.', null, 200, ctx.rid);
      return ok(null, 'Profile updated.', 200, ctx.rid);
    }

    if (A === 'user_get') {
      const viewer = await requireAuth(ctx);
      const target = await getUser(clean(p('target_id')));
      if (!target) return fail('User not found.', null, 200, ctx.rid);
      const contact = target.id === viewer.id || (await hasAcceptedFollow(viewer.id, target.id));
      return ok({ user: visibleProfile(viewer, target, contact) }, '', 200, ctx.rid);
    }

    if (A === 'set_public_key' || A === 'set_crypto_caps' || A === 'set_fcm_token' || A === 'set_push_topic') {
      const user = await requireAuth(ctx);
      const field = A === 'set_public_key' ? 'public_key'
        : A === 'set_crypto_caps' ? 'crypto_caps'
        : A === 'set_fcm_token' ? 'fcm_token' : 'push_topic';
      let value = ctx.body[field] !== undefined ? ctx.body[field] : clean(p('value'));
      if (A === 'set_crypto_caps' && !/^[a-z0-9,]{0,32}$/.test(String(value))) {
        return fail('Invalid capabilities.', null, 200, ctx.rid);
      }
      if (typeof value === 'string') value = value.slice(0, 2000);
      await sb.update('users', 'id=eq.' + enc(user.id), { [field]: value });
      return ok(null, 'Saved.', 200, ctx.rid);
    }

    if (A === 'device_register') {
      const user = await requireAuth(ctx);
      const deviceId = clean(p('device_id'));
      if (!deviceId) return fail('Missing device id.', null, 200, ctx.rid);
      const [, rows] = await sb.strictQuery('device_identity', 'device_id=eq.' + enc(deviceId) + '&select=id&limit=1');
      if (rows.length) {
        await sb.update('device_identity', 'device_id=eq.' + enc(deviceId), { user_id: user.id, last_seen: nowIso() });
      } else {
        await sb.insert('device_identity', {
          id: newId(), device_id: deviceId, user_id: user.id,
          trust_status: 'unknown', platform: clean(p('platform')),
          device_name: clean(p('device_name')), created_at: nowIso(), last_seen: nowIso(),
        });
      }
      return ok({ trust_status: 'unknown' }, '', 200, ctx.rid);
    }

    if (A === 'device_trust_status' || A === 'device_list') {
      const user = await requireAuth(ctx);
      if (A === 'device_trust_status') {
        const [, rows] = await sb.strictQuery('device_identity',
          'device_id=eq.' + enc(clean(p('device_id'))) + '&user_id=eq.' + enc(user.id) + '&select=trust_status&limit=1');
        return ok({ trust_status: (rows[0] && rows[0].trust_status) || 'unknown' }, '', 200, ctx.rid);
      }
      const r = await sb.query('device_identity',
        'user_id=eq.' + enc(user.id) + '&select=device_id,device_name,platform,trust_status,created_at,last_seen&order=last_seen.desc');
      return ok({ devices: r.data || [] }, '', 200, ctx.rid);
    }

    if (A === 'device_revoke') {
      const user = await requireAuth(ctx);
      await sb.update('device_identity',
        'device_id=eq.' + enc(clean(p('device_id'))) + '&user_id=eq.' + enc(user.id),
        { trust_status: 'revoked', revoked_at: nowIso() });
      return ok(null, 'Device revoked.', 200, ctx.rid);
    }

    // ---- social ----
    if (A === 'users_search') {
      const user = await requireAuth(ctx);
      if (!await allow(ctx, 'search_' + user.id, 30, 60)) return fail('Too many searches. Please wait a moment.', null, 200, ctx.rid);
      const q = safeSearchTerm(p('q'));
      if (!q) return ok({ users: [] }, '', 200, ctx.rid);
      const r = await sb.query('users', 'username_lower=ilike.*' + enc(q) + '*&select=*&limit=20');
      const rows = (Array.isArray(r.data) ? r.data : []).filter((x: any) => x.id !== user.id);
      // Search results are subject to the same backend-enforced visibility.
      const out = [];
      for (const row of rows) out.push(visibleProfile(user, row, await hasAcceptedFollow(user.id, row.id)));
      return ok({ users: out }, '', 200, ctx.rid);
    }

    if (A === 'follow_request') {
      const user = await requireAuth(ctx);
      const targetId = clean(p('target_id'));
      if (!targetId || targetId === user.id) return fail('Invalid target user.', null, 200, ctx.rid);
      const target = await getUser(targetId);
      if (!target) return fail('User not found.', null, 200, ctx.rid);
      const [, existing] = await sb.strictQuery('follows',
        'follower_id=eq.' + enc(user.id) + '&following_id=eq.' + enc(targetId) + '&select=*&limit=1');
      if (existing.length) return ok({ status: existing[0].status }, 'Request already exists.', 200, ctx.rid);
      const [written] = await sb.strictInsert('follows', {
        id: newId(), follower_id: user.id, following_id: targetId,
        status: 'pending', created_at: nowIso(),
      });
      if (!written) return fail('Could not send follow request.', null, 200, ctx.rid);
      return ok({ status: 'pending' }, 'Follow request sent.', 200, ctx.rid);
    }

    if (A === 'follow_respond') {
      const user = await requireAuth(ctx);
      const decision = clean(p('decision'));
      if (!['accept', 'reject'].includes(decision)) return fail('Invalid decision.', null, 200, ctx.rid);
      const [, rows] = await sb.strictQuery('follows', 'id=eq.' + enc(clean(p('follow_id'))) + '&select=*&limit=1');
      if (!rows.length || rows[0].following_id !== user.id) return fail('Not your request to respond to.', null, 200, ctx.rid);
      const status = decision === 'accept' ? 'accepted' : 'rejected';
      await sb.update('follows', 'id=eq.' + enc(rows[0].id), { status, responded_at: nowIso() });
      return ok({ status }, decision === 'accept' ? 'Follow request accepted.' : 'Follow request rejected.', 200, ctx.rid);
    }

    if (A === 'unfollow') {
      const user = await requireAuth(ctx);
      await sb.remove('follows', 'follower_id=eq.' + enc(user.id) + '&following_id=eq.' + enc(clean(p('target_id'))));
      return ok(null, 'Unfollowed.', 200, ctx.rid);
    }

    if (A === 'follow_list') {
      const user = await requireAuth(ctx);
      const kind = clean(p('kind', 'incoming'));
      const field = (kind === 'incoming' || kind === 'followers') ? 'following_id' : 'follower_id';
      const status = (kind === 'incoming' || kind === 'outgoing') ? 'pending' : 'accepted';
      const r = await sb.query('follows', field + '=eq.' + enc(user.id) + '&status=eq.' + status + '&select=*&order=created_at.desc');
      const items: any[] = [];
      for (const row of (Array.isArray(r.data) ? r.data : [])) {
        const otherId = (kind === 'incoming' || kind === 'followers') ? row.follower_id : row.following_id;
        const other = await getUser(otherId);
        items.push({
          follow_id: row.id, status: row.status, created_at: row.created_at,
          user: visibleProfile(user, other, row.status === 'accepted'),
        });
      }
      return ok({ items }, '', 200, ctx.rid);
    }

    // ---- conversations / messages ----
    if (A === 'conversations_list') {
      const user = await requireAuth(ctx);
      const r = await sb.query('messages',
        'or=(sender_id.eq.' + enc(user.id) + ',recipient_id.eq.' + enc(user.id) + ')&select=*&order=created_at.desc&limit=500');
      const last = new Map<string, any>();
      for (const m of (Array.isArray(r.data) ? r.data : [])) {
        const other = m.sender_id === user.id ? m.recipient_id : m.sender_id;
        if (!last.has(other)) last.set(other, m);
      }
      const out: any[] = [];
      const contacts = await contactIdsFor(user.id);
      for (const [otherId, msg] of last) {
        const other = await getUser(otherId);
        if (!other) continue;
        const unread = await sb.query('messages',
          'sender_id=eq.' + enc(otherId) + '&recipient_id=eq.' + enc(user.id) + '&read_at=is.null&select=id');
        out.push({
          user: visibleProfile(user, other, contacts.has(otherId)),
          last_message: msg,
          unread_count: Array.isArray(unread.data) ? unread.data.length : 0,
        });
      }
      return ok({ conversations: out }, '', 200, ctx.rid);
    }

    if (A === 'message_send') {
      const user = await requireAuth(ctx);
      if (!await allow(ctx, 'msg_' + user.id, 30, 60)) return fail('You are sending messages too fast.', null, 200, ctx.rid);
      const recipientId = clean(p('recipient_id'));
      const ciphertext = String(p('ciphertext') || '');
      if (!recipientId || !ciphertext) return fail('Missing recipient or content.', null, 200, ctx.rid);
      if (!CIPHER_RE.test(ciphertext) || ciphertext.length > 100000) return fail('Invalid message payload.', null, 200, ctx.rid);
      const recipient = await getUser(recipientId);
      if (!recipient) return fail('Recipient not found.', null, 200, ctx.rid);
      if (!await canMessage(user, recipient)) {
        return fail('You need an accepted follow connection before you can message this user.', null, 200, ctx.rid);
      }
      const msgType = /^[a-z_]{1,32}$/.test(String(p('msg_type', 'text'))) ? p('msg_type', 'text') : 'text';
      const row = {
        id: newId(), conversation_id: convId(user.id, recipientId),
        sender_id: user.id, recipient_id: recipientId, ciphertext, msg_type: msgType,
        reply_to: p('reply_to') || null, delivered_at: nowIso(), created_at: nowIso(),
      };
      const [written, inserted] = await sb.strictInsert('messages', row);
      if (!written) return fail('Message failed to send.', null, 200, ctx.rid);
      try {
        await createNotification(recipientId, user.id, 'message',
          user.display_name || user.username || 'New message', 'New encrypted message',
          'app.html#/chat/' + user.id, 'dm-' + row.id);
      } catch (e) { console.error('[OM ' + ctx.rid + '] notification write failed — ' + e); }
      try {
        await push.notifyUser(recipientId, {
          type: 'message', from_username: user.username || 'New message',
          title: user.display_name || user.username || 'OmessengeR',
          body: 'New encrypted message',
          url: 'app.html#/chat/' + user.id,
          tag: 'dm-' + row.id,
        });
      } catch (e) { console.error('[OM ' + ctx.rid + '] push failed — ' + e); }
      return ok({ message: inserted[0] }, '', 200, ctx.rid);
    }

    if (A === 'message_list') {
      const user = await requireAuth(ctx);
      const other = clean(p('with_id'));
      const limit = Math.min(200, Math.max(1, Number(p('limit', 50)) || 50));
      const before = clean(p('before'));
      // Newest window, not the oldest: without this a device with a long
      // history opened on the first 50 messages and never saw recent ones.
      let mq = 'conversation_id=eq.' + enc(convId(user.id, other)) + '&select=*&order=created_at.desc&limit=' + limit;
      if (before) mq += '&created_at=lt.' + enc(before);
      const r = await sb.query('messages', mq);
      return ok({ messages: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
    }

    if (A === 'message_read') {
      const user = await requireAuth(ctx);
      await sb.update('messages',
        'sender_id=eq.' + enc(clean(p('with_id'))) + '&recipient_id=eq.' + enc(user.id) + '&read_at=is.null',
        { read_at: nowIso() });
      return ok(null, '', 200, ctx.rid);
    }

    if (A === 'message_edit' || A === 'message_delete') {
      const user = await requireAuth(ctx);
      const [, rows] = await sb.strictQuery('messages', 'id=eq.' + enc(clean(p('message_id'))) + '&select=*&limit=1');
      if (!rows.length || rows[0].sender_id !== user.id) return fail('Message not found.', null, 200, ctx.rid);
      if (A === 'message_edit') {
        const ct = String(p('ciphertext') || '');
        if (!CIPHER_RE.test(ct)) return fail('Invalid message payload.', null, 200, ctx.rid);
        await sb.update('messages', 'id=eq.' + enc(rows[0].id), { ciphertext: ct, edited_at: nowIso() });
      } else {
        const patch = p('mode') === 'everyone'
          ? { deleted_for_everyone: true, ciphertext: '' }
          : { deleted_for_sender: true, ciphertext: '' };
        await sb.update('messages', 'id=eq.' + enc(rows[0].id), patch);
      }
      return ok(null, 'Updated.', 200, ctx.rid);
    }

    if (A === 'typing_ping') {
      const user = await requireAuth(ctx);
      const cid = convId(user.id, clean(p('with_id')));
      const [, rows] = await sb.strictQuery('typing_indicators',
        'conversation_id=eq.' + enc(cid) + '&user_id=eq.' + enc(user.id) + '&select=conversation_id&limit=1');
      if (rows.length) {
        await sb.update('typing_indicators',
          'conversation_id=eq.' + enc(cid) + '&user_id=eq.' + enc(user.id), { updated_at: nowIso() });
      } else {
        await sb.insert('typing_indicators', { id: newId(), conversation_id: cid, user_id: user.id, updated_at: nowIso() });
      }
      return ok(null, '', 200, ctx.rid);
    }

    if (A === 'typing_get') {
      const user = await requireAuth(ctx);
      const [, rows] = await sb.strictQuery('typing_indicators',
        'conversation_id=eq.' + enc(convId(user.id, clean(p('with_id')))) +
        '&user_id=eq.' + enc(clean(p('with_id'))) + '&select=updated_at&limit=1');
      const typing = !!(rows.length && Date.now() - new Date(rows[0].updated_at).getTime() < 6000);
      return ok({ typing }, '', 200, ctx.rid);
    }

    if (A === 'broadcasts_get') {
      await requireAuth(ctx);
      const r = await sb.query('broadcasts', 'select=*&order=created_at.desc&limit=10');
      return ok({ broadcasts: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
    }

    if (A === 'heartbeat') {
      await requireAuth(ctx);
      return ok({ ok: true, time: nowIso() }, '', 200, ctx.rid);
    }

    if (A === 'call_poll') {
      await requireAuth(ctx);
      // Call signalling is not part of this release; an empty, honest result
      // keeps the client poller healthy without inventing call state.
      return ok({ calls: [], supported: false }, '', 200, ctx.rid);
    }

    // ---- files ----
    if (A === 'file_settings') {
      await requireAuth(ctx);
      const s = await fileSettings();
      s.server_upload_limit_bytes = Math.min(UPLOAD_HARD_CAP, parseSize(env('UPLOAD_MAX_BYTES', '10485760')));
      return ok({ settings: s }, '', 200, ctx.rid);
    }

    if (A === 'file_upload') {
      const user = await requireAuth(ctx);
      const settings = await fileSettings();
      if (!settings.enabled) stageFail(ctx, 'disabled', 'File sharing is disabled by the administrator.');
      if (!await fileUserAllowed(user.id)) stageFail(ctx, 'permission', 'File sharing is not enabled for this account.');
      const recipientId = clean(p('recipient_id'));
      const groupId = clean(p('group_id'));
      if (!await authorizeAttachmentTarget(user, recipientId, groupId)) {
        stageFail(ctx, 'authorization', 'You are not authorized for this conversation.');
      }
      if (!ctx.file) stageFail(ctx, 'no_file', 'The server did not receive a file.');
      const f = ctx.file;
      if (!f.size) stageFail(ctx, 'empty_file', 'That file is empty.');
      const phpLimit = Math.min(UPLOAD_HARD_CAP, parseSize(env('UPLOAD_MAX_BYTES', '10485760')));
      const max = Math.min(settings.max_bytes, phpLimit);
      if (f.size > max) {
        stageFail(ctx, 'size', 'That file is too large. The maximum is ' + (max / 1048576).toFixed(1) + ' MB.', 'size=' + f.size);
      }
      const aliases: Record<string, string> = {
        'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/x-png': 'image/png',
        'application/octet-stream': '',
      };
      let mime = String(f.type || '').toLowerCase();
      if (aliases[mime] !== undefined) mime = aliases[mime];
      if (!mime || !settings.allowed_mime_types.includes(mime)) {
        stageFail(ctx, 'mime', 'This file type is not allowed. Allowed: ' + settings.allowed_mime_types.join(', '));
      }
      const id = newId().replace(/-/g, '').slice(0, 32);
      const path = new Date().toISOString().slice(0, 10).replace(/-/g, '/') + '/' + id;
      const up = await sb.storageUpload(bucket(), path, f.bytes, mime);
      if (up.status < 200 || up.status >= 300) {
        stageFail(ctx, 'storage', up.status === 404
          ? 'Private storage is not ready. Apply the file-sharing migration.'
          : 'Private storage upload failed.', 'http=' + up.status + ' ' + up.error);
      }
      const row = {
        id,
        conversation_id: groupId ? 'group_' + groupId : convId(user.id, recipientId),
        sender_id: user.id, recipient_id: recipientId || null, group_id: groupId || null,
        storage_path: path,
        original_name: String(f.name || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 180),
        mime_type: mime, byte_size: f.size, created_at: nowIso(),
      };
      const [written, inserted] = await sb.strictInsert('om_file_attachments', row);
      if (!written) {
        await sb.storageDelete(bucket(), path);
        stageFail(ctx, 'metadata', 'Attachment metadata could not be saved.');
      }
      return ok({ attachment: inserted[0] }, 'File uploaded.', 200, ctx.rid);
    }

    if (A === 'file_list') {
      const user = await requireAuth(ctx);
      const settings = await fileSettings();
      if (!settings.enabled) return fail('File sharing is disabled by the administrator.', null, 200, ctx.rid);
      if (!await fileUserAllowed(user.id)) return fail('File sharing is not enabled for this account.', null, 200, ctx.rid);
      const recipientId = clean(p('with_id'));
      const groupId = clean(p('group_id'));
      if (!await authorizeAttachmentTarget(user, recipientId, groupId)) return fail('Not authorized.', null, 200, ctx.rid);
      const q = groupId
        ? 'group_id=eq.' + enc(groupId)
        : 'conversation_id=eq.' + enc(convId(user.id, recipientId));
      const r = await sb.query('om_file_attachments',
        q + '&select=id,conversation_id,sender_id,recipient_id,group_id,original_name,mime_type,byte_size,created_at&order=created_at.asc&limit=100');
      if (r.status >= 400) return fail('Attachment metadata is temporarily unavailable.', null, 200, ctx.rid);
      return ok({ attachments: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
    }

    if (A === 'file_download' || A === 'file_download_stream') {
      const user = await requireAuth(ctx);
      const [, rows] = await sb.strictQuery('om_file_attachments',
        'id=eq.' + enc(clean(p('attachment_id'))) + '&select=*&limit=1');
      if (!rows.length || !await attachmentAccess(user, rows[0])) {
        if (A === 'file_download') return fail('Attachment not found or not authorized.', null, 200, ctx.rid);
        throw new ApiStop(new Response(null, { status: 404 }));
      }
      const a = rows[0];
      if (A === 'file_download') {
        return ok({
          name: a.original_name, mime_type: a.mime_type, byte_size: a.byte_size,
          sender_id: a.sender_id, recipient_id: a.recipient_id, group_id: a.group_id,
          stream_action: 'file_download_stream',
        }, '', 200, ctx.rid);
      }
      const dl = await sb.storageDownload(bucket(), a.storage_path);
      if (dl.status < 200 || !dl.bytes) throw new ApiStop(new Response(null, { status: 404 }));
      const mime = String(a.mime_type || 'application/octet-stream').replace(/[^A-Za-z0-9.\/_-]/g, '');
      const name = String(a.original_name).replace(/["\r\n]/g, '_');
      return {
        binary: true, bytes: dl.bytes, status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(dl.bytes.length),
          'Content-Disposition': 'attachment; filename="' + name + '"',
          'X-Content-Type-Options': 'nosniff',
          'X-Request-ID': ctx.rid,
          'Cache-Control': 'no-store',
        },
      };
    }

    // ---- admin ----
    if (A === 'admin_file_settings') {
      const admin = await requireAdmin(ctx);
      // The admin Files tab uses this action with an empty body to READ the
      // current settings. Treat that as a pure read: no update, no audit row,
      // no `updated_at` churn. Only a real patch is written.
      const patch: any = { updated_by: admin.id, updated_at: nowIso() };
      if (ctx.body.enabled !== undefined) patch.enabled = !!ctx.body.enabled;
      if (Number(p('max_bytes')) > 0) patch.max_bytes = Math.min(UPLOAD_HARD_CAP, Number(p('max_bytes')));
      if (Array.isArray(ctx.body.allowed_mime_types)) {
        patch.allowed_mime_types = [...new Set(ctx.body.allowed_mime_types.filter((x: any) => typeof x === 'string'))];
      }
      if (Object.keys(patch).length === 2) {
        return ok({ settings: await fileSettings() }, '', 200, ctx.rid);
      }
      const [, existing] = await sb.strictQuery('om_file_settings', 'id=eq.1&select=id&limit=1');
      const written = existing.length
        ? (await sb.strictUpdate('om_file_settings', 'id=eq.1', patch))[0]
        : (await sb.strictInsert('om_file_settings', Object.assign({
          id: 1, enabled: false, max_bytes: DEFAULT_MAX, allowed_mime_types: DEFAULT_MIMES,
        }, patch)))[0];
      if (!written) return fail('File settings were not persisted.', null, 200, ctx.rid);
      // A globally enabled feature must be usable by the accounts that were
      // created before the per-user flag existed (legacy rows defaulted false).
      if (ctx.body.enabled === true) {
        await sb.update('users', 'file_sharing_allowed=is.false', { file_sharing_allowed: true });
      }
      await logAudit(admin.id, null, 'file_settings_changed', patch);
      return ok({ settings: await fileSettings() }, 'File-sharing settings updated.', 200, ctx.rid);
    }

    if (A === 'admin_file_user_permission') {
      const admin = await requireAdmin(ctx);
      const targetId = clean(p('target_id'));
      const allowed = ctx.body.allowed === true || ctx.body.allowed === 'true' || ctx.body.allowed === 1 || ctx.body.allowed === '1';
      if (!targetId || targetId === admin.id) return fail('Invalid user permission request.', null, 200, ctx.rid);
      const target = await getUser(targetId);
      if (!target) return fail('User not found.', null, 200, ctx.rid);
      if (target.role === 'admin') return fail('Admin file permission cannot be changed here.', null, 200, ctx.rid);
      const [written, rows] = await sb.strictUpdate('users', 'id=eq.' + enc(targetId), { file_sharing_allowed: allowed });
      if (!written || rows.length !== 1 || rows[0].file_sharing_allowed !== allowed) {
        return fail('Permission update was not persisted.', null, 200, ctx.rid);
      }
      await logAudit(admin.id, targetId, 'file_sharing_permission_changed', { allowed });
      return ok({ allowed }, 'User file-sharing permission updated.', 200, ctx.rid);
    }

    if (A === 'admin_stats' || A === 'admin_users' || A === 'admin_audit_log') {
      await requireAdmin(ctx);
      if (A === 'admin_stats') {
        const [users, messages, reports] = await Promise.all([
          sb.query('users', 'select=id,banned_permanent,banned_until'),
          sb.query('messages', 'select=id'),
          sb.query('reports', 'status=eq.open&select=id'),
        ]);
        const totalUsers = (users.data || []).length;
        const totalMessages = (messages.data || []).length;
        const openReports = (reports.data || []).length;
        const bannedUsers = (users.data || []).filter((u: any) =>
          !!u.banned_permanent || (u.banned_until && new Date(u.banned_until) > new Date())).length;
        // The shipped UI reads res.data.total_users etc.; keep the nested
        // `stats` object too for other clients.
        return ok({
          stats: { users: totalUsers, messages: totalMessages, banned_users: bannedUsers, open_reports: openReports },
          total_users: totalUsers,
          total_messages: totalMessages,
          banned_users: bannedUsers,
          open_reports: openReports,
        }, '', 200, ctx.rid);
      }
      if (A === 'admin_users') {
        const r = await sb.query('users', 'select=*&order=created_at.desc&limit=200');
        const users = (Array.isArray(r.data) ? r.data : []).map((u: any) => Object.assign(publicUser(u), {
          email: u.email || '', banned_permanent: !!u.banned_permanent,
          banned_until: u.banned_until || null, ban_reason: u.ban_reason || null,
        }));
        return ok({ users }, '', 200, ctx.rid);
      }
      const r = await sb.query('audit_logs', 'select=*&order=created_at.desc&limit=100');
      return ok({ logs: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
    }

    if (A === 'admin_ban' || A === 'admin_unban' || A === 'admin_delete_user') {
      const admin = await requireAdmin(ctx);
      const targetId = clean(p('target_id'));
      if (!targetId || targetId === admin.id) return fail('Invalid target.', null, 200, ctx.rid);
      if (A === 'admin_ban') {
        await sb.update('users', 'id=eq.' + enc(targetId), {
          banned_permanent: true, ban_reason: clean(p('reason')) || 'banned by admin',
          token_version: Math.floor(Math.random() * 1e9),
        });
      } else if (A === 'admin_unban') {
        await sb.update('users', 'id=eq.' + enc(targetId), {
          banned_permanent: false, banned_until: null, ban_reason: null,
        });
      } else {
        await sb.remove('users', 'id=eq.' + enc(targetId));
      }
      await logAudit(admin.id, targetId, A, { reason: clean(p('reason')) || null });
      return ok(null, 'Done.', 200, ctx.rid);
    }

    if (A === 'admin_broadcast') {
      const admin = await requireAdmin(ctx);
      const broadcastText = clean(p('text'));
      const [written] = await sb.strictInsert('broadcasts', {
        id: newId(), admin_id: admin.id, text: broadcastText,
        content: broadcastText, created_at: nowIso(),
      });
      return written ? ok(null, 'Broadcast sent.', 200, ctx.rid) : fail('Could not save broadcast.', null, 200, ctx.rid);
    }

    if (A === 'admin_device_list' || A === 'admin_device_set_trust') {
      await requireAdmin(ctx);
      if (A === 'admin_device_list') {
        const r = await sb.query('device_identity', 'select=device_id,user_id,device_name,platform,trust_status,created_at,last_seen&order=created_at.desc&limit=200');
        return ok({ devices: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
      }
      const status = clean(p('trust_status'));
      if (!['trusted', 'untrusted', 'revoked', 'unknown'].includes(status)) return fail('Invalid trust status.', null, 200, ctx.rid);
      await sb.update('device_identity', 'device_id=eq.' + enc(clean(p('device_id'))), { trust_status: status });
      return ok(null, 'Updated.', 200, ctx.rid);
    }

    // ---- groups ----
    if (A === 'group_create') {
      const user = await requireAuth(ctx);
      const name = clean(p('name')).slice(0, 60);
      if (!name) return fail('Missing group name.', null, 200, ctx.rid);
      const announceOnly = !!ctx.body.announce_only;
      const gid = newId();
      const [written] = await sb.strictInsert('groups', {
        id: gid, name, creator_id: user.id, created_by: user.id, status: 'active',
        announce_only: announceOnly, created_at: nowIso(),
      });
      if (!written) return fail('Could not create group.', null, 200, ctx.rid);
      await sb.insert('group_members', {
        id: newId(), group_id: gid, user_id: user.id,
        role: 'admin', status: 'active', joined_at: nowIso(),
      });
      // Add the requested members, but ONLY people who already have an
      // accepted follow with the creator. Before this, the client passed
      // member_ids and the server silently ignored them, so every group
      // ended up with just its creator — nobody else could ever read it.
      const requested = Array.isArray(ctx.body.member_ids) ? ctx.body.member_ids : [];
      const contacts = await contactIdsFor(user.id);
      const seen = new Set<string>([user.id]);
      const added: string[] = [];
      for (const raw of requested.slice(0, 200)) {
        const mid = clean(raw);
        if (!mid || seen.has(mid) || !contacts.has(mid)) continue;
        seen.add(mid);
        const [okIns] = await sb.strictInsert('group_members', {
          id: newId(), group_id: gid, user_id: mid,
          role: 'member', status: 'active', joined_at: nowIso(),
        });
        if (okIns) added.push(mid);
      }
      return ok({
        group: { groupId: gid, id: gid, name, announceOnly, members: [user.id].concat(added) },
        group_id: gid,
        added_members: added,
      }, 'Group created.', 200, ctx.rid);
    }

    if (A === 'group_list') {
      const user = await requireAuth(ctx);
      const m = await sb.query('group_members', 'user_id=eq.' + enc(user.id) + '&status=eq.active&select=group_id');
      const ids = (Array.isArray(m.data) ? m.data : []).map((x: any) => x.group_id);
      if (!ids.length) return ok({ groups: [] }, '', 200, ctx.rid);
      const r = await sb.query('groups', 'id=in.(' + ids.map(enc).join(',') + ')&status=eq.active&select=*');
      return ok({ groups: Array.isArray(r.data) ? r.data : [] }, '', 200, ctx.rid);
    }

    if (A === 'group_members_list') {
      const user = await requireAuth(ctx);
      const gid = clean(p('group_id'));
      const [, mem] = await sb.strictQuery('group_members',
        'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=user_id&limit=1');
      if (!mem.length) return fail('You are not a member of this group.', null, 200, ctx.rid);
      const r = await sb.query('group_members', 'group_id=eq.' + enc(gid) + '&status=eq.active&select=user_id,role');
      const items: any[] = [];
      const contacts = await contactIdsFor(user.id);
      for (const m of (Array.isArray(r.data) ? r.data : [])) {
        const memberUser = await getUser(m.user_id);
        items.push({ id: m.user_id, role: m.role, user: visibleProfile(user, memberUser, contacts.has(m.user_id)) });
      }
      return ok({ members: items }, '', 200, ctx.rid);
    }

    if (A === 'group_set_announce_only') {
      const user = await requireAdminOfGroup(ctx, clean(p('group_id')));
      await sb.update('groups', 'id=eq.' + enc(clean(p('group_id'))), {
        announce_only: !!ctx.body.announce_only, updated_at: nowIso(),
      });
      return ok(null, 'Updated.', 200, ctx.rid);
    }

    if (A === 'group_leave') {
      // Leaving is a member action, not an admin one. It used to share the
      // admin-only branch below, so a normal member could never leave.
      const user = await requireAuth(ctx);
      const gid = clean(p('group_id'));
      if (!gid) return fail('Missing group id.', null, 200, ctx.rid);
      const [, mem] = await sb.strictQuery('group_members',
        'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=role&limit=1');
      if (!mem.length) return fail('You are not a member of this group.', null, 200, ctx.rid);
      await sb.update('group_members',
        'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(user.id), { status: 'left', updated_at: nowIso() });
      return ok(null, 'You left the group.', 200, ctx.rid);
    }

    if (A === 'group_add_member' || A === 'group_remove_member') {
      const user = await requireAdminOfGroup(ctx, clean(p('group_id')));
      const gid = clean(p('group_id'));
      const targetId = clean(p('target_id'));
      if (!targetId || targetId === user.id) return fail('Invalid target.', null, 200, ctx.rid);
      if (A === 'group_add_member') {
        const contacts = await contactIdsFor(user.id);
        if (!contacts.has(targetId)) return fail('You can only add people you have an accepted connection with.', null, 200, ctx.rid);
        const [, prior] = await sb.strictQuery('group_members',
          'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(targetId) + '&select=id&limit=1');
        if (prior.length) {
          await sb.update('group_members',
            'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(targetId),
            { status: 'active', role: 'member', added_by: user.id, joined_at: nowIso() });
        } else {
          await sb.insert('group_members', {
            id: newId(), group_id: gid, user_id: targetId, role: 'member',
            status: 'active', added_by: user.id, joined_at: nowIso(),
          });
        }
      } else {
        await sb.update('group_members',
          'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(targetId), { status: 'removed', updated_at: nowIso() });
      }
      await logAudit(user.id, targetId, A, { group_id: gid });
      return ok(null, 'Updated.', 200, ctx.rid);
    }

    if (A === 'group_activity_poll') {
      // Previously this fell through to group_message_list with no group_id,
      // so every poll failed and group meta/text events never reached clients.
      const user = await requireAuth(ctx);
      const since = clean(p('since'));
      const [, mems] = await sb.strictQuery('group_members',
        'user_id=eq.' + enc(user.id) + '&status=eq.active&select=group_id');
      const ids = (Array.isArray(mems) ? mems : []).map((m: any) => m.group_id).filter(Boolean);
      if (!ids.length) return ok({ events: [], server_time: nowIso() }, '', 200, ctx.rid);
      let aq = 'group_id=in.(' + ids.map(enc).join(',') + ')&select=*&order=created_at.asc&limit=200';
      if (since) aq += '&created_at=gt.' + enc(since);
      const r = await sb.query('group_messages', aq);
      const events = Array.isArray(r.data) ? r.data : [];
      const server_time = events.length ? events[events.length - 1].created_at : nowIso();
      return ok({ events, server_time }, '', 200, ctx.rid);
    }

    if (A === 'group_message_send' || A === 'group_message_list') {
      const user = await requireAuth(ctx);
      const gid = clean(p('group_id'));
      const [, mem] = await sb.strictQuery('group_members',
        'group_id=eq.' + enc(gid) + '&user_id=eq.' + enc(user.id) + '&status=eq.active&select=role&limit=1');
      if (!mem.length) return fail('You are not a member of this group.', null, 200, ctx.rid);
      if (A === 'group_message_send') {
        const text = String(p('ciphertext') || '');
        if (!CIPHER_RE.test(text) || text.length > 100000) return fail('Invalid message payload.', null, 200, ctx.rid);
        const [, groups] = await sb.strictQuery('groups', 'id=eq.' + enc(gid) + '&select=announce_only&limit=1');
        if (groups.length && groups[0].announce_only && mem[0].role !== 'admin') {
          return fail('Only admins can post in this group.', null, 200, ctx.rid);
        }
        const msgId = newId();
        // 'group_text' vs 'group_meta' matters: the client ignores anything
        // else, and meta events are how group name/membership is applied.
        const mtype = clean(p('msg_type')) === 'group_meta' ? 'group_meta' : 'group_text';
        const [written, inserted] = await sb.strictInsert('group_messages', {
          id: msgId, group_id: gid, sender_id: user.id, ciphertext: text,
          msg_type: mtype, created_at: nowIso(),
        });
        if (!written) return fail('Message failed to send.', null, 200, ctx.rid);
        try {
          if (p('notify') === 'no') return ok({ message: inserted[0] }, '', 200, ctx.rid);
          const members = await sb.query('group_members', 'group_id=eq.' + enc(gid) + '&status=eq.active&select=user_id');
          const group = await sb.query('groups', 'id=eq.' + enc(gid) + '&select=name&limit=1');
          const title = (Array.isArray(group.data) && group.data[0] && group.data[0].name) || 'Group message';
          for (const m of (Array.isArray(members.data) ? members.data : [])) {
            if (m.user_id === user.id) continue;
            await createNotification(m.user_id, user.id, 'group_message',
              (user.display_name || user.username || 'Someone') + ' in ' + title,
              'New encrypted group message', 'app.html#/group/' + gid, 'group-' + msgId);
            await push.notifyUser(m.user_id, {
              type: 'group_message', from_username: user.username || 'Someone',
              title: (user.display_name || user.username || 'Someone') + ' in ' + title,
              body: 'New encrypted group message',
              url: 'app.html#/group/' + gid,
              tag: 'group-' + msgId,
            });
          }
        } catch (e) { console.error('[OM ' + ctx.rid + '] group push failed — ' + e); }
        return ok({ message: inserted[0] }, '', 200, ctx.rid);
      }
      // Incremental sync: the client passes the newest message timestamp it
      // already has, so a polling tick transfers only new rows instead of the
      // whole history (which used to be re-decrypted on every tick).
      const since = clean(p('since'));
      const glimit = Math.min(200, Math.max(1, Number(p('limit', 100)) || 100));
      let gq = 'group_id=eq.' + enc(gid) + '&select=*&order=created_at.desc&limit=' + glimit;
      if (since) gq += '&created_at=gt.' + enc(since);
      const r = await sb.query('group_messages', gq);
      return ok({ messages: Array.isArray(r.data) ? r.data : [], activities: [] }, '', 200, ctx.rid);
    }

    // ---- optional AI proxy (only when explicitly configured) ----
    if (A === 'ai_list_models') {
      const url = env('AI_API_URL', '');
      if (!url) return ok({ models: [] }, 'AI providers are not configured on this deployment.', 200, ctx.rid);
      return ok({ models: (env('AI_MODELS', '').split(',').filter(Boolean)) }, '', 200, ctx.rid);
    }
    if (A === 'ai_chat') {
      await requireAuth(ctx);
      const url = env('AI_API_URL', '');
      if (!url) return fail('AI chat is not configured on this deployment.', null, 200, ctx.rid);
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env('AI_API_KEY', '') },
        body: JSON.stringify({ message: clean(p('message')), history: ctx.body.history || [] }),
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) return fail('AI provider is temporarily unavailable.', null, 200, ctx.rid);
      return ok({ reply: (await r.json()).reply || '' }, '', 200, ctx.rid);
    }

    return fail('Unknown action: ' + (A || '(none)'), null, 200, ctx.rid);
  } catch (e: any) {
    if (e instanceof ApiStop) return e.response;
    console.error('[OM ' + ctx.rid + '] uncaught — ' + (e && e.stack || e));
    return fail('Server error. Please try again.', null, 500, ctx.rid);
  }
}
