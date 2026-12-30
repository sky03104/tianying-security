// 車牌辨識逾時與手動補登測試（假後端不回應）。用法：node tools/test_signin_timeout.cjs
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const srv = http.createServer((q, r) => {
  let f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  fs.readFile(f, (e, d) => {
    if (e) { r.statusCode = 404; return r.end(); }
    if (f.endsWith('tool_signin.html')) d = String(d).replace('OCR_TIMEOUT_MS=45000', 'OCR_TIMEOUT_MS=1500');
    r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html;charset=utf-8'); r.end(d);
  });
}).listen(8791);
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
(async () => {
  const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 360, height: 800 } }), errs = [], sent = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.route('**/*', rt => {
    const u = rt.request().url();
    if (u.includes('script.google.com')) {
      const body = JSON.parse(rt.request().postData() || '{}'); sent.push(body.action);
      if (body.action === 'recognizePlate') return;   // 不回應
      return rt.fulfill({ contentType: 'application/json', body: '{"success":true,"list":[]}' });
    }
    return u.startsWith('http://localhost') ? rt.continue() : rt.abort();
  });
  await p.goto('http://localhost:8791/tool_signin.html?empId=A1');
  await p.evaluate(() => openCam('moto'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const shoot = () => p.setInputFiles('#camInp', { name: 'a.png', mimeType: 'image/png', buffer: png });
  await shoot(); await p.waitForTimeout(3000);
  const shown = () => p.evaluate(() => document.getElementById('errCard').classList.contains('show'));
  t('逾時後出現失敗卡', await shown());
  t('有說明原因', (await p.textContent('#errDebug')).includes('沒有回應'));
  await p.fill('#errPlate', 'ABC-1234'); await p.evaluate(() => sendManual()); await p.waitForTimeout(500);
  t('手動登記有送出', sent.includes('vehicleReg'));
  t('失敗卡不會再跳出來', !(await shown()) && await p.evaluate(() => jobQueue.length === 0));
  await shoot(); await shoot(); await p.waitForTimeout(3000);
  await p.fill('#errPlate', 'ABC-1111'); await p.evaluate(() => sendManual()); await p.waitForTimeout(500);
  t('換下一張', await shown() && await p.evaluate(() => jobQueue.length === 1));
  await shoot(); await p.waitForTimeout(100);
  await p.evaluate(() => showManualEntry()); await p.fill('#errPlate', 'ABC-2222'); await p.evaluate(() => sendManual());
  t('主動手動輸入不會丟掉排隊的照片', await p.evaluate(() => jobQueue.length === 2));
  await p.fill('#errPlate', '').catch(() => {});
  t('沒有腳本錯誤', !errs.length); if (errs.length) console.log(errs);
  console.log(pass + '/' + (pass + fail)); await b.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
