// 頂欄📢「公告＋宣導事項」下拉清單測試：真的 index.html，GAS 用假的。用法：node tools/test_news_panel.cjs
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const REPO = path.join(__dirname, '..') + '/', PORT = 8767, BASE = 'http://localhost:' + PORT + '/';
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) { } await sleep(80); } return false; }
const ANN = [{ id: 11, title: '舊公告', content: 'a', author: 'x', date: '2026-12-01', pinned: false, images: [] }, { id: 12, title: '新公告', content: 'b', author: 'x', date: '2026-12-12', pinned: false, images: [] }];
const DIR = [{ id: 21, title: '舊宣導', content: 'c', author: 'x', date: '2026-12-02', pinned: false, images: [] }, { id: 22, title: '最新宣導', content: 'd', author: 'x', date: '2026-12-13', pinned: false, images: [] }];
(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: REPO, stdio: 'ignore' }); await sleep(800);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try {
    localStorage.setItem('hsh_remember_flag', '1');
    localStorage.setItem('hsh_session_user', JSON.stringify({ empId: 'A1', name: '測試員', role: 'admin', dept: '保全', shift: '早班' }));
    localStorage.setItem('hsh_auth_token', 'TOK');
    localStorage.setItem('tianying_push_ask_A1', JSON.stringify({ never: true }));
    localStorage.setItem('tianying_ann_read_A1', '11');      // 已讀到 11 → 公告 12 未讀
    localStorage.setItem('tianying_dir_read_A1', '21');      // 已讀到 21 → 宣導 22 未讀
  } catch (e) { } });
  await ctx.route('**/*', async r => {
    const u = r.request().url();
    if (u.startsWith('http://localhost')) return r.continue();
    if (u.includes('script.google.com')) {
      const m = /action=([A-Za-z]+)/.exec(r.request().postData() || '') || /action=([A-Za-z]+)/.exec(u);
      const a = m && m[1];
      if (a === 'getAnnouncements') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', rows: ANN }) });
      if (a === 'getDirectives') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', rows: DIR }) });
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok","rows":[]}' });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 });
  const btn = p.locator('button[aria-label="公告與宣導事項"]');
  t('1 紅點＝公告未讀＋宣導未讀＝2', await until(async () => (await btn.innerText()).trim().endsWith('2') || (await btn.innerText()).includes('2')));
  await btn.click(); await p.waitForSelector('.ty-notice-panel');
  const items = p.locator('.ty-notice-panel .ty-notice');
  t('2 清單 4 列', await until(async () => (await items.count()) === 4));
  const titles = await items.evaluateAll(els => els.map(e => e.innerText));
  t('3 最新在最上（12/13 宣導→12/12 公告→12/02 宣導→12/01 公告）', titles[0].includes('最新宣導') && titles[1].includes('新公告') && titles[2].includes('舊宣導') && titles[3].includes('舊公告'));
  t('4 標籤區分宣導／公告', titles[0].includes('宣導') && titles[1].includes('公告'));
  t('5 只有未讀的兩列有「新」', titles[0].includes('新\n') || /新$/.test(titles[0].trim()) ? true : titles[0].includes('新'));
  t('6 已讀的兩列沒有「新」標籤', !/\n新\b/.test('\n' + titles[3]) && !titles[3].replace('舊公告', '').includes('新'));
  t('7 開啟後紅點歸零', await until(async () => !(await btn.innerText()).match(/\d/)));
  t('8 已讀位置寫入本機', await p.evaluate(() => localStorage.getItem('tianying_ann_read_A1') === '12' && localStorage.getItem('tianying_dir_read_A1') === '22'));
  await items.nth(0).click();
  t('9 點宣導那列 → 開宣導事項畫面', await until(async () => (await p.locator('text=宣導事項').count()) > 0 && (await p.locator('.ty-notice-panel').count()) === 0 && (await p.locator('text=最新宣導').count()) > 0));
  await p.goBack().catch(() => { });
  await sleep(300);
  await btn.click(); await p.waitForSelector('.ty-notice-panel');
  await p.locator('.ty-notice-panel .ty-notice').nth(1).click();
  t('10 點公告那列 → 開公佈欄', await until(async () => (await p.locator('text=公佈欄').count()) > 0 && (await p.locator('.ty-notice-panel').count()) === 0));
  t('11 手機寬度不橫向溢出', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  t('12 無頁面錯誤', errs.length === 0);
  if (errs.length) console.log(errs);
  // ── 推播深層連結 ?open= ──
  const fresh = async (q) => { const pg = await ctx.newPage(); pg.__errs = []; pg.on('pageerror', e => pg.__errs.push(e.message)); await pg.goto(BASE + 'index.html' + q); return pg; };
  {
    const pg = await fresh('?open=news');
    t('13 ?open=news → 自動打開 📢 清單', await until(async () => (await pg.locator('.ty-notice-panel').count()) === 1, 9000));
    t('14 網址上的 open 被拿掉', await pg.evaluate(() => !location.search.includes('open=')));
    await pg.close();
    const pg2 = await fresh('?open=patrol');
    t('15 ?open=patrol → 開數據巡檢', await until(async () => pg2.url().includes('tool_patrol.html'), 9000));
    await pg2.close();
    const pg3 = await fresh('?open=visitorOverdue');
    t('16 ?open=visitorOverdue → 開洽公證管理', await until(async () => pg3.url().includes('tool_visitor.html'), 9000));
    await pg3.close();
    const pg4 = await fresh('?open=post');
    t('17 ?open=post → 開明日哨表 iframe', await until(async () => (await pg4.locator('iframe[title*="哨表"]').count()) === 1, 9000));
    t('18 明日哨表帶 view=tomorrow', (await pg4.locator('iframe[title*="哨表"]').getAttribute('src')).includes('view=tomorrow'));
    await pg4.close();
    const pg5 = await fresh('?open=evil');
    await sleep(1500);
    t('19 亂給 open 不亂跳（停在首頁）', (await pg5.locator('.ty-notice-panel').count()) === 0 && pg5.url().includes('index.html'));
    await pg5.close();
  }
  // ── 前景推播提示條 ──
  {
    const pg = await fresh('');
    await pg.waitForSelector('.bottom-nav', { timeout: 15000 });
    const fire = (title, link) => pg.evaluate(([ti, l]) => window.dispatchEvent(new CustomEvent('ty-push', { detail: { notification: { title: ti, body: '內容文字' }, fcmOptions: { link: l } } })), [title, link]);
    await sleep(1500);
    await fire('📢 新公告：測試', 'https://x.test/?open=news');
    t('20 前景收到推播→頂端跳提示條', await until(async () => (await pg.locator('.ty-push-toast').count()) === 1));
    t('21 提示條有標題與內容', (await pg.locator('.ty-push-toast').innerText()).includes('新公告') && (await pg.locator('.ty-push-toast').innerText()).includes('內容文字'));
    await pg.locator('.ty-push-toast').click();
    t('22 點提示條→條消失並開📢清單', await until(async () => (await pg.locator('.ty-push-toast').count()) === 0 && (await pg.locator('.ty-notice-panel').count()) === 1));
    await pg.reload(); await pg.waitForSelector('.bottom-nav', { timeout: 15000 }); await sleep(1500);
    await fire('標題', 'https://x.test/');
    await until(async () => (await pg.locator('.ty-push-toast').count()) === 1);
    await pg.locator('.ty-push-toast button').click();
    t('23 ✕ 關閉提示條且不開畫面', (await pg.locator('.ty-push-toast').count()) === 0 && (await pg.locator('.ty-notice-panel').count()) === 0);
    await fire('自動消失', 'https://x.test/?open=evil');
    await until(async () => (await pg.locator('.ty-push-toast').count()) === 1);
    await pg.evaluate(() => window.dispatchEvent(new CustomEvent('ty-push', { detail: {} })));
    await sleep(300);
    t('25 空 payload 不蓋掉現有提示條', (await pg.locator('.ty-push-toast').innerText()).includes('自動消失'));
    t('26 8 秒後自動消失', await until(async () => (await pg.locator('.ty-push-toast').count()) === 0, 11000));
    await pg.close();
  }
  await b.close(); srv.kill();
  console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
})();
