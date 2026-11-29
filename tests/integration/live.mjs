/**
 * LIVE integration test — only runs when real credentials/URL are supplied.
 *
 * Required environment variables:
 *   OM_LIVE_EDGE_URL   full Edge Function URL, e.g. https://PROJECT.supabase.co/functions/v1/om-api
 *   OM_LIVE_ANON_KEY   publishable key (used only to confirm it has no data access)
 *   OM_LIVE_JWT_SECRET (optional, not needed by the client)
 *
 * Two throwaway accounts are generated with random names; no credentials are
 * hardcoded. Results are printed as PASS/FAIL. With no environment this script
 * prints BLOCKED and exits 0 — it never pretends a mock run is a live test.
 */
const edge = process.env.OM_LIVE_EDGE_URL || '';
const anon = process.env.OM_LIVE_ANON_KEY || '';
const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};

if (!edge || !anon) {
  console.log('BLOCKED: live integration test requires OM_LIVE_EDGE_URL and OM_LIVE_ANON_KEY.');
  console.log('This is not a mock run. No live claims are made.');
  process.exit(0);
}

const suffix = Math.random().toString(36).slice(2, 10);
const userA = 'live_a_' + suffix;
const userB = 'live_b_' + suffix;
const password = 'LiveTest!' + suffix;

async function call(action, payload = {}, token = '') {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(edge + '?action=' + encodeURIComponent(action), {
    method: 'POST', headers,
    body: JSON.stringify(Object.assign({ action }, payload, token ? { token } : {})),
  });
  const text = await res.text();
  try { return { status: res.status, ...JSON.parse(text) }; }
  catch { return { status: res.status, ok: false, message: 'non-JSON response', raw: text.slice(0, 120) }; }
}

try {
  const health = await call('health');
  record('live health', health.ok === true && health.status === 200, health.message || '');

  const a = await call('register', { username: userA, password, accept_terms: 'yes' });
  const b = await call('register', { username: userB, password, accept_terms: 'yes' });
  record('live registration (2 accounts)', a.ok === true && b.ok === true, (a.message || '') + ' ' + (b.message || ''));
  if (!a.ok || !b.ok) process.exit(1);

  const me = await call('me', {}, a.data.token);
  record('live session restoration', me.ok === true, me.message || '');

  const anonProbe = await fetch(new URL(edge).origin + '/rest/v1/users?select=id&limit=1', {
    headers: { apikey: anon, authorization: 'Bearer ' + anon },
  });
  const anonText = await anonProbe.text();
  let anonRows = null;
  try { anonRows = JSON.parse(anonText); } catch { /* non-JSON error page */ }
  record('anon key cannot read users (RLS)', anonProbe.status >= 400 || (Array.isArray(anonRows) && anonRows.length === 0),
    'HTTP ' + anonProbe.status);

  const follow = await call('follow_request', { target_id: b.data.user.id }, a.data.token);
  record('live follow request', follow.ok === true, follow.message || '');

  const sendBefore = await call('message_send', {
    recipient_id: b.data.user.id, ciphertext: 'QUJD',
  }, a.data.token);
  record('live messaging blocked before accepted follow', sendBefore.ok === false, sendBefore.message || '');

  const inc = await call('follow_list', { kind: 'incoming' }, b.data.token);
  const followId = inc.data.items.find((x) => x.user.username === userA).follow_id;
  await call('follow_respond', { follow_id: followId, decision: 'accept' }, b.data.token);
  const sent = await call('message_send', {
    recipient_id: b.data.user.id, ciphertext: 'QUJD',
  }, a.data.token);
  record('live direct message send', sent.ok === true, sent.message || '');
  const listed = await call('message_list', { with_id: b.data.user.id }, b.data.token);
  record('live message history for recipient',
    listed.ok === true && listed.data.messages.some((m) => m.ciphertext === 'QUJD'), listed.message || '');

  const group = await call('group_create', { name: 'Live ' + suffix }, a.data.token);
  record('live group creation', group.ok === true, group.message || '');
  if (group.ok) {
    const gid = group.data.group.groupId;
    const outsider = await call('group_message_send', { group_id: gid, ciphertext: 'QUJD' }, b.data.token);
    record('live non-member group message rejected', outsider.ok === false, outsider.message || '');
  }

  const logout = await call('logout_all', {}, a.data.token);
  const afterLogout = await call('me', {}, a.data.token);
  record('live session revocation', logout.ok === true && afterLogout.ok === false, afterLogout.message || '');
} catch (e) {
  record('live suite completed without transport error', false, String(e && e.message || e));
}

const failed = results.filter((r) => !r.ok).length;
console.log('\n' + results.length + ' live checks, ' + failed + ' failed.');
process.exit(failed ? 1 : 0);
