/** Pure-logic unit tests (no network, no mocks). */
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET = 'unit-test-secret-at-least-32-characters';

const util = await import('../supabase/functions/om-api/util.ts');
const jwt = await import('../supabase/functions/om-api/jwt.ts');
const bc = await import('../supabase/functions/om-api/bcrypt.ts');

test('conversation ids are symmetric and deterministic', () => {
  assert.equal(util.convId('b', 'a'), util.convId('a', 'b'));
  assert.equal(util.convId('a', 'b'), 'a_b');
});

test('clean strips markup and trims', () => {
  assert.equal(util.clean('  <b>Hello</b> <script>x</script>  '), 'Hello x');
  assert.equal(util.clean(null), '');
});

test('recovery phrases are 12 known words and normalise consistently', () => {
  const phrase = util.generateRecoveryPhrase();
  const words = phrase.split(' ');
  assert.equal(words.length, 12);
  for (const w of words) assert.ok(util.WORDLIST.includes(w));
  assert.equal(util.normalizePhrase('  ' + phrase.toUpperCase() + '  '), phrase);
});

test('search terms cannot inject PostgREST filter syntax', () => {
  assert.equal(util.safeSearchTerm('ab,c()%*'), 'abc');
  assert.equal(util.safeSearchTerm('x'.repeat(100)).length, 50);
});

test('JWT round-trips, rejects tampering and honours expiry', async () => {
  const token = await jwt.sign({ sub: 'u1', username: 'u' }, 3, 3600);
  const payload = await jwt.verify(token);
  assert.equal(payload.sub, 'u1');
  assert.equal(payload.tv, 3);
  assert.equal(await jwt.verify(token.slice(0, -2) + 'xx'), null);
  const expired = await jwt.sign({ sub: 'u1' }, 0, -10);
  assert.equal(await jwt.verify(expired), null);
});

test('bcrypt hashes are salted and verifiable', async () => {
  const a = await bc.hash('Password123!', 6);
  const b = await bc.hash('Password123!', 6);
  assert.notEqual(a, b);
  assert.match(a, /^\$2[aby]\$/);
  assert.equal(await bc.compare('Password123!', a), true);
  assert.equal(await bc.compare('wrong', a), false);
});

test('API response shape always includes ok/data/message/request_id', async () => {
  const res = util.apiResponse(true, { x: 1 }, 'hi', 201, 'rid1');
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true, data: { x: 1 }, message: 'hi', request_id: 'rid1' });
});

test('rate limiter blocks after the configured threshold', () => {
  const key = 'unit-' + Math.random();
  for (let i = 0; i < 3; i++) assert.equal(util.rateLimit(key, 3, 60), true);
  assert.equal(util.rateLimit(key, 3, 60), false);
});

test('parseSize understands PHP-style shorthand', () => {
  assert.equal(util.parseSize('2M'), 2097152);
  assert.equal(util.parseSize('1g'), 1073741824);
  assert.equal(util.parseSize('512K'), 524288);
});
