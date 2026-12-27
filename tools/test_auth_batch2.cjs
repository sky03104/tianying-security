// 資安修補第二批測試：各支 GAS 沒登入要擋、登入後放行、伺服器互打照常。用法：node tools/test_auth_batch2.cjs
const fs = require('fs'), vm = require('vm'), path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const out = x => ({ setMimeType() { return this; }, getContent: () => x });
const USERS = { boss: 'captain', lead: 'leader', emp: 'fulltime', adm: 'admin' };   // 通行證＝代號
function env(file) {
  const cache = {}, props = {}, calls = { verify: 0 };
  const sheet = { getDataRange: () => ({ getValues: () => [[]] }), getLastRow: () => 1, getLastColumn: () => 1,
    getRange: () => ({ getValues: () => [[]], getValue: () => '', setValue() {}, setValues() {} }), appendRow() {}, getName: () => 'x' };
  const ss = { getSheetByName: () => sheet, insertSheet: () => sheet, getSheets: () => [sheet] };
  const ctx = {
    console: { log() {}, error() {} }, Logger: { log() {} },
    ContentService: { createTextOutput: out, MimeType: { JSON: 'j' } },
    HtmlService: { createHtmlOutput: out },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
    SpreadsheetApp: { openById: () => ss, getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Taipei' },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, sleep() {}, getUuid: () => crypto.randomUUID(),
      computeDigest: (a, s) => [...crypto.createHash('sha256').update(s).digest()],
      base64EncodeWebSafe: x => Buffer.from(x).toString('base64url'),
      base64DecodeWebSafe: x => [...Buffer.from(x, 'base64url')],
      newBlob: b => ({ getDataAsString: () => Buffer.from(b).toString() }),
      computeHmacSha256Signature: (p, k) => [...crypto.createHmac('sha256', k).update(p).digest()],
      formatDate: () => '2026-12-27' },
    UrlFetchApp: { fetch(url, o) {
      const ok = b => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(b) });
      if (o && o.payload && o.payload.action === 'verifySession') {
        calls.verify++; const tk = JSON.parse(o.payload.data).token;
        return ok(USERS[tk] ? { status: 'ok', user: { empId: tk, name: tk, role: USERS[tk] } } : { status: 'err', code: 'INVALID' });
      }
      return ok({});
    } },
  };
  vm.createContext(ctx); vm.runInContext(read(file), ctx);
  const res = r => { try { return JSON.parse(r.getContent()); } catch (e) { return {}; } };
  return { ctx, props, calls,
    post: (body, parameter) => res(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) }, parameter: parameter || {} })),
    get: parameter => res(ctx.doGet({ parameter })) };
}
const denied = (r, code) => r.code === (code || 'INVALID');
const passed = r => !['INVALID', 'ROLE', 'SERVER'].includes(r.code);

let g = env('班表管理_後端_GAS_v2.13.gs');
g.ctx.getScheduleData_含快取 = () => out('{}');   // 定義在另一個 .gs 檔
t('班表讀取未登入擋下', denied(g.get({ action: 'getSchedule', shift: '早班' })));
t('班表讀取員工可', passed(g.get({ action: 'getSchedule', shift: '早班', token: 'emp' })));
t('班表寫入未登入擋下', denied(g.post({ action: 'deleteStaff' })));
t('班表寫入員工擋下', denied(g.post({ action: 'updateSchedule', token: 'emp' }), 'ROLE'));
t('班表寫入組長可', passed(g.post({ action: 'x', token: 'lead' })));
t('驗證結果有快取', (g.calls.verify = 0, g.get({ action: 'getSchedule', token: 'emp' }), g.calls.verify === 0));

for (const f of ['帶班交接_GAS.gs', '物流車輛統計_GAS.gs']) {
  g = env(f);
  t(f + ' 讀取未登入擋下', denied(g.get({ action: 'getAll' })));
  t(f + ' 寫入未登入擋下', denied(g.post('', { action: 'delete', id: '1' })));
  t(f + ' 員工可', passed(g.post('', { action: 'none', token: 'emp' })));
}
for (const f of ['哨表上傳_GAS_v6.gs', '哨表產生_GAS.gs']) {
  g = env(f);
  t(f + ' 未登入擋下', denied(g.post({ action: 'listPending', empId: 'boss' })));
  t(f + ' 員工擋下', denied(g.post({ action: 'listPending', token: 'emp' }), 'ROLE'));
  t(f + ' 組長可', passed(g.post({ action: 'none', empId: 'lead', token: 'lead' })));
}
g = env('航海日誌_GAS.gs');
t('踢人未登入擋下', denied(g.post({ action: 'forceLogout', targetEmpId: 'x', operatorEmpId: 'boss' })));
t('踢人員工擋下', denied(g.post({ action: 'forceLogout', targetEmpId: 'x', operatorEmpId: 'boss', token: 'emp' }), 'ROLE'));
t('踢人隊長可', g.post({ action: 'forceLogout', targetEmpId: 'x', operatorEmpId: 'fake', token: 'boss' }).status === 'ok' && JSON.parse(g.props.KICK_LIST).x > 0);
t('線上名單未登入擋下', denied(g.get({ mode: 'getActive' })));
t('踢除檢查免登入', passed(g.get({ mode: 'checkKick', empId: 'x' })));

g = env('天鷹AI助手_GAS.gs');
t('AI 未登入擋下', denied(g.post({ action: 'chat', message: 'hi' })));
t('AI 不信任前端自填角色', /權限|管理/.test(g.post({ action: 'saveConfig', role: 'admin', token: 'emp', rules: 'x' }).msg || '') && g.props.ADMIN_RULES === undefined && Object.keys(g.props).length === 0);

g = env('車牌辨識_後端_GAS.gs');
t('車牌未登入擋下', denied(g.post({ action: 'recognizePlate', imageBase64: 'x' })));
t('車牌白名單員工不能改', denied(g.post({ action: 'savePlateWhitelist', token: 'emp', list: [] }), 'ROLE'));
t('車牌一般功能員工可', passed(g.post({ action: 'none', token: 'emp' })));

// ── 主後端 ──
g = env('天鷹保全APP_後端_GAS.gs');
g.props.SESSION_SECRET = 's';
const c = g.ctx, sent = [];
const users = { E: 'fulltime', L: 'leader', C: 'captain', A: 'admin' };
c.verifyTokenCore_ = tk => users[tk] ? { empId: tk, name: tk, role: users[tk] } : null;
for (const n of ['getTodayPost', 'getTomorrowPost', 'previewTomorrowPost', 'pushTomorrowPost', 'notifyScheduleChange', 'notifyNewReport', 'monthScheduleReleased', 'writeSetting_'])
  c[n] = () => { sent.push(n); return c.jsonRes({ status: 'ok' }); };
const P = (action, extra) => g.post('', Object.assign({ action }, extra));
for (const a of ['saveAnnouncements', 'saveDirectives', 'setSettings', 'pushTomorrowPost']) t('主後端未登入擋下 ' + a, denied(P(a)));
t('員工不能發公告', denied(P('saveAnnouncements', { token: 'E' }), 'ROLE'));
t('組長可發公告', passed(P('saveAnnouncements', { token: 'L', data: '{"announcements":[]}' })));
t('隊長不能改工具權限', denied(P('setSettings', { token: 'C', data: '{"toolPerms":{}}' }), 'ROLE'));
t('隊長可改請假上限', passed(P('setSettings', { token: 'C', data: '{"leaveCapMorning":2}' })));
t('組長不能改請假上限', denied(P('setSettings', { token: 'L', data: '{"leaveCapMorning":2}' }), 'ROLE'));
t('管理員可改工具權限', passed(P('setSettings', { token: 'A', data: '{"toolPerms":{}}' })));
t('暗號未設定前通知照舊', passed(P('notifyNewReport')));
g.props.INTERNAL_SECRET = 'k';
t('設定暗號後沒帶擋下', denied(P('notifyScheduleChange')));
t('帶對暗號放行', passed(P('notifyScheduleChange', { secret: 'k' })) && passed(P('monthScheduleReleased', { secret: 'k' })));
t('帶錯暗號擋下', denied(P('notifyNewReport', { secret: 'z' })));
for (const a of ['getTodayPost', 'getTomorrowPost', 'previewTomorrowPost']) t('哨表未登入擋下 ' + a, denied(g.get({ action: a })));
t('哨表登入可看', passed(g.get({ action: 'getTodayPost', token: 'E' })));
const k = c.postPageUrl_().split('?k=')[1];
t('LINE 連結可看哨表', passed(g.get({ action: 'getTomorrowPost', k })));
t('連結竄改無效', denied(g.get({ action: 'getTomorrowPost', k: k.slice(0, -2) + '00' })));
const old = Buffer.from('post|1').toString('base64url') + '.' + c.signPayload_('post|1');
t('連結過期無效', denied(g.get({ action: 'getTomorrowPost', k: old })));
t('哨表連結不能當登入', denied(g.get({ action: 'getLeaveRequests', token: k })));
const hook = key => g.post({ destination: 'x', events: [] }, key === undefined ? {} : { key });
t('webhook 未設暗號照舊', c.handleLineWebhook_({ parameter: {}, postData: { contents: '{"events":[]}' } }).getContent().indexOf('invalid key') < 0);
g.props.LINE_WEBHOOK_KEY = 'w';
const wh = p => c.handleLineWebhook_({ parameter: p, postData: { contents: '{"events":[]}' } }).getContent();
t('webhook 沒帶暗號忽略', wh({}).includes('invalid key'));
t('webhook 帶對暗號', !wh({ key: 'w' }).includes('invalid key'));
console.log(`${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
