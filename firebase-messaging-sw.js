/* 天鷹保全 · 手機推播背景程式（Service Worker）
   2026-12-13 新增。網頁關著、手機鎖屏時，Google 的推播送到這裡，由 Firebase SDK 負責顯示通知、
   點通知開啟 APP（連結由後端 webpush.fcm_options.link 指定）。
   ⚠️ 這個檔必須放在網站根目錄（跟 index.html 同層），Service Worker 的範圍才涵蓋整個 APP。
   ⚠️ 下面的設定值是「網頁設定」，本來就會公開在網頁裡，不是機密。 */
importScripts('vendor/firebase/firebase-app-compat.js', 'vendor/firebase/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyC993z0nJmwLLeJDR-Zw72hpkXs2Fk8XHE',
  authDomain: 'tianying-security.firebaseapp.com',
  projectId: 'tianying-security',
  storageBucket: 'tianying-security.firebasestorage.app',
  messagingSenderId: '156849787531',
  appId: '1:156849787531:web:85d2138e3ad066fbc93a8e'
});

/* 初始化 messaging 後，SDK 會自己接 push 事件、顯示通知、處理點擊 */
firebase.messaging();

/* 新版本背景程式立刻接手，不用等所有分頁關掉 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
