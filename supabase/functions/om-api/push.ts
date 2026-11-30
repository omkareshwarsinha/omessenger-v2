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

/** Send a notification to every subscription belonging to a user. */
export async function notifyUser(userId: string, payload: any): Promise<number> {
  if (!configure()) return 0;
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
