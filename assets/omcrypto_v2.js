'use strict';
/* OMESSENGER crypto v2 — STAGED MODULE (not wired into app.html, not deployed).
 * Same primitives as v1 (X25519/P-256 ECDH, HKDF-SHA-256, AES-256-GCM) but fixes the v1 construction flaws:
 *  - DIRECTIONAL keys (A>B differs from B>A)  -> server cannot reflect a message back as "from the other party"
 *  - key info binds both user ids AND both public-key fingerprints -> key substitution yields a different key
 *  - AAD binds version/alg/message-id/timestamp + conversation + sender + recipient -> metadata tampering fails
 *  - explicit versioned envelope, strict parsing, size caps, replay guard, downgrade policy, key pinning.
 * It does NOT provide forward secrecy or post-compromise security (that needs a ratchet; see ARCHITECTURE doc).
 * Envelope: "om2." + b64u(headerJSON) + "." + b64u(nonce12) + "." + b64u(ciphertext||tag)
 */
var OmCryptoV2 = (function () {
  var enc = new TextEncoder(), dec = new TextDecoder();
  var ALGS = { 'x25519+hkdf-sha256+aes256gcm': 'X25519', 'p256+hkdf-sha256+aes256gcm': 'ECDH' };
  var MAX_ENVELOPE = 100000, SALT = 'omessenger-v2';
  function b64u(buf) { var b = new Uint8Array(buf), s = ''; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64u(s) { if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad-b64'); s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var bin = atob(s), o = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; }
  function stdB64ToBytes(b64) { var bin = atob(b64), o = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; }
  async function sha256(bytes) { return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)); }
  function hex(u8) { return Array.prototype.map.call(u8, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  async function fingerprint(pubB64) { return hex(await sha256(stdB64ToBytes(pubB64))); }
  // ids = { me, peer, myFp, peerFp }; dir 'send' = me>peer, 'recv' = peer>me
  async function sessionKey(myPriv, theirPub, algo, ids, dir) {
    var bits = await crypto.subtle.deriveBits({ name: algo === 'X25519' ? 'X25519' : 'ECDH', public: theirPub }, myPriv, 256);
    var base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    var from = dir === 'send' ? ids.me : ids.peer, to = dir === 'send' ? ids.peer : ids.me;
    var fFp = dir === 'send' ? ids.myFp : ids.peerFp, tFp = dir === 'send' ? ids.peerFp : ids.myFp;
    var info = 'om2|aes256gcm|' + from + '>' + to + '|' + fFp + '>' + tFp;
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(SALT), info: enc.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function aad(headerB64, ctx) { return enc.encode(JSON.stringify({ h: headerB64, c: ctx.conv, s: ctx.sender, r: ctx.recipient })); }
  async function encrypt(o) { // o: {key, alg, plaintext, ctx:{conv,sender,recipient}, mid?, ts?}
    if (!ALGS[o.alg]) throw new Error('unsupported-alg');
    var header = JSON.stringify({ v: 2, a: o.alg, m: o.mid || crypto.randomUUID(), t: o.ts || Date.now() });
    var hB64 = b64u(enc.encode(header)), nonce = crypto.getRandomValues(new Uint8Array(12));
    var ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad(hB64, o.ctx), tagLength: 128 }, o.key, enc.encode(o.plaintext));
    var env = 'om2.' + hB64 + '.' + b64u(nonce) + '.' + b64u(ct);
    if (env.length > MAX_ENVELOPE) throw new Error('too-large');
    return env;
  }
  function parse(env) { // strict: returns {hB64, header, nonce, ct} or throws
    if (typeof env !== 'string' || env.length < 20 || env.length > MAX_ENVELOPE || env.indexOf('om2.') !== 0) throw new Error('malformed');
    var p = env.split('.'); if (p.length !== 4) throw new Error('malformed');
    var header = JSON.parse(dec.decode(unb64u(p[1])));
    if (!header || header.v !== 2 || !ALGS[header.a] || typeof header.m !== 'string' || !/^[0-9a-f-]{36}$/.test(header.m)) throw new Error('unsupported');
    var nonce = unb64u(p[2]), ct = unb64u(p[3]);
    if (nonce.length !== 12 || ct.length < 17) throw new Error('malformed');
    return { hB64: p[1], header: header, nonce: nonce, ct: ct };
  }
  // Durable, row-aware replay guard. A (conv, mid) pair may legitimately be seen again for the SAME database row
  // (re-render, reload); the same mid arriving on a DIFFERENT row is a replay; an older envelope for a row whose
  // newer edit was already accepted is 'stale' (edit-rollback). State is persisted through store.get/set.
  function ReplayGuard(store, maxPerConv) { this.store = store || null; this.max = maxPerConv || 300; this.c = {}; this.dirty = {}; this.timer = null; }
  ReplayGuard.prototype._conv = function (conv) {
    var c = this.c[conv]; if (c) return c;
    c = { m: {}, r: {}, order: [] };
    if (this.store) { try { var raw = this.store.get('om_replay_' + conv); if (raw) { var p = JSON.parse(raw); if (p && p.m && p.r && Array.isArray(p.o)) c = { m: p.m, r: p.r, order: p.o }; } } catch (e) {} }
    return (this.c[conv] = c);
  };
  ReplayGuard.prototype.check = function (conv, mid, rowId, ts) {
    var c = this._conv(conv), has = Object.prototype.hasOwnProperty;
    if (rowId && has.call(c.r, rowId) && c.r[rowId].mid !== mid && ts && c.r[rowId].ts && ts < c.r[rowId].ts) return 'stale';
    if (has.call(c.m, mid)) { var first = c.m[mid]; return (rowId && first && first === rowId) ? 'same' : 'replay'; }
    return 'new';
  };
  ReplayGuard.prototype.commit = function (conv, mid, rowId, ts) {
    var c = this._conv(conv); if (Object.prototype.hasOwnProperty.call(c.m, mid)) return;
    c.m[mid] = rowId || ''; c.order.push(mid); if (rowId) c.r[rowId] = { mid: mid, ts: ts || 0 };
    while (c.order.length > this.max) { var old = c.order.shift(), rid = c.m[old]; delete c.m[old]; if (rid && c.r[rid] && c.r[rid].mid === old) delete c.r[rid]; }
    this.dirty[conv] = true; this._schedule();
  };
  ReplayGuard.prototype._schedule = function () { if (!this.store || this.timer) return; var self = this; this.timer = setTimeout(function () { self.flush(); }, 400); if (this.timer && this.timer.unref) this.timer.unref(); };
  ReplayGuard.prototype.flush = function () {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; } if (!this.store) return;
    for (var k in this.dirty) { var c = this.c[k]; if (c) { try { this.store.set('om_replay_' + k, JSON.stringify({ m: c.m, r: c.r, o: c.order })); } catch (e) {} } }
    this.dirty = {};
  };
  async function decrypt(env, key, ctx, guard, meta) { // never throws; {ok, plaintext?, reason?}
    try {
      var p = parse(env);
      var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.nonce, additionalData: aad(p.hB64, ctx), tagLength: 128 }, key, p.ct);
      if (guard) { // only AFTER authentication succeeded, so forged garbage can never poison the guard
        var rowId = meta && meta.rowId, st = guard.check(ctx.conv, p.header.m, rowId, p.header.t);
        if (st === 'replay' || st === 'stale') return { ok: false, reason: st };
        guard.commit(ctx.conv, p.header.m, rowId, p.header.t);
      }
      return { ok: true, plaintext: dec.decode(pt), version: 2, mid: p.header.m, ts: p.header.t };
    } catch (e) { return { ok: false, reason: (e && /^(malformed|unsupported|bad-b64)$/.test(e.message)) ? e.message : 'auth-failed' }; }
  }
  var LEGACY_RE = /^[A-Za-z0-9+\/=]+:[A-Za-z0-9+\/=]+$/;
  // o: {recvKey, ctx, guard, policy:{minVersion:{}}, peerId, legacyDecrypt: async(payload)=>plaintext}
  async function decryptAny(payload, o) {
    if (typeof payload !== 'string' || !payload || payload.length > MAX_ENVELOPE) return { ok: false, reason: 'malformed' };
    if (payload.indexOf('om2.') === 0) { var r = await decrypt(payload, o.recvKey, o.ctx, o.guard, o.meta); if (r.ok) o.policy.minVersion[o.peerId] = 2; return r; }
    if (LEGACY_RE.test(payload)) {
      if ((o.policy.minVersion[o.peerId] || 1) >= 2) return { ok: false, reason: 'downgrade-rejected' };
      try { return { ok: true, plaintext: await o.legacyDecrypt(payload), version: 1, legacy: true }; } catch (e) { return { ok: false, reason: 'auth-failed' }; }
    }
    return { ok: false, reason: 'unsupported' };
  }
  // Trust-on-first-use pinning with explicit change acceptance. store: {get(k), set(k,v)} (sync or async).
  function KeyPins(store) { this.s = store; }
  KeyPins.prototype.observe = async function (userId, pubB64) {
    var fp = await fingerprint(pubB64), old = await this.s.get('pin:' + userId);
    if (!old) { await this.s.set('pin:' + userId, fp); return { status: 'new', fp: fp }; }
    return old === fp ? { status: 'same', fp: fp } : { status: 'changed', oldFp: old, newFp: fp };
  };
  KeyPins.prototype.acceptChange = async function (userId, pubB64) { var fp = await fingerprint(pubB64); await this.s.set('pin:' + userId, fp); return fp; };
  async function safetyNumber(pubA, pubB) { // display aid for out-of-band comparison (12 groups of 5 digits); not Signal's algorithm
    var fps = [await fingerprint(pubA), await fingerprint(pubB)].sort(), h = await sha256(enc.encode('om2-safety|' + fps.join('|'))), g = [];
    for (var i = 0; i < 12; i++) g.push(('00000' + (((h[2 * i] << 8) | h[2 * i + 1]) * 31 + h[24 + (i % 8)]) % 100000).slice(-5));
    return g.join(' ');
  }
  return { sessionKey: sessionKey, encrypt: encrypt, decrypt: decrypt, decryptAny: decryptAny, parse: parse, ReplayGuard: ReplayGuard, KeyPins: KeyPins, fingerprint: fingerprint, safetyNumber: safetyNumber, ALGS: ALGS };
})();
if (typeof module !== 'undefined') module.exports = OmCryptoV2;
