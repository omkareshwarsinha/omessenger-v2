'use strict';
/* OMESSENGER realtime client: subscribes to ONE unguessable broadcast channel (name issued by api.php) and turns
 * content-free "ping" events into debounced sync callbacks. A ping carries no message data. Reconnects with backoff,
 * and every (re)connect triggers a 'r' sync so anything missed while offline is fetched through the normal API.
 * Polling in app.html keeps running underneath as the fallback. */
var OmRealtime = (function () {
  function create(o) {
    var st = { client: null, ch: null, stopped: false, attempt: 0, timer: null, pending: {}, flushTimer: null, state: 'idle' };
    var _set = o.setTimeout || setTimeout, _clr = o.clearTimeout || clearTimeout;
    function setState(s) { if (st.state !== s) { st.state = s; try { o.onState && o.onState(s); } catch (e) {} } }
    function coalesce(kind) {
      st.pending[kind] = true; if (st.flushTimer) return;
      st.flushTimer = _set(function () { st.flushTimer = null; if (st.stopped) return; var kinds = Object.keys(st.pending); st.pending = {}; try { o.onSync(kinds); } catch (e) {} }, o.coalesceMs == null ? 250 : o.coalesceMs);
    }
    function teardownClient() { try { if (st.client && st.ch) st.client.removeChannel(st.ch); } catch (e) {} st.client = null; st.ch = null; }
    function scheduleReconnect() {
      if (st.stopped || st.timer) return;
      var d = Math.min(30000, 1000 * Math.pow(2, st.attempt++)) + Math.floor(Math.random() * (o.jitterMs == null ? 500 : o.jitterMs));
      st.timer = _set(function () { st.timer = null; teardownClient(); connect(); }, d);
    }
    function connect() {
      if (st.stopped) return; setState('connecting');
      try {
        st.client = o.createClient(o.url, o.anonKey, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { params: { eventsPerSecond: 5 } } });
        st.ch = st.client.channel(o.channel, { config: { broadcast: { self: false } } });
        st.ch.on('broadcast', { event: 'ping' }, function (msg) {
          if (st.stopped) return;
          var k = msg && msg.payload && typeof msg.payload.k === 'string' ? msg.payload.k.slice(0, 1) : 'm';
          if (/^[mcgf]$/.test(k)) coalesce(k);
        });
        st.ch.subscribe(function (status) {
          if (st.stopped) return;
          if (status === 'SUBSCRIBED') { st.attempt = 0; setState('connected'); coalesce('r'); }
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') { setState('disconnected'); scheduleReconnect(); }
        });
      } catch (e) { setState('disconnected'); scheduleReconnect(); }
    }
    return {
      start: connect,
      stop: function () { st.stopped = true; if (st.timer) _clr(st.timer); if (st.flushTimer) _clr(st.flushTimer); teardownClient(); setState('stopped'); },
      state: function () { return st.state; },
      nudge: function () { // tab visible again / network back
        if (st.stopped) return;
        if (st.state === 'connected') { coalesce('r'); return; }
        if (st.timer) { _clr(st.timer); st.timer = null; } st.attempt = 0; teardownClient(); connect();
      }
    };
  }
  return { create: create };
})();
if (typeof module !== 'undefined') module.exports = OmRealtime;
