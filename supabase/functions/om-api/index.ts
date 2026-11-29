/**
 * OmessengeR 2.0 — Supabase Edge Function entrypoint.
 *
 * One function exposes the complete, server-side API used by the GitHub Pages
 * frontend. It replaces api.php. Secrets (service-role key, JWT secret, OAuth
 * credentials) are read from Supabase Function secrets and never leave here.
 */
import { handle } from './api.ts';
import type { ApiContext, BinaryResult, ApiFile } from './api.ts';
import { env, validRid, newRid, apiResponse } from './util.ts';

function corsHeaders(origin: string): Record<string, string> {
  const configured = env('ALLOWED_ORIGINS', '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowed = configured.includes('*') || (origin && configured.includes(origin));
  const h: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Auth-Token, X-Request-ID, Accept',
    'Access-Control-Max-Age': '86400',
  };
  if (allowed) {
    h['Access-Control-Allow-Origin'] = configured.includes('*') ? '*' : origin;
    if (!configured.includes('*')) h['Vary'] = 'Origin';
  }
  return h;
}

function withCors(res: Response, origin: string): Response {
  for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
  return res;
}

async function parseBody(req: Request): Promise<{ body: any; file: ApiFile | null }> {
  const ct = String(req.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    const form = await req.formData();
    const body: any = {};
    let file: ApiFile | null = null;
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') {
        body[key] = value;
      } else if (value && typeof (value as any).arrayBuffer === 'function') {
        const f = value as File;
        const bytes = new Uint8Array(await f.arrayBuffer());
        body[key] = f.name;
        // The frontend appends the file under 'file'; keep the last one.
        file = { name: f.name || 'file', type: f.type || '', size: bytes.length, bytes };
      }
    }
    return { body, file };
  }
  const text = await req.text();
  if (!text) return { body: {}, file: null };
  try {
    const parsed = JSON.parse(text);
    return { body: parsed && typeof parsed === 'object' ? parsed : {}, file: null };
  } catch {
    return { body: {}, file: null };
  }
}

/** Exported for local/integration tests as well as Deno runtime. */
export async function handler(req: Request): Promise<Response> {
  const origin = req.headers.get('origin') || '';
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== 'POST') {
    return withCors(apiResponse(false, null, 'Method not allowed.', 405), origin);
  }
  let parsed: { body: any; file: ApiFile | null };
  try {
    parsed = await parseBody(req);
  } catch {
    return withCors(apiResponse(false, null, 'Invalid request body.', 400), origin);
  }

  const url = new URL(req.url);
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams.entries()) query[k] = v;
  const ridValue = req.headers.get('x-request-id') || '';
  const rid = validRid(ridValue) ? ridValue : newRid();

  const ctx: ApiContext = {
    body: parsed.body,
    query,
    rid,
    file: parsed.file,
    authHeader: req.headers.get('authorization') || req.headers.get('x-auth-token') || '',
    clientIp: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown',
  };

  let result: Response | BinaryResult;
  try {
    result = await handle(ctx);
  } catch (e: any) {
    console.error('[OM ' + rid + '] fatal — ' + (e && e.stack || e));
    result = apiResponse(false, null, 'Server error. Please try again.', 500, rid);
  }

  if ('binary' in result && (result as BinaryResult).binary) {
    const b = result as BinaryResult;
    return withCors(new Response(b.bytes as any, { status: b.status || 200, headers: b.headers }), origin);
  }
  return withCors(result as Response, origin);
}

// Deno runtime bootstrap. Guarded so the module can be imported by Node tests.
const g: any = globalThis as any;
if (typeof g.Deno !== 'undefined' && typeof g.Deno.serve === 'function') {
  g.Deno.serve({ port: Number(env('PORT', '8000')) }, handler);
}
