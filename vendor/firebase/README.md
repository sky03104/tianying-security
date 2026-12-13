# Firebase SDK（自己託管）

- 版本：firebase@10.12.2（npm 的 `firebase-app-compat.js`、`firebase-messaging-compat.js`，與 gstatic CDN 同一份建置）
- 用途：手機推播（`ty_push.js` 與 `firebase-messaging-sw.js` 載入）
- 為什麼自己託管：背景通知程式（Service Worker）和網頁用同一份、不依賴外部 CDN 是否連得上
- 升級：`npm pack firebase@新版本` → 解開 → 覆蓋這兩個檔 → 跑 `node tools/test_push_client.cjs`
