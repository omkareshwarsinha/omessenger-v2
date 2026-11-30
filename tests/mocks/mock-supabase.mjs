/**
 * In-memory Supabase emulator (PostgREST + Storage) for local tests.
 * This is a MOCK. It verifies the Edge Function's logic and authorization,
 * not the behaviour of a real Supabase project. Live tests are separate.
 */
import http from 'node:http';

const TABLES = [
  'users', 'messages', 'group_messages', 'groups', 'group_members', 'follows',
  'device_identity', 'typing_indicators', 'broadcasts', 'audit_logs', 'reports',
  'om_file_settings', 'om_file_attachments', 'om_rate_limits', 'om_push_subscriptions',
  'om_notifications',
];

function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out.filter((x) => x.length);
}

function parseExpr(s) {
  s = s.trim();
  if (/^or=\(/.test(s) && s.endsWith(')')) return { op: 'or', items: splitTop(s.slice(4, -1)).map(parseExpr) };
  if (/^and\(/.test(s) && s.endsWith(')')) return { op: 'and', items: splitTop(s.slice(4, -1)).map(parseExpr) };
  if (/^or\(/.test(s) && s.endsWith(')')) return { op: 'or', items: splitTop(s.slice(3, -1)).map(parseExpr) };
  const m = s.match(/^([a-zA-Z0-9_]+)=([a-z]+)\.([\s\S]*)$/);
  if (!m) return null;
  return { col: m[1], op: m[2], value: decodeSafe(m[3]) };
}

function decodeSafe(v) {
  try { return decodeURIComponent(v); } catch { return v; }
}

function cmp(row, node) {
  if (!node) return true;
  if (node.op === 'or') return node.items.some((n) => cmp(row, n));
  if (node.op === 'and') return node.items.every((n) => cmp(row, n));
  const raw = row[node.col];
  const val = node.value;
  switch (node.op) {
    case 'eq': return String(raw) === String(val);
    case 'neq': return String(raw) !== String(val);
    case 'ilike': {
      const needle = String(val).replace(/^\*|\*$/g, '').toLowerCase();
      return String(raw || '').toLowerCase().includes(needle);
    }
    case 'is': return val === 'null' ? raw === null || raw === undefined : raw !== null && raw !== undefined;
    case 'in': return splitTop(String(val).replace(/^\(|\)$/g, '')).map(decodeSafe).some((x) => String(x) === String(raw));
    case 'gt': return Number(raw) > Number(val);
    case 'gte': return Number(raw) >= Number(val);
    case 'lt': return Number(raw) < Number(val);
    case 'lte': return Number(raw) <= Number(val);
    default: return true;
  }
}

export async function startMockSupabase({ port = 0 } = {}) {
  const db = {};
  for (const t of TABLES) db[t] = [];
  const objects = new Map();
  const buckets = [{ id: 'omessenger-files', name: 'omessenger-files', public: false, file_size_limit: 52428800 }];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    try {
      // ---- Storage ----
      if (parts[0] === 'storage' && parts[1] === 'v1' && parts[2] === 'bucket') {
        const b = buckets.find((x) => x.id === parts[3]);
        return send(b ? 200 : 404, b || { message: 'not found' });
      }
      if (parts[0] === 'storage' && parts[1] === 'v1' && parts[2] === 'object') {
        const bucket = decodeSafe(parts[3]);
        const path = parts.slice(4).map(decodeSafe).join('/');
        const k = bucket + '/' + path;
        if (req.method === 'POST' || req.method === 'PUT') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          objects.set(k, Buffer.concat(chunks));
          return send(200, { Key: path });
        }
        if (req.method === 'GET') {
          if (!objects.has(k)) return send(404, { message: 'not found' });
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          return res.end(objects.get(k));
        }
        if (req.method === 'DELETE') {
          objects.delete(k);
          return send(200, {});
        }
      }

      // ---- PostgREST ----
      if (parts[0] === 'rest' && parts[1] === 'v1') {
        if (parts[2] === 'rpc') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
          if (parts[3] === 'om_rate_limit') {
            const key = String(args.p_key);
            const limit = Number(args.p_limit);
            const win = Number(args.p_window_seconds) * 1000;
            const now = Date.now();
            const row = db.om_rate_limits.find((r) => r.key === key);
            if (!row || now - new Date(row.window_start).getTime() >= win) {
              db.om_rate_limits = db.om_rate_limits.filter((r) => r.key !== key);
              db.om_rate_limits.push({ key, window_start: new Date(now).toISOString(), count: 1 });
              return send(200, true);
            }
            row.count += 1;
            return send(200, row.count <= limit);
          }
          return send(404, { message: 'unknown rpc ' + parts[3] });
        }
        const table = parts[2];
        if (!db[table]) return send(404, { message: 'table not found: ' + table });
        const entries = [...url.searchParams.entries()];
        const exprs = entries
          .filter(([k]) => !['select', 'order', 'limit', 'offset'].includes(k))
          .map(([k, v]) => parseExpr(k + '=' + v))
          .filter(Boolean);
        const orderEntry = entries.find(([k]) => k === 'order');
        const limitEntry = entries.find(([k]) => k === 'limit');

        if (req.method === 'GET') {
          let rows = db[table].filter((r) => exprs.every((e) => cmp(r, e)));
          if (orderEntry) {
            const [field, dir] = String(orderEntry[1]).split('.');
            rows = rows.slice().sort((a, b) => {
              const av = a[field] || '', bv = b[field] || '';
              return (av < bv ? -1 : av > bv ? 1 : 0) * (dir === 'desc' ? -1 : 1);
            });
          }
          if (limitEntry) rows = rows.slice(0, Number(limitEntry[1]));
          return send(200, rows);
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (req.method === 'POST') {
          const row = Array.isArray(body) ? body : [body];
          const inserted = row.map((r) => (db[table].push(r), r));
          return send(201, inserted);
        }
        if (req.method === 'PATCH') {
          const matched = db[table].filter((r) => exprs.every((e) => cmp(r, e)));
          for (const r of matched) Object.assign(r, body);
          return send(200, matched);
        }
        if (req.method === 'DELETE') {
          const matched = db[table].filter((r) => exprs.every((e) => cmp(r, e)));
          db[table] = db[table].filter((r) => !matched.includes(r));
          return send(200, matched);
        }
      }
      return send(404, { message: 'unknown path ' + url.pathname });
    } catch (e) {
      return send(500, { message: String(e && e.message || e) });
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    url: 'http://127.0.0.1:' + addr.port,
    db,
    objects,
    buckets,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function seedBase(mock) {
  mock.db.om_file_settings.push({
    id: 1, enabled: false, max_bytes: 10485760,
    allowed_mime_types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'],
    updated_by: null, updated_at: new Date().toISOString(),
  });
}
