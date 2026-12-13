/* 天鷹保全 · 手機推播（網頁端）
   2026-12-13 新增。把這支手機註冊給 Google 的推播服務（FCM），再把「裝置代碼」交給後端記起來，
   之後班表異動這類通知就會直接跳在手機上，不用再扣 LINE 額度。

   用法（index.html）：
     tyPush.init({ gasUrl, getToken, empId });   登入後呼叫一次
     tyPush.state()    → 'unsupported' | 'need-install' | 'denied' | 'off' | 'on'
     await tyPush.enable()    使用者按下「開啟手機通知」（必須在點擊事件裡呼叫，才跳得出允許視窗）
     await tyPush.disable()   關閉
     await tyPush.test()      叫後端傳一則測試通知給自己
     tyPush.refresh()         開 APP 時靜默更新裝置代碼（一天最多一次）
     tyPush.release()         登出時呼叫：後端先不要再推到這支手機

   ⚠️ 下面 FIREBASE_CFG 是「網頁設定」，本來就會公開在網頁裡，不是機密。
   ⚠️ 服務帳戶金鑰（私密）只放在後端 GAS 的指令碼屬性，絕不放這裡。 */
(function () {
  var FIREBASE_CFG = {
    apiKey: 'AIzaSyC993z0nJmwLLeJDR-Zw72hpkXs2Fk8XHE',
    authDomain: 'tianying-security.firebaseapp.com',
    projectId: 'tianying-security',
    storageBucket: 'tianying-security.firebasestorage.app',
    messagingSenderId: '156849787531',
    appId: '1:156849787531:web:85d2138e3ad066fbc93a8e'
  };
  var SDK_APP = 'vendor/firebase/firebase-app-compat.js';
  var SDK_MSG = 'vendor/firebase/firebase-messaging-compat.js';
  var SW_URL = 'firebase-messaging-sw.js';
  var REFRESH_MS = 20 * 3600 * 1000;

  var env = { gasUrl: '', getToken: function () { return ''; }, empId: '' };
  var messagingObj = null;
  var listening = false;

  function K(name) { return 'tianying_push_' + name + '_' + env.empId; }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { } }

  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    try { if (navigator.standalone === true) return true; } catch (e) { }
    try { return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches); } catch (e) { return false; }
  }

  function state() {
    if (isIOS() && !isStandalone()) return 'need-install';   /* iPhone 一定要從「主畫面圖示」開啟才有推播 */
    if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission === 'granted' && lsGet(K('on')) === '1') return 'on';
    return 'off';
  }

  function post(action, payload) {
    var tk = env.getToken();
    if (!tk) return Promise.reject(new Error('尚未登入，請重新登入後再試'));
    payload = payload || {};
    payload.token = tk;
    return fetch(env.gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=' + action + '&data=' + encodeURIComponent(JSON.stringify(payload))
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || d.status !== 'ok') {
        var err = new Error((d && d.msg) || '後端沒有回應');
        err.code = d && d.code;
        throw err;
      }
      return d;
    });
  }

  function loadSdk() {
    var load = window.tyLoadScript;
    if (!load) return Promise.reject(new Error('載入工具缺失（ty_lazy.js）'));
    return load(SDK_APP, 'firebase').then(function () {
      /* messaging 掛在同一個 firebase 物件上，不能用 firebase 是否存在判斷，傳 null 代表只等下載完成 */
      return window.firebase.messaging ? true : load(SDK_MSG, null);
    });
  }

  /* 取得（或更新）這支手機的裝置代碼並交給後端；成功回傳代碼 */
  function register() {
    return loadSdk().then(function () {
      var fb = window.firebase;
      if (!fb.apps || !fb.apps.length) fb.initializeApp(FIREBASE_CFG);
      return navigator.serviceWorker.register(SW_URL);
    }).then(function (reg) {
      return navigator.serviceWorker.ready.then(function () { return reg; });
    }).then(function (reg) {
      messagingObj = window.firebase.messaging();
      if (!listening) {
        listening = true;
        /* APP 開著時，FCM 不會自己跳通知；通知頁面重新讀一次站內通知即可 */
        messagingObj.onMessage(function (p) {
          try { window.dispatchEvent(new CustomEvent('ty-push', { detail: p })); } catch (e) { }
        });
      }
      return messagingObj.getToken({ serviceWorkerRegistration: reg });
    }).then(function (tok) {
      if (!tok) throw new Error('拿不到手機代碼，請確認有允許通知');
      return post('registerPush', { fcmToken: tok, ua: (navigator.userAgent || '').slice(0, 120) }).then(function () {
        lsSet(K('tok'), tok);
        lsSet(K('on'), '1');
        lsSet(K('at'), String(Date.now()));
        return tok;
      });
    });
  }

  function enable() {
    var s = state();
    if (s === 'need-install') return Promise.reject(new Error('iPhone 請先把 APP「加入主畫面」，再從桌面圖示打開'));
    if (s === 'unsupported') return Promise.reject(new Error('這個瀏覽器不支援手機通知'));
    if (s === 'denied') return Promise.reject(new Error('通知被封鎖了，請到手機「設定」裡開啟這個 APP 的通知'));
    /* requestPermission 必須是點擊後的第一個動作，中間不能先 await 別的，否則瀏覽器不跳允許視窗 */
    var ask = Notification.permission === 'granted' ? Promise.resolve('granted') : Notification.requestPermission();
    return Promise.resolve(ask).then(function (perm) {
      if (perm !== 'granted') throw new Error(perm === 'denied' ? '通知被封鎖了，請到手機「設定」裡開啟' : '沒有允許通知');
      return register();
    });
  }

  function disable() {
    var tok = lsGet(K('tok'));
    lsDel(K('on')); lsDel(K('at'));
    var p = tok ? post('unregisterPush', { fcmToken: tok }).catch(function () { }) : Promise.resolve();
    return p.then(function () {
      lsDel(K('tok'));
      try { if (messagingObj && messagingObj.deleteToken) return messagingObj.deleteToken().catch(function () { }); } catch (e) { }
    });
  }

  function refresh() {
    if (state() !== 'on') return Promise.resolve(false);
    var last = Number(lsGet(K('at')) || 0);
    if (Date.now() - last < REFRESH_MS) return Promise.resolve(false);
    return register().then(function () { return true; }, function () { return false; });
  }

  function release() {
    var tok = lsGet(K('tok'));
    if (!tok || !env.getToken()) return Promise.resolve();
    /* 只通知後端「這支手機先不歸我」；本機旗標保留，下次登入 refresh() 會自動接回 */
    return post('unregisterPush', { fcmToken: tok }).catch(function () { }).then(function () { lsDel(K('at')); });
  }

  function test() { return post('sendTestPush', {}); }

  function init(opts) {
    env.gasUrl = opts.gasUrl || '';
    env.getToken = opts.getToken || env.getToken;
    env.empId = String(opts.empId || '');
  }

  window.tyPush = { init: init, state: state, enable: enable, disable: disable, refresh: refresh, release: release, test: test };
})();
