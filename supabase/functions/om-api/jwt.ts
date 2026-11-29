/**
 * HS256 JWT — wire-compatible with the original PHP backend.
 * Claims: sub, username, role, iat, tv (token_version), exp.
 * The signing secret is a SERVER-ONLY Edge Function secret.
 */
import { env } from './util.ts';

function b64urlEncode(bytes: Uint8Array | ArrayBuffer | string): string {
  let arr: Uint8Array;
  if (typeof bytes === 'string') arr = new TextEncoder().encode(bytes);
  else if (bytes instanceof Uint8Array) arr = bytes;
  else arr = new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4;
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + (pad ? '='.repeat(4 - pad) : '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function secretBytes(): Uint8Array {
  return new TextEncoder().encode(env('JWT_SECRET', ''));
}

async function key(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    secretBytes(),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function sign(payload: Record<string, any>, tokenVersion = 0, ttlSeconds = 60 * 60 * 24 * 7): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = Object.assign({}, payload, { iat: now, tv: Number(tokenVersion) || 0 });
  if (!claims.exp) claims.exp = now + ttlSeconds;
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64urlEncode(JSON.stringify(claims));
  const signingInput = header + '.' + body;
  const sig = await crypto.subtle.sign('HMAC', await key(), new TextEncoder().encode(signingInput));
  return signingInput + '.' + b64urlEncode(new Uint8Array(sig));
}

export async function verify(token: any): Promise<Record<string, any> | null> {
  if (!token || typeof token !== 'string' || token.split('.').length !== 3) return null;
  const [h, p, s] = token.split('.');
  try {
    const expected = await crypto.subtle.sign('HMAC', await key(), new TextEncoder().encode(h + '.' + p));
    const got = b64urlDecode(s);
    const a = new Uint8Array(expected);
    if (a.length !== got.length) return null;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ got[i];
    if (diff !== 0) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
