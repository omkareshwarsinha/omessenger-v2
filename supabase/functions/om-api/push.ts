/**
 * Web Push (RFC 8291) helper. VAPID keys are server-only secrets.
 * Deno resolves "#webpush" to npm:web-push; Node tests resolve it to the
 * npm package via the root package.json "imports" map.
 */
// @ts-ignore - import-map specifier
import webpush from '#webpush';
import * as sb from './sb.ts';
import { env, enc } from './util.ts';

let configured = false;
function configure(): boolean {
  const publicKey = env('VAPID_PUBLIC_KEY', '');
  const privateKey = env('VAPID_PRIVATE_KEY', '');
  if (!publicKey || !privateKey) return false;
  if (!configured) {
    webpush.setVapidDetails(
      env('VAPID_SUBJECT', 'mailto:admin@omniiintell.example'),
      publicKey,
      privateKey,
    );
    configured = true;
  }
  return true;
}

export function isConfigured(): boolean {
  return !!(env('VAPID_PUBLIC_KEY', '') && env('VAPID_PRIVATE_KEY', ''));
}

export function publicKey(): string {
  return env('VAPID_PUBLIC_KEY', '');
}

export async function subscribe(userId: string, subscription: any): Promise<boolean> {
  const endpoint = String(subscription && subscription.endpoint || '');
  const keys = subscription && subscription.keys;
  if (!endpoint || !keys || !keys.p256dh || !keys.auth) return false;
  if (endpoint.length > 2000) return false;
  const row = {
    id: await import('./util.ts').then((u) => u.newId()),
    user_id: userId,
    endpoint,
    p256dh: String(keys.p256dh).slice(0, 500),
    auth: String(keys.auth).slice(0, 500),
    created_at: new Date().toISOString(),
  };
  const r = await sb.insert('om_push_subscriptions', row);
  return r.status >= 200 && r.status < 300;
}

export async function unsubscribe(userId: string, endpoint: string): Promise<void> {
  await sb.remove('om_push_subscriptions',
    'user_id=eq.' + enc(userId) + '&endpoint=eq.' + enc(String(endpoint).slice(0, 2000)));
}

/**
 * The Android shell uses ntfy.sh with a random, per-install topic stored in
 * users.push_topic. Publishing a data-only JSON message gives real background
 * notifications without any Firebase credentials. The topic is unguessable;
 * no ciphertext, token or secret is ever included in the payload.
 */
export let lastNtfyError = '';
export async function notifyNtfy(userId: string, payload: any): Promise<boolean> {
  lastNtfyError = '';
  const userRow = await sb.query('users', 'id=eq.' + enc(userId) + '&select=push_topic&limit=1');
  if (userRow.status >= 400 || !Array.isArray(userRow.data) || !userRow.data.length) return false;
  const topic = String(userRow.data[0].push_topic || '').trim();
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(topic)) return false;
  const message = JSON.stringify({
    type: String(payload.type || 'message'),
    from_username: String(payload.from_username || payload.title || 'New message').slice(0, 80),
    message_id: String(payload.tag || payload.message_id || '').slice(0, 120),
  });
  try {
    const r = await fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Title': 'OmessengeR' },
      body: message,
    });
    if (!r.ok) {
      lastNtfyError = 'ntfy HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200);
      console.error('[OM push] ntfy rejected — ' + lastNtfyError);
      return false;
    }
    return true;
  } catch (e) {
    lastNtfyError = String(e && (e as any).message || e);
    console.error('[OM push] ntfy failed — ' + lastNtfyError);
    return false;
  }
}

/** Send a notification to every subscription belonging to a user. */
export async function notifyUser(userId: string, payload: any): Promise<number> {
  // ntfy (Android shell) is independent of Web Push/VAPID, so publish it first
  // and never let a Web Push misconfiguration block it.
  try { await notifyNtfy(userId, payload); } catch (e) { console.error('[OM push] ntfy skipped — ' + e); }
  let configured = false;
  try { configured = configure(); } catch (e) { console.error('[OM push] VAPID setup failed — ' + e); return 0; }
  if (!configured) return 0;
  const r = await sb.query('om_push_subscriptions', 'user_id=eq.' + enc(userId) + '&select=endpoint,p256dh,auth');
  if (r.status >= 400 || !Array.isArray(r.data)) return 0;
  let sent = 0;
  for (const row of r.data) {
    const sub = { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } };
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 60 });
      sent += 1;
    } catch (e: any) {
      const status = e && e.statusCode;
      if (status === 404 || status === 410) {
        await unsubscribe(userId, row.endpoint);
      } else {
        console.error('[OM push] send failed — ' + (e && e.message || e));
      }
    }
  }
  return sent;
}
