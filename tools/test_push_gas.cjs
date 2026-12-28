// 手機推播（FCM）後端測試：假試算表＋假 Google 推播服務，跑註冊／發送／失效清理／LINE 退回
// 用法：node tools/test_push_gas.cjs
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '天鷹保全APP_後端_GAS.gs'), 'utf8');

function makeSheet(name) {
  const rows = [];
  const sh = { name, rows,
    appendRow(a) { rows.push(a.map(v => (typeof v === 'string' ? v.replace(/^'/, '') : v))); },
    getLastRow() { return rows.length; },
    setFrozenRows() {},
    deleteRow(r) { rows.splice(r - 1, 1); },
    getRange(r, c, nr, nc) {
      if (typeof r === 'string') return { setNumberFormat() {} };
      nr = nr || 1; nc = nc || 1;
      return {
        getValues: () => rows.slice(r - 1, r - 1 + nr).map(x => { const o = []; for (let i = 0; i < nc; i++) o.push(x[c - 1 + i] === undefined ? '' : x[c - 1 + i]); return o; }),
        setValues: v => { v.forEach((rowv, i) => { rows[r - 1 + i] = rows[r - 1 + i] || []; rowv.forEach((x, j) => { rows[r - 1 + i][c - 1 + j] = (typeof x === 'string' ? x.replace(/^'/, '') : x); }); }); },   // 真的試算表會吃掉開頭的單引號
        setValue: v => { rows[r - 1] = rows[r - 1] || []; rows[r - 1][c - 1] = v; },
        setBackground() { return this; }, setFontColor() { return this; }, setFontWeight() { return this; }, setNumberFormat() { return this; }
      };
    } };
  return sh;
}

function build() {
  const sheets = {};
  const ssObj = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = makeSheet(n)) };
  const props = {}, cache = {}, sentToFcm = [], oauthCalls = [], lineCalls = [], groupCalls = [], settings = {};
  const state = { fcmMode: 'ok', failFetchAll: false, oauthFail: false, got401Once: false };
  const ctx = {
    console: { log() {}, error() {} }, Logger: { log() {} },
    Utilities: {
      formatDate: () => '2026/12/13 10:00:00',
      base64EncodeWebSafe: (x) => Buffer.from(typeof x === 'string' ? x : Buffer.from(x)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      computeRsaSha256Signature: () => Buffer.from('fake-signature-bytes'),
      Charset: { UTF_8: 'UTF-8' }, sleep() {}
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    UrlFetchApp: {
      fetch(url, opt) {
        oauthCalls.push({ url, opt });
        if (state.oauthFail) return { getResponseCode: () => 400, getContentText: () => '{"error":"invalid_grant"}' };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ access_token: 'AT-' + oauthCalls.length }) };
      },
      fetchAll(reqs) {
        if (state.failFetchAll) throw new Error('network down');
        return reqs.map(r => {
          const m = JSON.parse(r.payload).message; sentToFcm.push({ auth: r.headers.Authorization, m });
          if (state.fcmMode === '401once' && !state.got401Once) { state.got401Once = true; return { getResponseCode: () => 401, getContentText: () => 'unauth' }; }
          if (state.fcmMode === 'dead' && m.token.startsWith('dead')) return { getResponseCode: () => 404, getContentText: () => '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}' };
          if (state.fcmMode === '500') return { getResponseCode: () => 500, getContentText: () => 'oops' };
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        });
      }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  // 覆蓋外部相依
  const tokens = { tkA: { empId: '101', name: '甲' }, tkB: { empId: '102', name: '乙' }, tkC: { empId: '103', name: '丙' } };
  ctx.ss_ = () => ssObj;
  ctx.jsonRes = o => o;
  ctx.verifyTokenCore_ = t => tokens[t] || null;
  ctx.readSettingStr_ = (k, d) => (settings[k] !== undefined ? settings[k] : d);
  ctx.getTaipeiToday_ = () => ({ month: 12, day: 13 });
  const notices = [];
  ctx.addNotices_ = rows => { rows.forEach(r => notices.push(r)); return rows.length; };
  const emp = { '甲': '101', '乙': '102', '丙': '103' };
  ctx.getEmpInfoByName_ = n => (emp[n] ? { empId: emp[n], name: n } : null);
  ctx.getLineUserIdByEmpId_ = id => 'U' + id;
  ctx.pushLineMessage_ = (u, t) => { lineCalls.push(u); return 200; };
  ctx.pushTextToGroup_ = (g, t) => { groupCalls.push(g); return 200; };
  settings.tomorrowPostGroupId = 'G1';
  ctx.scheduleChangeLines_ = days => days.map(d => d.day + '日 ' + d.code);
  return { ctx, sheets, props, cache, sentToFcm, oauthCalls, lineCalls, groupCalls, settings, state, notices };
}
const SA = JSON.stringify({ client_email: 'sa@tianying-security.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nXX\n-----END PRIVATE KEY-----\n', project_id: 'tianying-security' });
const ev = o => ({ parameter: { data: JSON.stringify(o) } });
const TK = n => 'T'.repeat(30) + n; // 假裝置代碼

let pass = 0, fail = 0;
function ok(name, c) { if (c) pass++; else { fail++; console.log('FAIL', name); } }

// ── 註冊／取消 ──
{
  const t = build(), c = t.ctx;
  ok('註冊 未登入', c.registerPush(ev({ token: 'bad', fcmToken: TK(1) })).code === 'INVALID');
  ok('註冊 代碼太短', c.registerPush(ev({ token: 'tkA', fcmToken: 'short' })).status === 'err');
  ok('註冊 含空白', c.registerPush(ev({ token: 'tkA', fcmToken: 'a b'.padEnd(30, 'x') })).status === 'err');
  ok('註冊 成功', c.registerPush(ev({ token: 'tkA', fcmToken: TK(1), ua: 'iPhone' })).status === 'ok');
  const sh = t.sheets['推播裝置'];
  ok('自動建分頁＋一列資料', sh && sh.rows.length === 2 && sh.rows[1][1] === '101' && sh.rows[1][0] === 1);
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  ok('同代碼重複註冊不增列', sh.rows.length === 2);
  c.registerPush(ev({ token: 'tkB', fcmToken: TK(1) }));
  ok('同支手機換人登入 → 改歸屬', sh.rows.length === 2 && sh.rows[1][1] === '102');
  ok('別人不能移除我的裝置', (c.unregisterPush(ev({ token: 'tkA', fcmToken: TK(1) })), sh.rows.length === 2));
  ok('本人移除', (c.unregisterPush(ev({ token: 'tkB', fcmToken: TK(1) })), sh.rows.length === 1));
  ok('移除不存在的代碼不報錯', c.unregisterPush(ev({ token: 'tkB', fcmToken: TK(99) })).status === 'ok');
  for (let i = 1; i <= 7; i++) c.registerPush(ev({ token: 'tkA', fcmToken: TK(10 + i) }));
  const mine = sh.rows.slice(1).filter(r => r[1] === '101');
  ok('每人最多 5 支、刪最舊', mine.length === 5 && !mine.some(r => r[3] === TK(11)) && mine.some(r => r[3] === TK(17)));
  ok('ID 為純數字流水', sh.rows.slice(1).every(r => Number.isInteger(r[0])));
}

// ── 發送：沒金鑰 → 一律「沒送到」 ──
{
  const t = build(), c = t.ctx;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  const r = c.pushNoticeRows_([{ empId: '101', title: 't', body: 'b' }]);
  ok('沒金鑰 configured=false', r.configured === false && !r.delivered['101'] && t.sentToFcm.length === 0);
  ok('沒金鑰 sendTestPush → NOCONF', c.sendTestPush(ev({ token: 'tkA' })).code === 'NOCONF');
}
// ── 發送：有金鑰 ──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(2) }));
  c.registerPush(ev({ token: 'tkB', fcmToken: TK(3) }));
  const r = c.pushNoticeRows_([{ empId: '101', title: '班表異動', body: '12/05 休假' }]);
  ok('個人：兩支手機都送、delivered', r.delivered['101'] === true && r.sent === 2 && t.sentToFcm.length === 2);
  ok('不會送給別人', t.sentToFcm.every(x => [TK(1), TK(2)].includes(x.m.token)));
  const m = t.sentToFcm[0].m;
  ok('訊息格式（標題/內文/連結/圖示）', m.notification.title === '班表異動' && m.webpush.fcm_options.link.includes('sky03104.github.io') && m.webpush.notification.icon.endsWith('icon.png'));
  ok('Authorization 帶存取權杖', t.sentToFcm[0].auth === 'Bearer AT-1');
  const oa = t.oauthCalls[0], parts = oa.opt.payload.assertion.split('.');
  const head = JSON.parse(Buffer.from(parts[0], 'base64').toString()), claim = JSON.parse(Buffer.from(parts[1], 'base64').toString());
  ok('JWT 三段且無 = 補位', parts.length === 3 && !oa.opt.payload.assertion.includes('=') && head.alg === 'RS256');
  ok('JWT 內容', claim.iss.startsWith('sa@') && claim.scope === 'https://www.googleapis.com/auth/firebase.messaging' && claim.aud === 'https://oauth2.googleapis.com/token' && claim.exp - claim.iat === 3600);
  ok('JWT 的 grant_type', oa.opt.payload.grant_type === 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  c.pushNoticeRows_([{ empId: '102', title: 'x', body: 'y' }]);
  ok('存取權杖有快取（不重複換）', t.oauthCalls.length === 1);
  const rAll = c.pushNoticeRows_([{ empId: 'ALL', title: '全員', body: 'z' }]);
  ok('ALL：送給所有裝置', rAll.sent === 3 && rAll.delivered.ALL === true);
  const rNone = c.pushNoticeRows_([{ empId: '999', title: 'x', body: 'y' }]);
  ok('沒裝置的人 → 沒送到', !rNone.delivered['999']);
  const longBody = 'x'.repeat(500);
  t.sentToFcm.length = 0; c.pushNoticeRows_([{ empId: '101', title: 'T'.repeat(100), body: longBody }]);
  ok('內文截斷 180、標題 60', t.sentToFcm[0].m.notification.body.length === 180 && t.sentToFcm[0].m.notification.title.length === 60);
  ok('sendTestPush 成功', c.sendTestPush(ev({ token: 'tkA' })).status === 'ok');
  ok('sendTestPush 沒裝置 → NODEVICE', c.sendTestPush(ev({ token: 'tkC' })).code === 'NODEVICE');
}
// ── 失效代碼清理／重試／錯誤吞掉 ──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: 'dead' + 'D'.repeat(30) }));
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(2) }));
  t.state.fcmMode = 'dead';
  const r = c.pushNoticeRows_([{ empId: '101', title: 'a', body: 'b' }]);
  const left = t.sheets['推播裝置'].rows.slice(1).map(x => x[3]);
  ok('失效代碼被刪、好的留下', left.length === 1 && left[0] === TK(2) && r.delivered['101'] === true);
}
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  t.state.fcmMode = '401once';
  const r = c.pushNoticeRows_([{ empId: '101', title: 'a', body: 'b' }]);
  ok('401 → 換新權杖重送成功', r.delivered['101'] === true && t.oauthCalls.length === 2 && t.sentToFcm[1].auth === 'Bearer AT-2');
}
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  t.state.fcmMode = '500';
  const r = c.pushNoticeRows_([{ empId: '101', title: 'a', body: 'b' }]);
  ok('伺服器錯誤 → 沒送到、裝置保留', !r.delivered['101'] && t.sheets['推播裝置'].rows.length === 2);
  t.state.fcmMode = 'ok'; t.state.failFetchAll = true;
  ok('網路掛掉不丟例外', (c.pushNoticeRows_([{ empId: '101', title: 'a', body: 'b' }]), true));
  t.state.failFetchAll = false; t.state.oauthFail = true; delete t.cache.fcm_at;
  const r3 = c.pushNoticeRows_([{ empId: '101', title: 'a', body: 'b' }]);
  ok('金鑰被拒 → 吞掉、沒送到', !r3.delivered['101']);
}
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = '{壞掉的json';
  ok('金鑰格式壞掉 → 當沒設定', c.pushNoticeRows_([{ empId: '1', title: 'a', body: 'b' }]).configured === false);
  t.props.FCM_SERVICE_ACCOUNT = JSON.stringify({ client_email: 'x' });
  ok('金鑰缺欄位 → 當沒設定', c.pushNoticeRows_([{ empId: '1', title: 'a', body: 'b' }]).configured === false);
}
// ── 班表異動：手機優先、沒收到退回 LINE ──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));      // 甲有手機；乙沒有
  const dA = { name: '甲', shiftType: 'early', days: [{ day: 5, code: 'A' }] };
  const dB = { name: '乙', shiftType: 'early', days: [{ day: 6, code: 'A' }] };
  c.SCHEDULE_SHEETS_ = c.SCHEDULE_SHEETS_ || {};
  const r1 = c.notifyScheduleChangeAction_(ev(dA));
  ok('單筆：有手機 → 不發 LINE', r1.appPushed === 1 && t.lineCalls.length === 0);
  const r2 = c.notifyScheduleChangeAction_(ev(dB));
  ok('單筆：沒手機 → 退回 LINE', r2.pushed === 1 && t.lineCalls.join() === 'U102');
  t.lineCalls.length = 0;
  const rb = c.notifyScheduleChangeBatchAction_(ev([dA, dB]));
  ok('批次：只對沒收到的人發 LINE', rb.appPushed === 1 && rb.pushed === 1 && t.lineCalls.join() === 'U102');
  // 沒金鑰＝行為跟以前一樣
  const t2 = build(); t2.ctx.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  t2.ctx.notifyScheduleChangeBatchAction_(ev([dA, dB]));
  ok('沒金鑰：批次兩人都發 LINE（跟舊行為相同）', t2.lineCalls.join() === 'U101,U102');
}
// ── 大量異動／班表發佈（群組） ──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  c.registerPush(ev({ token: 'tkB', fcmToken: TK(2) }));
  const items = [{ name: '甲', shiftType: 'early', days: [{ day: 1, code: 'A' }] }, { name: '乙', shiftType: 'early', days: [{ day: 2, code: 'A' }] }];
  const r = c.notifyScheduleChangeBulkAction_(ev({ shiftType: 'early', count: 2, items }));
  ok('大量：個人各一則、不重複推全員', r.appPushed === 2 && t.sentToFcm.length === 2);
  ok('大量：預設不發 LINE 群組（已停用）', t.groupCalls.length === 0 && r.lineSkipped === true);
  t.settings.scheduleGroupLine = '1';
  c.notifyScheduleChangeBulkAction_(ev({ shiftType: 'early', count: 2, items }));
  ok('大量：scheduleGroupLine=1 才恢復 LINE 群組', t.groupCalls.length === 1);
  t.settings.scheduleGroupLine = ''; t.groupCalls.length = 0; t.sentToFcm.length = 0;
  const r3 = c.notifyScheduleChangeBulkAction_(ev({ shiftType: 'early', count: 9 }));   // 舊版沒帶明細 → 推全員
  ok('大量：沒明細 → 推全員一則給所有裝置', r3.appPushed === 2);
  t.sentToFcm.length = 0;
  const r4 = c.monthScheduleReleasedAction_(ev({ shiftType: 'early', ym: '2026-12' }));
  ok('班表發佈：全員推播、LINE 群組預設停用', r4.appPushed === 2 && t.groupCalls.length === 0 && r4.lineSkipped === true);
  t.settings.scheduleGroupLine = '1';
  c.monthScheduleReleasedAction_(ev({ shiftType: 'early', ym: '2026-12' }));
  ok('班表發佈：scheduleGroupLine=1 恢復群組', t.groupCalls.length === 1);
}
// ── 請假／事故／表揚：手機推播優先、沒收到退回 LINE ──
{
  const mk = (withKey) => {
    const t = build(), c = t.ctx; if (withKey) t.props.FCM_SERVICE_ACCOUNT = SA;
    t.flexCalls = [];
    c.pushLineFlex_ = (u) => { t.flexCalls.push(u); return 200; };
    c.getShiftLeaveSupervisors_ = () => [{ empId: '101' }, { empId: '102' }];
    c.buildLeaveApprovalFlex_ = () => ({}); c.buildLeaveResultFlex_ = () => ({});
    c.buildNotifyCardFlex_ = () => ({});
    c.getExecutivesAndAdmins_ = () => [{ empId: '101' }, { empId: '102' }];
    return t;
  };
  // 請假送出：101 有手機、102 沒有
  let t = mk(true); t.ctx.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  t.ctx.notifyLeaveSubmitted_({ name: '丙', shift: '早班', type: '特休', startDate: '2026-12-20', days: 1 });
  ok('請假送出：有手機的主管不發 LINE、沒手機的退回 LINE', t.flexCalls.join() === 'U102' && t.sentToFcm.length === 1);
  ok('請假送出：站內通知仍各寫一筆', t.notices.filter(n => n.type === 'leaveNew').length === 2);
  t = mk(false);
  t.ctx.notifyLeaveSubmitted_({ name: '丙', shift: '早班', type: '特休', startDate: '2026-12-20', days: 1 });
  ok('請假送出：沒設金鑰＝兩人都發 LINE（舊行為）', t.flexCalls.join() === 'U101,U102');
  // 審核結果
  t = mk(true); t.ctx.registerPush(ev({ token: 'tkA', fcmToken: TK(1) }));
  t.ctx.notifyLeaveResult_({ empId: '101', type: '特休', startDate: '2026-12-20' }, 'approved');
  ok('請假結果：申請人有手機 → 不發 LINE', t.flexCalls.length === 0 && t.sentToFcm.length === 1);
  t.ctx.notifyLeaveResult_({ empId: '102', type: '特休', startDate: '2026-12-20' }, 'rejected');
  ok('請假結果：申請人沒手機 → 退回 LINE', t.flexCalls.join() === 'U102');
  // 事故報告
  t = mk(true); t.ctx.registerPush(ev({ token: 'tkB', fcmToken: TK(2) }));
  const r1 = t.ctx.notifyNewReportAction_(ev({ location: 'B1', category: '竊盜', date: '12/13', time: '10:00', name: '秘密姓名', empId: '103' }));
  ok('事故報告：有手機的不發 LINE、其餘退回', r1.appPushed === 1 && r1.pushed === 1 && t.flexCalls.join() === 'U101');
  ok('事故報告：推播內容不含回報人姓名', !JSON.stringify(t.sentToFcm).includes('秘密姓名') && !JSON.stringify(t.notices).includes('秘密姓名'));
  t = mk(false);
  const r2 = t.ctx.notifyNewReportAction_(ev({ location: 'B1', category: '竊盜' }));
  ok('事故報告：沒金鑰＝全部 LINE', r2.pushed === 2 && r2.appPushed === 0);
  // 表揚／反應
  t = mk(true); t.ctx.registerPush(ev({ token: 'tkA', fcmToken: TK(1) })); t.ctx.registerPush(ev({ token: 'tkB', fcmToken: TK(2) }));
  const r3 = t.ctx.notifyNewFeedbackAction_(ev({ type: 'report', target: '被檢舉者甲甲', category: '態度', date: '12/13' }));
  ok('反應：兩位主管都收到手機通知、不發 LINE', r3.appPushed === 2 && r3.pushed === 0 && t.flexCalls.length === 0);
  ok('反應：推播不含對象姓名', !JSON.stringify(t.sentToFcm).includes('被檢舉者甲甲') && !JSON.stringify(t.notices).includes('被檢舉者甲甲'));
}
// ── 巡檢／洽公證逾期／公告／明日哨點提醒 ──
{
  const mk = () => { const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
    c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) })); c.registerPush(ev({ token: 'tkB', fcmToken: TK(2) })); c.registerPush(ev({ token: 'tkC', fcmToken: TK(3) }));
    t.sentToFcm.length = 0; return t; };
  // 巡檢：只推組長以上三種角色
  let t = mk(); t.props.PATROL_SECRET = 's3';
  const users = [['101','甲','', 'leader','', 'active'], ['102','乙','', 'fulltime','', 'active'], ['103','丙','', 'captain','', 'active']];
  t.ctx.getUserDbSheet_ = () => ({ getDataRange: () => ({ getValues: () => [['工號']].concat(users) }) });
  let r = t.ctx.addPatrolNoticesAction_({ parameter: { data: JSON.stringify({ secret: 's3', title: '🔴 打烊0筆', body: 'x' }) } });
  ok('巡檢：寫站內通知並推給組長與隊長', r.count === 2 && r.appPushed === 2 && t.sentToFcm.length === 2);
  ok('巡檢：類型預設 patrol', t.notices.every(n => n.type === 'patrol'));
  r = t.ctx.addPatrolNoticesAction_({ parameter: { data: JSON.stringify({ secret: 's3', type: 'visitorOverdue', title: 't', body: 'b' }) } });
  ok('洽公證逾期：類型 visitorOverdue 通過白名單', t.notices.some(n => n.type === 'visitorOverdue'));
  r = t.ctx.addPatrolNoticesAction_({ parameter: { data: JSON.stringify({ secret: 's3', type: 'evil', title: 't', body: 'b' }) } });
  ok('亂給類型 → 退回 patrol', !t.notices.some(n => n.type === 'evil'));
  const n0 = t.sentToFcm.length;
  r = t.ctx.addPatrolNoticesAction_({ parameter: { data: JSON.stringify({ secret: 'bad', title: 't' }) } });
  ok('暗號錯誤不推', r.code === 'FORBIDDEN' && t.sentToFcm.length === n0);
  // 公告
  t = mk();
  t.ctx.pushNewAnnouncements_([{ id: 1, title: '舊', content: 'a' }, { id: 2, title: '新公告', content: '內容很長'.repeat(30) }], { '1': true });
  ok('公告：只推新增的、推給全部裝置', t.sentToFcm.length === 3 && t.sentToFcm[0].m.notification.title.includes('新公告'));
  ok('公告：內文截斷', t.sentToFcm[0].m.notification.body.length <= 81);
  t.sentToFcm.length = 0;
  t.ctx.pushNewAnnouncements_([{ id: 1, title: '舊', content: '改過' }], { '1': true });
  ok('公告：編輯舊公告不推', t.sentToFcm.length === 0);
  t.ctx.pushNewAnnouncements_([{ id: 5, title: 'x', content: 'y' }], {});
  ok('公告：舊清單空（首次）不推', t.sentToFcm.length === 0);
  t.ctx.pushNewAnnouncements_([1,2,3,4,5].map(i => ({ id: 10 + i, title: 'n' + i, content: 'c' })), { '1': true });
  ok('公告：一次最多 3 則', t.sentToFcm.length === 9);
  t.sentToFcm.length = 0;
  t.ctx.pushNewAnnouncements_([{ id: 9, title: '服裝', content: 'c' }], { '1': true }, '📣 新宣導事項：');
  ok('宣導：標題用宣導前綴、推全員', t.sentToFcm.length === 3 && t.sentToFcm[0].m.notification.title.startsWith('📣 新宣導事項：'));
  // 明日哨點提醒
  t = mk();
  t.ctx.parsePostSheet_ = () => ({ dateInfo: { label: '12/14' }, hit: { '101': { name: '甲', posts: [{ loc: 'A哨', time: '0800-2000' }, { loc: 'B哨', time: '2000-0800' }] }, '102': { name: '乙', posts: [] }, '999': { name: '無手機', posts: [{ loc: 'C', time: '1' }] } } });
  t.ctx.checkDateMatch_ = () => ({ match: true });
  t.ctx.pushMyTomorrowPostScheduled_();
  const mine = t.sentToFcm.filter(x => x.m.notification.title.includes('明日哨點'));
  ok('明日哨點：只推有排班且有手機的人（1 支）', mine.length === 1 && mine[0].m.notification.body.includes('A哨') && mine[0].m.notification.body.includes('B哨'));
  t.sentToFcm.length = 0; t.ctx.pushMyTomorrowPostScheduled_();
  ok('明日哨點：同一天不重複推', t.sentToFcm.length === 0);
  t = mk(); t.ctx.parsePostSheet_ = () => ({ dateInfo: { label: '12/13' }, hit: { '101': { name: '甲', posts: [{ loc: 'A', time: '1' }] } } });
  t.ctx.checkDateMatch_ = () => ({ match: false }); t.ctx.pushMyTomorrowPostScheduled_();
  ok('明日哨點：哨表日期不是明天 → 不推', t.sentToFcm.length === 0);
}
// ── 點通知要開哪一頁（link ?open=） ──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.registerPush(ev({ token: 'tkA', fcmToken: TK(1) })); t.sentToFcm.length = 0;
  c.pushNoticeRows_([{ empId: '101', type: 'patrol', title: 'a', body: 'b' }, { empId: 'ALL', open: 'news', title: 'c', body: 'd' }, { empId: '101', title: 'e', body: 'f' }, { empId: '101', type: 'x<script>', title: 'g', body: 'h' }]);
  const links = t.sentToFcm.map(x => x.m.webpush.fcm_options.link);
  ok('推播連結：巡檢帶 open=patrol', links[0].endsWith('index.html?open=patrol'));
  ok('推播連結：公告帶 open=news', links[1].endsWith('index.html?open=news'));
  ok('推播連結：沒類型 → 純首頁', links[2].endsWith('index.html'));
  ok('推播連結：類型字元被過濾', links[3].endsWith('?open=xscript'));
}
// ── 工號開頭的 0 被試算表吃掉（013643 → 13643）──
{
  const t = build(), c = t.ctx; t.props.FCM_SERVICE_ACCOUNT = SA;
  c.verifyTokenCore_ = () => ({ empId: '013643', name: '丁' });
  c.registerPush(ev({ token: 'x', fcmToken: TK(1) }));
  t.sheets[Object.keys(t.sheets)[0]].rows[1][1] = 13643;   // 模擬清單裡的 0 不見了
  ok('清單少了 0 仍送得到', c.sendTestPush(ev({ token: 'x' })).status === 'ok');
  ok('delivered 用原本工號當鍵', c.pushNoticeRows_([{ empId: '013643', title: 'a', body: 'b' }]).delivered['013643'] === true);
  c.unregisterPush(ev({ token: 'x', fcmToken: TK(1) }));
  ok('清單少了 0 仍可移除', t.sheets[Object.keys(t.sheets)[0]].rows.length === 1);
}
// ── 路由 ──
ok('doPost 路由有三個新 action', ['registerPush', 'unregisterPush', 'sendTestPush'].every(a => src.includes("action === '" + a + "'")));
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
