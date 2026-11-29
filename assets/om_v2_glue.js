'use strict';
/* OMESSENGER — glue between app.html's existing crypto call sites and OmCryptoV2.
 * Keeps the call signatures CryptoEngine.encrypt(text, key[, opts]) / decrypt(payload, key[, row]) unchanged:
 * KeyManager.aesKeyFor() now returns a "key bundle" and CryptoEngine is wrapped to understand it.
 *  - Reads: always v2-capable (om2.*) AND legacy v1 (b64iv:b64ct). Historical messages stay readable.
 *  - Writes: v2 ONLY when cfg.writeV2 and the peer advertises crypto_caps 'v2' (server column from PHASE_C3_SCHEMA.sql).
 *    Otherwise v1, exactly as before -> uploading this file changes nothing until the schema + caps exist.
 *  - Key pinning: first sight pins (stored in the legacy 'om_knownkey_<id>' slot); a different key is 'changed' and
 *    BLOCKS key derivation until the user explicitly accepts it.
 * Not forward secrecy, not Signal. See ARCHITECTURE_DECISIONS.md. */
var OmV2Glue = (function () {
  var OM = (typeof OmCryptoV2 !== 'undefined') ? OmCryptoV2 : (typeof require !== 'undefined' ? require('./omcrypto_v2.js') : null);
  var cfg = { writeV2: true, strictDowngrade: false };
  var S = { me: null, guard: null, since: {}, store: null };
  function mkStore() { try { var ls = (typeof localStorage !== 'undefined') ? localStorage : null; if (!ls) return null; return { get: function (k) { try { return ls.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { ls.setItem(k, v); } catch (e) {} } }; } catch (e) { return null; } }
  function init(meId, store, options) {
    S.me = String(meId); S.store = store || mkStore(); S.guard = new OM.ReplayGuard(S.store); S.since = {};
    try { var raw = S.store && S.store.get('om_v2since_' + S.me); if (raw) S.since = JSON.parse(raw) || {}; } catch (e) {}
    if (options) for (var k in options) cfg[k] = options[k];
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pagehide', function () { try { S.guard.flush(); } catch (e) {} });
  }
  function pairConv(a, b) { var arr = [String(a), String(b)].sort(); return arr[0] + '_' + arr[1]; }
  function hasCap(caps, c) { return typeof caps === 'string' && (',' + caps + ',').indexOf(',' + c + ',') !== -1; }
  function pinStatus(peer) {
    if (!peer || !peer.public_key || !S.store) return 'same';
    var k = 'om_knownkey_' + peer.id, known = S.store.get(k);
    if (known === null || known === undefined) { S.store.set(k, peer.public_key); return 'new'; }
    return known === peer.public_key ? 'same' : 'changed';
  }
  // the peer may announce v2 after this bundle was built: re-evaluate on every use so v2 starts without a reload
  function refreshBundle(b, peer) { if (b && peer) { b.writeV2 = !!cfg.writeV2 && !!b.send && hasCap(peer.crypto_caps, 'v2'); } }
  function acceptKey(peer) { if (S.store && peer && peer.public_key) S.store.set('om_knownkey_' + peer.id, peer.public_key); }
  function safetyNumber(myPubB64, peer) { return OM.safetyNumber(myPubB64, peer.public_key); }
  async function makeBundle(v1Key, myPriv, myAlgo, myPubB64, peer, theirPubKey) {
    var b = { __om: 1, v1: v1Key, peerId: String(peer.id), peerPub: peer.public_key, send: null, recv: null, alg: null, writeV2: false };
    if (!OM) return b;
    try {
      var ids = { me: S.me, peer: b.peerId, myFp: await OM.fingerprint(myPubB64), peerFp: await OM.fingerprint(peer.public_key) };
      b.alg = myAlgo === 'X25519' ? 'x25519+hkdf-sha256+aes256gcm' : 'p256+hkdf-sha256+aes256gcm';
      b.send = await OM.sessionKey(myPriv, theirPubKey, myAlgo, ids, 'send');
      b.recv = await OM.sessionKey(myPriv, theirPubKey, myAlgo, ids, 'recv');
      b.writeV2 = !!cfg.writeV2 && hasCap(peer.crypto_caps, 'v2');
    } catch (e) { b.send = b.recv = null; b.writeV2 = false; }
    return b;
  }
  function wrap(base) {
    var w = {}; for (var k in base) w[k] = base[k];
    w.encrypt = async function (text, key, opts) {
      if (key && key.__om === 1) {
        if (key.writeV2 && key.send) {
          return OM.encrypt({ key: key.send, alg: key.alg, plaintext: text, ctx: { conv: (opts && opts.conv) || pairConv(S.me, key.peerId), sender: S.me, recipient: key.peerId } });
        }
        return base.encrypt(text, key.v1);
      }
      return base.encrypt(text, key);
    };
    w.decrypt = async function (payload, key, meta) {
      if (!(key && key.__om === 1)) return base.decrypt(payload, key);
      if (typeof payload === 'string' && payload.indexOf('om2.') === 0) {
        if (!key.recv || !key.send) throw new Error('decrypt-failed:no-v2-keys');
        var conv = (meta && meta.conversation_id) || pairConv(S.me, key.peerId);
        var fromPeer = (meta && meta.sender_id) ? (String(meta.sender_id) === key.peerId ? true : (String(meta.sender_id) === S.me ? false : null)) : null;
        if (fromPeer === null && meta && meta.sender_id) throw new Error('decrypt-failed:unknown-sender');
        var dirs = fromPeer === true ? ['recv'] : fromPeer === false ? ['send'] : ['recv', 'send'], last = 'auth-failed';
        for (var i = 0; i < dirs.length; i++) {
          var recv = dirs[i] === 'recv';
          var ctx = recv ? { conv: conv, sender: key.peerId, recipient: S.me } : { conv: conv, sender: S.me, recipient: key.peerId };
          var r = await OM.decrypt(payload, recv ? key.recv : key.send, ctx, S.guard, { rowId: meta && meta.id });
          if (r.ok) {
            if (recv && !S.since[key.peerId]) { S.since[key.peerId] = (meta && meta.created_at) || new Date().toISOString(); try { S.store && S.store.set('om_v2since_' + S.me, JSON.stringify(S.since)); } catch (e) {} }
            return r.plaintext;
          }
          last = r.reason;
        }
        throw new Error('decrypt-failed:' + last);
      }
      // legacy v1 payload
      if (meta && meta.sender_id && String(meta.sender_id) === key.peerId && S.since[key.peerId]) {
        var since = S.since[key.peerId], created = meta.created_at;
        if (created && created > since) { if (cfg.strictDowngrade) throw new Error('decrypt-failed:downgrade'); meta._v1AfterV2 = true; }
      }
      return base.decrypt(payload, key.v1);
    };
    return w;
  }
  function announceCaps(apiFn, user) {
    if (!OM || !cfg.writeV2 || typeof apiFn !== 'function') return;
    if (user && hasCap(user.crypto_caps, 'v2')) return;
    try { var p = apiFn('set_crypto_caps', { caps: 'v2' }); if (p && p.catch) p.catch(function () {}); } catch (e) {}
  }
  function flush() { try { S.guard && S.guard.flush(); } catch (e) {} }
  return { init: init, refreshBundle: refreshBundle, wrap: wrap, makeBundle: makeBundle, pinStatus: pinStatus, acceptKey: acceptKey, safetyNumber: safetyNumber, announceCaps: announceCaps, pairConv: pairConv, flush: flush, config: cfg, _state: S };
})();
if (typeof module !== 'undefined') module.exports = OmV2Glue;
