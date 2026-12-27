// 讀寫權限後端測試：假試算表跑真的 GAS。用法：node tools/test_auth_gas.cjs
const fs = require('fs'), vm = require('vm'), path = require('path'), crypto = require('crypto');
const src = fs.readFileSync(path.join(__dirname, '..', '天鷹保全APP_後端_GAS.gs'), 'utf8');
const sheets = {}, cache = {}, props = { SESSION_SECRET: 'test' };
function sheet(rows) {
  const clean = v => (typeof v === 'string' ? v.replace(/^'/, '') : v);
  return { rows, appendRow: a => rows.push(a.map(clean)), getLastRow: () => rows.length, getLastColumn: () => rows[0].length,
    setFrozenRows() {}, setColumnWidth() {}, deleteRow: r => rows.splice(r - 1, 1), getDataRange: () => ({ getValues: () => rows.map(r => r.slice()) }),
    getRange(r, c, nr, nc) {
      if (typeof r === 'string') return { setNumberFormat() {} };
      nr = nr || 1; nc = nc || 1;
      const o = { getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rows[r - 1 + i] || [])[c - 1 + j] ?? '')),
        getValue: () => (rows[r - 1] || [])[c - 1] ?? '', setValue: v => { (rows[r - 1] = rows[r - 1] || [])[c - 1] = clean(v); return o; },
        setValues: v => v.forEach((a, i) => a.forEach((x, j) => { (rows[r - 1 + i] = rows[r - 1 + i] || [])[c - 1 + j] = clean(x); })),
        setBackground() { return o; }, setFontColor() { return o; }, setFontWeight() { return o; }, setNumberFormat() { return o; } };
      return o;
    } };
}
sheets['帳號管理'] = sheet([['工號', '姓名', '密碼', '角色', '單位', '狀態', '更新時間', '班別'],
  ['B1', '主管', 'bosspw', 'captain', 'd', 'active', '', '早班'],
  ['E1', '員工', 'emppw', 'fulltime', 'd', 'active', '', '晚班'],
  ['N1', '新人', '123', 'fulltime', 'd', 'active', '', '晚班']]);
sheets['請假申請'] = sheet([['ID', '工號', '姓名', '單位', '假別', '日期', '起', '訖', '天數', '原因', '狀態', '申請時間', '班別'],
  [1, 'B1', '主管', 'd', '事假', '2099-01-02', '2099-01-02', '2099-01-02', 1, '主管私事', 'pending', '', '早班']]);
sheets['LINE綁定'] = sheet([['工號', '姓名', 'userId', '時間', '狀態'], ['B1', '主管', 'Uboss', '', 'bound'], ['E1', '員工', 'Uemp', '', 'bound']]);
const ss = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = sheet([[]])) };
const out = t => ({ setMimeType() { return this; }, getContent: () => t });
const ctx = {
  console: { log() {}, error() {} }, Logger: { log() {} },
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush() {} },
  ContentService: { createTextOutput: out, MimeType: { JSON: 'j' } },
  LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  Utilities: {
    getUuid: () => crypto.randomUUID(),
    formatDate: (d, z, f) => f === 'yyyy' ? '2026' : f === 'M' ? '12' : '2026-12-27',
    base64EncodeWebSafe: x => Buffer.from(x).toString('base64url'),
    base64DecodeWebSafe: x => [...Buffer.from(x, 'base64url')],
    newBlob: b => ({ getDataAsString: () => Buffer.from(b).toString() }),
    computeHmacSha256Signature: (p, k) => [...crypto.createHmac('sha256', k).update(p).digest()],
  },
  UrlFetchApp: { fetch(url, o) {
    const ok = b => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(b) });
    if (url.includes('verify?access_token=good')) return ok({ client_id: '2010392723' });
    if (url.includes('verify?access_token=other')) return ok({ client_id: '999' });
    if (url.endsWith('/v2/profile')) return ok({ userId: 'Uemp' });
    return { getResponseCode: () => 400, getContentText: () => '{}' };
  }, fetchAll: () => [] },
};
vm.createContext(ctx); vm.runInContext(src, ctx);
ctx.notifyLeaveSubmitted_ = () => {}; ctx.notifyLeaveResult_ = () => {}; ctx.addNotices_ = () => {}; ctx.pushNoticeRows_ = () => ({ delivered: {} });
let pass = 0, fail = 0; const t = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const run = (fn, parameter) => JSON.parse(ctx[fn]({ parameter }).getContent());
const get = p => run('doGet', p), post = p => run('doPost', p);
const login = (empId, pw, newPw) => post({ action: 'login', data: JSON.stringify({ empId, pw, newPw }) });

for (const a of ['getUserDB', 'getApprovedUsers', 'getApplications', 'getLeaveRequests', 'getLineBindings', 'getLineBinding', 'bootstrap'])
  t('未登入擋下 ' + a, get({ action: a, empId: 'B1' }).code === 'INVALID');
const boss = login('B1', 'bosspw').token, emp = login('E1', 'emppw').token;
t('正常登入拿到通行證', boss && emp);
let r = get({ action: 'getUserDB', token: emp }); t('員工看得到名單', r.users.N1.name === '新人'); t('員工看不到預設密碼標記', !('isDefaultPw' in r.users.N1));
t('主管看得到預設密碼標記', get({ action: 'getUserDB', token: boss }).users.N1.isDefaultPw === true);
t('名單不含密碼', !JSON.stringify(r).includes('bosspw'));
t('員工看不到待審帳號', get({ action: 'getApplications', token: emp }).code === 'ROLE');
t('員工看不到他人請假原因', get({ action: 'getLeaveRequests', token: emp }).list[0].reason === '');
t('主管看得到原因', get({ action: 'getLeaveRequests', token: boss }).list[0].reason === '主管私事');
r = get({ action: 'bootstrap', token: emp }); t('員工 bootstrap 無待審帳號', r.status === 'ok' && r.applications.length === 0 && r.leaveRequests.length === 1);
t('員工不能看全部綁定', get({ action: 'getLineBindings', token: emp }).code === 'ROLE');
t('員工不能查別人綁定', get({ action: 'getLineBinding', empId: 'B1', token: emp }).code === 'ROLE');
t('員工查自己綁定', get({ action: 'getLineBinding', empId: 'E1', token: emp }).bound === true);
t('員工不能審假', post({ action: 'updateLeaveStatus', id: '1', decision: 'approved', token: emp }).code === 'ROLE');
t('冒充工號刪假無效', post({ action: 'deleteLeaveRequest', id: '1', operatorEmpId: 'B1' }).code === 'INVALID' && sheets['請假申請'].rows.length === 2);
t('冒充工號改假無效', post({ action: 'updateLeaveRequest', id: '1', operatorEmpId: 'B1', token: emp, type: '病假', dates: '["2099-01-03"]' }).code === 'ROLE');
t('主管可審假', post({ action: 'updateLeaveStatus', id: '1', decision: 'approved', token: boss }).status === 'ok');
const req = (empId) => JSON.stringify({ id: 2, empId, name: '亂填', type: '排休', dates: ['2099-02-01'], startDate: '2099-02-01', endDate: '2099-02-01', days: 1 });
t('未登入不能送假', post({ action: 'submitLeave', data: req('E1') }).code === 'INVALID');
t('不能替別人送假', post({ action: 'submitLeave', data: JSON.stringify(Object.assign(JSON.parse(req('B1')), { token: emp })) }).code === 'ROLE');
t('bindLine 路由已移除', post({ action: 'bindLine', data: JSON.stringify({ empId: 'B1', lineUserId: 'Uevil' }) }).status !== 'ok' && sheets['LINE綁定'].rows[1][2] === 'Uboss');
t('未登入不能解綁', post({ action: 'unbindLine', data: JSON.stringify({ empId: 'B1' }) }).code === 'INVALID');
t('不能替別人解綁', post({ action: 'unbindLine', data: JSON.stringify({ empId: 'B1', token: emp }) }).code === 'ROLE');
t('未登入不能產生驗證碼', post({ action: 'generateLineCode', data: JSON.stringify({ empId: 'B1' }) }).code === 'INVALID');
r = post({ action: 'generateLineCode', data: JSON.stringify({ empId: 'B1', token: emp }) });
t('驗證碼只算在自己工號', r.status === 'ok' && sheets['LINE驗證碼'].rows.filter(x => x.length && x[0] !== '工號').every(x => x[0] === 'E1'));
// LINE 請假
t('只報 userId 不給資料', get({ action: 'resolveEmp', userId: 'Uboss' }).bound === false);
t('別的 channel 的 token 不收', get({ action: 'resolveEmp', accessToken: 'other' }).bound === false);
r = get({ action: 'resolveEmp', accessToken: 'good', userId: 'Uboss' }); t('用 LINE 查到的身分', r.empId === 'E1' && !!r.leaveToken);
const lt = r.leaveToken;
t('請假通行證可查請假', get({ action: 'getLeaveRequests', leaveToken: lt }).status === 'ok');
t('請假通行證不能當登入用', get({ action: 'getUserDB', token: lt }).code === 'INVALID' && post({ action: 'updateLeaveStatus', id: '1', decision: 'rejected', token: lt }).code === 'INVALID');
r = post({ action: 'submitLeave', leaveToken: lt, data: req('E1') });
t('LINE 送假成功且姓名以帳號為準', r.status === 'ok' && sheets['請假申請'].rows[2][2] === '員工');
// 登入防護
t('不分工號不存在或密碼錯', login('ZZ', 'x').msg === login('B1', 'x').msg);
r = login('N1', '123'); t('預設密碼不發通行證', r.code === 'MUST_CHANGE' && !r.token);
t('新密碼太短或仍是預設', login('N1', '123', '12').code === 'MUST_CHANGE' && login('N1', '123', '123').code === 'MUST_CHANGE');
r = login('N1', '123', 'new4'); t('設新密碼後登入', r.changed === true && !!r.token && sheets['帳號管理'].rows[3][2] === 'new4');
t('新密碼可登入', login('N1', 'new4').status === 'ok');
for (let i = 0; i < 5; i++) login('E1', 'bad');
t('錯五次鎖住', login('E1', 'emppw').code === 'LOCKED'); t('不影響別人', login('B1', 'bosspw').status === 'ok');
console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
