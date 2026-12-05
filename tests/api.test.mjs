/**
 * Integration-style tests for the real Edge Function handler.
 * MOCK backend: these verify logic and authorization, not a live Supabase
 * project. Live tests live in tests/integration/live.mjs and are skipped
 * unless credentials are provided.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockSupabase, seedBase } from './mocks/mock-supabase.mjs';

process.env.JWT_SECRET = 'test-secret-at-least-32-characters-long';
process.env.SUPABASE_SECRET_KEY = 'test-service-role-key';
process.env.SUPABASE_ANON_KEY = 'test-publishable-key';
process.env.ALLOWED_ORIGINS = 'https://example.github.io,http://localhost:3000';
process.env.ADMIN_USERNAME = 'om@admin';
process.env.ADMIN_EMAIL = 'admin@example.com';
process.env.UPLOAD_MAX_BYTES = '10485760';

const { handler } = await import('../supabase/functions/om-api/index.ts');
const ORIGIN = 'https://example.github.io';

let mock, base, ipCounter = 0;
// Each test call gets a distinct client IP so IP-scoped rate limits do not
// leak between unrelated test cases. Endpoint-specific limits are still tested.
const nextIp = () => '127.0.' + ((ipCounter >> 8) & 255) + '.' + ((ipCounter++) & 255);

async function call(action, payload = {}, token = '') {
  const url = base + '/functions/v1/om-api?action=' + encodeURIComponent(action);
  const headers = {
    'content-type': 'application/json', 'accept': 'application/json',
    origin: ORIGIN, 'x-forwarded-for': nextIp(),
  };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await handler(new Request(url, {
    method: 'POST', headers,
    body: JSON.stringify(Object.assign({ action }, payload, token ? { token } : {})),
  }));
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) return { status: res.status, res, body: await res.json() };
  return { status: res.status, res, bytes: new Uint8Array(await res.arrayBuffer()) };
}

async function upload(payload, bytes, name = 'pic.png', mime = 'image/png', token = '') {
  const fd = new FormData();
  fd.append('action', 'file_upload');
  for (const [k, v] of Object.entries(payload)) fd.append(k, String(v));
  if (token) fd.append('token', token);
  fd.append('file', new Blob([bytes], { type: mime }), name);
  const res = await handler(new Request(base + '/functions/v1/om-api?action=file_upload', {
    method: 'POST', headers: { origin: ORIGIN, 'x-forwarded-for': nextIp() }, body: fd,
  }));
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) return { status: res.status, res, body: await res.json() };
  return { status: res.status, res, bytes: new Uint8Array(await res.arrayBuffer()) };
}

async function register(username, password = 'Password123!') {
  const email = username === 'om@admin' ? 'admin@example.com' : username + '@example.com';
  const r = await call('register', { username, email, password, accept_terms: 'yes' });
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  return { token: r.body.data.token, user: r.body.data.user, phrase: r.body.data.recovery_phrase };
}

test.before(async () => {
  mock = await startMockSupabase();
  seedBase(mock);
  base = mock.url;
  process.env.SUPABASE_URL = base;
});

test.after(async () => { if (mock) await mock.close(); });

// ---------------- health & contract ----------------
test('health reports db and file readiness without secrets', async () => {
  const r = await call('health');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.files.settings_table, true);
  assert.match(r.body.request_id, /^om_/);
});

test('unknown action returns a structured failure', async () => {
  const r = await call('does_not_exist');
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /Unknown action/);
});

// ---------------- authentication ----------------
test('registration creates a 12-word recovery phrase and never returns hashes', async () => {
  const a = await register('alice');
  assert.equal(a.phrase.split(/\s+/).length, 12);
  assert.equal(a.user.username, 'alice');
  assert.equal(a.user.password_hash, undefined);
  assert.equal(a.user.recovery_phrase_hash, undefined);
});

test('wrong password is rejected; correct password logs in', async () => {
  await register('bob');
  const bad = await call('login', { username: 'bob', password: 'wrong-password' });
  assert.equal(bad.body.ok, false);
  const good = await call('login', { username: 'bob', password: 'Password123!' });
  assert.equal(good.body.ok, true);
  assert.ok(good.body.data.token);
});

test('session restoration via me; tampered token is rejected', async () => {
  const a = await register('carol');
  const me = await call('me', {}, a.token);
  assert.equal(me.body.ok, true);
  assert.equal(me.body.data.user.username, 'carol');
  const tampered = a.token.slice(0, -3) + 'xxx';
  const bad = await call('me', {}, tampered);
  assert.equal(bad.body.ok, false);
  assert.match(bad.body.message, /Not authenticated/);
});

test('logout_all revokes every existing session', async () => {
  const a = await register('dave');
  const out = await call('logout_all', {}, a.token);
  assert.equal(out.body.ok, true);
  const after = await call('me', {}, a.token);
  assert.equal(after.body.ok, false);
  assert.match(after.body.message, /revoked/);
});

test('recovery requires the exact phrase and bumps token_version', async () => {
  const a = await register('erin');
  const bad = await call('recover', { username: 'erin', recovery_phrase: 'wrong phrase', new_password: 'NewPassword123!' });
  assert.equal(bad.body.ok, false);
  const good = await call('recover', {
    username: 'erin', recovery_phrase: a.phrase, new_password: 'NewPassword123!',
  });
  assert.equal(good.body.ok, true);
  const old = await call('me', {}, a.token);
  assert.equal(old.body.ok, false);
  const login = await call('login', { username: 'erin', password: 'NewPassword123!' });
  assert.equal(login.body.ok, true);
});

test('Google config is honestly disabled without a client id', async () => {
  const r = await call('google_config');
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.enabled, false);
});

// ---------------- profiles & search ----------------
test('user search excludes self and rejects PostgREST filter metacharacters', async () => {
  const a = await register('frank');
  await register('frankie');
  const r = await call('users_search', { q: 'frank,()%*' }, a.token);
  assert.equal(r.body.ok, true);
  assert.ok(r.body.data.users.some((u) => u.username === 'frankie'));
  assert.ok(!r.body.data.users.some((u) => u.username === 'frank'));
  for (const u of r.body.data.users) assert.equal(u.password_hash, undefined);
});

// ---------------- follows & direct messages ----------------
test('messaging requires an accepted follow connection', async () => {
  const a = await register('grant');
  const b = await register('heidi');
  const blocked = await call('message_send', {
    recipient_id: b.user.id, ciphertext: 'Y2lwaGVydGV4dA==', msg_type: 'text',
  }, a.token);
  assert.equal(blocked.body.ok, false);
  assert.match(blocked.body.message, /accepted follow/);

  const req = await call('follow_request', { target_id: b.user.id }, a.token);
  assert.equal(req.body.data.status, 'pending');
  const incoming = await call('follow_list', { kind: 'incoming' }, b.token);
  const followId = incoming.body.data.items.find((x) => x.user.username === 'grant').follow_id;
  const accepted = await call('follow_respond', { follow_id: followId, decision: 'accept' }, b.token);
  assert.equal(accepted.body.data.status, 'accepted');

  const sent = await call('message_send', {
    recipient_id: b.user.id, ciphertext: 'Y2lwaGVydGV4dA==', msg_type: 'text',
  }, a.token);
  assert.equal(sent.body.ok, true);
  const list = await call('message_list', { with_id: b.user.id, limit: 10 }, a.token);
  assert.equal(list.body.data.messages.length, 1);
  assert.equal(list.body.data.messages[0].ciphertext, 'Y2lwaGVydGV4dA==');
});

test('only the sender may edit or delete a message', async () => {
  const a = await register('ivan');
  const b = await register('judy');
  await call('follow_request', { target_id: b.user.id }, a.token);
  const inc = await call('follow_list', { kind: 'incoming' }, b.token);
  await call('follow_respond', {
    follow_id: inc.body.data.items[0].follow_id, decision: 'accept',
  }, b.token);
  const sent = await call('message_send', {
    recipient_id: b.user.id, ciphertext: 'QUJD',
  }, a.token);
  const id = sent.body.data.message.id;
  const bad = await call('message_edit', { message_id: id, ciphertext: 'REVG' }, b.token);
  assert.equal(bad.body.ok, false);
  const good = await call('message_edit', { message_id: id, ciphertext: 'REVG' }, a.token);
  assert.equal(good.body.ok, true);
});

test('invalid message payload is rejected', async () => {
  const a = await register('kelly');
  const b = await register('liam');
  await call('follow_request', { target_id: b.user.id }, a.token);
  const inc = await call('follow_list', { kind: 'incoming' }, b.token);
  await call('follow_respond', { follow_id: inc.body.data.items[0].follow_id, decision: 'accept' }, b.token);
  const bad = await call('message_send', { recipient_id: b.user.id, ciphertext: '<script>alert(1)</script>' }, a.token);
  assert.equal(bad.body.ok, false);
});

// ---------------- groups ----------------
test('group creation, membership validation and admin permissions', async () => {
  const a = await register('maya');
  const b = await register('noah');
  const c = await register('olivia');
  const g = await call('group_create', { name: 'Team', announce_only: false }, a.token);
  assert.equal(g.body.ok, true);
  const gid = g.body.data.group.groupId;

  const outsider = await call('group_message_send', { group_id: gid, ciphertext: 'QUJD' }, c.token);
  assert.equal(outsider.body.ok, false);
  assert.match(outsider.body.message, /not a member/);

  // Adding a member requires an accepted connection (same rule as messaging).
  await call('follow_request', { target_id: b.user.id }, a.token);
  const inc = await call('follow_list', { kind: 'incoming' }, b.token);
  await call('follow_respond', { follow_id: inc.body.data.items[0].follow_id, decision: 'accept' }, b.token);

  const add = await call('group_add_member', { group_id: gid, target_id: b.user.id }, a.token);
  assert.equal(add.body.ok, true);
  const nonAdminAdd = await call('group_add_member', { group_id: gid, target_id: c.user.id }, b.token);
  assert.equal(nonAdminAdd.body.ok, false);
  assert.match(nonAdminAdd.body.message, /Only group admins/);

  const sent = await call('group_message_send', { group_id: gid, ciphertext: 'QUJD' }, b.token);
  assert.equal(sent.body.ok, true);
  const list = await call('group_message_list', { group_id: gid }, b.token);
  assert.equal(list.body.data.messages.length, 1);

  const removed = await call('group_remove_member', { group_id: gid, target_id: b.user.id }, a.token);
  assert.equal(removed.body.ok, true);
  const after = await call('group_message_list', { group_id: gid }, b.token);
  assert.equal(after.body.ok, false);
});

// ---------------- files ----------------
test('file sharing is disabled until an administrator enables it', async () => {
  const a = await register('peter');
  const b = await register('quinn');
  await call('follow_request', { target_id: b.user.id }, a.token);
  const inc = await call('follow_list', { kind: 'incoming' }, b.token);
  await call('follow_respond', { follow_id: inc.body.data.items[0].follow_id, decision: 'accept' }, b.token);
  const up = await upload({ recipient_id: b.user.id }, new Uint8Array([1, 2, 3]), 'x.png', 'image/png', a.token);
  assert.equal(up.body.ok, false);
  assert.equal(up.body.data.stage, 'disabled');
});

test('admin enables file sharing; authorized upload, list and byte-exact download', async () => {
  const admin = await register('om@admin', 'AdminPassword123!');
  await register('rachel');
  await register('sam');
  const a = await call('login', { username: 'rachel', password: 'Password123!' });
  const b = await call('login', { username: 'sam', password: 'Password123!' });
  const AT = a.body.data.token, BT = b.body.data.token;
  const AID = a.body.data.user.id, BID = b.body.data.user.id;

  const conf = await call('admin_file_settings', {
    enabled: true, max_bytes: 1048576,
    allowed_mime_types: ['image/png'],
  }, admin.token);
  assert.equal(conf.body.ok, true, JSON.stringify(conf.body));

  await call('follow_request', { target_id: BID }, AT);
  const inc = await call('follow_list', { kind: 'incoming' }, BT);
  await call('follow_respond', { follow_id: inc.body.data.items[0].follow_id, decision: 'accept' }, BT);

  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const up = await upload({ recipient_id: BID }, bytes, 'diagram.png', 'image/png', AT);
  assert.equal(up.body.ok, true, JSON.stringify(up.body));
  const attachmentId = up.body.data.attachment.id;
  assert.equal(up.body.data.attachment.original_name, 'diagram.png');

  const list = await call('file_list', { with_id: AID }, BT);
  assert.equal(list.body.ok, true);
  assert.equal(list.body.data.attachments.length, 1);

  const download = await call('file_download_stream', { attachment_id: attachmentId }, BT);
  assert.equal(download.status, 200);
  assert.deepEqual(download.bytes, bytes);
  assert.match(download.res.headers.get('content-disposition'), /diagram\.png/);
});

test('unauthorized user cannot download another conversation\'s file', async () => {
  const a = await call('login', { username: 'rachel', password: 'Password123!' });
  const b = await call('login', { username: 'sam', password: 'Password123!' });
  const outsider = await register('tina');
  const list = await call('file_list', { with_id: a.body.data.user.id }, b.body.data.token);
  const id = list.body.data.attachments[0].id;

  const meta = await call('file_download', { attachment_id: id }, outsider.token);
  assert.equal(meta.body.ok, false);
  assert.match(meta.body.message, /not authorized/);

  const stream = await call('file_download_stream', { attachment_id: id }, outsider.token);
  assert.equal(stream.status, 404);
});

test('file MIME and size validation is enforced server-side', async () => {
  const a = await call('login', { username: 'rachel', password: 'Password123!' });
  const b = await call('login', { username: 'sam', password: 'Password123!' });
  const badMime = await upload({ recipient_id: b.body.data.user.id },
    new Uint8Array([1, 2, 3]), 'evil.exe', 'application/x-msdownload', a.body.data.token);
  assert.equal(badMime.body.ok, false);
  assert.equal(badMime.body.data.stage, 'mime');

  const tooBig = await upload({ recipient_id: b.body.data.user.id },
    new Uint8Array(1048577), 'big.png', 'image/png', a.body.data.token);
  assert.equal(tooBig.body.ok, false);
  assert.equal(tooBig.body.data.stage, 'size');
});

test('metadata failure removes the orphaned private object', async () => {
  const a = await call('login', { username: 'rachel', password: 'Password123!' });
  const b = await call('login', { username: 'sam', password: 'Password123!' });
  const before = mock.objects.size;
  const saved = mock.db.om_file_attachments;
  delete mock.db.om_file_attachments;
  const r = await upload({ recipient_id: b.body.data.user.id },
    new Uint8Array([9, 9]), 'orphan.png', 'image/png', a.body.data.token);
  mock.db.om_file_attachments = saved;
  assert.equal(r.body.ok, false);
  assert.equal(r.body.data.stage, 'metadata');
  assert.equal(mock.objects.size, before, 'orphan object must be deleted');
});

// ---------------- hardening ----------------
test('CORS echoes only configured origins and preflight succeeds', async () => {
  const okRes = await handler(new Request(base + '/functions/v1/om-api?action=health', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}',
  }));
  assert.equal(okRes.headers.get('access-control-allow-origin'), ORIGIN);
  const badRes = await handler(new Request(base + '/functions/v1/om-api?action=health', {
    method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}',
  }));
  assert.equal(badRes.headers.get('access-control-allow-origin'), null);
  const pre = await handler(new Request(base + '/functions/v1/om-api', {
    method: 'OPTIONS', headers: { origin: ORIGIN },
  }));
  assert.equal(pre.status, 204);
});

test('sensitive endpoints are rate limited', async () => {
  const a = await register('uma');
  const b = await register('victor');
  const results = [];
  for (let i = 0; i < 31; i++) {
    const r = await call('message_send', {
      recipient_id: b.user.id, ciphertext: 'QUJD',
    }, a.token);
    results.push(r.body.ok);
  }
  assert.equal(results.filter(Boolean).length, 30);
  assert.equal(results[30], false);
  assert.ok(mock.db.om_rate_limits.some((r) => r.key.startsWith('msg_') && r.count >= 31),
    'DB-backed om_rate_limit RPC should have recorded the attempts');
});

test('health never leaks the service-role key or JWT secret', async () => {
  const r = await call('health');
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes('test-service-role-key'));
  assert.ok(!text.includes(process.env.JWT_SECRET));
});

test('notification relay queues a message and delivers it once to the recipient', async () => {
  const a = await register('notif_a');
  const b = await register('notif_b');
  await call('follow_request', { target_id: b.user.id }, a.token);
  const inc = await call('follow_list', { kind: 'incoming' }, b.token);
  await call('follow_respond', { follow_id: inc.body.data.items[0].follow_id, decision: 'accept' }, b.token);
  await call('message_send', { recipient_id: b.user.id, ciphertext: 'QUJD' }, a.token);
  const poll = await call('notification_poll', {}, b.token);
  assert.equal(poll.body.ok, true);
  assert.ok(poll.body.data.notifications.some((n) => n.type === 'message' && n.actor_id === a.user.id));
  const again = await call('notification_poll', {}, b.token);
  assert.equal(again.body.data.notifications.length, 0, 'delivered notifications must not repeat');
});

test('push config is honest when VAPID keys are absent; subscribe stores a device', async () => {
  const cfg = await call('push_config');
  assert.equal(cfg.body.ok, true);
  assert.equal(cfg.body.data.enabled, false);
  const a = await register('pushuser');
  const sub = await call('push_subscribe', {
    subscription: { endpoint: 'https://push.example/demo', keys: { p256dh: 'abc', auth: 'def' } },
  }, a.token);
  assert.equal(sub.body.ok, true);
  assert.equal(mock.db.om_push_subscriptions.length, 1);
});

test('admin stats returns the flat fields the shipped UI reads', async () => {
  const adminLogin = await call('login', { username: 'om@admin', password: 'AdminPassword123!' });
  assert.equal(adminLogin.body.ok, true);
  const r = await call('admin_stats', {}, adminLogin.body.data.token);
  assert.equal(r.body.ok, true);
  for (const key of ['total_users', 'total_messages', 'banned_users', 'open_reports']) {
    assert.equal(typeof r.body.data[key], 'number', key + ' must be numeric');
  }
  assert.equal(typeof r.body.data.stats.users, 'number');
});
