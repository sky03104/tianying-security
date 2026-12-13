// 手機推播前端測試：真的 index.html ＋真的 ty_push.js ＋真的 Service Worker，
// 外部（GAS／Google 推播）用假的。用法：node tools/test_push_client.cjs
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const REPO = path.join(__dirname, '..') + '/';
const PORT = 8766, BASE = 'http://localhost:' + PORT + '/';
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) { } await sleep(80); } return false; }

const STUB_MESSAGING = `(function(){ firebase.messaging = function(){ return {
  getToken: async function(o){ window.__tokOpts = !!(o && o.serviceWorkerRegistration); return 'FAKE_TOKEN_' + 'x'.repeat(48); },
  onMessage: function(cb){ window.__onMsg = cb; }, deleteToken: async function(){ window.__deleted = true; return true; } }; }; })();`;

(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: REPO, stdio: 'ignore' });
  await sleep(800);
  const b = await chromium.launch();
  async function mk(opts = {}) {
    const ctx = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true, userAgent: opts.ua });
    const calls = [];
    await ctx.addInitScript((o) => {
      try {
        localStorage.setItem('hsh_remember_flag', '1');
        localStorage.setItem('hsh_session_user', JSON.stringify({ empId: 'A1', name: '測試員', role: 'admin', dept: '保全', shift: '早班' }));
        localStorage.setItem('hsh_auth_token', 'TOK-A1');
        if (!o.ask && !localStorage.getItem('tianying_push_ask_A1')) localStorage.setItem('tianying_push_ask_A1', JSON.stringify({ never: true }));   // 其他情境不要被詢問視窗擋住
      } catch (e) { }
      if (o.notif) {   // 控制 Notification 狀態（無頭瀏覽器預設是 denied）
        const N = function () { }; N.permission = localStorage.getItem('__perm') || o.notif;   // 授權結果要跨重新整理保留（真瀏覽器就是這樣）
        N.requestPermission = async () => { N.permission = o.grant === false ? 'denied' : 'granted'; localStorage.setItem('__perm', N.permission); return N.permission; };
        Object.defineProperty(window, 'Notification', { value: N, configurable: true, writable: true });
      }
      if (o.standalone) { const mm = window.matchMedia.bind(window); window.matchMedia = q => /standalone/.test(q) ? { matches: true, addListener() { }, removeListener() { }, addEventListener() { }, removeEventListener() { } } : mm(q); }
    }, { notif: opts.notif || 'default', grant: opts.grant, standalone: opts.standalone, ask: opts.ask });
    await ctx.route('**/*', async r => {
      const req = r.request(), u = req.url();
      if (u.startsWith('http://localhost')) {
        if (u.includes('firebase-messaging-compat.js') && !opts.realSdk) return r.fulfill({ status: 200, contentType: 'application/javascript', body: STUB_MESSAGING });
        return r.continue();
      }
      if (u.includes('script.google.com')) {
        const body = req.postData() || '';
        const m = /action=([A-Za-z]+)/.exec(body); const action = m && m[1];
        let data = {}; try { data = JSON.parse(decodeURIComponent((/data=([^&]*)/.exec(body) || [, '{}'])[1])); } catch (e) { }
        calls.push({ action, data });
        if (action === 'getMyNotices') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', rows: [{ id: 5, time: '2026/12/13 09:00:00', type: 'schedule', title: '班表異動：早班班表', body: '12/05 休假' }] }) });
        if (action === 'sendTestPush' && opts.testFail) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'err', code: 'NOCONF', msg: '後端還沒設定推播金鑰' }) });
        if (['registerPush', 'unregisterPush', 'sendTestPush'].includes(action)) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' });
        return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.__errs = errs;
    return { ctx, p, calls };
  }
  const openPanel = async p => { await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 }); await p.click('button[aria-label="我的通知"]'); await p.waitForSelector('.ty-notice-panel'); };
  const panelText = p => p.locator('.ty-notice-panel').innerText();
  const count = (calls, a) => calls.filter(c => c.action === a).length;

  // ── A. 可用的手機（Android Chrome）：開啟 → 測試 → 重開仍在 → 關閉 ──
  {
    const { ctx, p, calls } = await mk({ notif: 'default' });
    await openPanel(p);
    t('A1 未開啟時顯示「開啟手機通知」按鈕', (await panelText(p)).includes('開啟手機通知') && await p.locator('.ty-notice-panel button:has-text("開啟手機通知")').count() === 1);
    t('A2 面板仍顯示站內通知', (await panelText(p)).includes('班表異動：早班班表'));
    await p.click('.ty-notice-panel button:has-text("開啟手機通知")');
    t('A3 按下後註冊成功並顯示「已開啟」', await until(async () => (await panelText(p)).includes('手機通知已開啟')));
    const reg = calls.find(c => c.action === 'registerPush');
    t('A4 registerPush 帶登入通行證與裝置代碼', reg && reg.data.token === 'TOK-A1' && /^FAKE_TOKEN_/.test(reg.data.fcmToken));
    t('A5 取代碼時有帶 Service Worker', await p.evaluate(() => window.__tokOpts === true));
    t('A6 開啟後自動送出一則測試通知', await until(() => count(calls, 'sendTestPush') === 1));
    t('A7 Service Worker 真的啟用', await p.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active && r.active.scriptURL.endsWith('/firebase-messaging-sw.js'); }));
    t('A8 本機記下已開啟', await p.evaluate(() => localStorage.getItem('tianying_push_on_A1') === '1' && !!localStorage.getItem('tianying_push_tok_A1')));
    // APP 開著收到推播 → 重新讀站內通知
    const before = count(calls, 'getMyNotices');
    await p.evaluate(() => window.__onMsg({ notification: { title: 'x' } }));
    t('A9 前景收到推播 → 重新讀站內通知', await until(() => count(calls, 'getMyNotices') > before));
    // 重新整理後仍是已開啟，且一天內不重複註冊
    await p.reload(); await p.waitForSelector('.bottom-nav'); await p.click('button[aria-label="我的通知"]'); await p.waitForSelector('.ty-notice-panel');
    t('A10 重開後仍顯示已開啟', (await panelText(p)).includes('手機通知已開啟'));
    await sleep(500);
    t('A11 一天內不重複註冊', count(calls, 'registerPush') === 1);
    // 超過一天 → 靜默更新
    await p.evaluate(() => localStorage.setItem('tianying_push_at_A1', String(Date.now() - 25 * 3600 * 1000)));
    await p.reload(); await p.waitForSelector('.bottom-nav');
    t('A12 超過 20 小時 → 開 APP 時靜默更新', await until(() => count(calls, 'registerPush') === 2));
    // 傳測試通知按鈕
    await p.click('button[aria-label="我的通知"]'); await p.waitForSelector('.ty-notice-panel');
    await p.click('.ty-notice-panel button:has-text("傳測試通知給我")');
    t('A13 「傳測試通知」按鈕送出 sendTestPush', await until(() => count(calls, 'sendTestPush') === 2));
    // 關閉
    await p.click('.ty-notice-panel button:has-text("關閉")');
    t('A14 關閉 → 通知後端移除、畫面回到未開啟', await until(async () => count(calls, 'unregisterPush') === 1 && (await panelText(p)).includes('開啟手機通知') && !(await panelText(p)).includes('已開啟')));
    t('A15 關閉後本機旗標清掉', await p.evaluate(() => localStorage.getItem('tianying_push_on_A1') === null));
    // 手機寬度不溢出
    const ov = await p.evaluate(() => { const el = document.querySelector('.ty-notice-panel'); const r = el.getBoundingClientRect(); return { right: r.right, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; });
    t('A16 手機寬度不破版', ov.right <= 393 && ov.sw <= ov.cw);
    t('A17 無 JS 錯誤', p.__errs.length === 0); if (p.__errs.length) console.log(p.__errs);
    await ctx.close();
  }
  // ── B. 使用者拒絕允許 ──
  {
    const { ctx, p, calls } = await mk({ notif: 'default', grant: false });
    await openPanel(p);
    await p.click('.ty-notice-panel button:has-text("開啟手機通知")');
    t('B1 拒絕 → 顯示被封鎖說明、不註冊', await until(async () => (await panelText(p)).includes('被手機封鎖')) && count(calls, 'registerPush') === 0);
    await ctx.close();
  }
  // ── C. 已被封鎖 ──
  {
    const { ctx, p } = await mk({ notif: 'denied' });
    await openPanel(p);
    t('C1 已封鎖 → 顯示請到設定開啟', (await panelText(p)).includes('被手機封鎖') && await p.locator('.ty-notice-panel button:has-text("開啟手機通知")').count() === 0);
    await ctx.close();
  }
  // ── D. iPhone 沒加到主畫面 ／ 加到主畫面 ──
  {
    const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const a = await mk({ ua: IOS, notif: 'default' }); await openPanel(a.p);
    t('D1 iPhone 一般瀏覽器 → 提示先加入主畫面', (await panelText(a.p)).includes('加入主畫面') && await a.p.locator('.ty-notice-panel button:has-text("開啟手機通知")').count() === 0);
    await a.ctx.close();
    const c2 = await mk({ ua: IOS, notif: 'default', standalone: true }); await openPanel(c2.p);
    t('D2 iPhone 從主畫面開 → 可開啟', await c2.p.locator('.ty-notice-panel button:has-text("開啟手機通知")').count() === 1);
    await c2.ctx.close();
  }
  // ── E. 後端還沒設金鑰：測試失敗要講原因，不能假裝成功 ──
  {
    const { ctx, p, calls } = await mk({ notif: 'default', testFail: true });
    await openPanel(p);
    await p.click('.ty-notice-panel button:has-text("開啟手機通知")');
    t('E1 後端回錯誤 → 畫面講出原因', await until(async () => (await p.locator('body').innerText()).includes('後端還沒設定推播金鑰')));
    await ctx.close();
  }
  // ── F. 登出 → 通知後端先不要推到這支手機 ──
  {
    const { ctx, p, calls } = await mk({ notif: 'granted' });
    await p.addInitScript(() => { try { localStorage.setItem('tianying_push_on_A1', '1'); localStorage.setItem('tianying_push_tok_A1', 'FAKE_TOKEN_' + 'x'.repeat(48)); localStorage.setItem('tianying_push_at_A1', String(Date.now())); } catch (e) { } });
    await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 });
    await p.locator('.bottom-nav > *', { hasText: '帳號' }).first().click();
    const lo = p.locator('.logout-btn');
    if (await until(async () => (await lo.count()) > 0, 3000)) {
      await lo.first().click();
      t('F1 登出 → unregisterPush', await until(() => count(calls, 'unregisterPush') === 1));
      t('F2 登出不清本機旗標（下次登入自動接回）', await p.evaluate(() => localStorage.getItem('tianying_push_on_A1') === '1'));
    } else { t('F0 找得到登出按鈕', false); }
    await ctx.close();
  }
  // ── H. 登入後主動詢問 ──
  {
    const askBox = p => p.locator('[aria-label="開啟手機通知"][role=dialog]');
    const { ctx, p, calls } = await mk({ notif: 'default', ask: true });
    await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 });
    t('H1 登入幾秒後跳出詢問視窗', await until(async () => (await askBox(p).count()) === 1, 6000));
    t('H2 視窗不超出手機寬度', await p.evaluate(() => { const r = document.querySelector('[aria-label="開啟手機通知"][role=dialog]').getBoundingClientRect(); return r.left >= 0 && r.right <= 393; }));
    await p.click('[aria-label="開啟手機通知"] button:has-text("稍後再說")');
    t('H3 稍後再說 → 視窗關閉', await until(async () => (await askBox(p).count()) === 0));
    await p.reload(); await p.waitForSelector('.bottom-nav'); await sleep(3500);
    t('H4 3 天內不再問', (await askBox(p).count()) === 0);
    await p.evaluate(() => { const k = 'tianying_push_ask_A1'; const a = JSON.parse(localStorage.getItem(k)); a.at = Date.now() - 4 * 86400000; localStorage.setItem(k, JSON.stringify(a)); });
    await p.reload(); await p.waitForSelector('.bottom-nav');
    t('H5 超過 3 天會再問一次', await until(async () => (await askBox(p).count()) === 1, 6000));
    await p.click('[aria-label="開啟手機通知"] button:has-text("開啟手機通知")');
    t('H6 在視窗按開啟 → 註冊成功並關閉視窗', await until(async () => count(calls, 'registerPush') === 1 && (await askBox(p).count()) === 0));
    await p.reload(); await p.waitForSelector('.bottom-nav'); await sleep(3500);
    t('H7 已開啟的人不再被問', (await askBox(p).count()) === 0);
    await ctx.close();
    // 問滿 3 次就停
    const c2 = await mk({ notif: 'default', ask: true });
    await c2.p.addInitScript(() => { try { if (!localStorage.getItem('tianying_push_ask_A1')) localStorage.setItem('tianying_push_ask_A1', JSON.stringify({ count: 3, at: 1 })); } catch (e) { } });
    await c2.p.goto(BASE + 'index.html'); await c2.p.waitForSelector('.bottom-nav'); await sleep(3500);
    t('H8 已問滿 3 次 → 不再問', (await askBox(c2.p).count()) === 0);
    await c2.ctx.close();
    // 不用了
    const c3 = await mk({ notif: 'default', ask: true });
    await c3.p.goto(BASE + 'index.html'); await c3.p.waitForSelector('.bottom-nav');
    await until(async () => (await askBox(c3.p).count()) === 1, 6000);
    await c3.p.click('[aria-label="開啟手機通知"] button:has-text("不用了")');
    await c3.p.reload(); await c3.p.waitForSelector('.bottom-nav'); await sleep(3500);
    t('H9 按「不用了」→ 之後不再問，🔔面板仍可開啟', (await askBox(c3.p).count()) === 0);
    await c3.p.click('button[aria-label="我的通知"]'); await c3.p.waitForSelector('.ty-notice-panel');
    t('H10 🔔面板仍有開啟按鈕', await c3.p.locator('.ty-notice-panel button:has-text("開啟手機通知")').count() === 1);
    await c3.ctx.close();
    // 被封鎖／不支援不問
    const c4 = await mk({ notif: 'denied', ask: true });
    await c4.p.goto(BASE + 'index.html'); await c4.p.waitForSelector('.bottom-nav'); await sleep(3500);
    t('H11 已被封鎖 → 不問', (await askBox(c4.p).count()) === 0);
    await c4.ctx.close();
    // iPhone 沒加主畫面 → 問一次但是教學內容
    const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const c5 = await mk({ ua: IOS, notif: 'default', ask: true });
    await c5.p.goto(BASE + 'index.html'); await c5.p.waitForSelector('.bottom-nav');
    t('H12 iPhone 未加主畫面 → 跳教學視窗（沒有開啟按鈕）', await until(async () => (await askBox(c5.p).count()) === 1 && (await askBox(c5.p).innerText()).includes('加入主畫面') && (await askBox(c5.p).locator('button:has-text("開啟手機通知")').count()) === 0, 6000));
    await c5.ctx.close();
  }
  // ── G. 真的 SDK 檔案能載入（不連網路，只驗載入與 firebase.messaging 存在）──
  {
    const { ctx, p } = await mk({ notif: 'granted', realSdk: true });
    await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 });
    const ok = await p.evaluate(async () => { await window.tyLoadScript('vendor/firebase/firebase-app-compat.js', 'firebase'); await window.tyLoadScript('vendor/firebase/firebase-messaging-compat.js', null); return typeof firebase.messaging === 'function' && typeof firebase.initializeApp === 'function'; });
    t('G1 真實 Firebase SDK 載入、messaging 可用', ok);
    const sw = await p.evaluate(async () => { const r = await navigator.serviceWorker.register('firebase-messaging-sw.js'); await navigator.serviceWorker.ready; return !!r.active; });
    t('G2 真實 Service Worker（含 SDK importScripts）可註冊並啟用', sw);
    await ctx.close();
  }
  await b.close(); srv.kill();
  console.log(pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
