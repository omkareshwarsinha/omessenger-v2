/* OmessengeR 2.0 — Web Push client helper.
 * Registers sw.js, requests permission only when the user taps Enable,
 * subscribes with the public VAPID key, and stores the subscription on the
 * server through the authenticated API.
 */
(function () {
  'use strict';

  var reg = null;
  var cfg = null;

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function supported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function statusText() {
    if (!supported()) return 'Notifications are not supported in this browser.';
    if (!cfg || !cfg.enabled) return 'Notifications are not configured on this server.';
    if (Notification.permission === 'denied') return 'Blocked in browser settings. Allow notifications for this site to use them.';
    return Notification.permission === 'granted' ? 'Enabled on this device.' : 'Off. Tap the button to enable alerts.';
  }

  function updateUI() {
    var el = document.getElementById('pushStatus');
    if (el) el.textContent = statusText();
    var enable = document.getElementById('pushEnableBtn');
    var disable = document.getElementById('pushDisableBtn');
    if (enable) enable.disabled = !supported() || !cfg || !cfg.enabled || Notification.permission === 'granted';
    if (disable) disable.disabled = !supported() || Notification.permission !== 'granted';
  }

  async function init() {
    if (!supported()) { updateUI(); return; }
    try {
      reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
    } catch (e) {
      console.warn('[OM push] service worker registration failed', e);
      updateUI();
      return;
    }
    try {
      var res = await api('push_config', {});
      cfg = res && res.ok ? res.data : { enabled: false };
    } catch (e) {
      cfg = { enabled: false };
    }
    updateUI();
  }

  async function enable() {
    if (!supported() || !cfg || !cfg.enabled) return false;
    var permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') { updateUI(); return false; }
    if (!reg) reg = await navigator.serviceWorker.ready;
    try {
      var subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.public_key),
      });
      var res = await api('push_subscribe', { subscription: subscription.toJSON() });
      if (!res.ok) throw new Error(res.message || 'subscribe failed');
      updateUI();
      return true;
    } catch (e) {
      console.warn('[OM push] enable failed', e);
      updateUI();
      return false;
    }
  }

  async function disable() {
    if (!supported()) return;
    if (!reg) reg = await navigator.serviceWorker.ready;
    try {
      var subscription = await reg.pushManager.getSubscription();
      if (subscription) {
        await api('push_unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
    } catch (e) {
      console.warn('[OM push] disable failed', e);
    }
    updateUI();
  }

  function initUI() {
    var enableBtn = document.getElementById('pushEnableBtn');
    var disableBtn = document.getElementById('pushDisableBtn');
    if (enableBtn) enableBtn.addEventListener('click', async function () {
      var okDone = await enable();
      if (okDone) { if (window.Toast) Toast.ok('Notifications enabled.'); }
      else if (window.Toast) Toast.err('Could not enable notifications. Check browser permissions.');
    });
    if (disableBtn) disableBtn.addEventListener('click', async function () {
      await disable();
      if (window.Toast) Toast.ok('Notifications disabled on this device.');
    });
    updateUI();
  }

  window.OmPush = { init: init, initUI: initUI, enable: enable, disable: disable, status: statusText };
})();
