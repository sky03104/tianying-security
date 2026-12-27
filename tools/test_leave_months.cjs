// 請假「所有申請」月份按鈕測試：真的 index.html，GAS 用假的。用法：node tools/test_leave_months.cjs [截圖路徑]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const REPO = path.join(__dirname, '..') + '/', PORT = 8772, BASE = 'http://localhost:' + PORT + '/';
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = new Date(); const P = n => String(n).padStart(2, '0');
const ym = off => { const d = new Date(now.getFullYear(), now.getMonth() + off, 15); return d.getFullYear() + '-' + P(d.getMonth() + 1); };
const label = k => (k.slice(0, 4) === ym(0).slice(0, 4) ? '' : k.slice(0, 4) + '/') + Number(k.slice(5)) + '月';
const req = (id, name, dates, status) => ({ id, empId: 'E' + name, name, dept: '漢神巨蛋', type: '排休', dates, startDate: dates[0], endDate: dates[dates.length - 1], days: dates.length, reason: '', status, appliedAt: dates[0] });
const LIST = [
  req(1, '甲', [ym(-1) + '-05'], 'pending'),
  req(2, '乙', [ym(0) + '-10'], 'approved'),
  req(3, '丙', [ym(0) + '-28', ym(1) + '-01'], 'pending'),   // 跨月
  req(4, '丁', [ym(1) + '-12'], 'approved'),
];
(async () => {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: REPO, stdio: 'ignore' }); await sleep(800);
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 393, height: 800 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try {
    localStorage.setItem('hsh_remember_flag', '1');
    localStorage.setItem('hsh_session_user', JSON.stringify({ empId: 'A1', name: '測試員', role: 'admin', dept: '保全', shift: '早班' }));
    localStorage.setItem('hsh_auth_token', 'TOK');
    localStorage.setItem('tianying_push_ask_A1', JSON.stringify({ never: true }));
  } catch (e) { } });
  await ctx.route('**/*', async r => {
    const u = r.request().url();
    if (u.startsWith('http://localhost')) return r.continue();
    if (u.includes('getLeaveRequests')) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', list: LIST }) });
    if (u.includes('script.google.com')) return r.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok","rows":[]}' });
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + 'index.html'); await p.waitForSelector('.bottom-nav', { timeout: 15000 });
  await p.locator('.stat-card', { hasText: '請假' }).first().click();
  const bar = p.locator('.ty-leave-months'); await bar.waitFor({ timeout: 8000 });
  const btns = bar.locator('button'); const title = p.locator('text=📋 所有申請');
  const names = async () => (await p.locator('.ty-leave-months ~ div').allInnerTexts()).join('|');
  const texts = (await btns.allInnerTexts()).map(x => x.replace(/\s+/g, ''));
  t('1 按鈕：全部＋三個月', texts.length === 4 && texts[0] === '全部' && texts[1].startsWith(label(ym(-1))) && texts[2].startsWith(label(ym(0))) && texts[3].startsWith(label(ym(1))));
  t('2 待審數標在按鈕上', texts[1].includes('⏳1') && texts[2].includes('⏳1') && texts[3].includes('⏳1'));
  t('3 預設本月', (await btns.nth(2).getAttribute('aria-pressed')) === 'true' && (await title.innerText()).includes('2 筆'));
  let n = await names(); t('4 本月只有乙、丙', n.includes('乙') && n.includes('丙') && !n.includes('甲') && !n.includes('丁'));
  await btns.nth(3).click(); n = await names();
  t('5 下月有跨月的丙和丁', n.includes('丙') && n.includes('丁') && !n.includes('乙'));
  await btns.nth(0).click(); t('6 全部＝4 筆', (await title.innerText()).includes('4 筆'));
  await btns.nth(2).click(); await p.locator('input[type="date"]').last().fill(ym(-1) + '-05');
  n = await names(); t('7 查日期時跨月份找', n.includes('甲') && (await title.innerText()).includes('1 筆'));
  await btns.nth(3).click(); t('8 點月份會清掉日期', (await p.locator('input[type="date"]').last().inputValue()) === '' && (await title.innerText()).includes('2 筆'));
  t('9 手機寬度不溢出', await bar.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
  t('10 無頁面錯誤', errs.length === 0); if (errs.length) console.log(errs);
  if (process.argv[2]) { await btns.nth(2).click(); await bar.evaluate(el => el.scrollIntoView({ block: 'start' })); await p.evaluate(() => 0); await sleep(300); await p.screenshot({ path: process.argv[2] }); }
  await b.close(); srv.kill();
  console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
})();
