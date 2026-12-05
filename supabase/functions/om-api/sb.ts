/**
 * Minimal, dependency-free Supabase REST + Storage client.
 * Uses only fetch(). The service-role key is read from a server-side secret;
 * it is never returned to the browser.
 */
import { env } from './util.ts';

function base(): string {
  // Supabase forbids secret names beginning with SUPABASE_, so Edge Function
  // secrets use SB_*. The older names remain as a local-dev fallback.
  return (env('SB_URL', '') || env('SUPABASE_URL', '')).replace(/\/$/, '');
}
function key(): string {
  return env('SB_SECRET_KEY', '') || env('SUPABASE_SECRET_KEY', '') || env('SUPABASE_SERVICE_ROLE_KEY', '');
}
function headers(extra: Record<string, string> = {}): Record<string, string> {
  return Object.assign({
    apikey: key(),
    Authorization: 'Bearer ' + key(),
    Accept: 'application/json',
  }, extra);
}

export interface SbResult {
  status: number;
  data: any;
  error: string;
}

async function request(method: string, url: string, body?: any, extra: Record<string, string> = {}): Promise<SbResult> {
  try {
    const res = await fetch(url, {
      method,
      headers: headers(Object.assign({ 'Content-Type': 'application/json' }, extra)),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data: any = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    const error = res.ok ? '' : (typeof data === 'object' && data ? (data.message || data.error || data.hint || JSON.stringify(data)) : String(data || ''));
    return { status: res.status, data, error };
  } catch (e: any) {
    return { status: 0, data: null, error: String(e && e.message || e) };
  }
}

export function query(table: string, qs = ''): Promise<SbResult> {
  return request('GET', base() + '/rest/v1/' + table + (qs ? '?' + qs : ''));
}
export function insert(table: string, row: any): Promise<SbResult> {
  return request('POST', base() + '/rest/v1/' + table, row, { Prefer: 'return=representation' });
}
export function update(table: string, qs: string, patch: any): Promise<SbResult> {
  return request('PATCH', base() + '/rest/v1/' + table + '?' + qs, patch, { Prefer: 'return=representation' });
}
export function remove(table: string, qs: string): Promise<SbResult> {
  return request('DELETE', base() + '/rest/v1/' + table + '?' + qs, undefined, { Prefer: 'return=representation' });
}
export function rpc(name: string, args: any): Promise<SbResult> {
  return request('POST', base() + '/rest/v1/rpc/' + name, args);
}

/** [ok, rows] — used where a failed metadata read must fail closed. */
export async function strictQuery(table: string, qs = ''): Promise<[boolean, any[]]> {
  const r = await query(table, qs);
  return [r.status >= 200 && r.status < 300 && Array.isArray(r.data), Array.isArray(r.data) ? r.data : []];
}
export async function strictInsert(table: string, row: any): Promise<[boolean, any[]]> {
  const r = await insert(table, row);
  return [r.status >= 200 && r.status < 300 && Array.isArray(r.data) && r.data.length > 0, Array.isArray(r.data) ? r.data : []];
}
export async function strictUpdate(table: string, qs: string, patch: any): Promise<[boolean, any[]]> {
  const r = await update(table, qs, patch);
  return [r.status >= 200 && r.status < 300 && Array.isArray(r.data), Array.isArray(r.data) ? r.data : []];
}

/** Storage object path: each segment URL-encoded, slashes preserved. */
export function objectPath(path: string): string {
  return String(path).split('/').map(encodeURIComponent).join('/');
}

/** Public URL for an object in a public bucket (avatars are public by design). */
export function storagePublicUrl(bucket: string, path: string): string {
  return base() + '/storage/v1/object/public/' + encodeURIComponent(bucket) + '/' + objectPath(path);
}

export async function storageUpload(bucket: string, path: string, bytes: Uint8Array, mime: string): Promise<SbResult> {
  try {
    const res = await fetch(base() + '/storage/v1/object/' + encodeURIComponent(bucket) + '/' + objectPath(path), {
      method: 'POST',
      headers: Object.assign(headers({ 'Content-Type': mime, 'x-upsert': 'false', 'cache-control': '3600' }), { 'Content-Type': mime }),
      body: bytes as any,
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, error: res.ok ? '' : String((data && (data.message || data.error)) || text || res.status) };
  } catch (e: any) {
    return { status: 0, data: null, error: String(e && e.message || e) };
  }
}

export async function storageDownload(bucket: string, path: string): Promise<{ status: number; bytes: Uint8Array | null; error: string }> {
  try {
    const res = await fetch(base() + '/storage/v1/object/' + encodeURIComponent(bucket) + '/' + objectPath(path), {
      method: 'GET',
      headers: headers(),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const text = await res.text();
      return { status: res.status, bytes: null, error: text || ('HTTP ' + res.status) };
    }
    return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), error: '' };
  } catch (e: any) {
    return { status: 0, bytes: null, error: String(e && e.message || e) };
  }
}

export async function storageDelete(bucket: string, path: string): Promise<SbResult> {
  try {
    const res = await fetch(base() + '/storage/v1/object/' + encodeURIComponent(bucket) + '/' + objectPath(path), {
      method: 'DELETE',
      headers: headers(),
      signal: AbortSignal.timeout(15000),
    });
    return { status: res.status, data: null, error: res.ok ? '' : 'HTTP ' + res.status };
  } catch (e: any) {
    return { status: 0, data: null, error: String(e && e.message || e) };
  }
}

export async function bucketInfo(bucket: string): Promise<SbResult> {
  try {
    const res = await fetch(base() + '/storage/v1/bucket/' + encodeURIComponent(bucket), {
      method: 'GET', headers: headers(), signal: AbortSignal.timeout(10000),
    });
    return { status: res.status, data: await res.text().then((t) => { try { return JSON.parse(t); } catch { return t; } }), error: res.ok ? '' : 'HTTP ' + res.status };
  } catch (e: any) {
    return { status: 0, data: null, error: String(e && e.message || e) };
  }
}
