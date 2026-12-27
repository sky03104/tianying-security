// 前端：預設密碼強制改密碼、讀取帶通行證。用法：node tools/test_auth_client.cjs [截圖路徑]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const REPO = path.join(__dirname, '..') + '/', PORT = 8773;
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: REPO, stdio: 'ignore' }); await sleep(800);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true });
  const gets = [], logins = [];
  await ctx.route('**/*', async r => {
    const u = r.request().url(), body = r.request().postData() || '';
    if (u.startsWith('http://localhost')) return r.continue();
    let res = { status: 'ok', rows: [], list: [] };
    if (body.includes('name="action"\r\n\r\nlogin')) {
      const d = JSON.parse(body.split('name="data"\r\n\r\n')[1].split('\r\n')[0]); logins.push(d);
      res = d.newPw ? { status: 'ok', changed: true, token: 'TOK9', user: { empId: 'N1', name: '新人', role: 'leader', dept: 'd', shift: '早班' } }
        : { status: 'err', code: 'MUST_CHANGE', msg: '目前是預設密碼，請先設定新密碼' };
    } else if (u.includes('script.google.com')) gets.push(u);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(res) });
  });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:' + PORT + '/index.html'); await p.waitForSelector('.login-card input', { timeout: 15000 });
  const inp = p.locator('.login-card input'), go = p.locator('.login-card .btn-gold');
  await inp.nth(0).fill('N1'); await inp.nth(1).fill('123'); await go.click();
  await p.locator('text=再輸入一次新密碼').waitFor({ timeout: 5000 });
  t('1 跳出兩個新密碼欄', (await p.locator('.login-card input[type=password]').count()) === 3);
  if (process.argv[2]) await p.screenshot({ path: process.argv[2] });
  await inp.nth(2).fill('abcd'); await inp.nth(3).fill('abce'); await go.click(); await sleep(300);
  t('2 兩次不一致不送出', logins.length === 1);
  await inp.nth(3).fill('abcd'); await go.click(); await p.waitForSelector('.bottom-nav', { timeout: 8000 }); await sleep(800);
  t('3 送出新密碼', logins[1].newPw === 'abcd' && logins[1].pw === '123');
  const need = ['getUserDB', 'bootstrap'];
  t('4 讀取帶通行證', need.every(a => gets.some(u => u.includes('action=' + a) && u.includes('token=TOK9'))));
  t('5 無頁面錯誤', errs.length === 0); if (errs.length) console.log(errs);
  await b.close(); srv.kill();
  console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
})();
