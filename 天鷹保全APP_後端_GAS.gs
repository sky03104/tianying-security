// ════════════════════════════════════════════════════════════
// 天鷹保全APP · 帳號申請 + 請假申請 + 帳號管理 + LINE綁定 + 班表查詢Bot + 班表異動推播 + 公告欄同步 GAS Web App
// 綁定試算表：天鷹保全APP
//   https://docs.google.com/spreadsheets/d/1oZsn8WlJ_-qQ6k9tIzm6Ymp3Zp-IfBFCf80Ut7Zw_JU
//
// ★ 安裝方式：
//   1. 開啟上述試算表 → 擴充功能 → Apps Script
//   2. 刪除預設的 myFunction，全部貼上本檔內容
//   3. 部署 → 管理部署作業 → 編輯 → 版本選「新版本」→ 部署
//   4. Script Properties 設定：
//      LINE_CHANNEL_ACCESS_TOKEN = LINE Messaging API Channel Access Token
//      LINE_BOT_USER_ID（選填）= Bot User ID，用於Webhook來源比對
//   5. 首次儲存公告時會跳出 Drive 授權，請允許（圖片需寫入指定資料夾）
//
// ★ 功能：
//   ・submitApplication / getApplications / reviewApplication / getApprovedUsers
//   ・submitLeave / getLeaveRequests / updateLeaveStatus
//   ・getUserDB / addUser / updateUser / deleteUser
//   ・bindLine / unbindLine / getLineBinding / getLineBindings
//   ・generateLineCode
//   ・getAnnouncements / saveAnnouncements（★公告欄雲端同步，圖片上傳至 Drive 資料夾）
//   ・getDirectives / saveDirectives（★宣導事項雲端同步，獨立試算表：宣導事項＆教育訓練）
//   ・請假 LINE 推播通知（Flex Message 卡片式，含核准/駁回按鈕）
//   ・班表查詢Bot：本週班表/本月班表（早晚班選擇按鈕）、今日班表、明日班表
//   ・班表異動推播：notifyScheduleChange / notifyScheduleChangeBatch / monthScheduleReleased
//                  + onEdit偵測 + 5分鐘彙整推播
//
// ★ v2 修正（本月班表漏7/31）：
//   ・原本 SCHEDULE_DAYS 寫死 30 天，31號永遠不會被讀取/顯示（2月則會多印出不存在的29~30號）
//   ・改用 getDaysInMonth_(year, month) 依當月實際天數動態計算，涉及：
//     readEmployeeShiftsFromSheet_ / getEmployeeShifts_ / findEmployeeShiftsAuto_ /
//     buildWeekScheduleFlex_ / buildMonthScheduleText_ / handleScheduleQuery_ 今日明日跨月判斷
// ════════════════════════════════════════════════════════════

var SHEET_ID = "1oZsn8WlJ_-qQ6k9tIzm6Ymp3Zp-IfBFCf80Ut7Zw_JU";

// 2026-09-24：同一次請求內只開一次試算表（openById 每次數百毫秒～1秒多，
// 很多 action 會連呼叫好幾次 ss_()）。GAS 每次執行的全域變數都是全新的，不會跨請求沿用舊資料。
var ssCache_ = null;
function ss_() {
  if (!ssCache_) ssCache_ = SpreadsheetApp.openById(SHEET_ID);
  return ssCache_;
}

// ── 班表查詢 Bot 用常數 ──
// v2：改用當月實際天數動態計算，不再固定30天（原本31號永遠查不到的bug）
function getDaysInMonth_(year, month) {
  return new Date(year, month, 0).getDate();
}

var SCHEDULE_SHEETS_ = {
  early: { id: "1l8SoOVDQ4nO6qBkXcNEaBzct6AN82-H_0njbKNQauUQ", sheetName: "早班班表", label: "早班" },
  late:  { id: "1hIbgESfLitqC3W9DuSFGMWEuFZKJFKzK8srorQMuia8", sheetName: "晚班班表", label: "晚班" }
};

// ── 公告欄同步用常數 ──
var ANN_SHEET_NAME = "公告欄";
var ANN_FOLDER_ID  = "1K_RRPUjcWrdNAS2ppcx6OFDtlkfSfAl3"; // 公告圖片存放的 Drive 資料夾
var ANN_MAX_IMAGES = 3;

// ── 宣導事項同步用常數（獨立試算表，非公告欄）──
// 試算表：宣導事項＆教育訓練 https://docs.google.com/spreadsheets/d/1AXhSEsR8ubdVdu8qgIJmQv7QnBJyYKBpkWQJQzoHD1I
var DIRECTIVE_SHEET_ID   = "1AXhSEsR8ubdVdu8qgIJmQv7QnBJyYKBpkWQJQzoHD1I";
var DIRECTIVE_SHEET_NAME = "宣導事項";
var DIRECTIVE_MAX_IMAGES = 10;
var DIRECTIVE_FOLDER_ID  = ANN_FOLDER_ID; // 宣導圖片沿用公告的 Drive 資料夾，如需分開存放可換成獨立資料夾 ID

// ── 明日哨點推播用常數 ──
var POST_SHEET_ID   = "1sIcdAhw0mz5iM3F5fulDNPOda2pv-t7xUhT6XXf9X7Q"; // 每日哨表試算表
var POST_SHEET_NAME = "明日哨表";
var POST_PAGE_URL   = "https://sky03104.github.io/tianying-security/post.html"; // 整張明日哨表瀏覽頁
var POST_HISTORY_SHEET_NAME = "歷史哨表"; // 結構化哨表，用於補回視覺表解析不到的哨位
var POST_TODAY_SHEET_NAME = "今日哨表"; // 每日06:00由 明日哨表 原地快照而來（gid固定不變）

var SHIFT_INFO_ = {
  'B':    { label: 'B班',    time: '20:00-08:00', color: '#60A5FA' },
  '海':   { label: '海班',   time: '22:00-10:00', color: '#22D3EE' },
  'N':    { label: 'N班',    time: '20:00-24:00', color: '#F472B6' },
  'S':    { label: 'S班',    time: '08:00-16:00', color: '#34D399' },
  'H':    { label: 'H班',    time: '11:00-22:00', color: '#A78BFA' },
  'H2':   { label: 'H2班',   time: '11:00-23:30', color: '#FBBF24' },
  'L':    { label: 'L班',    time: '12:00-20:00', color: '#38BDF8' },
  'LN':   { label: 'LN班',   time: '12:00-24:00', color: '#E879F9' },
  '南':   { label: '南館班', time: '11:00-23:00', color: '#FB7185' },
  'A':    { label: 'A班',    time: '08:00-20:00', color: '#A78BFA' },
  // 2026-09-27 咖哩新增：沒列在這裡的代號會被顯示成「未排班」
  'C':    { label: 'C班',    time: '14:00-22:00', color: '#38BDF8' },
  'D':    { label: 'D班',    time: '11:00-21:00', color: '#FB7185' },
  'E':    { label: 'E班',    time: '15:00-23:00', color: '#818CF8' },
  '休':   { label: '休假',   time: '—', color: '#FB923C' },
  '排休': { label: '排休',   time: '—', color: '#FB923C' },
  '事':   { label: '事假',   time: '—', color: '#C084FC' },
  '病':   { label: '病假',   time: '—', color: '#F87171' },
  '補':   { label: '補休',   time: '—', color: '#4ADE80' },
  '見':   { label: '見習',   time: '依排班', color: '#A3E635' },
  '離':   { label: '離職',   time: '—', color: '#6B7280' },
  '支':   { label: '支援',   time: '—', color: '#94A3B8' },
  '國例': { label: '國定假日補假', time: '—', color: '#34D399' },
  '休B':  { label: '停休加班', time: '—', color: '#EADC00' },
  '休A':  { label: '停休加班', time: '—', color: '#EADC00' },
  '-':    { label: '未排班', time: '—', color: '#6B7280' }
};

var WEEKDAY_MAP_ = { 'Monday':1, 'Tuesday':2, 'Wednesday':3, 'Thursday':4, 'Friday':5, 'Saturday':6, 'Sunday':7 };

// ============================
// POST 入口
// ============================
function doPost(e) {
  try {
    if (isLineWebhook_(e)) {
      return handleLineWebhook_(e);
    }

    var action = e.parameter.action || '';

    // 伺服器之間的通知呼叫與手動推播
    if (/^(notify|monthScheduleReleased)/.test(action)) {
      var denyNotify = authInternal_(e, LEAVE_MANAGE_ROLES_); if (denyNotify) return denyNotify;
    }
    if (action === 'pushTomorrowPost') {
      var denyPush = authReq_(e, ['admin']); if (denyPush.fail) return denyPush.fail;
    }

    // ── 登入驗證（2026-07-26 新增，密碼比對從前端搬到後端）──
    if (action === 'login')              return login(e);
    if (action === 'verifySession')      return verifySession(e);
    if (action === 'changePassword')     return changePassword(e);
    if (action === 'getMyNotices')       return getMyNotices(e);
    if (action === 'registerPush')       return registerPush(e);
    if (action === 'unregisterPush')     return unregisterPush(e);
    if (action === 'sendTestPush')       return sendTestPush(e);
    if (action === 'getBillingDraft')    return getBillingDraft(e);
    if (action === 'saveBillingDraft')   return saveBillingDraft(e);
    if (action === 'addPatrolNotices')   return addPatrolNoticesAction_(e);

    if (action === 'submitApplication')  return submitApplication(e);
    if (action === 'reviewApplication')  return reviewApplication(e);
    if (action === 'submitLeave')        return submitLeave(e);
    if (action === 'updateLeaveStatus')  return updateLeaveStatus(e);
    if (action === 'updateLeaveRequest') return updateLeaveRequest(e);
    if (action === 'deleteLeaveRequest') return deleteLeaveRequest(e);

    if (action === 'addUser')            return addUser(e);
    if (action === 'updateUser')         return updateUser(e);
    if (action === 'deleteUser')         return deleteUser(e);

    if (action === 'unbindLine')         return unbindLine(e);
    if (action === 'generateLineCode')   return generateLineCode(e);

    if (action === 'saveAnnouncements')  return saveAnnouncements(e);

    if (action === 'saveDirectives')     return saveDirectives(e);

    if (action === 'setSettings')        return setSettings(e);

    if (action === 'notifyScheduleChange')      return notifyScheduleChangeAction_(e);
    if (action === 'notifyScheduleChangeBatch') return notifyScheduleChangeBatchAction_(e);
    if (action === 'notifyScheduleChangeBulk')  return notifyScheduleChangeBulkAction_(e);
    if (action === 'monthScheduleReleased')     return monthScheduleReleasedAction_(e);
    if (action === 'pushTomorrowPost')          return pushTomorrowPostAction_(e);

    if (action === 'notifyNewReport')   return notifyNewReportAction_(e);
    if (action === 'notifyNewFeedback') return notifyNewFeedbackAction_(e);

    return jsonRes({status:'err', msg:'未知 action: ' + action});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ============================
// GET 入口
// ============================
function doGet(e) {
  try {
    var action = (e && e.parameter) ? (e.parameter.action || '') : '';

    if (action === 'getApplications')   return routeGetApplications_(e);
    if (action === 'getApprovedUsers')  return routeGetApprovedUsers_(e);
    if (action === 'getLeaveRequests')  return routeGetLeaveRequests_(e);

    if (action === 'getUserDB')         return routeGetUserDB_(e);

    if (action === 'getLineBinding')    return getLineBinding(e);
    if (action === 'getLineBindings')   return routeGetLineBindings_(e);

    if (action === 'getAnnouncements')  return getAnnouncements();

    if (action === 'getDirectives')     return getDirectives();

    if (action === 'getSettings')       return getSettings();

    if (action === 'bootstrap')         return bootstrap(e);

    if (action === 'resolveEmp')        return resolveEmp(e);
    if (action === 'previewTomorrowPost') return authPost_(e) || previewTomorrowPost(e);
    if (action === 'getTomorrowPost')     return authPost_(e) || getTomorrowPost(e);
    if (action === 'getTodayPost')        return authPost_(e) || getTodayPost(e);

    return jsonRes({status:'ok', msg:'天鷹保全APP API 正常 ✓'});
  } catch(err) {
    return jsonRes({status:'error', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【帳號申請】
// ════════════════════════════════════════════════════════════

function getAccountSheet() {
  var ss = ss_();
  var sh = ss.getSheetByName('帳號申請');
  if (!sh) {
    sh = ss.insertSheet('帳號申請');
    sh.appendRow(['申請ID', '工號', '姓名', '所屬單位', '職務', '密碼', '申請時間', '狀態', '審核時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 9)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

function submitApplication(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    if (!d.empId || !d.name) return jsonRes({status:'err', msg:'申請資料不完整'});
    var sh = getAccountSheet();
    var rows = sh.getDataRange().getValues();
    for (var r = 1; r < rows.length; r++) {
      var st = String(rows[r][7]);
      if (String(rows[r][1]) === String(d.empId) && (st === 'pending' || st === 'approved')) {
        return jsonRes({status:'err', msg: st === 'pending' ? '此工號已有待審核申請' : '此工號已有帳號'});
      }
    }
    sh.appendRow([d.id, "'" + d.empId, d.name, d.dept || '', d.role || 'fulltime', d.pw || '', d.appliedAt || '', 'pending', '']);
    return jsonRes({status:'ok'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function getApplications() {
  try {
    var sh = getAccountSheet();
    var data = sh.getDataRange().getValues();
    var list = [];
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][7]) === 'pending') {
        list.push({
          id: Number(data[r][0]),
          empId: String(data[r][1]),
          name: String(data[r][2]),
          dept: String(data[r][3]),
          role: String(data[r][4]),
          // 2026-07-26：不再把申請人填的密碼回傳給前端。
          // 核准時後端會自己從申請表把密碼寫進帳號表，前端不需要知道密碼。
          isDefaultPw: (String(data[r][5]) === DEFAULT_PW_),
          appliedAt: String(data[r][6])
        });
      }
    }
    return jsonRes({status:'ok', list:list});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【帳號管理權限】（2026-12-13 資安修補）
// addUser／updateUser／deleteUser／reviewApplication 原本完全沒驗登入：知道 GAS 網址
// 的人可以自己開管理員帳號、改別人角色、刪帳號，或送一張「申請當管理員」的註冊單
// 再自己呼叫核准。改成：
//  - 一律要登入通行證（token）
//  - 新增／修改／刪除帳號、核准申請：限隊長、公司主管、管理員（跟前端「帳號」分頁 canEdit 同一份名單）
//  - 拒絕申請：組長以上（跟前端「審核」分頁看得到的人一致）
//  - 防越權：非管理員不能動比自己職級高的帳號，也不能把人設成比自己高的職級
//  - 角色只接受下面清單裡的值，亂填的一律擋下
// ════════════════════════════════════════════════════════════
var ACCOUNT_RANK_ = { parttime: 1, fulltime: 1, leader: 2, vicecaptain: 3, captain: 4, executive: 5, admin: 6 };
var ACCOUNT_EDIT_ROLES_   = ['captain', 'executive', 'admin'];
var ACCOUNT_REVIEW_ROLES_ = ['leader', 'vicecaptain', 'captain', 'executive', 'admin'];
function accountRank_(role) { return ACCOUNT_RANK_[String(role || '')] || 0; }
function accountAuth_(token, allowedRoles) {
  var u;
  try { u = verifyTokenCore_(token); }
  catch (err) { return { fail: jsonRes({status:'err', code:'SERVER', msg:'伺服器暫時忙碌，無法確認登入狀態，請稍後再試'}) }; }
  if (!u) return { fail: jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入後再操作'}) };
  if (allowedRoles.indexOf(u.role) === -1) {
    return { fail: jsonRes({status:'err', code:'ROLE', msg:'權限不足：帳號管理僅限隊長、公司主管、管理員'}) };
  }
  return { user: u };
}
// 回傳空字串＝可以；否則回傳擋下的原因
function accountTouchError_(actor, targetRole, newRole) {
  if (newRole !== undefined && !ACCOUNT_RANK_[String(newRole)]) return '角色不正確：' + newRole;
  if (actor.role === 'admin') return '';
  if (targetRole !== undefined && accountRank_(targetRole) > accountRank_(actor.role)) return '不能修改比自己職級高的帳號';
  if (newRole !== undefined && accountRank_(newRole) > accountRank_(actor.role)) return '不能把帳號設成比自己高的職級';
  return '';
}
// ════════════════════════════════════════════════════════════
// 【讀寫權限】（2026-12-27 資安修補第一批）
// 帳號名單、請假、LINE 綁定原本不用登入就能讀寫。改成一律驗通行證，
// 身分與角色以通行證查到的帳號為準，不再相信前端自己帶的工號。
// ════════════════════════════════════════════════════════════
var LINE_LOGIN_CHANNEL_ID_ = '2010392723';   // LINE 請假 LIFF 所屬的 Login Channel（LIFF_ID 前段）
var LEAVE_TOKEN_TTL_MS_ = 60 * 60 * 1000;    // LINE 請假專用通行證：1 小時

function authReq_(e, roles) {
  var token = String((e && e.parameter && e.parameter.token) || '');
  if (!token && e && e.parameter && e.parameter.data) {
    try { token = String(JSON.parse(e.parameter.data).token || ''); } catch (x) {}
  }
  var u;
  try { u = verifyTokenCore_(token); }
  catch (err) { return { fail: jsonRes({status:'err', code:'SERVER', msg:'伺服器暫時忙碌，無法確認登入狀態，請稍後再試'}) }; }
  if (!u) return { fail: jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入後再操作'}) };
  if (roles && roles.indexOf(u.role) === -1) return { fail: jsonRes({status:'err', code:'ROLE', msg:'權限不足'}) };
  return { user: u };
}

// LINE 請假專用通行證：只能查請假與送出自己的請假，拿不到其他任何功能
// （內容是三段，verifyTokenCore_ 只認兩段，所以不能拿去當一般登入用）
function issueLeaveToken_(empId) {
  var payload = String(empId) + '|' + (new Date().getTime() + LEAVE_TOKEN_TTL_MS_) + '|leave';
  return Utilities.base64EncodeWebSafe(payload) + '.' + signPayload_(payload);
}
function verifyLeaveToken_(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  var payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); }
  catch (e) { return null; }
  if (signPayload_(payload) !== parts[1]) return null;
  var seg = payload.split('|');
  if (seg.length !== 3 || seg[2] !== 'leave' || new Date().getTime() > Number(seg[1])) return null;
  var rec = authUserCached_(seg[0]);
  if (!rec || rec.status === 'inactive') return null;
  return { empId: seg[0], name: rec.name, role: 'leaveOnly', dept: rec.dept, shift: rec.shift };
}
// 請假功能接受一般通行證或 LINE 請假通行證
function authLeave_(e) {
  var token = String((e && e.parameter && e.parameter.leaveToken) || '');
  if (!token) return authReq_(e);
  var u;
  try { u = verifyLeaveToken_(token); }
  catch (err) { return { fail: jsonRes({status:'err', code:'SERVER', msg:'伺服器暫時忙碌，請稍後再試'}) }; }
  return u ? { user: u } : { fail: jsonRes({status:'err', code:'INVALID', msg:'頁面已過期，請回 LINE 重新開啟'}) };
}
// 由 LIFF 的 access token 向 LINE 查出 userId（不能只相信前端自己報的 userId）
function lineUserIdFromAccessToken_(accessToken) {
  if (!accessToken) return '';
  var v = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify?access_token=' + encodeURIComponent(accessToken), {muteHttpExceptions:true});
  if (v.getResponseCode() !== 200 || String(JSON.parse(v.getContentText()).client_id) !== LINE_LOGIN_CHANNEL_ID_) return '';
  var p = UrlFetchApp.fetch('https://api.line.me/v2/profile', {headers:{Authorization:'Bearer ' + accessToken}, muteHttpExceptions:true});
  return p.getResponseCode() === 200 ? String(JSON.parse(p.getContentText()).userId || '') : '';
}

function routeGetUserDB_(e) {
  var a = authReq_(e); if (a.fail) return a.fail;
  // 「誰還在用預設密碼」只給看得到帳號審核的人
  return getUserDB(ACCOUNT_REVIEW_ROLES_.indexOf(a.user.role) !== -1);
}
function routeGetApprovedUsers_(e) {
  var a = authReq_(e); if (a.fail) return a.fail;
  return getApprovedUsers(ACCOUNT_REVIEW_ROLES_.indexOf(a.user.role) !== -1);
}
function routeGetApplications_(e) {
  var a = authReq_(e, ACCOUNT_REVIEW_ROLES_); if (a.fail) return a.fail;
  return getApplications();
}
function routeGetLeaveRequests_(e) {
  var a = authLeave_(e); if (a.fail) return a.fail;
  return getLeaveRequests(a.user);
}
function routeGetLineBindings_(e) {
  var a = authReq_(e, ACCOUNT_REVIEW_ROLES_); if (a.fail) return a.fail;
  return getLineBindings();
}

// ── 第二批（2026-12-27）──
var POST_LINK_TTL_MS_ = 48 * 60 * 60 * 1000;   // LINE 卡片上的哨表連結有效時間

// LINE 裡點開哨表頁沒有登入狀態，連結帶一組只能看哨表的簽章
function postPageUrl_() {
  var payload = 'post|' + (new Date().getTime() + POST_LINK_TTL_MS_);
  return POST_PAGE_URL + '?k=' + Utilities.base64EncodeWebSafe(payload) + '.' + signPayload_(payload);
}
function validPostKey_(k) {
  var parts = String(k || '').split('.');
  if (parts.length !== 2) return false;
  var payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString(); }
  catch (e) { return false; }
  var seg = payload.split('|');
  return signPayload_(payload) === parts[1] && seg[0] === 'post' && new Date().getTime() <= Number(seg[1]);
}
// 回傳 null＝可以看哨表
function authPost_(e) {
  if (e && e.parameter && validPostKey_(e.parameter.k)) return null;
  return authReq_(e).fail || null;
}
// 其他 GAS 發通知用：指令碼屬性 INTERNAL_SECRET 還沒設定前照舊放行
function authInternal_(e, roles) {
  var secret = PropertiesService.getScriptProperties().getProperty('INTERNAL_SECRET');
  if (!secret || (e && e.parameter && e.parameter.secret === secret)) return null;
  return authReq_(e, roles).fail || null;
}

// 從 data JSON 或表單參數取 token（兩種前端送法都收）
function accountToken_(e, d) {
  return String((d && d.token) || (e && e.parameter && e.parameter.token) || '');
}

function reviewApplication(e) {
  try {
    var id = String(e.parameter.id);
    var decision = String(e.parameter.decision);
    if (decision !== 'approved' && decision !== 'rejected') {
      return jsonRes({status:'err', msg:'無效的審核結果'});
    }
    // 核准會建立帳號＝帳號管理權限；拒絕只改申請單狀態＝審核分頁看得到的人都能做
    var a = accountAuth_(accountToken_(e), decision === 'approved' ? ACCOUNT_EDIT_ROLES_ : ACCOUNT_REVIEW_ROLES_);
    if (a.fail) return a.fail;
    var sh = getAccountSheet();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === id) {
        if (decision === 'approved') {
          // 先檢查再寫：
          // ① 工號已經有帳號 → 不准用申請單核准（核准會把原帳號密碼換成申請人填的，
          //    等於有人拿主管工號送申請、被誤按核准就能接管該帳號）；要處理請到「帳號」分頁
          if (findUserRecord_(String(data[r][1]))) {
            return jsonRes({status:'err', code:'EXISTS', msg:'此工號已經有帳號，不能用申請單核准；如需修改請到「帳號」分頁'});
          }
          // ② 申請的角色不能比審核者高（亂填的角色也擋）
          var why = accountTouchError_(a.user, undefined, String(data[r][4]));
          if (why) return jsonRes({status:'err', code:'ROLE', msg:why});
        }
        sh.getRange(r + 1, 8).setValue(decision);
        sh.getRange(r + 1, 9).setValue(Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss'));

        if (decision === 'approved') {
          var empId = String(data[r][1]);
          var name  = String(data[r][2]);
          var dept  = String(data[r][3]);
          var role  = String(data[r][4]);
          var pw    = String(data[r][5]);
          upsertUserToUserDB_(empId, name, pw, role, dept, 'active');
        }

        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到該申請單'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function getApprovedUsers(showPwFlag) {
  try {
    var sh = getUserDbSheet_();
    var shiftIdx = colIndexByName_(sh, '班別');
    var data = sh.getDataRange().getValues();
    var users = {};
    for (var r = 1; r < data.length; r++) {
      if (!data[r][0]) continue;
      var status = String(data[r][5] || 'active');
      if (status !== 'active') continue;
      // 班別：只信任明確填「早班」或「晚班」，其餘（空值/查不到）一律回空字串，
      // 不准悄悄當晚班——否則帳號沒設班別的人會被永久誤算進晚班統計
      var shift = '';
      if (shiftIdx >= 0) {
        var sv = String(data[r][shiftIdx] || '').trim();
        if (sv === '早班' || sv === '晚班') shift = sv;
      }
      users[String(data[r][0])] = {
        name: String(data[r][1]),
        dept: String(data[r][4]),
        role: String(data[r][3]),
        // 2026-07-26：不再回傳密碼（本 action 前端已改用 getUserDB，保留僅為相容）
        isDefaultPw: showPwFlag ? (String(data[r][2]) === DEFAULT_PW_) : undefined,
        status: 'active',
        shift: shift
      };
    }
    return jsonRes({status:'ok', users:users});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【請假申請】
// ════════════════════════════════════════════════════════════

function getLeaveSheet() {
  var ss = ss_();
  var sh = ss.getSheetByName('請假申請');
  if (!sh) {
    sh = ss.insertSheet('請假申請');
    sh.appendRow(['id', '工號', '姓名', '所屬單位', '假別', '日期清單', '起始日', '結束日', '天數', '原因', '狀態', '申請時間', '班別']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 13)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

// 依表頭名稱找欄位索引（0-based），找不到回 -1。容錯欄位順序變動。
function colIndexByName_(sh, name) {
  var lastCol = sh.getLastColumn();
  if (lastCol < 1) return -1;
  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  for (var i = 0; i < header.length; i++) {
    if (String(header[i]).trim() === name) return i;
  }
  return -1;
}

// 確保某分頁有指定欄位，沒有就補在最後一欄，回傳該欄索引（0-based）
function ensureColumn_(sh, name) {
  var idx = colIndexByName_(sh, name);
  if (idx >= 0) return idx;
  var newCol = sh.getLastColumn() + 1;
  sh.getRange(1, newCol)
    .setValue(name)
    .setBackground('#D4A800')
    .setFontColor('#0A0C10')
    .setFontWeight('bold');
  return newCol - 1;
}

// 用工號查帳號管理分頁的「班別」，回傳「早班」/「晚班」；查不到、空值、或非這兩個
// 精確值一律回空字串 ''——不准悄悄當晚班，否則帳號沒設班別的人會被永久誤算進晚班統計
function getShiftByEmpId_(empId) {
  try {
    var sh = getUserDbSheet_();
    var shiftIdx = colIndexByName_(sh, '班別');
    if (shiftIdx < 0) return '';
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(empId)) {
        var v = String(data[r][shiftIdx] || '').trim();
        return (v === '早班' || v === '晚班') ? v : '';
      }
    }
    return '';
  } catch (err) {
    return '';
  }
}

function submitLeave(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var a = authLeave_(e); if (a.fail) return a.fail;
    if (!d.empId || !d.name) return jsonRes({status:'err', msg:'申請資料不完整'});
    if (String(d.empId) !== String(a.user.empId)) return jsonRes({status:'err', code:'ROLE', msg:'只能送出自己的請假申請'});
    d.name = a.user.name;
    delete d.token;
    var sh = getLeaveSheet();

    // ★ 每人每月請假天數上限（2026-10-02）：前端會先擋，但前端名單可能是舊的
    //   （兩支手機同時送、LINE 頁開著很久沒重整），以後端這份試算表為準再算一次
    // ★ 同一人同一天不可重複申請（2026-10-02）：已拒絕的不算，可以重新申請
    var taken = takenLeaveDates_(sh, d.empId);
    var dup = (d.dates || []).filter(function (x) { return taken[String(x).trim()]; });
    if (dup.length) return jsonRes({status:'err', code:'DUP_DATE', msg:'此日期已申請過：' + dup.join('、')});
    var over = checkMonthlyLeaveCap_(sh, d.empId, d.dates || [], taken);
    if (over) return jsonRes({status:'err', code:'MONTH_CAP', msg:over});

    // 用工號查帳號管理的班別；前端有帶明確的 早班/晚班 才優先採用
    // 查不到就存空字串，不准偷偷塞晚班——空字串代表「帳號未設定班別」，
    // getLeaveRequests() 統計人數時會直接略過，不計入任何一班的上限
    var shift = (d.shift === '早班' || d.shift === '晚班') ? d.shift : getShiftByEmpId_(d.empId);

    sh.appendRow([
      d.id, "'" + d.empId, d.name, d.dept || '', d.type || '',
      "'" + (d.dates || []).join(","),
      "'" + (d.startDate || ''), "'" + (d.endDate || ''), d.days || '', d.reason || '',
      'pending', "'" + (d.appliedAt || ''), shift
    ]);

    d.shift = shift;  // 帶給通知函式
    notifyLeaveSubmitted_(d);

    return jsonRes({status:'ok', shift:shift, shiftUnset: !shift});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 每人每月請假天數上限檢查：超過回傳錯誤訊息字串，沒超過回傳空字串。
//   ・全部假別合計（咖哩 2026-10-02 決定），待審核＋已核准都算，已拒絕不算
//   ・同一天重複申請只算一天（用日期去重，不是加總 days 欄）
//   ・跨月的申請逐日歸到各自月份分開算
//   ・上限設 0 ＝ 不限制
// 此人已申請的日期（待審核＋已核准，已拒絕不算）：{ 'YYYY-MM-DD': true }
function takenLeaveDates_(sh, empId) {
  var data = sh.getDataRange().getValues();
  var taken = {};
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][1]).replace(/^'/, '') !== String(empId)) continue;
    if (String(data[r][10]) === 'rejected') continue;
    var raw = data[r][5];
    var ds = (raw instanceof Date) ? [normDate_(raw)]
      : String(raw == null ? '' : raw).replace(/^'/, '').split(',');
    ds.forEach(function (x) { x = String(x).trim(); if (x) taken[x] = true; });
  }
  return taken;
}

function checkMonthlyLeaveCap_(sh, empId, newDates, taken) {
  var cap = readSetting_(SETTING_KEY_CAP_MONTHLY, DEFAULT_CAP_MONTHLY);
  if (!cap || cap <= 0) return '';
  taken = taken || takenLeaveDates_(sh, empId);
  var perMonth = {};  // 'YYYY-MM' → 天數（舊的＋這次新增、去重後）
  var all = {};
  Object.keys(taken).forEach(function (x) { all[x] = true; });
  (newDates || []).forEach(function (x) { x = String(x).trim(); if (x) all[x] = true; });
  Object.keys(all).forEach(function (x) { var k = x.slice(0, 7); perMonth[k] = (perMonth[k] || 0) + 1; });
  var bad = [];
  var seen = {};
  (newDates || []).forEach(function (x) {
    var k = String(x).trim().slice(0, 7);
    if (!k || seen[k]) return;
    seen[k] = true;
    if (perMonth[k] > cap) bad.push(parseInt(k.slice(5), 10) + ' 月合計 ' + perMonth[k] + ' 天');
  });
  return bad.length ? ('超過每人每月最多 ' + cap + ' 天的請假上限（' + bad.join('、') + '，含待審核）') : '';
}

function normDate_(val) {
  if (val instanceof Date) return Utilities.formatDate(val, 'Asia/Taipei', 'yyyy-MM-dd');
  return String(val == null ? '' : val).trim();
}

// 請假日期欄（F 欄）→ ['yyyy-MM-dd', ...]
function leaveDatesOf_(datesRaw) {
  if (datesRaw instanceof Date) return [normDate_(datesRaw)];
  return String(datesRaw == null ? '' : datesRaw).split(',').map(function(s){ return s.trim(); }).filter(Boolean);
}

// 2026-11-19 效能：請假紀錄只增不減，原本每次登入（bootstrap）都整張讀出來回傳全部歷史。
// 改成只回「上個月 1 號以後還有請假日期」或「仍待審核」的紀錄，更早的不讀。
//   ・上個月也留著：月初上傳／補傳上個月班表時，tool_upload 要比對上個月的已核准請假
//   ・待審核不論多舊都留著，免得主管漏審
//   ・人數上限／每月上限只看本月以後的日期，不受影響
// 做法：先只讀 F（日期）、K（狀態）兩個窄欄找出第一筆要留的列，再從那列往下讀整列，
// 前面那一大段舊資料的整列內容完全不讀。
function leaveCutoff_() {
  var now = new Date();
  var y = Number(Utilities.formatDate(now, 'Asia/Taipei', 'yyyy'));
  var m = Number(Utilities.formatDate(now, 'Asia/Taipei', 'M')) - 1;  // 上個月
  if (m < 1) { m = 12; y--; }
  return y + '-' + (m < 10 ? '0' : '') + m + '-01';
}
function leaveRowWanted_(datesRaw, endRaw, status, cutoff) {
  if (String(status) === 'pending') return true;
  var ds = leaveDatesOf_(datesRaw);
  var end = normDate_(endRaw);
  if (end) ds.push(end);
  for (var i = 0; i < ds.length; i++) if (ds[i] >= cutoff) return true;
  return false;
}

function getLeaveRequests(viewer) {
  try {
    var sh = getLeaveSheet();
    var shiftIdx = colIndexByName_(sh, '班別');  // 班別欄索引（容錯順序）
    var last = sh.getLastRow();
    var list = [];
    if (last < 2) return jsonRes({status:'ok', list:list});
    var cutoff = leaveCutoff_();
    var n = last - 1;
    var colF = sh.getRange(2, 6, n, 1).getValues();   // 請假日期
    var colH = sh.getRange(2, 8, n, 1).getValues();   // 結束日期
    var colK = sh.getRange(2, 11, n, 1).getValues();  // 狀態
    // first：第一筆「日期落在 cutoff 之後」的列，從這裡往下整段讀；
    // 它前面的舊列只有「仍待審核」的才個別讀（通常 0～幾筆），不會因為一筆很舊的待審把整張表拖回來讀
    var first = n, stragglers = [];
    for (var i = 0; i < n; i++) {
      if (leaveRowWanted_(colF[i][0], colH[i][0], '', cutoff)) { first = i; break; }
      if (String(colK[i][0]) === 'pending') stragglers.push(i);
    }
    var width = Math.max(sh.getLastColumn(), 12, shiftIdx + 1);
    var data = [];
    stragglers.forEach(function (i) { data.push(sh.getRange(i + 2, 1, 1, width).getValues()[0]); });
    if (first < n) data = data.concat(sh.getRange(first + 2, 1, n - first, width).getValues());
    for (var r = 0; r < data.length; r++) {
      if (!data[r][0]) continue;
      if (!leaveRowWanted_(data[r][5], data[r][7], data[r][10], cutoff)) continue;

      var dates = leaveDatesOf_(data[r][5]);

      // 班別：只信任明確的「早班」/「晚班」，讀不到欄位或空值回空字串（未知），
      // 不准悄悄當晚班——空字串由前端排除在早/晚班人數統計之外
      var shift = '';
      if (shiftIdx >= 0) {
        var sv = String(data[r][shiftIdx] || '').trim();
        if (sv === '早班' || sv === '晚班') shift = sv;
      }

      list.push({
        id: data[r][0],
        empId: String(data[r][1]),
        name: String(data[r][2]),
        dept: String(data[r][3]),
        type: String(data[r][4]),
        dates: dates,
        startDate: normDate_(data[r][6]),
        endDate: normDate_(data[r][7]),
        days: data[r][8],
        // 請假原因只有本人和帶班以上看得到
        reason: (viewer && (LEAVE_MANAGE_ROLES_.indexOf(viewer.role) !== -1 || String(data[r][1]) === String(viewer.empId))) ? data[r][9] : '',
        status: data[r][10],
        appliedAt: normDate_(data[r][11]),
        shift: shift
      });
    }
    return jsonRes({status:'ok', list:list});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString(), list:[]});
  }
}

function updateLeaveStatus(e) {
  try {
    var a = authReq_(e, LEAVE_MANAGE_ROLES_); if (a.fail) return a.fail;
    var id = String(e.parameter.id);
    var decision = String(e.parameter.decision);
    if (decision !== 'approved' && decision !== 'rejected') {
      return jsonRes({status:'err', msg:'無效的審核結果'});
    }
    var sh = getLeaveSheet();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === id) {
        sh.getRange(r + 1, 11).setValue(decision);

        var leaveInfo = {
          empId: String(data[r][1]),
          name: String(data[r][2]),
          type: String(data[r][4]),
          startDate: normDate_(data[r][6]),
          endDate: normDate_(data[r][7]),
          days: data[r][8]
        };
        notifyLeaveResult_(leaveInfo, decision);

        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到對應的請假申請 id=' + id});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 請假編輯/刪除限管理職才能做（帶班以上）——跟前端 CAN_MANAGE_ROLES 同一份名單。
// 2026-07-23：這兩個是會直接改動/刪除試算表資料的破壞性操作，比原本
// updateLeaveStatus（只改狀態、可逆）風險高一級，前端 isManager 只是畫面
// 擋，後端網址本身是明碼公開的，一定要在後端也驗證身分，不能只信前端。
var LEAVE_MANAGE_ROLES_ = ['leader', 'vicecaptain', 'captain', 'executive', 'admin'];

// 修改已存在的請假申請（管理員用，不管目前是待審/已核准/已拒絕都能改）
// 只改內容（假別/日期/原因），不動「狀態」欄——改完狀態維持原樣，
// 因為會用到這功能的都是已有核准權限的管理員，不強制打回待審重審。
function updateLeaveRequest(e) {
  try {
    var a = authReq_(e, LEAVE_MANAGE_ROLES_); if (a.fail) return a.fail;
    var id = String(e.parameter.id);
    var type = String(e.parameter.type || '');
    if (!type) return jsonRes({status:'err', msg:'假別不可為空'});
    var reason = String(e.parameter.reason || '');
    var dates = JSON.parse(e.parameter.dates || '[]');
    if (!dates.length) return jsonRes({status:'err', msg:'日期不可為空'});
    dates = Array.from(new Set(dates)).sort(); // 去重＋排序，不信任前端有沒有防重

    var sh = getLeaveSheet();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === id) {
        sh.getRange(r + 1, 5).setValue(type);
        sh.getRange(r + 1, 6).setValue("'" + dates.join(","));
        sh.getRange(r + 1, 7).setValue("'" + dates[0]);
        sh.getRange(r + 1, 8).setValue("'" + dates[dates.length - 1]);
        sh.getRange(r + 1, 9).setValue(dates.length);
        sh.getRange(r + 1, 10).setValue(reason);

        try {
          // 2026-12-13：手機推播優先（同時補一筆站內通知），有收到就不發 LINE
          var editRows = [{ empId: String(data[r][1]), type: 'leaveResult', title: '請假申請已被管理員修改',
            body: type + '　' + dates.join('、') + (reason ? '\n原因：' + reason : '') }];
          addNotices_(editRows);
          var editPushed = pushNoticeRows_(editRows).delivered[String(data[r][1])];
          var lineUserId = editPushed ? '' : getLineUserIdByEmpId_(String(data[r][1]));
          if (lineUserId) {
            pushLineMessage_(lineUserId,
              '📋 您的請假申請已被管理員修改\n假別：' + type +
              '\n日期：' + dates.join('、') +
              (reason ? '\n原因：' + reason : ''));
          }
        } catch (notifyErr) {
          console.error('updateLeaveRequest 通知失敗：' + notifyErr.toString());
        }

        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到對應的請假申請 id=' + id});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 刪除請假申請（管理員用）——原本前端的刪除按鈕只改畫面沒有真的刪試算表，
// 這個才是真正會動到試算表資料的版本
function deleteLeaveRequest(e) {
  try {
    var a = authReq_(e, LEAVE_MANAGE_ROLES_); if (a.fail) return a.fail;
    var id = String(e.parameter.id);
    var sh = getLeaveSheet();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === id) {
        sh.deleteRow(r + 1);
        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到對應的請假申請 id=' + id});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【帳號管理】── 員工帳號主資料庫
// ════════════════════════════════════════════════════════════

// 2026-07-26：原本這裡有一份 48 筆的員工帳號密碼種子資料，用於第一次自動建立
//「帳號管理」分頁。但這個 .gs 檔案存放在公開的 GitHub repo 裡，等於密碼公開，
// 因此清空。「帳號管理」分頁早已建立且持續使用中，資料以該分頁為準。
// 若日後真的需要重建分頁，請直接在試算表手動建立標題列並填入資料，
// 不要把任何真實帳號密碼寫回這個檔案。
var SEED_USER_DB_ = [];

function getUserDbSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('帳號管理');
  if (!sh) {
    sh = ss.insertSheet('帳號管理');
    sh.appendRow(['工號', '姓名', '密碼', '角色', '部門', '狀態', '更新時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 7)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');

    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
    var rows = [];
    var seen = {};
    for (var i = 0; i < SEED_USER_DB_.length; i++) {
      var u = SEED_USER_DB_[i];
      rows.push(["'" + u[0], u[1], u[2], u[3], u[4], u[5], now]);
      seen[String(u[0])] = true;
    }

    var accSh = ss.getSheetByName('帳號申請');
    if (accSh) {
      var accData = accSh.getDataRange().getValues();
      for (var r = 1; r < accData.length; r++) {
        var status = String(accData[r][7]);
        var empId = String(accData[r][1]);
        if (status === 'approved' && empId && !seen[empId]) {
          rows.push([
            "'" + empId,
            String(accData[r][2]),
            String(accData[r][5]),
            String(accData[r][4] || 'fulltime'),
            String(accData[r][3] || ''),
            'active',
            now
          ]);
          seen[empId] = true;
        }
      }
    }

    if (rows.length > 0) {
      sh.getRange(2, 1, rows.length, 7).setValues(rows);
    }
  }
  return sh;
}

function getUserDB(showPwFlag) {
  try {
    var sh = getUserDbSheet_();
    var shiftIdx = colIndexByName_(sh, '班別');
    var data = sh.getDataRange().getValues();
    var users = {};
    for (var r = 1; r < data.length; r++) {
      var empId = String(data[r][0]);
      if (!empId) continue;
      var shift = '晚班';
      if (shiftIdx >= 0) {
        var sv = String(data[r][shiftIdx] || '').trim();
        shift = (sv === '早班') ? '早班' : '晚班';
      }
      // 2026-07-26：不再把密碼回傳給前端。
      // 前端唯一需要密碼的用途是管理員畫面的「誰還沒改密碼」統計，
      // 改由後端算好一個布林值給它，前端不必也不該拿到密碼本身。
      users[empId] = {
        name: String(data[r][1]),
        isDefaultPw: showPwFlag ? (String(data[r][2]) === DEFAULT_PW_) : undefined,
        role: String(data[r][3]),
        dept: String(data[r][4]),
        status: String(data[r][5] || 'active'),
        shift: shift
      };
    }
    return jsonRes({status:'ok', users:users});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【登入驗證】2026-07-26 新增
//
// 目的：把「比對帳號密碼」這件事從前端搬到後端。
//       原本前端 index.html 自己帶著全公司的帳號密碼做比對，
//       而前端檔案是會整份下載到使用者手機上的 → 等於密碼公開。
//       改成後端比對之後，前端不需要、也拿不到任何人的密碼。
//
// 設計：登入成功後發一張「通行證」(token) 給前端。
//       通行證用簽章做成，內容是「工號＋到期時間＋防偽簽章」。
//       驗證時後端重算一次簽章比對，因此不需要另外開一張表來存，
//       也不會愈長愈大、不用定期清理。
//
// ★ 本區塊全部是「新增」，沒有修改任何既有函式。
//   → 可以先單獨部署，舊版前端完全不受影響、照常運作。
// ════════════════════════════════════════════════════════════

var SESSION_TTL_DAYS_ = 30;   // 通行證有效天數，過期要重新登入
var DEFAULT_PW_ = '123';      // 新帳號的預設密碼；用來判斷「這個人還沒改過密碼」

/**
 * 取得簽章用的密鑰。第一次呼叫時自動產生並存進 Script Properties。
 * 密鑰不寫在程式碼裡（程式碼在公開的 GitHub 上），沿用本專案既有的
 * PropertiesService 慣例（LINE 權杖也是這樣存的）。
 */
function getSessionSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('SESSION_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('SESSION_SECRET', s);
  }
  return s;
}

/** 位元組陣列轉 16 進位字串（GAS 的簽章結果是帶正負號的位元組） */
function bytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);
    out += (v.length === 1 ? '0' + v : v);
  }
  return out;
}

/** 依「工號＋到期時間」算出防偽簽章 */
function signPayload_(payload) {
  return bytesToHex_(
    Utilities.computeHmacSha256Signature(payload, getSessionSecret_())
  );
}

/** 發一張通行證給指定工號 */
function issueToken_(empId) {
  var expireMs = new Date().getTime() + SESSION_TTL_DAYS_ * 24 * 60 * 60 * 1000;
  var payload  = String(empId) + '|' + expireMs;
  return Utilities.base64EncodeWebSafe(payload) + '.' + signPayload_(payload);
}

/**
 * 驗證通行證。
 * 通過 → 回傳 { empId, name, role, dept, status, shift }
 * 不通過（偽造／過期／查無此人／帳號停用）→ 回傳 null
 *
 * 之後其他 action 要確認「這個請求真的是這個人發的」，呼叫這個函式即可，
 * 不要再相信前端自己傳過來的工號。
 */
function verifyToken_(token) {
  try {
    return verifyTokenCore_(token);
  } catch (err) {
    return null;
  }
}

/**
 * verifyToken_ 的本體：通行證本身有問題（偽造／過期／查無此人／停用）回 null，
 * 讀試算表等「伺服器暫時出錯」則直接丟例外，讓 verifySession 分得出兩者。
 * 2026-09-24：原本兩種情況都回 null，前端收到「登入已失效」就把人登出——
 * 讀帳號表偶發逾時也會害使用者被踢回登入頁（咖哩回報「回首頁就被登出」的原因之一）。
 */
function verifyTokenCore_(token) {
  if (!token) return null;
  var parts = String(token).split('.');
  if (parts.length !== 2) return null;

  var payload;
  try {
    payload = Utilities.newBlob(
      Utilities.base64DecodeWebSafe(parts[0])
    ).getDataAsString();
  } catch (decodeErr) {
    return null;   // 格式壞掉＝通行證本身無效
  }

  // 簽章對不上 → 通行證被竄改過
  if (signPayload_(payload) !== parts[1]) return null;

  var seg = payload.split('|');
  if (seg.length !== 2) return null;
  var empId    = seg[0];
  var expireMs = Number(seg[1]);
  if (!empId || !expireMs) return null;

  // 過期
  if (new Date().getTime() > expireMs) return null;

  // 帳號本身還要是存在且啟用中的（停用後舊通行證要立刻失效）
  // 讀表出錯會直接丟例外（不是回 null），由呼叫端決定怎麼處理
  // 2026-12-13 效能：查帳號結果快取 60 秒（authUserCached_），省掉每個請求整張讀帳號表
  var rec = authUserCached_(empId);
  if (!rec) return null;
  if (rec.status === 'inactive') return null;

  return {
    empId:  empId,
    name:   rec.name,
    role:   rec.role,
    dept:   rec.dept,
    status: rec.status,
    shift:  rec.shift
  };
}

/**
 * 登入驗證用的帳號快取（2026-12-13 效能健檢 P9）
 * 每個需要登入的請求原本都要整張讀一次「帳號管理」；改成結果快取 60 秒。
 * ⚠️ 安全取捨：
 *  - 快取內「不放密碼」，只放驗證要用的 name/role/dept/status/shift；
 *    login／changePassword 仍直接讀表（findUserRecord_），不走快取。
 *  - 透過 App 改帳號（新增／修改／停用／刪除／改密碼／初始化班別）都會呼叫
 *    bumpAuthCache_() 換一代，舊快取立刻作廢。
 *  - 「直接在試算表手動改」App 不知道，最多 60 秒後才生效（快取自然過期）。
 *  - 查無此人不快取（剛新增的人馬上就能用）。
 */
var AUTH_CACHE_TTL_ = 60;
function authCacheGen_() {
  var c = CacheService.getScriptCache();
  var g = c.get('tyauth_gen');
  if (!g) {
    // 代號被清掉（過期／被擠掉）時換新的一代，確保不會讀到舊代的快取
    g = newAuthGen_();
    c.put('tyauth_gen', g, 21600);
  }
  return g;
}
// 代號＝時間＋隨機碼：同一毫秒連續改兩次帳號也一定換到不同代
function newAuthGen_() {
  return new Date().getTime().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
}
function bumpAuthCache_() {
  try { CacheService.getScriptCache().put('tyauth_gen', newAuthGen_(), 21600); } catch (e) {}
}
function authUserCached_(empId) {
  var cache = null, key = null;
  try {
    cache = CacheService.getScriptCache();
    key = 'tyauth_' + authCacheGen_() + '_' + String(empId).trim();
    var hit = cache.get(key);
    if (hit) return JSON.parse(hit);
  } catch (e) { cache = null; }   // 快取壞掉就直接讀表，不影響登入
  var rec = findUserRecord_(empId);   // 讀表出錯照樣丟例外給呼叫端
  if (!rec) return null;
  var slim = { empId: rec.empId, name: rec.name, role: rec.role, dept: rec.dept, status: rec.status, shift: rec.shift };
  if (cache) { try { cache.put(key, JSON.stringify(slim), AUTH_CACHE_TTL_); } catch (e) {} }
  return slim;
}

/**
 * 從「帳號管理」表查單一使用者。
 * 回傳含 pw（僅供後端內部比對用），呼叫端務必不要把 pw 傳回前端。
 */
function findUserRecord_(empId) {
  var sh = getUserDbSheet_();
  var shiftIdx = colIndexByName_(sh, '班別');
  var data = sh.getDataRange().getValues();
  var target = String(empId).trim();

  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]).trim() !== target) continue;
    var shift = '晚班';
    if (shiftIdx >= 0) {
      var sv = String(data[r][shiftIdx] || '').trim();
      shift = (sv === '早班') ? '早班' : '晚班';
    }
    return {
      empId:  target,
      name:   String(data[r][1]),
      pw:     String(data[r][2]),
      role:   String(data[r][3]),
      dept:   String(data[r][4]),
      status: String(data[r][5] || 'active'),
      shift:  shift,
      row:    r + 1   // 試算表實際列號，改密碼時要用
    };
  }
  return null;
}

/**
 * 【action: login】登入驗證
 * 收：{ empId, pw }
 * 回：成功 { status:'ok', user:{...}, token:'...' }（不含密碼）
 *     失敗 { status:'err', msg:'...' }
 */
var LOGIN_MAX_FAIL_ = 5;          // 同一工號連續錯幾次就鎖
var LOGIN_LOCK_SEC_ = 15 * 60;    // 鎖多久（秒）
var NEW_PW_MIN_ = 4;              // 預設密碼換新密碼的最短長度

function login(e) {
  try {
    var d = JSON.parse(e.parameter.data || '{}');
    var empId = String(d.empId || '').trim();
    var pw    = String(d.pw || '');

    if (!empId || !pw) {
      return jsonRes({status:'err', msg:'請填寫工號與密碼'});
    }

    var cache = CacheService.getScriptCache();
    var failKey = 'loginfail_' + empId.toLowerCase();
    var fails = Number(cache.get(failKey)) || 0;
    if (fails >= LOGIN_MAX_FAIL_) {
      return jsonRes({status:'err', code:'LOCKED', msg:'密碼錯誤次數過多，請 15 分鐘後再試'});
    }

    var rec = findUserRecord_(empId);
    // 「工號不存在」和「密碼錯誤」回同一句話，不讓人拿來試哪些工號存在
    if (!rec || rec.pw !== pw) {
      cache.put(failKey, String(fails + 1), LOGIN_LOCK_SEC_);
      return jsonRes({status:'err', msg:'工號或密碼錯誤'});
    }
    cache.remove(failKey);
    if (rec.status === 'inactive') {
      return jsonRes({status:'err', msg:'此帳號已被停用，請聯絡管理員'});
    }

    // 還在用預設密碼：沒有先設好新密碼就不發通行證
    var changed = false;
    if (rec.pw === DEFAULT_PW_) {
      var newPw = String(d.newPw || '');
      if (!newPw) return jsonRes({status:'err', code:'MUST_CHANGE', msg:'目前是預設密碼，請先設定新密碼'});
      if (newPw === DEFAULT_PW_ || newPw.length < NEW_PW_MIN_) {
        return jsonRes({status:'err', code:'MUST_CHANGE', msg:'新密碼至少 ' + NEW_PW_MIN_ + ' 個字，且不能是預設密碼'});
      }
      var lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        var sh = getUserDbSheet_();
        sh.getRange(rec.row, 3).setValue("'" + newPw);
        sh.getRange(rec.row, 7).setValue(Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss'));
        SpreadsheetApp.flush();
        bumpAuthCache_();
      } finally {
        lock.releaseLock();
      }
      var after = findUserRecord_(empId);
      if (!after || after.pw !== newPw) return jsonRes({status:'err', msg:'密碼寫入失敗，請再試一次'});
      changed = true;
    }

    return jsonRes({
      status: 'ok',
      changed: changed,
      token:  issueToken_(empId),
      user: {
        empId:  rec.empId,
        name:   rec.name,
        role:   rec.role,
        dept:   rec.dept,
        status: rec.status,
        shift:  rec.shift
      }
    });
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

/**
 * 【action: verifySession】用通行證換回登入者資料
 * 給「記住我」自動登入用：前端只存通行證、不存密碼。
 * 收：{ token }
 */
function verifySession(e) {
  try {
    var d = JSON.parse(e.parameter.data || '{}');
    var u = verifyTokenCore_(d.token);
    // code 給前端判斷要不要登出：INVALID＝通行證真的失效（要登出）；SERVER＝伺服器暫時出錯（不要踢人）
    if (!u) return jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'});
    return jsonRes({status:'ok', user:u});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg:'伺服器暫時無法確認登入狀態：' + err.toString()});
  }
}

/**
 * 【action: changePassword】修改自己的密碼
 * 收：{ token, oldPw, newPw }
 * 身分由通行證決定，不是由前端說了算 → 不能拿來改別人的密碼。
 */
function changePassword(e) {
  try {
    var d = JSON.parse(e.parameter.data || '{}');
    var u = verifyToken_(d.token);
    if (!u) return jsonRes({status:'err', msg:'登入已失效，請重新登入'});

    var oldPw = String(d.oldPw || '');
    var newPw = String(d.newPw || '');
    if (!newPw)            return jsonRes({status:'err', msg:'請輸入新密碼'});
    if (newPw.length < 3)  return jsonRes({status:'err', msg:'新密碼至少 3 個字'});

    if (newPw === DEFAULT_PW_) return jsonRes({status:'err', msg:'新密碼不能是預設密碼'});

    var rec = findUserRecord_(u.empId);
    if (!rec)              return jsonRes({status:'err', msg:'查無此帳號'});
    if (rec.pw !== oldPw)  return jsonRes({status:'err', msg:'原密碼錯誤'});

    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var sh = getUserDbSheet_();
      sh.getRange(rec.row, 3).setValue(newPw);
      bumpAuthCache_();
      sh.getRange(rec.row, 7).setValue(
        Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss')
      );
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }

    // 寫入後重新讀一次確認真的寫進去了，不做「送出就當成功」
    var after = findUserRecord_(u.empId);
    if (!after || after.pw !== newPw) {
      return jsonRes({status:'err', msg:'密碼寫入失敗，請再試一次'});
    }

    return jsonRes({status:'ok', msg:'密碼已更新'});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function upsertUserToUserDB_(empId, name, pw, role, dept, status) {
  bumpAuthCache_();   // 帳號資料變動 → 登入快取作廢
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(empId)) {
      sh.getRange(r + 1, 2).setValue(name);
      sh.getRange(r + 1, 3).setValue(pw);
      sh.getRange(r + 1, 4).setValue(role);
      sh.getRange(r + 1, 5).setValue(dept);
      sh.getRange(r + 1, 6).setValue(status || 'active');
      sh.getRange(r + 1, 7).setValue(now);
      return;
    }
  }
  sh.appendRow(["'" + empId, name, pw, role, dept, status || 'active', now]);
}

function addUser(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var a = accountAuth_(accountToken_(e, d), ACCOUNT_EDIT_ROLES_);
    if (a.fail) return a.fail;
    if (!d.empId || !d.name) return jsonRes({status:'err', msg:'資料不完整'});
    var whyAdd = accountTouchError_(a.user, undefined, d.role || 'fulltime');
    if (whyAdd) return jsonRes({status:'err', code:'ROLE', msg:whyAdd});

    var sh = getUserDbSheet_();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(d.empId)) {
        return jsonRes({status:'err', msg:'此工號已存在'});
      }
    }
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
    sh.appendRow(["'" + d.empId, d.name, d.pw || '123', d.role || 'fulltime', d.dept || '', 'active', now]);
    bumpAuthCache_();
    return jsonRes({status:'ok'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function updateUser(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var a = accountAuth_(accountToken_(e, d), ACCOUNT_EDIT_ROLES_);
    if (a.fail) return a.fail;
    if (!d.empId) return jsonRes({status:'err', msg:'缺少工號'});

    var sh = getUserDbSheet_();
    var shiftIdx = colIndexByName_(sh, '班別');  // 班別欄索引（0-based，容錯順序）
    var data = sh.getDataRange().getValues();
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(d.empId)) {
        // 先驗完再寫（避免改到一半才被擋）
        var whyUpd = accountTouchError_(a.user, String(data[r][3]), d.role);
        if (whyUpd) return jsonRes({status:'err', code:'ROLE', msg:whyUpd});
        if (d.status !== undefined && d.status !== 'active' && d.status !== 'inactive') {
          return jsonRes({status:'err', msg:'狀態不正確：' + d.status});
        }
        if (d.name  !== undefined) sh.getRange(r + 1, 2).setValue(d.name);
        if (d.pw    !== undefined) sh.getRange(r + 1, 3).setValue(d.pw);
        if (d.role  !== undefined) sh.getRange(r + 1, 4).setValue(d.role);
        if (d.dept  !== undefined) sh.getRange(r + 1, 5).setValue(d.dept);
        if (d.status !== undefined) sh.getRange(r + 1, 6).setValue(d.status);
        sh.getRange(r + 1, 7).setValue(now);
        // 班別：前端有帶才寫，只接受 早班/晚班
        if (d.shift !== undefined && shiftIdx >= 0) {
          var sv = (d.shift === '早班') ? '早班' : '晚班';
          sh.getRange(r + 1, shiftIdx + 1).setValue(sv);
        }
        bumpAuthCache_();   // 角色／停用／班別變動要立刻生效
        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到此工號'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function deleteUser(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var a = accountAuth_(accountToken_(e, d), ACCOUNT_EDIT_ROLES_);
    if (a.fail) return a.fail;
    if (!d.empId) return jsonRes({status:'err', msg:'缺少工號'});

    var sh = getUserDbSheet_();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(d.empId)) {
        var whyDel = accountTouchError_(a.user, String(data[r][3]));
        if (whyDel) return jsonRes({status:'err', code:'ROLE', msg:whyDel});
        sh.deleteRow(r + 1);
        bumpAuthCache_();
        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到此工號'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【公告欄同步】── 公告文字寫入「公告欄」分頁，圖片上傳至 Drive 資料夾換成連結
// ════════════════════════════════════════════════════════════

// 取得（或建立）「公告欄」分頁，並確保表頭存在
function getAnnSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(ANN_SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(ANN_SHEET_NAME);
    sh.appendRow(['ID', '標題', '內容', '發布者', '日期', '置頂', '圖片', '更新時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 8)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

// 將 base64 (data URL) 圖片上傳到 Drive 資料夾，回傳可內嵌的縮圖連結；失敗回傳 null
function annUploadImage_(folder, dataUrl, baseName) {
  try {
    var m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    var contentType = m[1];
    var b64 = m[2];
    var ext = (contentType.split('/')[1] || 'png').toLowerCase();
    if (ext === 'jpeg') ext = 'jpg';
    var bytes = Utilities.base64Decode(b64);
    var blob = Utilities.newBlob(bytes, contentType, baseName + '.' + ext);
    var file = folder.createFile(blob);
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
    return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1600';
  } catch (err) {
    return null;
  }
}

// 讀取全部公告 → 回傳給前端（含圖片 Drive 連結陣列）
function getAnnouncements() {
  try {
    var sh = getAnnSheet_();
    var last = sh.getLastRow();
    var rows = [];
    if (last >= 2) {
      var vals = sh.getRange(2, 1, last - 1, 8).getValues();
      for (var i = 0; i < vals.length; i++) {
        var r = vals[i];
        if (r[0] === '' && r[1] === '') continue;
        var imgs = [];
        try { var p = JSON.parse(r[6] || '[]'); if (Array.isArray(p)) imgs = p; } catch (e) {}
        var dateStr = (r[4] instanceof Date)
          ? Utilities.formatDate(r[4], 'Asia/Taipei', 'yyyy-MM-dd')
          : String(r[4] || '');
        var pin = (r[5] === true) || String(r[5]).toLowerCase() === 'true' || r[5] === '是';
        rows.push({
          id: Number(r[0]) || r[0],
          title: String(r[1] || ''),
          content: String(r[2] || ''),
          author: String(r[3] || ''),
          date: dateStr,
          pinned: pin,
          images: imgs
        });
      }
    }
    return jsonRes({status:'ok', rows:rows});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString(), rows:[]});
  }
}

// 新增公告 → 手機推播給全員（2026-12-13 咖哩決定公告全推）。
// 防誤推：舊清單是空的（首次或被清空）不推；一次最多推 3 則；只看「舊清單沒有的 id」，編輯舊公告不會再推。
function pushNewAnnouncements_(list, oldIds, titlePrefix) {
  if (!Object.keys(oldIds).length) return;
  var fresh = list.filter(function (a) { return a.id != null && a.id !== '' && !oldIds[String(a.id)]; }).slice(0, 3);
  var rows = fresh.map(function (a) {
    var txt = String(a.content || '').replace(/\s+/g, ' ').trim();
    return { empId: 'ALL', open: 'news', title: (titlePrefix || '📢 新公告：') + String(a.title || '').slice(0, 40),
      body: (txt.length > 80 ? txt.slice(0, 80) + '…' : txt) || '請打開 APP 查看' };
  });
  if (rows.length) pushNoticeRows_(rows);
}

// 整份覆寫公告（最後寫入為準）。新圖(base64)上傳 Drive 換連結，舊圖(連結)沿用。回傳含連結的完整清單。
function saveAnnouncements(e) {
  var a = authReq_(e, LEAVE_MANAGE_ROLES_); if (a.fail) return a.fail;
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e0) {}
  try {
    var payload = JSON.parse(e.parameter.data || '{}');
    var list = payload.announcements || [];

    var folder = null;
    try { folder = DriveApp.getFolderById(ANN_FOLDER_ID); } catch (e1) { folder = null; }

    var out = [];       // 回傳前端（圖片已換 Drive 連結）
    var sheetRows = [];
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');

    for (var i = 0; i < list.length; i++) {
      var a = list[i] || {};
      var imgsIn = Array.isArray(a.images) ? a.images : [];
      var imgsOut = [];
      for (var j = 0; j < imgsIn.length && j < ANN_MAX_IMAGES; j++) {
        var src = String(imgsIn[j] || '');
        if (src.indexOf('data:') === 0) {
          var url = folder ? annUploadImage_(folder, src, '公告_' + (a.id || '') + '_' + (j + 1) + '_' + Date.now()) : null;
          if (url) imgsOut.push(url); // 上傳失敗則略過該圖（不存 base64，避免撐爆儲存格）
        } else if (src) {
          imgsOut.push(src); // 已是連結，沿用
        }
      }

      out.push({
        id: a.id,
        title: String(a.title || ''),
        content: String(a.content || ''),
        author: String(a.author || ''),
        date: String(a.date || ''),
        pinned: !!a.pinned,
        images: imgsOut
      });

      sheetRows.push([
        a.id != null ? a.id : '',
        String(a.title || ''),
        String(a.content || ''),
        String(a.author || ''),
        String(a.date || ''),
        a.pinned ? true : false,
        JSON.stringify(imgsOut),
        now
      ]);
    }

    var sh = getAnnSheet_();
    var last = sh.getLastRow();
    // 2026-12-13：覆寫前先記下舊公告 id，之後找出「這次新增」的公告推手機通知
    var oldIds = {};
    if (last >= 2) {
      sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (x) { if (x[0] !== '') oldIds[String(x[0])] = true; });
    }
    if (last >= 2) sh.getRange(2, 1, last - 1, 8).clearContent(); // 清舊資料（保留表頭）
    if (sheetRows.length) sh.getRange(2, 1, sheetRows.length, 8).setValues(sheetRows);
    try { pushNewAnnouncements_(out, oldIds); } catch (ePush) { console.error('公告推播失敗：' + ePush); }

    return jsonRes({status:'ok', rows:out, count:out.length});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

// ════════════════════════════════════════════════════════════
// 【宣導事項同步】── 獨立試算表，供首頁「宣導事項」按鈕讀取/編輯
// ════════════════════════════════════════════════════════════

// 取得（或建立）宣導事項分頁，並確保表頭存在
function getDirectiveSheet_() {
  var ss = SpreadsheetApp.openById(DIRECTIVE_SHEET_ID);
  var sh = ss.getSheetByName(DIRECTIVE_SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(DIRECTIVE_SHEET_NAME);
    sh.appendRow(['ID', '標題', '內容', '發布者', '日期', '置頂', '圖片', '更新時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 8)
      .setBackground('#818CF8')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

// 讀取全部宣導事項 → 回傳給前端（含圖片 Drive 連結陣列）
function getDirectives() {
  try {
    var sh = getDirectiveSheet_();
    var last = sh.getLastRow();
    var rows = [];
    if (last >= 2) {
      var vals = sh.getRange(2, 1, last - 1, 8).getValues();
      for (var i = 0; i < vals.length; i++) {
        var r = vals[i];
        if (r[0] === '' && r[1] === '') continue;
        var dateStr = (r[4] instanceof Date)
          ? Utilities.formatDate(r[4], 'Asia/Taipei', 'yyyy-MM-dd')
          : String(r[4] || '');
        var pin = (r[5] === true) || String(r[5]).toLowerCase() === 'true' || r[5] === '是';
        var imgs = [];
        try { var p = JSON.parse(r[6] || '[]'); if (Array.isArray(p)) imgs = p; } catch (e) {}
        rows.push({
          id: Number(r[0]) || r[0],
          title: String(r[1] || ''),
          content: String(r[2] || ''),
          author: String(r[3] || ''),
          date: dateStr,
          pinned: pin,
          images: imgs
        });
      }
    }
    return jsonRes({status:'ok', rows:rows});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString(), rows:[]});
  }
}

// 整份覆寫宣導事項（最後寫入為準）。新圖(base64)上傳 Drive 換連結，舊圖(連結)沿用。
function saveDirectives(e) {
  var a = authReq_(e, LEAVE_MANAGE_ROLES_); if (a.fail) return a.fail;
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e0) {}
  try {
    var payload = JSON.parse(e.parameter.data || '{}');
    var list = payload.directives || [];

    var folder = null;
    try { folder = DriveApp.getFolderById(DIRECTIVE_FOLDER_ID); } catch (e1) { folder = null; }

    var out = [];
    var sheetRows = [];
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');

    for (var i = 0; i < list.length; i++) {
      var a = list[i] || {};
      var imgsIn = Array.isArray(a.images) ? a.images : [];
      var imgsOut = [];
      for (var j = 0; j < imgsIn.length && j < DIRECTIVE_MAX_IMAGES; j++) {
        var src = String(imgsIn[j] || '');
        if (src.indexOf('data:') === 0) {
          var url = folder ? annUploadImage_(folder, src, '宣導_' + (a.id || '') + '_' + (j + 1) + '_' + Date.now()) : null;
          if (url) imgsOut.push(url);
        } else if (src) {
          imgsOut.push(src);
        }
      }

      out.push({
        id: a.id,
        title: String(a.title || ''),
        content: String(a.content || ''),
        author: String(a.author || ''),
        date: String(a.date || ''),
        pinned: !!a.pinned,
        images: imgsOut
      });
      sheetRows.push([
        a.id != null ? a.id : '',
        String(a.title || ''),
        String(a.content || ''),
        String(a.author || ''),
        String(a.date || ''),
        a.pinned ? true : false,
        JSON.stringify(imgsOut),
        now
      ]);
    }

    var sh = getDirectiveSheet_();
    var last = sh.getLastRow();
    // 2026-12-13：覆寫前記下舊宣導 id，之後找出「這次新增」的推手機通知
    var oldDirIds = {};
    if (last >= 2) {
      sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (x) { if (x[0] !== '') oldDirIds[String(x[0])] = true; });
    }
    if (last >= 2) sh.getRange(2, 1, last - 1, 8).clearContent();
    if (sheetRows.length) sh.getRange(2, 1, sheetRows.length, 8).setValues(sheetRows);
    try { pushNewAnnouncements_(out, oldDirIds, '📣 新宣導事項：'); } catch (ePush) { console.error('宣導推播失敗：' + ePush); }

    return jsonRes({status:'ok', rows:out, count:out.length});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

// ════════════════════════════════════════════════════════════
// 【LINE綁定】── 員工帳號與 LINE 帳號綁定
// ════════════════════════════════════════════════════════════

function getLineBindSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('LINE綁定');
  if (!sh) {
    sh = ss.insertSheet('LINE綁定');
    sh.appendRow(['工號', '姓名', 'LINE UserID', '綁定時間', '狀態']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 5)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}


function unbindLine(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var a = authReq_(e); if (a.fail) return a.fail;
    if (!d.empId) return jsonRes({status:'err', msg:'缺少工號'});
    if (String(d.empId) !== String(a.user.empId) && ACCOUNT_EDIT_ROLES_.indexOf(a.user.role) === -1) {
      return jsonRes({status:'err', code:'ROLE', msg:'只能解除自己的綁定'});
    }

    var sh = getLineBindSheet_();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(d.empId)) {
        sh.getRange(r + 1, 5).setValue('unbound');
        return jsonRes({status:'ok'});
      }
    }
    return jsonRes({status:'err', msg:'找不到此工號的綁定紀錄'});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function getLineBinding(e) {
  try {
    var empId = String((e && e.parameter && e.parameter.empId) || '');
    var a = authReq_(e); if (a.fail) return a.fail;
    if (!empId) return jsonRes({status:'err', msg:'缺少工號'});
    if (empId !== String(a.user.empId) && ACCOUNT_REVIEW_ROLES_.indexOf(a.user.role) === -1) {
      return jsonRes({status:'err', code:'ROLE', msg:'只能查自己的綁定'});
    }

    var sh = getLineBindSheet_();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === empId) {
        return jsonRes({
          status:'ok',
          bound: String(data[r][4]) === 'bound',
          empId: empId,
          name: String(data[r][1]),
          lineUserId: String(data[r][2]),
          boundAt: String(data[r][3])
        });
      }
    }
    return jsonRes({status:'ok', bound:false, empId:empId});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function getLineBindings() {
  try {
    var sh = getLineBindSheet_();
    var data = sh.getDataRange().getValues();
    var list = [];
    for (var r = 1; r < data.length; r++) {
      if (!data[r][0]) continue;
      list.push({
        empId: String(data[r][0]),
        name: String(data[r][1]),
        lineUserId: String(data[r][2]),
        boundAt: String(data[r][3]),
        status: String(data[r][4])
      });
    }
    return jsonRes({status:'ok', list:list});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString(), list:[]});
  }
}

// ════════════════════════════════════════════════════════════
// 【LINE綁定驗證碼】
// ════════════════════════════════════════════════════════════

function getLineCodeSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('LINE驗證碼');
  if (!sh) {
    sh = ss.insertSheet('LINE驗證碼');
    sh.appendRow(['工號', '姓名', '驗證碼', '產生時間', '狀態', '過期時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

function genCode6_() {
  var n = Math.floor(Math.random() * 1000000);
  var s = String(n);
  while (s.length < 6) s = '0' + s;
  return s;
}

function generateLineCode(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    // 驗證碼只能替自己產生，否則任何人都能把自己的 LINE 綁到別人工號上
    var a = authReq_(e); if (a.fail) return a.fail;
    d.empId = a.user.empId; d.name = a.user.name;
    if (!d.empId) return jsonRes({status:'err', msg:'缺少工號'});

    var sh = getLineCodeSheet_();
    var data = sh.getDataRange().getValues();
    var now = new Date();
    var nowStr = Utilities.formatDate(now, 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
    var expireAt = new Date(now.getTime() + 5 * 60 * 1000);
    var expireStr = Utilities.formatDate(expireAt, 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');

    var code = genCode6_();

    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(d.empId)) {
        sh.getRange(r + 1, 2).setValue(d.name || data[r][1]);
        sh.getRange(r + 1, 3).setValue(code);
        sh.getRange(r + 1, 4).setValue(nowStr);
        sh.getRange(r + 1, 5).setValue('pending');
        sh.getRange(r + 1, 6).setValue(expireStr);
        return jsonRes({status:'ok', code:code, expireAt:expireStr});
      }
    }
    sh.appendRow(["'" + d.empId, d.name || '', code, nowStr, 'pending', expireStr]);
    return jsonRes({status:'ok', code:code, expireAt:expireStr});
  } catch(err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function findEmpIdByLineCode_(code) {
  var sh = getLineCodeSheet_();
  var data = sh.getDataRange().getValues();
  var now = new Date();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][2]) === String(code) && String(data[r][4]) === 'pending') {
      var expireAt = data[r][5];
      var expireDate = (expireAt instanceof Date) ? expireAt : new Date(String(expireAt).replace(/\//g, '-'));
      if (now.getTime() > expireDate.getTime()) {
        sh.getRange(r + 1, 5).setValue('expired');
        return null;
      }
      sh.getRange(r + 1, 5).setValue('used');
      return { empId: String(data[r][0]), name: String(data[r][1]) };
    }
  }
  return null;
}

// ════════════════════════════════════════════════════════════
// 【LINE Bot Webhook】
// ════════════════════════════════════════════════════════════

function isLineWebhook_(e) {
  try {
    if (e.parameter && e.parameter.action) return false;
    if (!e.postData || !e.postData.contents) return false;
    var body = JSON.parse(e.postData.contents);
    return !!(body && Array.isArray(body.events));
  } catch (err) {
    return false;
  }
}

// 處理LINE Webhook事件主體
function handleLineWebhook_(e) {
  try {
    // GAS 讀不到 LINE 的簽章標頭，改用網址上的暗號：指令碼屬性 LINE_WEBHOOK_KEY 有設定時，
    // Webhook URL 要帶 ?key=同一組值，沒帶或不符一律忽略（避免偽造請假核准）
    var hookKey = PropertiesService.getScriptProperties().getProperty('LINE_WEBHOOK_KEY');
    if (hookKey && String((e.parameter && e.parameter.key) || '') !== hookKey) {
      return jsonRes({status:'err', msg:'invalid key'});
    }
    var body = JSON.parse(e.postData.contents);

    var expectedBotId = PropertiesService.getScriptProperties().getProperty('LINE_BOT_USER_ID');
    if (expectedBotId && body.destination !== expectedBotId) {
      console.error('Webhook destination 不符（' + body.destination + '），忽略此請求');
      return jsonRes({status:'err', msg:'invalid destination'});
    }

    var events = body.events || [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];

      if (ev.type === 'postback') {
        handlePostback_(ev);
        continue;
      }

      // 機器人被加入群組／聊天室 → 自動記錄 groupId，供明日哨表群組推播
      if (ev.type === 'join') {
        var src = ev.source || {};
        var gid = src.groupId || src.roomId || '';
        if (gid) {
          writeSetting_('tomorrowPostGroupId', gid);
          if (ev.replyToken) {
            replyLineMessage_(ev.replyToken,
              '✅ 已記錄本群組。\n要看明天的完整哨表，請私訊本帳號輸入「明日哨表」。');
          }
        }
        continue;
      }

      // ── 群組/聊天室來源：只接受推播，不回應任何文字訊息 ──
      //   2026-10-02 咖哩決定：「明日哨表」也只開放私訊查，群組不回，避免很多人在群組一直打造成洗版
      var sourceType = (ev.source && ev.source.type) || 'user';
      if ((sourceType === 'group' || sourceType === 'room') && ev.type === 'message') continue;

      if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') continue;

      var lineUserId = (ev.source && ev.source.userId) || '';
      var replyToken = ev.replyToken || '';
      var text = String(ev.message.text || '').trim();

      if (!lineUserId || !replyToken) continue;

      if (/^\d{6}$/.test(text)) {
        var matched = findEmpIdByLineCode_(text);
        if (matched) {
          var bindResult = bindLine_internal_(matched.empId, matched.name, lineUserId);
          if (bindResult.status === 'ok') {
            replyLineMessage_(replyToken,
              '✅ 綁定成功！\n工號：' + matched.empId + '\n姓名：' + matched.name + '\n\n之後系統通知將透過此 LINE 帳號發送。');
          } else {
            replyLineMessage_(replyToken, '❌ 綁定失敗：' + (bindResult.msg || '請重新產生驗證碼後再試一次'));
          }
        } else {
          replyLineMessage_(replyToken, '❌ 驗證碼錯誤或已過期，請回到 APP「綁定 LINE 通知」重新產生驗證碼（5分鐘內有效）。');
        }
      } else if (text === '解除綁定') {
        var unbindResult = unbindLine_internal_(lineUserId);
        if (unbindResult.status === 'ok') {
          replyLineMessage_(replyToken, '✅ 已解除綁定（工號：' + unbindResult.empId + '）。\n如需再次綁定，請回到 APP 重新產生驗證碼。');
        } else {
          replyLineMessage_(replyToken, '⚠️ ' + (unbindResult.msg || '查無綁定紀錄，您尚未綁定任何工號。'));
        }
      } else if (text.indexOf('請假') !== -1 || text === '排休' || text === '我要請假') {
        replyLineFlex_(replyToken, '📝 請假申請', buildLeaveEntryFlex_());
      } else if (text === '明日哨表' || text === '完整哨表') {
        replyFullPost_(replyToken);
      } else if (text.indexOf('今日哨點') !== -1) {
        handleMyTodayPost_(lineUserId, replyToken);
      } else if (text.indexOf('哨點') !== -1 || text.indexOf('上哪') !== -1) {
        handleMyTomorrowPost_(lineUserId, replyToken);
      } else if (handleScheduleQuery_(text, lineUserId, replyToken)) {
        // 班表查詢類指令已於 handleScheduleQuery_ 內處理完畢
      } else {
        replyLineMessage_(replyToken,
          '👋 歡迎使用天鷹保全通知機器人\n\n' +
          '🔗 綁定帳號：請至 APP「設定」→「綁定 LINE 通知」產生6位數驗證碼，並於5分鐘內輸入此處完成綁定。\n\n' +
          '📅 班表查詢：輸入「本週班表」「本月班表」「今日班表」「明日班表」\n\n' +
          '📝 請假申請：輸入「請假」開啟線上請假表單。\n\n' +
          '📍 今日／明日哨點：輸入「今日哨點」或「哨點」查詢執勤位置。\n\n' +
          '📋 明日完整哨表：輸入「明日哨表」。\n\n' +
          '🔓 解除綁定：輸入「解除綁定」即可解除目前 LINE 帳號與工號的連結。');
      }
    }
    return jsonRes({status:'ok'});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function replyLineMessage_(replyToken, text) {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token) return;

    UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token },
      payload: JSON.stringify({
        replyToken: replyToken,
        messages: [{ type: 'text', text: text }]
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('replyLineMessage_ 失敗：' + err.toString());
  }
}

function replyLineFlex_(replyToken, altText, flexContents) {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token) return;

    UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token },
      payload: JSON.stringify({
        replyToken: replyToken,
        messages: [{
          type: 'flex',
          altText: altText,
          contents: flexContents
        }]
      }),
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('replyLineFlex_ 失敗：' + err.toString());
  }
}

function bindLine_internal_(empId, name, lineUserId) {
  try {
    var sh = getLineBindSheet_();
    var data = sh.getDataRange().getValues();
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');

    for (var r = 1; r < data.length; r++) {
      if (String(data[r][2]) === String(lineUserId)
          && String(data[r][4]) === 'bound'
          && String(data[r][0]) !== String(empId)) {
        return { status: 'err', msg: '此 LINE 帳號已綁定其他工號（' + String(data[r][0]) + '），請先解除綁定' };
      }
    }

    for (var r2 = 1; r2 < data.length; r2++) {
      if (String(data[r2][0]) === String(empId)) {
        sh.getRange(r2 + 1, 2).setValue(name || data[r2][1]);
        sh.getRange(r2 + 1, 3).setValue(lineUserId);
        sh.getRange(r2 + 1, 4).setValue(now);
        sh.getRange(r2 + 1, 5).setValue('bound');
        return { status: 'ok' };
      }
    }
    sh.appendRow(["'" + empId, name || '', lineUserId, now, 'bound']);
    return { status: 'ok' };
  } catch (err) {
    return { status: 'err', msg: err.toString() };
  }
}

function unbindLine_internal_(lineUserId) {
  try {
    var sh = getLineBindSheet_();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][2]) === String(lineUserId) && String(data[r][4]) === 'bound') {
        sh.getRange(r + 1, 5).setValue('unbound');
        return { status: 'ok', empId: String(data[r][0]) };
      }
    }
    return { status: 'err', msg: '查無綁定紀錄' };
  } catch (err) {
    return { status: 'err', msg: err.toString() };
  }
}

// ════════════════════════════════════════════════════════════
// 【請假 LINE 通知】── Flex Message 卡片式推播 + 按鈕審核
// ════════════════════════════════════════════════════════════

var LEAVE_APPROVER_ROLES_ = ['captain', 'vicecaptain', 'leader', 'admin', 'executive'];

// 2026-07-14：請假送出通知改版——LINE 免費推播額度有限，原本整部門主管
// 全推太浪費。角色階級 captain(隊長) > vicecaptain(副隊長) > leader(帶班
// 幹部)，同班別只推給階級最高的一位；並列最高就都推（現況咖哩確認同班
// 別不會並列，但保留這個容錯，避免哪天真的並列時漏推）。
// admin 不分班別、不分部門，維持全部都收；executive 改為不再自動收。
var LEAVE_ROLE_RANK_ = { captain: 1, vicecaptain: 2, leader: 3 };

// 找「該部門＋該班別」階級最高的主管（可能並列多位）＋不分班別都收的 admin
function getShiftLeaveSupervisors_(dept, shift) {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  var shiftIdx = colIndexByName_(sh, '班別');
  var list = [];
  var bestRank = null;
  var bestOnes = [];
  for (var r = 1; r < data.length; r++) {
    var empId = String(data[r][0]);
    if (!empId) continue;
    var role = String(data[r][3]);
    var udept = String(data[r][4]);
    var status = String(data[r][5] || 'active');
    if (status !== 'active') continue;
    if (role === 'admin') { list.push({ empId: empId, name: String(data[r][1]), role: role }); continue; }
    var rank = LEAVE_ROLE_RANK_[role];
    if (rank === undefined) continue; // vicecaptain/leader/captain 以外（含 executive）不再自動推
    if (udept !== dept) continue;
    var sv = (shiftIdx >= 0) ? String(data[r][shiftIdx] || '').trim() : '';
    if (sv !== shift) continue;
    if (bestRank === null || rank < bestRank) {
      bestRank = rank;
      bestOnes = [{ empId: empId, name: String(data[r][1]), role: role }];
    } else if (rank === bestRank) {
      bestOnes.push({ empId: empId, name: String(data[r][1]), role: role });
    }
  }
  return list.concat(bestOnes);
}

var LEAVE_TYPE_COLOR_ = {
  '事假': '#FB923C',
  '病假': '#F87171',
  '排休': '#818CF8',
  '特休': '#4ADE80',
  '公假': '#3B82F6',
  '婚假': '#F0C040',
  '喪假': '#6B7280',
  '產假': '#F87171',
  '陪產假': '#818CF8'
};

function getDeptSupervisors_(dept) {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  var list = [];
  for (var r = 1; r < data.length; r++) {
    var empId = String(data[r][0]);
    if (!empId) continue;
    var role = String(data[r][3]);
    var udept = String(data[r][4]);
    var status = String(data[r][5] || 'active');
    if (status !== 'active') continue;
    if (LEAVE_APPROVER_ROLES_.indexOf(role) === -1) continue;
    if ((role === 'admin' || role === 'executive') || udept === dept) {
      list.push({ empId: empId, name: String(data[r][1]), role: role });
    }
  }
  return list;
}

// 事故報告/匿名表揚 通知用：不分部門，只看角色（全公司主管+管理員都收）
function getExecutivesAndAdmins_() {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  var list = [];
  for (var r = 1; r < data.length; r++) {
    var empId = String(data[r][0]);
    if (!empId) continue;
    var role = String(data[r][3]);
    var status = String(data[r][5] || 'active');
    if (status !== 'active') continue;
    if (role !== 'admin' && role !== 'executive') continue;
    list.push({ empId: empId, name: String(data[r][1]), role: role });
  }
  return list;
}

function getLineUserIdByEmpId_(empId) {
  var sh = getLineBindSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(empId) && String(data[r][4]) === 'bound') {
      return String(data[r][2]);
    }
  }
  return null;
}

// ════════════════════════════════════════════════════════════
// 【LINE 推播紀錄】2026-10-02 新增
//   LINE 免費訊息額度：push 到「個人」算 1 則；push 到「群組」＝群組有幾人就算幾則
//   （LINE 官方計費規則：依收到訊息的人數計算）。reply（回覆使用者打的字）不算額度。
//   之前以為群組只算 1 則，把逐人推播改成群組推播並沒有省到額度。
//   每次推播都記一筆到「推播紀錄」分頁，額度又燒光時直接看這張表就知道是誰花的。
// ════════════════════════════════════════════════════════════
function logPush_(to, summary, code) {
  try {
    var isGroup = /^[CR]/.test(String(to || ''));   // C 開頭＝群組、R 開頭＝多人聊天室、U 開頭＝個人
    var n = isGroup ? getGroupMemberCount_(String(to)) : 1;
    var sh = ss_().getSheetByName('推播紀錄');
    if (!sh) {
      sh = ss_().insertSheet('推播紀錄');
      sh.appendRow(['時間', '對象', '估計則數', 'HTTP', '內容摘要']);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, 5).setBackground('#D4A800').setFontColor('#0A0C10').setFontWeight('bold');
    }
    sh.appendRow([
      Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss'),
      isGroup ? '群組' : '個人',
      code === 200 ? n : 0,      // 失敗的推播不扣額度
      code,
      String(summary || '').replace(/\s+/g, ' ').slice(0, 60)
    ]);
  } catch (err) {
    console.error('logPush_ 失敗（不影響推播本身）：' + err.toString());
  }
}

// 群組人數（快取 6 小時，避免每次推播都多打一次 API；此 API 本身不扣額度）
function getGroupMemberCount_(groupId) {
  var cache = CacheService.getScriptCache();
  var key = 'grpcnt_' + groupId;
  var hit = cache.get(key);
  if (hit) return Number(hit);
  try {
    var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
    var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/group/' + groupId + '/members/count', {
      headers: { 'Authorization': 'Bearer ' + token }, muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) return -1;   // -1＝查不到人數
    var n = Number(JSON.parse(resp.getContentText()).count) || -1;
    if (n > 0) cache.put(key, String(n), 21600);
    return n;
  } catch (err) {
    return -1;
  }
}

// 【診斷】在 Apps Script 編輯器選這個函式執行，看執行紀錄：
//   本月已用／上限、群組人數、最近 7 天每天各類訊息用了幾則（LINE 官方統計）
function 診斷LINE訊息用量() {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) { Logger.log('❌ 沒有 LINE_CHANNEL_ACCESS_TOKEN'); return; }
  var get = function (path) {
    var r = UrlFetchApp.fetch('https://api.line.me' + path, { headers: { 'Authorization': 'Bearer ' + token }, muteHttpExceptions: true });
    return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : { _err: r.getResponseCode() + ' ' + r.getContentText() };
  };
  var quota = get('/v2/bot/message/quota');
  var used = get('/v2/bot/message/quota/consumption');
  Logger.log('① 本月免費額度：' + (quota.value != null ? quota.value : JSON.stringify(quota)) +
    '　已用：' + (used.totalUsage != null ? used.totalUsage : JSON.stringify(used)));

  var groupId = readSettingStr_('tomorrowPostGroupId', '');
  if (groupId) {
    CacheService.getScriptCache().remove('grpcnt_' + groupId);
    var n = getGroupMemberCount_(groupId);
    Logger.log('② 哨表群組人數：' + n + ' 人 → 每推一次到群組就扣 ' + n + ' 則');
    Logger.log('   每天 21:00 明日哨表推播 → 一個月約 ' + (n * 30) + ' 則（免費額度 ' + quota.value + '）');
  } else {
    Logger.log('② 沒有設定哨表群組');
  }

  Logger.log('③ 最近 7 天每天用量（LINE 官方統計，前一天的數字隔天才出來；apiPush＝程式推播、apiReply＝回覆不扣額度）');
  for (var i = 1; i <= 7; i++) {
    var d = new Date(Date.now() - i * 86400000);
    var ymd = Utilities.formatDate(d, 'Asia/Tokyo', 'yyyyMMdd');   // LINE 統計用日本時間的日期
    var st = get('/v2/bot/insight/message/delivery?date=' + ymd);
    if (st._err) { Logger.log('   ' + ymd + '：查詢失敗 ' + st._err); continue; }
    if (st.status !== 'ready') { Logger.log('   ' + ymd + '：統計尚未產生（' + st.status + '）'); continue; }
    Logger.log('   ' + ymd + '：程式推播 apiPush=' + (st.apiPush || 0) +
      '　群發 broadcast=' + (st.broadcast || 0) + '　分眾 targeting=' + (st.targeting || 0) +
      '　回覆 apiReply=' + (st.apiReply || 0) + '（不扣額度）');
  }
  Logger.log('④ 之後每一次推播都會記在「推播紀錄」分頁（時間／個人或群組／估計則數／內容），額度又燒光時看那張表');
}

function getLeaveTypeColor_(type) {
  return LEAVE_TYPE_COLOR_[type] || '#818CF8';
}

function pushLineMessage_(lineUserId, text) {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token || !lineUserId) return;

    var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token },
      payload: JSON.stringify({
        to: lineUserId,
        messages: [{ type: 'text', text: text }]
      }),
      muteHttpExceptions: true
    });
    logPush_(lineUserId, text, resp.getResponseCode());
  } catch (err) {
    console.error('pushLineMessage_ 失敗：' + err.toString());
  }
}

function pushLineFlex_(lineUserId, altText, flexContents) {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token || !lineUserId) {
      console.error('pushLineFlex_ 略過：' + (!token ? '無 Token' : '無 lineUserId'));
      return;
    }

    var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token },
      payload: JSON.stringify({
        to: lineUserId,
        messages: [{
          type: 'flex',
          altText: altText,
          contents: flexContents
        }]
      }),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    logPush_(lineUserId, altText, code);
    if (code !== 200) {
      console.error('pushLineFlex_ 推播失敗 HTTP ' + code + '：' + resp.getContentText());
    }
  } catch (err) {
    console.error('pushLineFlex_ 失敗：' + err.toString());
  }
}

// ★ 唯一修改處：把「期間 + 天數」改為「請假日期」逐日列出
// d.dates 為前端傳入的日期陣列，格式 ["2026-07-04","2026-07-06",...]
function buildLeaveApprovalFlex_(d) {
  var color = getLeaveTypeColor_(d.type);
  // 將 dates 陣列轉為「07/04、07/06、07/08（共 N 天）」；若無 dates 則 fallback 原本期間格式
  var dates = Array.isArray(d.dates) ? d.dates : [];
  var datesText = dates.length
    ? dates.map(function(dt){ return String(dt).slice(5).replace('-', '/'); }).join('、') + '（共 ' + dates.length + ' 天）'
    : (d.startDate || '') + ' ~ ' + (d.endDate || '') + '（' + (d.days || 0) + ' 天）';

  return {
    type: 'bubble',
    size: 'mega',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: color,
      paddingAll: '16px',
      contents: [
        { type: 'text', text: '📋 請假申請待審核', color: '#0A0C10', weight: 'bold', size: 'md' }
      ]
    },
    body: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#111827',
      paddingAll: '16px',
      spacing: 'md',
      contents: [
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '申請人', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: d.name + '（' + d.empId + '）', color: '#F5F5F5', size: 'sm', flex: 5, wrap: true }
          ]
        },
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '單位', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: d.dept || '-', color: '#F5F5F5', size: 'sm', flex: 5, wrap: true }
          ]
        },
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '假別', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: d.type || '-', color: color, size: 'sm', flex: 5, weight: 'bold' }
          ]
        },
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '請假日期', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: datesText, color: '#F5F5F5', size: 'sm', flex: 5, wrap: true }
          ]
        }
      ].concat(d.reason ? [{
        type: 'box', layout: 'baseline', spacing: 'sm',
        contents: [
          { type: 'text', text: '原因', color: '#8A95A8', size: 'sm', flex: 2 },
          { type: 'text', text: String(d.reason), color: '#F5F5F5', size: 'sm', flex: 5, wrap: true }
        ]
      }] : [])
    },
    footer: {
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      paddingAll: '12px',
      backgroundColor: '#0A0C10',
      contents: [
        {
          type: 'button',
          style: 'primary',
          color: '#4ADE80',
          action: {
            type: 'postback',
            label: '✅ 核准',
            data: 'leaveAction=approved&id=' + encodeURIComponent(d.id),
            displayText: '核准「' + d.name + '」的' + (d.type || '請假') + '申請'
          }
        },
        {
          type: 'button',
          style: 'primary',
          color: '#F87171',
          action: {
            type: 'postback',
            label: '❌ 駁回',
            data: 'leaveAction=rejected&id=' + encodeURIComponent(d.id),
            displayText: '駁回「' + d.name + '」的' + (d.type || '請假') + '申請'
          }
        }
      ]
    }
  };
}

function buildLeaveResultFlex_(leaveInfo, decision) {
  var isApproved = (decision === 'approved');
  var color = isApproved ? '#4ADE80' : '#F87171';
  var resultText = isApproved ? '✅ 已核准' : '❌ 已駁回';
  var typeColor = getLeaveTypeColor_(leaveInfo.type);

  return {
    type: 'bubble',
    size: 'mega',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: color,
      paddingAll: '16px',
      contents: [
        { type: 'text', text: '📋 請假審核結果', color: '#0A0C10', weight: 'bold', size: 'md' }
      ]
    },
    body: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#111827',
      paddingAll: '16px',
      spacing: 'md',
      contents: [
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '假別', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: leaveInfo.type || '-', color: typeColor, size: 'sm', flex: 5, weight: 'bold' }
          ]
        },
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '期間', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: (leaveInfo.startDate || '') + ' ~ ' + (leaveInfo.endDate || ''), color: '#F5F5F5', size: 'sm', flex: 5, wrap: true }
          ]
        },
        {
          type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [
            { type: 'text', text: '天數', color: '#8A95A8', size: 'sm', flex: 2 },
            { type: 'text', text: String(leaveInfo.days || '') + ' 天', color: '#F5F5F5', size: 'sm', flex: 5 }
          ]
        },
        {
          type: 'separator', color: '#1F2937'
        },
        {
          type: 'box', layout: 'vertical', paddingTop: 'md',
          contents: [
            { type: 'text', text: '審核結果', color: '#8A95A8', size: 'sm' },
            { type: 'text', text: resultText, color: color, size: 'xl', weight: 'bold', margin: 'sm' }
          ]
        }
      ]
    }
  };
}

function notifyLeaveSubmitted_(d) {
  try {
    var supervisors = getShiftLeaveSupervisors_(d.dept || '', d.shift || '');
    if (supervisors.length === 0) return;

    // 站內通知（2026-10-09）：審核主管每人一筆，點進去直接開請假審核；沒綁 LINE 也收得到
    var noticeRows = supervisors.map(function (sv) {
      return { empId: sv.empId, type: 'leaveNew', title: '請假待審核：' + (d.name || '') + (d.shift ? '（' + d.shift + '）' : ''),
        body: leaveNoticeBody_(d) };
    });
    addNotices_(noticeRows);
    // 2026-12-13：手機推播優先；有手機收到的主管不再發 LINE，沒收到才退回 LINE（審核按鈕在 LINE 卡片上，所以沒開手機通知的人照舊收）
    var appPush = pushNoticeRows_(noticeRows);

    var flex = buildLeaveApprovalFlex_(d);
    var altText = '📋 ' + d.name + ' 送出' + (d.type || '請假') + '申請，請審核';

    for (var i = 0; i < supervisors.length; i++) {
      if (appPush.delivered[supervisors[i].empId]) continue;
      var lineUserId = getLineUserIdByEmpId_(supervisors[i].empId);
      if (lineUserId) pushLineFlex_(lineUserId, altText, flex);
    }
  } catch (err) {
    console.error('notifyLeaveSubmitted_ 失敗：' + err.toString());
  }
}

// 請假站內通知的內容：假別｜期間｜天數（＋事由）
function leaveNoticeBody_(d) {
  var period = (d.startDate || '') + (d.endDate && d.endDate !== d.startDate ? ' ~ ' + d.endDate : '');
  var lines = [(d.type || '請假') + '　' + period + (d.days ? '（' + d.days + ' 天）' : '')];
  if (d.reason) lines.push('事由：' + d.reason);
  return lines.join('\n');
}

function notifyLeaveResult_(leaveInfo, decision) {
  try {
    // 站內通知（2026-10-09）：申請人一定收得到審核結果，沒綁 LINE 也一樣
    var resultRows = [{ empId: leaveInfo.empId, type: 'leaveResult',
      title: '請假' + (decision === 'approved' ? '已核准 ✅' : '已駁回 ❌'), body: leaveNoticeBody_(leaveInfo) }];
    addNotices_(resultRows);
    // 2026-12-13：手機推播優先，有收到就不發 LINE
    if (pushNoticeRows_(resultRows).delivered[String(leaveInfo.empId)]) return;
    var lineUserId = getLineUserIdByEmpId_(leaveInfo.empId);
    if (!lineUserId) return;

    var flex = buildLeaveResultFlex_(leaveInfo, decision);
    var resultText = (decision === 'approved') ? '已核准' : '已駁回';
    var altText = '📋 您的' + (leaveInfo.type || '請假') + '申請' + resultText;

    pushLineFlex_(lineUserId, altText, flex);
  } catch (err) {
    console.error('notifyLeaveResult_ 失敗：' + err.toString());
  }
}

// 處理 postback 事件：請假審核按鈕 + 班表查詢早晚班選擇按鈕
function handlePostback_(ev) {
  try {
    var replyToken = ev.replyToken || '';
    var dataStr = (ev.postback && ev.postback.data) || '';
    var params = {};
    dataStr.split('&').forEach(function(pair) {
      var kv = pair.split('=');
      if (kv.length === 2) params[kv[0]] = decodeURIComponent(kv[1]);
    });

    // ── 班表查詢：早晚班選擇按鈕 ──
    if (params.scheduleQuery) {
      handleScheduleResultPostback_(params, ev);
      return;
    }

    if (params.leaveAction !== 'approved' && params.leaveAction !== 'rejected') return;

    var id = params.id;
    var decision = params.leaveAction;

    var sh = getLeaveSheet();
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(id)) {
        var currentStatus = String(data[r][10]);

        if (currentStatus !== 'pending') {
          if (replyToken) {
            replyLineMessage_(replyToken, '⚠️ 此請假申請已審核過（目前狀態：' +
              (currentStatus === 'approved' ? '✅ 已核准' : '❌ 已駁回') + '），無需重複操作。');
          }
          return;
        }

        sh.getRange(r + 1, 11).setValue(decision);

        var leaveInfo = {
          empId: String(data[r][1]),
          name: String(data[r][2]),
          type: String(data[r][4]),
          startDate: normDate_(data[r][6]),
          endDate: normDate_(data[r][7]),
          days: data[r][8]
        };

        notifyLeaveResult_(leaveInfo, decision);

        if (replyToken) {
          var resultText = (decision === 'approved') ? '✅ 已核准' : '❌ 已駁回';
          replyLineMessage_(replyToken,
            resultText + '「' + leaveInfo.name + '」的' + (leaveInfo.type || '請假') + '申請\n' +
            '期間：' + leaveInfo.startDate + ' ~ ' + leaveInfo.endDate + '（' + leaveInfo.days + '天）');
        }
        return;
      }
    }

    if (replyToken) {
      replyLineMessage_(replyToken, '❌ 找不到對應的請假申請單（id=' + id + '），可能已被刪除。');
    }
  } catch (err) {
    console.error('handlePostback_ 失敗：' + err.toString());
  }
}

// ════════════════════════════════════════════════════════════
// 【班表查詢 Bot】── 本週/本月（早晚班選擇）、今日/明日（自動判斷）
// ════════════════════════════════════════════════════════════

function getTaipeiToday_() {
  var now = new Date();
  var dowName = Utilities.formatDate(now, 'Asia/Taipei', 'EEEE');
  return {
    year:  Number(Utilities.formatDate(now, 'Asia/Taipei', 'yyyy')),
    month: Number(Utilities.formatDate(now, 'Asia/Taipei', 'M')),
    day:   Number(Utilities.formatDate(now, 'Asia/Taipei', 'd')),
    dow:   WEEKDAY_MAP_[dowName] || 1
  };
}

function getEmpIdByLineUserId_(lineUserId) {
  var sh = getLineBindSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][2]) === String(lineUserId) && String(data[r][4]) === 'bound') {
      return { empId: String(data[r][0]), name: String(data[r][1]) };
    }
  }
  return null;
}

function getEmpNameByEmpId_(empId) {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(empId)) return String(data[r][1]);
  }
  return null;
}

function getScheduleSheet_(shiftType) {
  var cfg = SCHEDULE_SHEETS_[shiftType];
  if (!cfg) return null;
  var ss = SpreadsheetApp.openById(cfg.id);
  var sh = ss.getSheetByName(cfg.sheetName);
  if (!sh) sh = ss.getSheets()[0];
  return sh;
}

function readEmployeeShiftsFromSheet_(sh, name, dayCount) {
  if (!sh) return null;
  var data = sh.getDataRange().getValues();
  for (var r = 0; r < data.length; r++) {
    if (String(data[r][1]) === name) {
      var shifts = [];
      for (var i = 0; i < dayCount; i++) {
        shifts.push(String(data[r][i + 2] || '-').trim());
      }
      return shifts;
    }
  }
  return null;
}

function getEmployeeShifts_(shiftType, name) {
  var today = getTaipeiToday_();
  var dayCount = getDaysInMonth_(today.year, today.month);
  return readEmployeeShiftsFromSheet_(getScheduleSheet_(shiftType), name, dayCount);
}

function findEmployeeShiftsAuto_(name) {
  var today = getTaipeiToday_();
  var dayCount = getDaysInMonth_(today.year, today.month);
  for (var key in SCHEDULE_SHEETS_) {
    var shifts = readEmployeeShiftsFromSheet_(getScheduleSheet_(key), name, dayCount);
    if (shifts) return { shiftType: key, shifts: shifts };
  }
  return null;
}

function buildShiftSelectFlex_(queryType) {
  var title = (queryType === 'week') ? '📅 本週班表查詢' : '📅 本月班表查詢';
  var dispPrefix = (queryType === 'week') ? '本週' : '本月';
  return {
    type: 'bubble', size: 'kilo',
    body: {
      type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'md',
      contents: [
        { type: 'text', text: title, color: '#F5F5F5', weight: 'bold', size: 'md' },
        { type: 'text', text: '請選擇查詢的班別：', color: '#8A95A8', size: 'sm' }
      ]
    },
    footer: {
      type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '12px', backgroundColor: '#0A0C10',
      contents: [
        {
          type: 'button', style: 'primary', color: '#F0C040',
          action: { type: 'postback', label: '☀️ 早班', data: 'scheduleQuery=' + queryType + '&shift=early', displayText: dispPrefix + '早班班表' }
        },
        {
          type: 'button', style: 'primary', color: '#818CF8',
          action: { type: 'postback', label: '🌙 晚班', data: 'scheduleQuery=' + queryType + '&shift=late', displayText: dispPrefix + '晚班班表' }
        }
      ]
    }
  };
}

function buildWeekScheduleFlex_(name, shifts, monday, today, shiftLabel) {
  var weekdayLabels = ['一', '二', '三', '四', '五', '六', '日'];
  var dayCount = getDaysInMonth_(today.year, today.month);
  var rows = [];
  for (var i = 0; i < 7; i++) {
    var dayNum = monday + i;
    var info, dateLabel;
    if (dayNum >= 1 && dayNum <= dayCount) {
      var code = shifts[dayNum - 1] || '-';
      info = SHIFT_INFO_[code] || SHIFT_INFO_['-'];
      dateLabel = today.month + '/' + (dayNum < 10 ? '0' + dayNum : dayNum);
    } else {
      info = { label: '跨月（暫不支援）', time: '—', color: '#6B7280' };
      dateLabel = '—';
    }
    rows.push({
      type: 'box', layout: 'horizontal', spacing: 'sm',
      contents: [
        { type: 'text', text: dateLabel + '（' + weekdayLabels[i] + '）', color: '#8A95A8', size: 'sm', flex: 4 },
        { type: 'text', text: info.label, color: info.color, size: 'sm', weight: 'bold', flex: 3 },
        { type: 'text', text: info.time, color: '#F5F5F5', size: 'xs', flex: 4, align: 'end' }
      ]
    });
  }
  return {
    type: 'bubble', size: 'mega',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: '#818CF8', paddingAll: '16px',
      contents: [{ type: 'text', text: '📅 ' + name + ' 本週' + shiftLabel + '班表', color: '#0A0C10', weight: 'bold', size: 'md' }]
    },
    body: {
      type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'md',
      contents: rows
    }
  };
}

function buildMonthScheduleText_(name, shifts, today, shiftLabel) {
  var weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'];
  var todayDowJs = today.dow % 7;
  var firstDow = ((todayDowJs - (today.day - 1)) % 7 + 7) % 7;
  var dayCount = getDaysInMonth_(today.year, today.month);

  var lines = ['📅 ' + name + ' ' + shiftLabel + ' ' + today.month + '月班表', ''];
  for (var d = 1; d <= dayCount; d++) {
    var code = shifts[d - 1] || '-';
    var info = SHIFT_INFO_[code] || SHIFT_INFO_['-'];
    var w = weekdayLabels[(firstDow + (d - 1)) % 7];
    var dateStr = today.month + '/' + (d < 10 ? '0' + d : d);
    lines.push(dateStr + '（' + w + '）' + info.label + (info.time !== '—' ? ' ' + info.time : ''));
  }
  return lines.join('\n');
}

function handleScheduleQuery_(text, lineUserId, replyToken) {
  if (text.indexOf('本月') !== -1 || text.indexOf('這個月') !== -1) {
    replyLineFlex_(replyToken, '📅 請選擇查詢班別', buildShiftSelectFlex_('month'));
    return true;
  }

  if (text.indexOf('本週') !== -1 || text.indexOf('本周') !== -1 || text.indexOf('這週') !== -1 || text.indexOf('這周') !== -1) {
    replyLineFlex_(replyToken, '📅 請選擇查詢班別', buildShiftSelectFlex_('week'));
    return true;
  }

  if (text.indexOf('今日') !== -1 || text.indexOf('今天') !== -1 || text.indexOf('明日') !== -1 || text.indexOf('明天') !== -1) {
    var bound = getEmpIdByLineUserId_(lineUserId);
    if (!bound) {
      replyLineMessage_(replyToken, '⚠️ 您尚未綁定工號，請至 APP「設定」→「綁定 LINE 通知」完成綁定後再查詢班表。');
      return true;
    }
    var name = getEmpNameByEmpId_(bound.empId) || bound.name;
    var found = findEmployeeShiftsAuto_(name);
    if (!found) {
      replyLineMessage_(replyToken, '⚠️ 查無「' + name + '」的班表資料，請聯絡管理員確認班表是否已建立。');
      return true;
    }
    var today = getTaipeiToday_();
    var cfg = SCHEDULE_SHEETS_[found.shiftType];
    var isTomorrow = (text.indexOf('明') !== -1);
    var targetDay = isTomorrow ? today.day + 1 : today.day;
    var dayCount = getDaysInMonth_(today.year, today.month);
    if (targetDay > dayCount) {
      replyLineMessage_(replyToken, '⚠️ 查詢日期已跨月，暫不支援查詢，請使用「本月班表」。');
      return true;
    }
    var code = found.shifts[targetDay - 1] || '-';
    var info = SHIFT_INFO_[code] || SHIFT_INFO_['-'];
    var dayLabel = isTomorrow ? '明日' : '今日';
    replyLineMessage_(replyToken, '📅 ' + name + '（' + cfg.label + '）' + dayLabel + '（' + today.month + '/' + targetDay + '）：' + info.label + (info.time !== '—' ? '\n時間：' + info.time : ''));
    return true;
  }

  return false;
}

function handleScheduleResultPostback_(params, ev) {
  var replyToken = ev.replyToken || '';
  var lineUserId = (ev.source && ev.source.userId) || '';
  var queryType = params.scheduleQuery;
  var shiftType = params.shift;
  var cfg = SCHEDULE_SHEETS_[shiftType];

  var bound = getEmpIdByLineUserId_(lineUserId);
  if (!bound) {
    replyLineMessage_(replyToken, '⚠️ 您尚未綁定工號，請至 APP「設定」→「綁定 LINE 通知」完成綁定後再查詢班表。');
    return;
  }

  var name = getEmpNameByEmpId_(bound.empId) || bound.name;
  var shifts = getEmployeeShifts_(shiftType, name);
  if (!shifts) {
    replyLineMessage_(replyToken, '⚠️ 查無「' + name + '」的' + (cfg ? cfg.label : '') + '班表資料，請確認您是否屬於該班別，或聯絡管理員確認班表是否已建立。');
    return;
  }

  var today = getTaipeiToday_();

  if (queryType === 'week') {
    var monday = today.day - (today.dow - 1);
    replyLineFlex_(replyToken, '📅 ' + name + ' 本週' + cfg.label + '班表', buildWeekScheduleFlex_(name, shifts, monday, today, cfg.label));
  } else if (queryType === 'month') {
    replyLineMessage_(replyToken, buildMonthScheduleText_(name, shifts, today, cfg.label));
  }
}

// ════════════════════════════════════════════════════════════
// 【班表異動推播】
// ════════════════════════════════════════════════════════════

function getEmpInfoByName_(name) {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][1]) === name) return { empId: String(data[r][0]), name: name };
  }
  return null;
}

function getScheduleQueueSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('班表異動佇列');
  if (!sh) {
    sh = ss.insertSheet('班表異動佇列');
    sh.appendRow(['姓名', '班別', '日期', '新班別代碼', '記錄時間']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 5)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
  }
  return sh;
}

// ════════════════════════════════════════════════════════════
// 【站內通知】2026-10-09：班表異動除了 LINE 之外，另外寫一份到「站內通知」分頁，
//   APP 首頁右上角📢的紅點會一起算進去。LINE 免費額度用完、或沒綁 LINE 的人，
//   都還是看得到自己哪幾天班表改了（站內不花 LINE 額度）。
//   欄位：ID（純數字流水號）｜時間｜工號（或 ALL＝全員）｜類型｜標題｜內容
// ════════════════════════════════════════════════════════════
var NOTICE_SHEET_NAME_ = '站內通知';
var NOTICE_MAX_ROWS_ = 3000;   // 超過就刪最舊的，分頁不會一直長大
var NOTICE_KEEP_DAYS_ = 60;    // getMyNotices 只回最近 60 天
var NOTICE_LIMIT_ = 50;        // 每次最多回 50 筆

function getNoticeSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(NOTICE_SHEET_NAME_);
  if (!sh) {
    sh = ss.insertSheet(NOTICE_SHEET_NAME_);
    sh.appendRow(['ID', '時間', '工號', '類型', '標題', '內容']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 6).setBackground('#D4A800').setFontColor('#0A0C10').setFontWeight('bold');
    sh.getRange('C:C').setNumberFormat('@'); // 工號存純文字，避免前導 0 被吃掉
  }
  return sh;
}

/** 整批寫入站內通知。rows：[{empId, type, title, body}]；失敗只記 log，不影響 LINE 推播 */
function addNotices_(rows) {
  if (!rows || !rows.length) return 0;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var sh = getNoticeSheet_();
    var last = sh.getLastRow();
    var maxId = 0;
    if (last > 1) {
      var ids = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        var n = Number(ids[i][0]);
        if (isFinite(n) && n > maxId && n < 1e9) maxId = n;
      }
    }
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
    var out = rows.map(function (r, k) {
      return [maxId + k + 1, now, String(r.empId || ''), String(r.type || ''), String(r.title || ''), String(r.body || '')];
    });
    sh.getRange(last + 1, 1, out.length, 6).setValues(out);
    var total = sh.getLastRow() - 1;
    if (total > NOTICE_MAX_ROWS_) sh.deleteRows(2, total - NOTICE_MAX_ROWS_);
    return out.length;
  } catch (err) {
    console.error('addNotices_ 失敗：' + err.toString());
    return 0;
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/** 一個人的班表異動 → 逐日文字（跟 LINE 推播同一種寫法） */
function scheduleChangeLines_(days, month) {
  var nums = [], codeMap = {};
  for (var i = 0; i < days.length; i++) {
    var n = Number(days[i].day);
    nums.push(n); codeMap[n] = days[i].code;
  }
  nums.sort(function (a, b) { return a - b; });
  return nums.map(function (d) {
    var info = SHIFT_INFO_[codeMap[d]] || SHIFT_INFO_['-'];
    return month + '/' + (d < 10 ? '0' + d : d) + '　' + info.label + (info.time !== '—' ? '（' + info.time + '）' : '');
  });
}

/** 班表異動清單 [{name, shiftType, days}] → 站內通知（每人一筆；查無帳號的人略過，沒綁 LINE 照寫） */
function scheduleChangeNotices_(items) {
  var today = getTaipeiToday_();
  var rows = [];
  for (var i = 0; i < (items || []).length; i++) {
    var it = items[i];
    if (!it || !it.name || !it.days || !it.days.length) continue;
    var emp = getEmpInfoByName_(it.name);
    if (!emp) continue;
    var cfg = SCHEDULE_SHEETS_[it.shiftType];
    rows.push({ empId: emp.empId, type: 'schedule', title: '班表異動：' + (cfg ? cfg.label : '') + '班表',
      body: scheduleChangeLines_(it.days, today.month).join('\n') });
  }
  return rows;
}

/**
 * 【action: getMyNotices】登入者自己的站內通知＋全員通知（最近 60 天、最多 50 筆、新的在前）
 * 收：data={ token }；身分由通行證決定，看不到別人的通知
 */
function getMyNotices(e) {
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var u = verifyToken_(d.token);
    if (!u) return jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'});
    var sh = ss_().getSheetByName(NOTICE_SHEET_NAME_);
    if (!sh || sh.getLastRow() < 2) return jsonRes({status:'ok', rows: []});
    var data = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
    var cutoff = new Date().getTime() - NOTICE_KEEP_DAYS_ * 86400000;
    var me = String(u.empId);
    var out = [];
    for (var r = data.length - 1; r >= 0 && out.length < NOTICE_LIMIT_; r--) {
      var to = String(data[r][2]);
      if (to !== me && to !== 'ALL') continue;
      var t = data[r][1];
      var tStr = (t instanceof Date) ? Utilities.formatDate(t, 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss') : String(t);
      var tMs = (t instanceof Date) ? t.getTime() : new Date(tStr.replace(/-/g, '/')).getTime();
      if (tMs && tMs < cutoff) break; // 往回掃，碰到太舊的就停（資料依時間往下追加）
      out.push({ id: Number(data[r][0]) || 0, time: tStr, type: String(data[r][3]), title: String(data[r][4]), body: String(data[r][5]) });
    }
    return jsonRes({status:'ok', rows: out});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg: err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【手機推播（FCM）】2026-12-13 新增
// LINE 免費額度每月 200 則、群組推播「有幾人扣幾則」常常用光，站內通知又要打開 APP 才看得到。
// 改成：員工在 APP 🔔面板按「開啟手機通知」→ 把這支手機的「裝置代碼」記進分頁「推播裝置」→
// 之後班表異動等通知直接經 Google 的免費推播（FCM）跳在手機上，不扣 LINE 額度。
//
//  ・沒開通手機通知的人 → 自動退回原本的 LINE（見 notifyScheduleChange* 各 action）
//  ・後端沒設定金鑰（指令碼屬性 FCM_SERVICE_ACCOUNT）→ pushNoticeRows_ 什麼都不做、回「沒送到」，
//    全部退回 LINE，行為跟以前完全一樣，所以這段可以先部署、之後再補金鑰
//  ・金鑰是私密的：只放指令碼屬性，不進 Git、不給前端
// ════════════════════════════════════════════════════════════
var PUSH_SHEET_NAME_ = '推播裝置';
var PUSH_MAX_DEVICES_PER_EMP_ = 5;          // 一個人最多記 5 支手機，超過刪最舊
var PUSH_APP_URL_ = 'https://sky03104.github.io/tianying-security/index.html';
var PUSH_ICON_URL_ = 'https://sky03104.github.io/tianying-security/icon.png';
var PUSH_BODY_MAX_ = 180;
var PUSH_BATCH_ = 50;                       // UrlFetchApp.fetchAll 一批送幾則

function getPushSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(PUSH_SHEET_NAME_);
  if (!sh) {
    sh = ss.insertSheet(PUSH_SHEET_NAME_);
    sh.appendRow(['ID', '工號', '姓名', '裝置代碼', '裝置說明', '建立時間', '最後更新']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 7).setBackground('#D4A800').setFontColor('#0A0C10').setFontWeight('bold');
    sh.getRange('B:B').setNumberFormat('@'); // 工號存純文字
  }
  return sh;
}

/** 比對工號用：試算表可能把開頭的 0 吃掉（013643 → 13643），兩邊都去掉開頭的 0 再比 */
function empKey_(v) { return String(v == null ? '' : v).trim().replace(/^0+(?=\d)/, ''); }

function pushNow_() { return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss'); }

/** 讀「推播裝置」全部列 → [{row, empId, token}]（row 是試算表實際列號） */
function readPushDevices_() {
  var sh = ss_().getSheetByName(PUSH_SHEET_NAME_);
  if (!sh || sh.getLastRow() < 2) return [];
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues();
  var out = [];
  for (var i = 0; i < data.length; i++) {
    var t = String(data[i][3] || '').trim();
    if (!t) continue;
    out.push({ row: i + 2, id: Number(data[i][0]) || 0, empId: String(data[i][1]).trim(), token: t });
  }
  return out;
}

/** 【action: registerPush】登入者註冊自己這支手機（同一個裝置代碼重複註冊＝更新歸屬） */
function registerPush(e) {
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var u = verifyToken_(d.token);
    if (!u) return jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'});
    var tok = String(d.fcmToken || '').trim();
    if (tok.length < 20 || tok.length > 4096 || /\s/.test(tok)) return jsonRes({status:'err', msg:'裝置代碼格式不正確'});
    var ua = String(d.ua || '').slice(0, 120);
    lock.waitLock(20000);
    var sh = getPushSheet_();
    var last = sh.getLastRow();
    var data = last > 1 ? sh.getRange(2, 1, last - 1, 7).getValues() : [];
    var empId = String(u.empId), now = pushNow_();
    var maxId = 0, found = -1;
    for (var i = 0; i < data.length; i++) {
      var n = Number(data[i][0]);
      if (isFinite(n) && n > maxId && n < 1e9) maxId = n;
      if (String(data[i][3]).trim() === tok) found = i;
    }
    if (found >= 0) {
      // 同一支手機換人登入／重新註冊：改歸屬、更新時間
      sh.getRange(found + 2, 2, 1, 2).setValues([["'" + empId, u.name || '']]);
      sh.getRange(found + 2, 5).setValue(ua);
      sh.getRange(found + 2, 7).setValue(now);
    } else {
      sh.appendRow([maxId + 1, "'" + empId, u.name || '', tok, ua, now, now]);
    }
    // 每人最多 PUSH_MAX_DEVICES_PER_EMP_ 支：超過就刪最舊的（由下往上刪，列號才不會跑掉）
    var all = readPushDevices_().filter(function (x) { return empKey_(x.empId) === empKey_(empId); });
    if (all.length > PUSH_MAX_DEVICES_PER_EMP_) {
      all.sort(function (a, b) { return a.id - b.id; });
      var drop = all.slice(0, all.length - PUSH_MAX_DEVICES_PER_EMP_).map(function (x) { return x.row; }).sort(function (a, b) { return b - a; });
      for (var k = 0; k < drop.length; k++) sh.deleteRow(drop[k]);
    }
    return jsonRes({status:'ok'});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg: err.toString()});
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

/** 【action: unregisterPush】只能移除「自己名下」的裝置代碼 */
function unregisterPush(e) {
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var u = verifyToken_(d.token);
    if (!u) return jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'});
    var tok = String(d.fcmToken || '').trim();
    if (!tok) return jsonRes({status:'ok'});
    lock.waitLock(20000);
    var sh = ss_().getSheetByName(PUSH_SHEET_NAME_);
    if (!sh) return jsonRes({status:'ok'});
    var devs = readPushDevices_();
    for (var i = devs.length - 1; i >= 0; i--) {
      if (devs[i].token === tok && empKey_(devs[i].empId) === empKey_(u.empId)) sh.deleteRow(devs[i].row);
    }
    return jsonRes({status:'ok'});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg: err.toString()});
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

/** 【action: sendTestPush】傳一則測試通知給登入者自己的所有手機 */
function sendTestPush(e) {
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var u = verifyToken_(d.token);
    if (!u) return jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'});
    var r = pushNoticeRows_([{ empId: String(u.empId), title: '🔔 天鷹保全 測試通知', body: '收到這則，代表手機通知已經設定好了 ✅' }]);
    if (!r.configured) return jsonRes({status:'err', code:'NOCONF', msg:'後端還沒設定推播金鑰（FCM_SERVICE_ACCOUNT），請主管先完成部署'});
    if (!r.delivered[String(u.empId)]) return jsonRes({status:'err', code:'NODEVICE', msg:'沒有送到你的手機（裝置代碼可能失效），請關閉後重新開啟手機通知'});
    return jsonRes({status:'ok', sent: r.sent});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg: err.toString()});
  }
}

// ── 服務帳戶金鑰 → Google 存取權杖（JWT） ──
function pushConfig_() {
  var raw = PropertiesService.getScriptProperties().getProperty('FCM_SERVICE_ACCOUNT');
  if (!raw) return null;
  try {
    var c = JSON.parse(raw);
    if (c && c.client_email && c.private_key && c.project_id) return c;
  } catch (err) {}
  console.error('FCM_SERVICE_ACCOUNT 不是正確的服務帳戶金鑰 JSON');
  return null;
}
function pushB64u_(s) { return Utilities.base64EncodeWebSafe(s, Utilities.Charset.UTF_8).replace(/=+$/, ''); }
function pushAccessToken_(conf, force) {
  var cache = CacheService.getScriptCache();
  if (!force) { var c = cache.get('fcm_at'); if (c) return c; }
  var now = Math.floor(Date.now() / 1000);
  var head = pushB64u_(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  var claim = pushB64u_(JSON.stringify({ iss: conf.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(head + '.' + claim, conf.private_key)).replace(/=+$/, '');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + claim + '.' + sig } });
  var body = {};
  try { body = JSON.parse(res.getContentText()); } catch (x) {}
  if (res.getResponseCode() !== 200 || !body.access_token) {
    throw new Error('取得 Google 存取權杖失敗 HTTP ' + res.getResponseCode() + '：' + String(res.getContentText()).slice(0, 200));
  }
  cache.put('fcm_at', body.access_token, 3000); // 權杖 1 小時有效，快取 50 分鐘
  return body.access_token;
}

/** 這個裝置代碼是不是「永久失效」（手機解除安裝／關閉通知）→ 該從清單刪掉 */
function pushIsDeadToken_(code, text) {
  if (code === 404) return true;
  if (code === 400 && /INVALID_ARGUMENT|registration token/i.test(text)) return true;
  return /UNREGISTERED/.test(text);
}

/**
 * 核心：把訊息送給一批裝置。msgs＝[{empId, token, title, body}]
 * 回傳 { delivered:{工號:true}, sent:成功則數, dead:[失效代碼] }
 */
function pushSend_(conf, msgs) {
  var delivered = {}, dead = [], sent = 0;
  if (!msgs.length) return { delivered: delivered, sent: 0, dead: dead };
  var at = pushAccessToken_(conf, false);
  var url = 'https://fcm.googleapis.com/v1/projects/' + conf.project_id + '/messages:send';
  var mk = function (m, tokenStr) {
    return { url: url, method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + tokenStr },
      payload: JSON.stringify({ message: {
        token: m.token,
        notification: { title: m.title, body: m.body },
        webpush: { headers: { Urgency: 'high', TTL: '86400' },
          notification: { icon: PUSH_ICON_URL_, badge: PUSH_ICON_URL_ },
          fcm_options: { link: PUSH_APP_URL_ + (m.open ? '?open=' + encodeURIComponent(m.open) : '') } }
      } }) };
  };
  for (var i = 0; i < msgs.length; i += PUSH_BATCH_) {
    var chunk = msgs.slice(i, i + PUSH_BATCH_);
    var resps = UrlFetchApp.fetchAll(chunk.map(function (m) { return mk(m, at); }));
    // 權杖被拒（過期／被撤銷）→ 換一張新的整批重送一次
    if (resps.some(function (r) { return r.getResponseCode() === 401; })) {
      at = pushAccessToken_(conf, true);
      resps = UrlFetchApp.fetchAll(chunk.map(function (m) { return mk(m, at); }));
    }
    for (var j = 0; j < resps.length; j++) {
      var code = resps[j].getResponseCode();
      if (code === 200) { delivered[chunk[j].empId] = true; sent++; }
      else {
        var txt = String(resps[j].getContentText());
        if (pushIsDeadToken_(code, txt)) dead.push(chunk[j].token);
        else console.error('FCM 推播失敗 HTTP ' + code + '：' + txt.slice(0, 200));
      }
    }
  }
  return { delivered: delivered, sent: sent, dead: dead };
}

/** 刪掉失效的裝置代碼（由下往上刪） */
function pushRemoveDead_(deadTokens) {
  if (!deadTokens || !deadTokens.length) return;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var sh = ss_().getSheetByName(PUSH_SHEET_NAME_);
    if (!sh) return;
    var set = {};
    deadTokens.forEach(function (t) { set[t] = true; });
    var devs = readPushDevices_();
    for (var i = devs.length - 1; i >= 0; i--) if (set[devs[i].token]) sh.deleteRow(devs[i].row);
  } catch (err) {
    console.error('pushRemoveDead_ 失敗：' + err.toString());
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

/**
 * 站內通知那批資料順便推到手機。rows＝[{empId或'ALL', title, body}]（跟 addNotices_ 同格式）
 * 回傳 { configured, delivered:{工號:true, ALL:true?}, sent }
 *  ・configured=false：後端沒設金鑰，沒有任何東西被送出
 *  ・delivered[工號]=true：這個人至少有一支手機收到 → 呼叫端可以不再發 LINE
 * 任何錯誤都吞掉（推播失敗不能害班表異動流程中斷），結果就是「沒送到」→ 退回 LINE。
 */
function pushNoticeRows_(rows) {
  var result = { configured: false, delivered: {}, sent: 0 };
  try {
    var conf = pushConfig_();
    if (!conf || !rows || !rows.length) return result;
    result.configured = true;
    var devs = readPushDevices_();
    if (!devs.length) return result;
    var byEmp = {};
    devs.forEach(function (dv) { var k = empKey_(dv.empId); (byEmp[k] = byEmp[k] || []).push(dv); });
    var msgs = [];
    rows.forEach(function (r) {
      var title = String(r.title || '').slice(0, 60);
      var body = String(r.body || '').slice(0, PUSH_BODY_MAX_);
      var to = String(r.empId || '');
      var targets = (to === 'ALL') ? devs : (byEmp[empKey_(to)] || []);
      var openKey = String(r.open || r.type || '').replace(/[^A-Za-z]/g, '').slice(0, 30);   // 點通知要開哪一頁：預設用通知類型
      targets.forEach(function (dv) { msgs.push({ empId: to, token: dv.token, title: title, body: body, open: openKey }); });
    });
    var r2 = pushSend_(conf, msgs);
    result.delivered = r2.delivered;
    result.sent = r2.sent;
    pushRemoveDead_(r2.dead);
  } catch (err) {
    console.error('pushNoticeRows_ 失敗：' + err.toString());
    result.delivered = {};
  }
  return result;
}

/** 在 GAS 編輯器手動執行：檢查金鑰、權杖、裝置數，並看每個人有幾支手機 */
function 診斷手機推播() {
  var conf = pushConfig_();
  if (!conf) { Logger.log('❌ 指令碼屬性 FCM_SERVICE_ACCOUNT 沒設定或格式不對（要貼服務帳戶金鑰整份 JSON）'); return; }
  Logger.log('✅ 金鑰：專案 ' + conf.project_id + '、帳戶 ' + conf.client_email);
  try { pushAccessToken_(conf, true); Logger.log('✅ 已成功向 Google 換到存取權杖（金鑰有效）'); }
  catch (err) { Logger.log('❌ ' + err.message); return; }
  var devs = readPushDevices_();
  var per = {};
  devs.forEach(function (d) { per[d.empId] = (per[d.empId] || 0) + 1; });
  Logger.log('📱 已註冊手機 ' + devs.length + ' 支、共 ' + Object.keys(per).length + ' 人：' + JSON.stringify(per));
  Logger.log('要試寄請在 APP 🔔面板按「傳測試通知給我」。');
}

// ════════════════════════════════════════════════════════════
// 【請款資料雲端暫存】（2026-12-01，tool_billing.html 用）
// 咖哩要求暫存跨裝置同步：每個「年月」一列（分頁「請款暫存」），內容是前端打包好的 JSON 字串，
// 後端只存、不解讀內容（只驗是合法 JSON、不超過大小），所以前端欄位以後怎麼改都不用動這裡。
// 衝突防護：每列有「版本」(rev)，每次成功寫入 +1；前端寫入要帶它讀到的版本，
// 版本對不上＝這段時間另一台裝置改過 → 回 status:'conflict' 並附雲端內容，由前端讓使用者選，
// 絕不默默用後寫的蓋掉先寫的（那正是會害人遺失資料的做法）。
// 清除＝存空字串（版本照樣 +1），這樣其他裝置才知道「被清掉了」而不是「從沒存過」。
// 權限：管理員；其他角色只有主控台「工具權限」面板明確勾了 id22 才行（請款金額屬財務資料）。
// ════════════════════════════════════════════════════════════
var BILLING_DRAFT_SHEET_ = '請款暫存';
var BILLING_TOOL_ID_ = 22;
var BILLING_DRAFT_MAX_CHARS_ = 40000; // 試算表單一儲存格上限 5 萬字，留餘裕
var BILLING_DRAFT_HEADERS_ = ['年月', '內容', '版本', '更新時間', '更新者工號', '更新者姓名'];

// 純函式：這個角色能不能用請款工具（perms 格式 {角色:[工具id]}，讀不到＝只有管理員）
function billingRoleAllowed_(role, perms) {
  if (role === 'admin') return true;
  if (!perms || Object.prototype.toString.call(perms[role]) !== '[object Array]') return false;
  return perms[role].indexOf(BILLING_TOOL_ID_) >= 0 || perms[role].indexOf(String(BILLING_TOOL_ID_)) >= 0;
}
// 純函式：年月鍵格式「民國年-月」，例 115-11（民國 100~199 年）
function billingYmOk_(ym) {
  return /^1\d{2}-(0[1-9]|1[0-2])$/.test(String(ym || ''));
}
function readToolPermsObj_() {
  try {
    var str = readSettingStr_(SETTING_KEY_TOOL_PERMS, '');
    if (!str) return null;
    var p = JSON.parse(str);
    return (p && typeof p === 'object') ? p : null;
  } catch (err) { return null; }
}
// 回傳 { user } 或 { fail: ContentService 輸出 }；INVALID＝通行證真的失效、SERVER＝暫時出錯（前端不可叫人重新登入）
function billingAuth_(token) {
  var u;
  try { u = verifyTokenCore_(token); }
  catch (err) { return { fail: jsonRes({status:'err', code:'SERVER', msg:'伺服器暫時忙碌，無法確認登入狀態，請稍後再試'}) }; }
  if (!u) return { fail: jsonRes({status:'err', code:'INVALID', msg:'登入已失效，請重新登入'}) };
  if (!billingRoleAllowed_(u.role, readToolPermsObj_())) {
    return { fail: jsonRes({status:'err', code:'ROLE', msg:'權限不足：請款資料僅限管理員'}) };
  }
  return { user: u };
}
function getBillingSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName(BILLING_DRAFT_SHEET_);
  if (!sh) {
    sh = ss.insertSheet(BILLING_DRAFT_SHEET_);
    sh.getRange(1, 1, 1, BILLING_DRAFT_HEADERS_.length).setValues([BILLING_DRAFT_HEADERS_])
      .setFontWeight('bold').setBackground('#D4A800').setFontColor('#0A0C10');
    sh.setFrozenRows(1);
    sh.setColumnWidth(2, 360);
  }
  return sh;
}
// 年月鍵在 A 欄；找不到回 0。比對一律轉字串（避免試算表把「115-11」自動轉成別的型別）
function findBillingRow_(sh, ym) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var keys = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i][0]).trim() === ym) return i + 2;
  }
  return 0;
}
function billingTimeStr_(v) {
  return (v instanceof Date) ? Utilities.formatDate(v, 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss') : String(v || '');
}
function billingRowInfo_(sh, row) {
  var v = sh.getRange(row, 2, 1, 5).getValues()[0]; // B內容 C版本 D更新時間 E工號 F姓名
  return { draft: String(v[0] == null ? '' : v[0]), rev: Number(v[1]) || 0, updatedAt: billingTimeStr_(v[2]), updatedBy: String(v[4] || '') };
}

/** 【action: getBillingDraft】收：data={ token, ym }。回：{ found, draft, rev, updatedAt, updatedBy } */
function getBillingDraft(e) {
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var a = billingAuth_(d.token);
    if (a.fail) return a.fail;
    var ym = String(d.ym || '');
    if (!billingYmOk_(ym)) return jsonRes({status:'err', code:'BAD', msg:'年月格式錯誤'});
    var sh = getBillingSheet_();
    var row = findBillingRow_(sh, ym);
    if (!row) return jsonRes({status:'ok', found:false, draft:'', rev:0});
    var info = billingRowInfo_(sh, row);
    return jsonRes({status:'ok', found:true, draft:info.draft, rev:info.rev, updatedAt:info.updatedAt, updatedBy:info.updatedBy});
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg:'讀取失敗：' + err.toString()});
  }
}

/** 【action: saveBillingDraft】收：data={ token, ym, draft(字串，空字串＝清除), baseRev }
 *  版本對得上才寫；對不上回 status:'conflict'（附雲端目前內容）。 */
function saveBillingDraft(e) {
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var a = billingAuth_(d.token);
    if (a.fail) return a.fail;
    var ym = String(d.ym || '');
    if (!billingYmOk_(ym)) return jsonRes({status:'err', code:'BAD', msg:'年月格式錯誤'});
    if (typeof d.draft !== 'string') return jsonRes({status:'err', code:'BAD', msg:'缺少暫存內容'});
    var draft = d.draft;
    if (draft !== '') {
      if (draft.length > BILLING_DRAFT_MAX_CHARS_) return jsonRes({status:'err', code:'TOO_BIG', msg:'暫存內容過大，無法同步到雲端'});
      try { var o = JSON.parse(draft); if (!o || typeof o !== 'object') throw new Error('x'); }
      catch (pe) { return jsonRes({status:'err', code:'BAD', msg:'暫存內容格式錯誤'}); }
    }
    var baseRev = Number(d.baseRev) || 0;

    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var sh = getBillingSheet_();
      var row = findBillingRow_(sh, ym);
      var cur = row ? billingRowInfo_(sh, row) : { draft: '', rev: 0, updatedAt: '', updatedBy: '' };
      if (cur.rev !== baseRev) {
        return jsonRes({status:'conflict', draft:cur.draft, rev:cur.rev, updatedAt:cur.updatedAt, updatedBy:cur.updatedBy});
      }
      var nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
      var newRev = cur.rev + 1;
      var r = row || (sh.getLastRow() + 1);
      sh.getRange(r, 1, 1, 2).setNumberFormat('@'); // 年月與內容一律當純文字，避免被自動轉型
      sh.getRange(r, 1, 1, 6).setValues([[ym, draft, newRev, nowStr, String(a.user.empId), String(a.user.name || '')]]);
      SpreadsheetApp.flush();
      return jsonRes({status:'ok', rev:newRev, updatedAt:nowStr});
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonRes({status:'err', code:'SERVER', msg:'儲存失敗：' + err.toString()});
  }
}

/**
 * 【action: addPatrolNotices】每日數據巡檢（獨立 GAS）呼叫：寫站內通知給隊長／副隊長／組長
 * 收：data={ secret, title, body }；secret 必須等於指令碼屬性 PATROL_SECRET（沒設＝一律拒絕）
 * 只開放寫入固定類型 patrol 的通知，收件人由這裡依角色決定，呼叫端不能指定。
 */
function addPatrolNoticesAction_(e) {
  try {
    var d = JSON.parse((e.parameter && e.parameter.data) || '{}');
    var secret = PropertiesService.getScriptProperties().getProperty('PATROL_SECRET');
    if (!secret || String(d.secret || '') !== secret) return jsonRes({status:'err', code:'FORBIDDEN', msg:'未授權'});
    var title = String(d.title || '').slice(0, 100);
    var body = String(d.body || '').slice(0, 1000);
    if (!title) return jsonRes({status:'err', msg:'缺少標題'});
    // 2026-12-13：呼叫端只能指定白名單內的類型（巡檢／洽公證逾期未還），收件人仍由這裡依角色決定
    var noticeType = (d.type === 'visitorOverdue') ? 'visitorOverdue' : 'patrol';
    var sh = getUserDbSheet_();
    var data = sh.getDataRange().getValues();
    var rows = [];
    for (var r = 1; r < data.length; r++) {
      var empId = String(data[r][0]);
      if (!empId) continue;
      var role = String(data[r][3]);
      var status = String(data[r][5] || 'active');
      if (status !== 'active') continue;
      if (role === 'captain' || role === 'vicecaptain' || role === 'leader') {
        rows.push({ empId: empId, type: noticeType, title: title, body: body });
      }
    }
    var n = addNotices_(rows);
    // 2026-12-13：同時跳手機推播（失敗不影響站內通知）
    var appPush = pushNoticeRows_(rows);
    return jsonRes({status:'ok', count: n, appPushed: appPush.sent});
  } catch (err) {
    return jsonRes({status:'err', msg: err.toString()});
  }
}

function notifyScheduleChangeAction_(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    if (!d.name || !d.shiftType || !d.days || !d.days.length) {
      return jsonRes({status:'ok', skipped:true}); // 無變動，靜默忽略
    }
    var noticeRows = scheduleChangeNotices_([d]);
    addNotices_(noticeRows); // 站內通知（沒綁 LINE 的人也看得到）
    // 2026-12-13：手機推播優先（不扣 LINE 額度）；這個人有手機收到就不再發 LINE，沒收到才退回 LINE
    var appPush = pushNoticeRows_(noticeRows);

    // ── 即時推播一次（不再寫入佇列、不靠5分鐘輪詢，避免重複推播）──
    var empInfo = getEmpInfoByName_(d.name);
    if (!empInfo) return jsonRes({status:'ok', skipped:'查無工號'});
    if (appPush.delivered[empInfo.empId]) return jsonRes({status:'ok', appPushed:1, pushed:0});
    var lineUserId = getLineUserIdByEmpId_(empInfo.empId);
    if (!lineUserId) return jsonRes({status:'ok', skipped:'未綁定LINE'});

    var cfg = SCHEDULE_SHEETS_[d.shiftType];
    var today = getTaipeiToday_();
    var dayNums = [], codeMap = {};
    for (var i = 0; i < d.days.length; i++) {
      var n = Number(d.days[i].day);
      dayNums.push(n); codeMap[n] = d.days[i].code;
    }
    dayNums.sort(function(a, b) { return a - b; });

    var lines = ['🔔 班表異動通知', '', '您的' + (cfg ? cfg.label : '') + '班表有以下異動：'];
    for (var k = 0; k < dayNums.length; k++) {
      var dn = dayNums[k];
      var info = SHIFT_INFO_[codeMap[dn]] || SHIFT_INFO_['-'];
      var ds = today.month + '/' + (dn < 10 ? '0' + dn : dn);
      lines.push(ds + '　' + info.label + (info.time !== '—' ? '（' + info.time + '）' : ''));
    }
    pushLineMessage_(lineUserId, lines.join('\n'));
    return jsonRes({status:'ok', pushed:1});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【事故報告/匿名表揚 LINE 通知】── 新資料送出即推播主管/管理員
// ════════════════════════════════════════════════════════════

function buildNotifyCardFlex_(headerText, headerColor, rows, buttonLabel, buttonUrl) {
  var body = [];
  for (var i = 0; i < rows.length; i++) {
    body.push({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [
      { type: 'text', text: rows[i].label, color: '#8A95A8', size: 'sm', flex: 2 },
      { type: 'text', text: rows[i].value, color: '#F5F5F5', size: 'sm', flex: 6, wrap: true }
    ]});
  }
  return {
    type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: headerColor, paddingAll: '16px',
      contents: [{ type: 'text', text: headerText, color: '#0A0C10', weight: 'bold', size: 'md' }] },
    body: { type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'md', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', backgroundColor: '#0A0C10',
      contents: [
        { type: 'button', style: 'primary', color: '#818CF8', height: 'sm',
          action: { type: 'uri', label: buttonLabel, uri: buttonUrl } },
        { type: 'text', text: '天鷹保全 · 請儘速查看處理', color: '#6B7280', size: 'xs', align: 'center' }
      ] }
  };
}

function notifyNewReportAction_(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var execs = getExecutivesAndAdmins_();
    if (!execs.length) return jsonRes({status:'ok', skipped:'無主管/管理員'});
    var rows = [
      { label: '地點', value: d.location || '未填寫' },
      { label: '類別', value: d.category || '未分類' },
      { label: '時間', value: (d.date || '') + ' ' + (d.time || '') },
      { label: '回報人', value: (d.name || '') + '（' + (d.empId || '未登入') + '）' }
    ];
    var flex = buildNotifyCardFlex_('🚨 新事故報告', '#F87171', rows, '📋 查看詳情',
      'https://sky03104.github.io/tianying-security/tool_report.html?mode=admin');
    // 2026-12-13：手機推播優先。鎖定畫面也看得到通知，所以不放回報人姓名，只放地點／類別／時間
    var rptRows = execs.map(function (x) {
      return { empId: x.empId, type: 'report', title: '🚨 新事故報告：' + (d.location || '未填寫'),
        body: '類別：' + (d.category || '未分類') + '\n時間：' + (d.date || '') + ' ' + (d.time || '') + '\n請至「事故報告」查看詳情' };
    });
    addNotices_(rptRows);
    var appPush = pushNoticeRows_(rptRows);
    var sent = 0, appPushed = 0;
    for (var i = 0; i < execs.length; i++) {
      if (appPush.delivered[execs[i].empId]) { appPushed++; continue; }
      var lineUserId = getLineUserIdByEmpId_(execs[i].empId);
      if (lineUserId) { pushLineFlex_(lineUserId, '🚨 新事故報告：' + (d.location || ''), flex); sent++; }
    }
    return jsonRes({status:'ok', pushed:sent, appPushed:appPushed});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function notifyNewFeedbackAction_(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var execs = getExecutivesAndAdmins_();
    if (!execs.length) return jsonRes({status:'ok', skipped:'無主管/管理員'});
    var isPraise = (d.type === 'praise');
    var headerText = isPraise ? '🎉 新匿名表揚' : '⚠️ 新匿名反應';
    var headerColor = isPraise ? '#D4A800' : '#FB923C';
    var rows = [
      { label: '對象', value: d.target || '未填寫' },
      { label: '分類', value: d.category || '未分類' },
      { label: '日期', value: d.date || '' }
    ];
    var flex = buildNotifyCardFlex_(headerText, headerColor, rows, '📋 查看詳情',
      'https://sky03104.github.io/tianying-security/tool_feedback.html?mode=admin');
    // 2026-12-13：手機推播優先。匿名檢舉的對象姓名不放在通知上（鎖定畫面別人看得到），只放分類，點進 APP 才看詳情
    var fbRows = execs.map(function (x) {
      return { empId: x.empId, type: 'feedback', title: headerText,
        body: '分類：' + (d.category || '未分類') + '\n請至「表揚／反應」查看詳情' };
    });
    addNotices_(fbRows);
    var appPush = pushNoticeRows_(fbRows);
    var sent = 0, appPushed = 0;
    for (var i = 0; i < execs.length; i++) {
      if (appPush.delivered[execs[i].empId]) { appPushed++; continue; }
      var lineUserId = getLineUserIdByEmpId_(execs[i].empId);
      if (lineUserId) { pushLineFlex_(lineUserId, headerText + '：' + (d.target || ''), flex); sent++; }
    }
    return jsonRes({status:'ok', pushed:sent, appPushed:appPushed});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

function notifyScheduleChangeBatchAction_(e) {
  try {
    var list = JSON.parse(e.parameter.data);
    if (!list || !list.length) return jsonRes({status:'ok', skipped:true});

    var valid = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (it && it.name && it.shiftType && it.days && it.days.length) valid.push(it);
    }
    if (!valid.length) return jsonRes({status:'ok', skipped:true});
    var noticeRows = scheduleChangeNotices_(valid);
    var noticed = addNotices_(noticeRows); // 站內通知（沒綁 LINE 的人也看得到）
    // 2026-12-13：手機推播優先；有手機收到的人不再發 LINE，沒收到才退回 LINE
    var appPush = pushNoticeRows_(noticeRows);

    var today = getTaipeiToday_();
    var pushed = 0;
    var appPushed = 0;
    for (var i = 0; i < valid.length; i++) {
      var it = valid[i];
      var empInfo = getEmpInfoByName_(it.name);
      if (!empInfo) continue;
      if (appPush.delivered[empInfo.empId]) { appPushed++; continue; }
      var lineUserId = getLineUserIdByEmpId_(empInfo.empId);
      if (!lineUserId) continue;

      var cfg = SCHEDULE_SHEETS_[it.shiftType];
      var dayNums = [];
      var codeMap = {};
      for (var j = 0; j < it.days.length; j++) {
        var dNum = Number(it.days[j].day);
        dayNums.push(dNum);
        codeMap[dNum] = it.days[j].code;
      }
      dayNums.sort(function(a, b) { return a - b; });

      var lines = ['🔔 班表異動通知', '', '您的' + (cfg ? cfg.label : '') + '班表有以下異動：'];
      for (var k = 0; k < dayNums.length; k++) {
        var dNum2 = dayNums[k];
        var code = codeMap[dNum2];
        var info = SHIFT_INFO_[code] || SHIFT_INFO_['-'];
        var dateStr = today.month + '/' + (dNum2 < 10 ? '0' + dNum2 : dNum2);
        lines.push(dateStr + '　' + info.label + (info.time !== '—' ? '（' + info.time + '）' : ''));
      }
      pushLineMessage_(lineUserId, lines.join('\n'));
      pushed++;

      if (pushed % 10 === 0) Utilities.sleep(150);
    }

    return jsonRes({status:'ok', pushed: pushed, appPushed: appPushed, noticed: noticed});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 2026-08-02 新增：一次異動人數太多時（例如換月整批班表一起改），改群組推播一則就好，
// 不要逐人各發一則——換月那天 149 人一次異動、逐人推播把當月免費額度一天燒光，就是這裡沒擋。
// 個位數的一般小異動（平常補改一兩人班表）維持 notifyScheduleChangeBatchAction_ 的個人化推播，
// 仍然便宜又有用（讓當事人知道自己哪幾天改了），只有大量異動才切換成這個群組版本。
function notifyScheduleChangeBulkAction_(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var shiftType = d.shiftType;
    var count = Number(d.count) || 0;
    var cfg = SCHEDULE_SHEETS_[shiftType];

    var msg = '🔔 ' + (cfg ? cfg.label : '') + '班表大幅更新（本次共 ' + count + ' 人異動），請至 APP 或輸入「本月班表」查詢您的最新班表。';

    // 站內通知：LINE 為了省額度只發一則群組訊息，站內不花額度，就逐人寫清楚哪幾天改了
    //（班表管理 GAS v2.20 起會帶 items；舊版沒帶就只寫全員那一筆）
    var noticeRows = scheduleChangeNotices_(d.items || []);
    noticeRows.push({ empId: 'ALL', type: 'scheduleBulk', title: (cfg ? cfg.label : '') + '班表大幅更新',
      body: '本次共 ' + count + ' 人異動，請至班表管理查看最新班表。' });
    addNotices_(noticeRows);

    // 2026-12-13：手機推播（逐人、各自有收到自己哪幾天改了）。
    // LINE 群組那則已停用（咖哩決定：一則扣「群組人數」則額度太貴；沒開手機通知的人看 🔔站內通知）。
    // 要恢復：系統設定新增 scheduleGroupLine｜1
    // 有逐人明細就只推個人那幾則（有異動的人才收到，且不會再多收一則全員通知）；
    // 舊版班表管理沒帶明細時，才退回推全員那一則
    var personalRows = noticeRows.filter(function (r) { return r.empId !== 'ALL'; });
    var appPush = pushNoticeRows_(personalRows.length ? personalRows : [
      { empId: 'ALL', title: (cfg ? cfg.label : '') + '班表大幅更新', body: '本次共 ' + count + ' 人異動，請查看最新班表。' }]);
    if (readSettingStr_('scheduleGroupLine', '') !== '1') {
      return jsonRes({status:'ok', shiftType: shiftType, count: count, appPushed: appPush.sent, lineSkipped: true});
    }

    var groupId = readSettingStr_('tomorrowPostGroupId', '');
    if (!groupId) return jsonRes({status:'err', msg:'尚未設定群組ID，請先把機器人加入群組'});

    var code = pushTextToGroup_(groupId, msg);
    if (code !== 200) return jsonRes({status:'err', msg:'群組推播失敗 HTTP ' + code});

    return jsonRes({status:'ok', shiftType: shiftType, count: count, appPushed: appPush.sent});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 改群組推播（不再逐人 push，節省每月200則免費額度）
function monthScheduleReleasedAction_(e) {
  try {
    var d = JSON.parse(e.parameter.data);
    var shiftType = d.shiftType;
    var ym = String(d.ym || '').trim();
    var cfg = SCHEDULE_SHEETS_[shiftType];
    if (!cfg) return jsonRes({status:'err', msg:'未知班別:' + shiftType});

    var msg = '📅 ' + ym + ' 班表已發佈，輸入「本月班表」即可查詢完整內容。';
    var releaseRow = { empId: 'ALL', type: 'monthRelease', title: ym + ' ' + cfg.label + '班表已發佈', body: '請至班表管理查看完整月班表。' };
    addNotices_([releaseRow]);
    // 2026-12-13：手機推播給所有已開啟的人；LINE 群組那則已停用（要恢復：系統設定 scheduleGroupLine｜1）
    var appPush = pushNoticeRows_([releaseRow]);
    if (readSettingStr_('scheduleGroupLine', '') !== '1') {
      return jsonRes({status:'ok', shiftType: shiftType, ym: ym, appPushed: appPush.sent, lineSkipped: true});
    }

    var groupId = readSettingStr_('tomorrowPostGroupId', '');
    if (!groupId) return jsonRes({status:'err', msg:'尚未設定群組ID，請先把機器人加入群組'});

    var code = pushTextToGroup_(groupId, msg);
    if (code !== 200) return jsonRes({status:'err', msg:'群組推播失敗 HTTP ' + code});

    return jsonRes({status:'ok', shiftType: shiftType, ym: ym, appPushed: appPush.sent});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// 推播純文字到群組（回傳 HTTP 碼）
function pushTextToGroup_(groupId, text) {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token || !groupId) return -1;
  var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post', contentType: 'application/json',
    headers: { 'Authorization': 'Bearer ' + token },
    payload: JSON.stringify({
      to: groupId,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  logPush_(groupId, text, code);
  if (code !== 200) console.error('群組文字推播失敗 HTTP ' + code + '：' + resp.getContentText());
  return code;
}

function onScheduleEdit_(e) {
  try {
    var range = e.range;
    var sheet = range.getSheet();
    var ss = e.source;
    var ssId = ss.getId();

    var shiftType = null;
    for (var key in SCHEDULE_SHEETS_) {
      if (SCHEDULE_SHEETS_[key].id === ssId) { shiftType = key; break; }
    }
    if (!shiftType) return;
    var cfg = SCHEDULE_SHEETS_[shiftType];
    if (sheet.getName() !== cfg.sheetName) return;

    var startRow = range.getRow();
    var numRows = range.getNumRows();
    var startCol = range.getColumn();
    var numCols = range.getNumColumns();

    var colFrom = Math.max(startCol, 3);
    var colTo = Math.min(startCol + numCols - 1, 32);
    if (colFrom > colTo) return;

    var queueSh = getScheduleQueueSheet_();
    var now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/M/d HH:mm:ss');
    var rowsToAppend = [];

    for (var ri = 0; ri < numRows; ri++) {
      var row = startRow + ri;
      if (row < 4) continue;

      var name = String(sheet.getRange(row, 2).getValue() || '').trim();
      if (!name) continue;

      for (var col = colFrom; col <= colTo; col++) {
        var dayNum = col - 2;
        var newVal = String(sheet.getRange(row, col).getValue() || '-').trim() || '-';
        rowsToAppend.push([name, shiftType, dayNum, newVal, now]);
      }
    }

    if (rowsToAppend.length > 0) {
      queueSh.getRange(queueSh.getLastRow() + 1, 1, rowsToAppend.length, 5).setValues(rowsToAppend);
    }
  } catch (err) {
    console.error('onScheduleEdit_ 失敗：' + err.toString());
  }
}

function processScheduleChangeQueue_() {
  try {
    var sh = getScheduleQueueSheet_();
    var data = sh.getDataRange().getValues();
    if (data.length <= 1) return;

    var groups = {};
    for (var r = 1; r < data.length; r++) {
      var name = String(data[r][0]);
      var shiftType = String(data[r][1]);
      var dayNum = Number(data[r][2]);
      var code = String(data[r][3]);
      if (!name || !SCHEDULE_SHEETS_[shiftType]) continue;

      var key = name + '|' + shiftType;
      if (!groups[key]) groups[key] = { name: name, shiftType: shiftType, days: {} };
      groups[key].days[dayNum] = code;
    }

    var today = getTaipeiToday_();
    for (var key in groups) {
      var g = groups[key];
      var empInfo = getEmpInfoByName_(g.name);
      if (!empInfo) continue;
      var lineUserId = getLineUserIdByEmpId_(empInfo.empId);
      if (!lineUserId) continue;

      var cfg = SCHEDULE_SHEETS_[g.shiftType];
      var dayNums = Object.keys(g.days).map(Number).sort(function(a, b) { return a - b; });

      var lines = ['🔔 班表異動通知', '', '您的' + cfg.label + '班表有以下異動：'];
      for (var i = 0; i < dayNums.length; i++) {
        var d = dayNums[i];
        var code = g.days[d];
        var info = SHIFT_INFO_[code] || SHIFT_INFO_['-'];
        var dateStr = today.month + '/' + (d < 10 ? '0' + d : d);
        lines.push(dateStr + '　' + info.label + (info.time !== '—' ? '（' + info.time + '）' : ''));
      }
      pushLineMessage_(lineUserId, lines.join('\n'));
    }

    if (sh.getLastRow() > 1) {
      sh.deleteRows(2, sh.getLastRow() - 1);
    }
  } catch (err) {
    console.error('processScheduleChangeQueue_ 失敗：' + err.toString());
  }
}

function setupScheduleNotifyTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    var fn = triggers[i].getHandlerFunction();
    if (fn === 'onScheduleEdit_' || fn === 'processScheduleChangeQueue_') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed++;
    }
  }
  Logger.log('班表異動已改為「即時推播一次」，已移除 ' + removed + ' 個舊的輪詢/偵測觸發器（不再重複推播）。');
}

// ════════════════════════════════════════════════════════════
// 【LIFF 請假入口】
// ════════════════════════════════════════════════════════════

function resolveEmp(e) {
  try {
    var userId = lineUserIdFromAccessToken_(String((e && e.parameter && e.parameter.accessToken) || ''));
    if (!userId) return jsonRes({status:'ok', bound:false, msg:'LINE 身分驗證失敗，請重新開啟頁面'});

    var bound = getEmpIdByLineUserId_(userId);
    if (!bound) return jsonRes({status:'ok', bound:false});

    var sh = getUserDbSheet_();
    var shiftIdx = colIndexByName_(sh, '班別');
    var data = sh.getDataRange().getValues();
    // 班別：只信任明確的「早班」/「晚班」，查不到或空值回空字串——不准悄悄當晚班
    var role = 'fulltime', dept = '', name = bound.name, status = 'active', shift = '';
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(bound.empId)) {
        name   = String(data[r][1]) || name;
        role   = String(data[r][3]) || role;
        dept   = String(data[r][4]) || '';
        status = String(data[r][5] || 'active');
        if (shiftIdx >= 0) {
          var sv = String(data[r][shiftIdx] || '').trim();
          if (sv === '早班' || sv === '晚班') shift = sv;
        }
        break;
      }
    }
    if (status !== 'active') return jsonRes({status:'ok', bound:false, msg:'帳號未啟用'});

    return jsonRes({status:'ok', bound:true, empId:bound.empId, name:name, role:role, dept:dept, shift:shift, shiftUnset: !shift, leaveToken: issueLeaveToken_(bound.empId)});
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString(), bound:false});
  }
}

function buildLeaveEntryFlex_() {
  return {
    type: 'bubble', size: 'kilo',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: '#D4A800', paddingAll: '16px',
      contents: [{ type: 'text', text: '📝 請假申請', color: '#0A0C10', weight: 'bold', size: 'md' }]
    },
    body: {
      type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'md',
      contents: [{ type: 'text', text: '點下方按鈕開啟請假申請表單，免登入直接填寫送出，主管將收到審核通知。', color: '#F5F5F5', size: 'sm', wrap: true }]
    },
    footer: {
      type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', backgroundColor: '#0A0C10',
      contents: [{
        type: 'button', style: 'primary', color: '#F0C040',
        action: { type: 'uri', label: '📝 開啟請假申請', uri: 'https://liff.line.me/2010392723-P8uR4CaO' }
      }]
    }
  };
}

// ════════════════════════════════════════════════════════════
// 【系統設定】早晚班請假上限（存「系統設定」分頁，管理員可改）
// ════════════════════════════════════════════════════════════

// 設定鍵名常數（LIFF 頁、管理員頁、GAS 三方必須一致）
var SETTING_KEY_CAP_MORNING = 'leaveCapMorning';
var SETTING_KEY_CAP_NIGHT   = 'leaveCapNight';
var SETTING_KEY_CAP_MONTHLY = 'leaveCapMonthly'; // ★ 每人每月最多請假天數（2026-10-02 新增，全部假別合計，0＝不限制）
var SETTING_KEY_TOOL_PERMS  = 'toolPerms';   // ★ 工具權限雲端同步用設定鍵
var SETTING_KEY_WORK_ALLOWED = 'workAllowedIds'; // ★ 施工單查詢 正職/兼職個別白名單（JSON字串；空=不限制）
var SETTING_KEY_TOOLS_CONFIG = 'toolsConfig'; // ★ 工具名稱/圖示/分類 覆寫表（JSON字串，id→{icon,name,category}；空=沿用預設）
var DEFAULT_CAP_MORNING = 5;
var DEFAULT_CAP_NIGHT   = 3;
var DEFAULT_CAP_MONTHLY = 3;

function getSettingsSheet_() {
  var ss = ss_();
  var sh = ss.getSheetByName('系統設定');
  if (!sh) {
    sh = ss.insertSheet('系統設定');
    sh.appendRow(['設定鍵', '設定值']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 2)
      .setBackground('#D4A800')
      .setFontColor('#0A0C10')
      .setFontWeight('bold');
    sh.appendRow([SETTING_KEY_CAP_MORNING, DEFAULT_CAP_MORNING]);
    sh.appendRow([SETTING_KEY_CAP_NIGHT,   DEFAULT_CAP_NIGHT]);
  }
  return sh;
}

// 2026-12-13 效能：「系統設定」同一次執行只讀一次（getSettings 一次要讀 6 個鍵，
// 原本每個鍵都整張重讀）。只存在這一次執行的記憶體，下一個請求一定重新讀，
// 不會讀到舊設定；writeSetting_ 寫入時清掉，同一次執行內寫完再讀也是新的。
var SETTINGS_ROWS_MEMO_ = null;
function settingsRows_() {
  if (!SETTINGS_ROWS_MEMO_) SETTINGS_ROWS_MEMO_ = getSettingsSheet_().getDataRange().getValues();
  return SETTINGS_ROWS_MEMO_;
}

// 讀取一個設定值（找不到回預設）
function readSetting_(key, def) {
  var data = settingsRows_();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]).trim() === key) {
      var v = parseInt(data[r][1], 10);
      return isNaN(v) ? def : v;
    }
  }
  return def;
}

// 讀取一個設定值（字串版，找不到回 def）
function readSettingStr_(key, def) {
  var data = settingsRows_();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]).trim() === key) {
      var v = String(data[r][1] || '').trim();
      return v || def;
    }
  }
  return def;
}

// 寫入一個設定值（沒有就新增）
function writeSetting_(key, val) {
  SETTINGS_ROWS_MEMO_ = null;   // 寫入後同一次執行再讀要拿到新值
  var sh = getSettingsSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]).trim() === key) {
      sh.getRange(r + 1, 2).setValue(val);
      return;
    }
  }
  sh.appendRow([key, val]);
}

// GET：回傳早晚班上限 + 工具權限（toolPerms）
function getSettings() {
  try {
    var res = {
      status: 'ok',
      leaveCapMorning: readSetting_(SETTING_KEY_CAP_MORNING, DEFAULT_CAP_MORNING),
      leaveCapNight:   readSetting_(SETTING_KEY_CAP_NIGHT,   DEFAULT_CAP_NIGHT),
      leaveCapMonthly: readSetting_(SETTING_KEY_CAP_MONTHLY, DEFAULT_CAP_MONTHLY)
    };
    // ★ 工具權限：有設定才回傳（空字串代表雲端尚未設定，前端沿用本機）
    var tp = readSettingStr_(SETTING_KEY_TOOL_PERMS, '');
    if (tp) res.toolPerms = tp;
    // ★ 施工單個別白名單：有設定且為合法陣列才回傳（前端只認 Array）
    var wa = readSettingStr_(SETTING_KEY_WORK_ALLOWED, '');
    if (wa) {
      try {
        var waArr = JSON.parse(wa);
        if (Array.isArray(waArr)) res.workAllowedIds = waArr;
      } catch (e2) {}
    }
    // ★ 工具名稱/圖示/分類：有設定才回傳（空字串代表雲端尚未設定，前端沿用本機/預設）
    var tc = readSettingStr_(SETTING_KEY_TOOLS_CONFIG, '');
    if (tc) res.toolsConfig = tc;
    return jsonRes(res);
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString(),
      leaveCapMorning: DEFAULT_CAP_MORNING, leaveCapNight: DEFAULT_CAP_NIGHT,
      leaveCapMonthly: DEFAULT_CAP_MONTHLY});
  }
}

// ════════════════════════════════════════════════════════════
// 【登入 Bootstrap】── 把 App 登入當下要拉的 getApplications／getLeaveRequests／
//   getSettings 三支呼叫合併成一支，前端一次 fetch 拿齊，省掉 2 趟 GAS 冷啟往返。
//   直接呼叫既有三支函式取其 ContentService 內容重新解析組合，不重寫個別邏輯，
//   確保跟前端其他「重新整理」按鈕各自呼叫單一 action 時的行為完全一致、不會日後跑掉。
// ════════════════════════════════════════════════════════════
function bootstrap(e) {
  try {
    var a = authReq_(e); if (a.fail) return a.fail;
    var canReview = ACCOUNT_REVIEW_ROLES_.indexOf(a.user.role) !== -1;
    var appsRes    = canReview ? JSON.parse(getApplications().getContent()) : null;
    var leaveRes   = JSON.parse(getLeaveRequests(a.user).getContent());
    var settingsRes = JSON.parse(getSettings().getContent());
    return jsonRes({
      status: 'ok',
      applications: (appsRes && Array.isArray(appsRes.list)) ? appsRes.list : [],
      leaveRequests: (leaveRes && Array.isArray(leaveRes.list)) ? leaveRes.list : [],
      settings: settingsRes || null
    });
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// POST：管理員寫入早晚班上限 + 工具權限（toolPerms）
function setSettings(e) {
  try {
    var d = JSON.parse(e.parameter.data || '{}');
    // 工具權限／工具設定／施工單白名單限管理員；請假上限限隊長以上
    var adminOnly = d.toolPerms !== undefined || d.toolsConfig !== undefined || d.workAllowedIds !== undefined;
    var a = authReq_(e, adminOnly ? ['admin'] : ACCOUNT_EDIT_ROLES_); if (a.fail) return a.fail;
    var m = parseInt(d.leaveCapMorning, 10);
    var n = parseInt(d.leaveCapNight, 10);
    if (!isNaN(m) && m >= 0) writeSetting_(SETTING_KEY_CAP_MORNING, m);
    if (!isNaN(n) && n >= 0) writeSetting_(SETTING_KEY_CAP_NIGHT, n);
    var mo = parseInt(d.leaveCapMonthly, 10);
    if (!isNaN(mo) && mo >= 0) writeSetting_(SETTING_KEY_CAP_MONTHLY, mo);

    // ★ 工具權限：前端有帶非空字串才寫入（toolPerms 為 JSON 字串）
    if (typeof d.toolPerms === 'string' && d.toolPerms.trim() !== '') {
      writeSetting_(SETTING_KEY_TOOL_PERMS, d.toolPerms);
    }

    // ★ 施工單個別白名單：陣列→存JSON字串；null→清空（代表還原成全員可用）
    if (Array.isArray(d.workAllowedIds)) {
      writeSetting_(SETTING_KEY_WORK_ALLOWED, JSON.stringify(d.workAllowedIds));
    } else if (d.workAllowedIds === null) {
      writeSetting_(SETTING_KEY_WORK_ALLOWED, '');
    }

    // ★ 工具名稱/圖示/分類覆寫表：前端有帶非空字串才寫入（toolsConfig 為 JSON 字串）
    if (typeof d.toolsConfig === 'string' && d.toolsConfig.trim() !== '') {
      writeSetting_(SETTING_KEY_TOOLS_CONFIG, d.toolsConfig);
    }

    var res = {
      status: 'ok',
      leaveCapMorning: readSetting_(SETTING_KEY_CAP_MORNING, DEFAULT_CAP_MORNING),
      leaveCapNight:   readSetting_(SETTING_KEY_CAP_NIGHT,   DEFAULT_CAP_NIGHT),
      leaveCapMonthly: readSetting_(SETTING_KEY_CAP_MONTHLY, DEFAULT_CAP_MONTHLY)
    };
    var tp = readSettingStr_(SETTING_KEY_TOOL_PERMS, '');
    if (tp) res.toolPerms = tp;
    var wa2 = readSettingStr_(SETTING_KEY_WORK_ALLOWED, '');
    if (wa2) {
      try {
        var waArr2 = JSON.parse(wa2);
        if (Array.isArray(waArr2)) res.workAllowedIds = waArr2;
      } catch (e3) {}
    }
    var tc2 = readSettingStr_(SETTING_KEY_TOOLS_CONFIG, '');
    if (tc2) res.toolsConfig = tc2;
    return jsonRes(res);
  } catch (err) {
    return jsonRes({status:'err', msg:err.toString()});
  }
}

// ════════════════════════════════════════════════════════════
// 【一鍵初始化】早晚班分軌功能 — 冪等，可重複執行不會壞
//   1. 帳號管理加「班別」欄，所有空值預設「晚班」
//   2. 請假申請加「班別」欄，所有空值（舊資料）填「晚班」
//   3. 建立「系統設定」分頁（早班5/晚班3）
// 在 GAS 編輯器選此函式執行一次即可。
// ════════════════════════════════════════════════════════════
function 初始化早晚班分軌() {
  var log = [];

  // ── 1. 帳號管理加「班別」欄，空值預設晚班 ──
  var userSh = getUserDbSheet_();
  var userShiftIdx = ensureColumn_(userSh, '班別');  // 0-based
  var userLast = userSh.getLastRow();
  if (userLast >= 2) {
    var userRange = userSh.getRange(2, userShiftIdx + 1, userLast - 1, 1);
    var userVals = userRange.getValues();
    var userFilled = 0;
    for (var i = 0; i < userVals.length; i++) {
      if (String(userVals[i][0] || '').trim() === '') {
        userVals[i][0] = '晚班';
        userFilled++;
      }
    }
    userRange.setValues(userVals);
    bumpAuthCache_();
    log.push('帳號管理：班別欄就緒，補上 ' + userFilled + ' 筆預設晚班');
  } else {
    log.push('帳號管理：無資料列');
  }

  // ── 2. 請假申請加「班別」欄，舊資料空值填晚班 ──
  var leaveSh = getLeaveSheet();
  var leaveShiftIdx = ensureColumn_(leaveSh, '班別');
  var leaveLast = leaveSh.getLastRow();
  if (leaveLast >= 2) {
    var leaveRange = leaveSh.getRange(2, leaveShiftIdx + 1, leaveLast - 1, 1);
    var leaveVals = leaveRange.getValues();
    var leaveFilled = 0;
    for (var j = 0; j < leaveVals.length; j++) {
      if (String(leaveVals[j][0] || '').trim() === '') {
        leaveVals[j][0] = '晚班';
        leaveFilled++;
      }
    }
    leaveRange.setValues(leaveVals);
    log.push('請假申請：班別欄就緒，補上 ' + leaveFilled + ' 筆舊資料晚班');
  } else {
    log.push('請假申請：無資料列');
  }

  // ── 3. 建立系統設定分頁 ──
  getSettingsSheet_();
  log.push('系統設定：就緒（早班' +
    readSetting_(SETTING_KEY_CAP_MORNING, DEFAULT_CAP_MORNING) + '／晚班' +
    readSetting_(SETTING_KEY_CAP_NIGHT, DEFAULT_CAP_NIGHT) + '）');

  var msg = '✅ 初始化完成\n' + log.join('\n');
  Logger.log(msg);
  return msg;
}

// ============================
// ════════════════════════════════════════════════════════════
// 【診斷】請假推播全鏈路測試 — 在 GAS 編輯器直接執行此函式看 Log
//   會逐步印出：主管篩選、LINE 綁定、push HTTP 回應碼與內容
//   不會真的影響任何資料，純測試
// ════════════════════════════════════════════════════════════
function 測試請假推播() {
  var dept = '漢神巨蛋';  // 要測的部門
  var shift = '早班';     // 要測的班別（早班/晚班）
  Logger.log('===== 請假推播診斷開始 =====');

  // 1. Token 是否存在
  var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  Logger.log('① LINE Token：' + (token ? '存在（長度 ' + token.length + '）' : '❌ 不存在！請到 專案設定→指令碼屬性 設定 LINE_CHANNEL_ACCESS_TOKEN'));
  if (!token) { Logger.log('===== 中止：沒有 Token ====='); return; }

  // 2. 篩出「該部門＋該班別」階級最高的主管 + admin（2026-07-14 改版：不再整部門全推）
  var supervisors = getShiftLeaveSupervisors_(dept, shift);
  Logger.log('② 篩到 ' + shift + ' 通知對象 ' + supervisors.length + ' 人：' +
    supervisors.map(function(s){ return s.name + '(' + s.empId + '/' + s.role + ')'; }).join('、'));
  if (supervisors.length === 0) {
    Logger.log('❌ 沒篩到任何通知對象 → 檢查帳號管理分頁：部門是否為「' + dept + '」、班別是否為「' + shift + '」、角色是否為 captain/vicecaptain/leader/admin、狀態是否 active');
    Logger.log('===== 中止 ====='); return;
  }

  // 3. 逐一查 LINE 綁定
  var boundCount = 0;
  for (var i = 0; i < supervisors.length; i++) {
    var uid = getLineUserIdByEmpId_(supervisors[i].empId);
    if (uid) {
      boundCount++;
      Logger.log('③ ' + supervisors[i].name + ' → 已綁定 UserID：' + uid.substring(0, 12) + '…');
    } else {
      Logger.log('③ ' + supervisors[i].name + ' → ❌ 未綁定 LINE（不會收到）');
    }
  }
  if (boundCount === 0) {
    Logger.log('❌ 所有主管都沒綁定 LINE → 這就是收不到推播的原因');
    Logger.log('===== 中止 ====='); return;
  }

  // 4. 實際發一則測試推播給「第一個有綁定的主管」，印出 HTTP 回應
  var targetUid = null, targetName = '';
  for (var j = 0; j < supervisors.length; j++) {
    var u = getLineUserIdByEmpId_(supervisors[j].empId);
    if (u) { targetUid = u; targetName = supervisors[j].name; break; }
  }
  Logger.log('④ 對 ' + targetName + ' 發送測試推播…');
  var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'Authorization': 'Bearer ' + token },
    payload: JSON.stringify({
      to: targetUid,
      messages: [{ type: 'text', text: '🔔 這是請假推播診斷測試訊息，收到代表推播管道正常。' }]
    }),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  Logger.log('④ HTTP 回應碼：' + code);
  Logger.log('④ 回應內容：' + resp.getContentText());
  if (code === 200) {
    Logger.log('✅ 推播成功！' + targetName + ' 應該收到測試訊息了。');
    Logger.log('→ 若實際請假仍收不到，問題在 submitLeave 沒呼叫通知，或申請人 dept 值不符。');
  } else if (code === 401) {
    Logger.log('❌ 401 → Token 失效或錯誤，請重新到 LINE Developers 複製 Channel Access Token');
  } else if (code === 400) {
    Logger.log('❌ 400 → UserID 無效，或此人已封鎖官方帳號 / 未加官方帳號好友');
  } else if (code === 403) {
    Logger.log('❌ 403 → 此 LINE 官方帳號方案不支援 push（需 Messaging API，且非僅回覆模式）');
  }
  Logger.log('===== 診斷結束 =====');
}

// ════════════════════════════════════════════════════════════
// 【診斷】群組哨表推播測試 — 在編輯器執行看 Log
// ════════════════════════════════════════════════════════════
function 測試群組哨表推播() {
  Logger.log('===== 群組哨表推播診斷 =====');
  var groupId = readSettingStr_('tomorrowPostGroupId', '');
  Logger.log('① 群組ID：' + (groupId ? groupId : '❌ 未設定！請先把官方帳號加入群組（會自動記錄）'));
  if (!groupId) { Logger.log('===== 中止：請先把機器人加進群組 ====='); return; }

  var full = parsePostFullList_();
  if (full.error) { Logger.log('② 解析哨表失敗：' + full.error); return; }
  Logger.log('② 解析成功 → 日期：' + full.dateInfo.label + '　早班 ' + full.early.length + ' 人　晚班 ' + full.late.length + ' 人');

  var tomorrow = new Date(Date.now() + 86400000);
  var tM = Number(Utilities.formatDate(tomorrow, 'Asia/Taipei', 'M'));
  var tD = Number(Utilities.formatDate(tomorrow, 'Asia/Taipei', 'd'));
  Logger.log('③ 哨表日期 vs 系統明天：' + full.dateInfo.month + '/' + full.dateInfo.day + ' vs ' + tM + '/' + tD +
    ((full.dateInfo.month === tM && full.dateInfo.day === tD) ? '　✅符合' : '　⚠️不符（實際排程會跳過，但此測試強制發送）'));

  Logger.log('④ 發送測試推播到群組…');
  var code = pushFullPostToGroup_(groupId, full.dateInfo.label, full.early, full.late);
  Logger.log('④ HTTP 回應碼：' + code);
  if (code === 200) Logger.log('✅ 群組推播成功！群組應已收到完整哨表。');
  else if (code === 429) Logger.log('❌ 429 → 本月推播額度已用完（下月重置，或升級方案）。注意：群組推播是「群組有幾人就算幾則」，不是只算 1 則');
  else if (code === 400) Logger.log('❌ 400 → groupId 失效（機器人可能已被踢出群組）');
  else if (code === 401) Logger.log('❌ 401 → Token 失效');
  Logger.log('===== 診斷結束 =====');
}

// ════════════════════════════════════════════════════════════
// 【診斷】明日/今日哨表重複姓名檢查 — 在編輯器執行看 Log
// 若哨表頁面又出現同一人被算進早晚班兩次、或哨位/時間對不上，
// 執行這個函式，Log 會列出每個「出現超過一次」的姓名＋其所有
// loc/time，方便對照試算表原始儲存格找出是哪一格資料有問題。
// ════════════════════════════════════════════════════════════
function 診斷哨表重複姓名(sheetName) {
  var full = parsePostFullList_(sheetName || POST_SHEET_NAME);
  if (full.error) { Logger.log('解析失敗：' + full.error); return; }
  Logger.log('日期：' + full.dateInfo.label + '　早班 ' + full.early.length + ' 人　晚班 ' + full.late.length + ' 人');

  var byName = {};
  var all = full.early.map(function (it) { return Object.assign({ block: '早班' }, it); })
    .concat(full.late.map(function (it) { return Object.assign({ block: '晚班' }, it); }));
  for (var i = 0; i < all.length; i++) {
    var n = all[i].name;
    if (!byName[n]) byName[n] = [];
    byName[n].push(all[i]);
  }
  var dupCount = 0;
  for (var name in byName) {
    if (byName[name].length <= 1) continue;
    dupCount++;
    Logger.log('⚠️ 「' + name + '」出現 ' + byName[name].length + ' 次：');
    for (var j = 0; j < byName[name].length; j++) {
      var it2 = byName[name][j];
      Logger.log('   - ' + it2.block + '｜' + it2.loc + '｜' + it2.time + '｜empId=' + it2.empId);
    }
  }
  if (!dupCount) Logger.log('✅ 沒有姓名重複出現的項目。');
}

// ════════════════════════════════════════════════════════════
// 【診斷】哨表原始儲存格內容 dump — 在編輯器執行看 Log
// 逐欄印出每一列有值的儲存格（含欄位英文字母 A/B/C…方便對照試算表），
// 以及所有合併儲存格範圍。用來精準定位「哪一欄的資料被算錯」，
// 不用再靠截圖猜欄位。預設只印前 6 列（表頭＋前幾個哨位就夠對照結構），
// 需要印更多列可自行帶入 maxRows。
// ════════════════════════════════════════════════════════════
function 診斷哨表原始格內容(sheetName, maxRows) {
  sheetName = sheetName || POST_SHEET_NAME;
  maxRows = maxRows || 6;
  var ss = SpreadsheetApp.openById(POST_SHEET_ID);
  var sh = ss.getSheetByName(sheetName);
  if (!sh) { Logger.log('找不到分頁：' + sheetName); return; }
  var values = sh.getDataRange().getValues();

  function colLetter(c) {
    var s = '';
    c++;
    while (c > 0) { var m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - m) / 26); }
    return s;
  }

  Logger.log('===== 分頁「' + sheetName + '」原始內容（未展開合併儲存格前）=====');
  var rowsToShow = Math.min(maxRows, values.length);
  for (var r = 0; r < rowsToShow; r++) {
    var row = values[r];
    var parts = [];
    for (var c = 0; c < row.length; c++) {
      var v = String(row[c] == null ? '' : row[c]).replace(/\n/g, '⏎');
      if (v.trim() === '') continue;
      parts.push(colLetter(c) + r + '=[' + v + ']');
    }
    Logger.log('R' + r + ': ' + (parts.length ? parts.join('  ') : '(全空)'));
  }

  Logger.log('----- 合併儲存格範圍（列於前 ' + rowsToShow + ' 列內的）-----');
  var ranges = sh.getDataRange().getMergedRanges(); // getMergedRanges 是 Range 的方法，不是 Sheet 的（上次執行報錯就是這裡）
  var shown = 0;
  for (var i = 0; i < ranges.length; i++) {
    var rng = ranges[i];
    var r0 = rng.getRow() - 1, c0 = rng.getColumn() - 1;
    if (r0 >= rowsToShow) continue;
    Logger.log('merge: ' + colLetter(c0) + r0 + ' 起，' + rng.getNumRows() + '列×' + rng.getNumColumns() + '欄，值=[' +
      String(values[r0] && values[r0][c0] != null ? values[r0][c0] : '').replace(/\n/g, '⏎') + ']');
    shown++;
  }
  if (!shown) Logger.log('（前 ' + rowsToShow + ' 列內沒有合併儲存格，或此範圍內的合併都在更下面）');

  Logger.log('===== 若要看更後面的哨位列，執行「診斷哨表原始格內容("' + sheetName + '", 20)」把列數加大 =====');
}

// ════════════════════════════════════════════════════════════
// 【診斷】事故報告/匿名表揚 LINE 推播測試 — 在編輯器執行看 Log
// ════════════════════════════════════════════════════════════
function 測試事故表揚推播() {
  var execs = getExecutivesAndAdmins_();
  Logger.log('主管/管理員清單：' + JSON.stringify(execs));
  var r = notifyNewReportAction_({ parameter: { data: JSON.stringify({
    empId: 'TEST', name: '測試員', date: '2026-07-04', time: '10:00',
    location: 'B1F大廳', category: '設備異常', description: '測試用'
  }) } });
  Logger.log('事故報告推播結果：' + r.getContent());
}

function jsonRes(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ════════════════════════════════════════════════════════════
// 【明日哨點推播】
// ════════════════════════════════════════════════════════════

function buildEmpNameMap_() {
  var sh = getUserDbSheet_();
  var data = sh.getDataRange().getValues();
  var map = {};
  for (var r = 1; r < data.length; r++) {
    var empId = String(data[r][0]); if (!empId) continue;
    var name = String(data[r][1]).replace(/[\s　]/g, '');
    var status = String(data[r][5] || 'active');
    if (status !== 'active' || !name) continue;
    map[name] = empId;
  }
  return map;
}

function extractPostName_(raw) {
  var t = String(raw).replace(/(\d{4}-\d{4})/g, '');
  t = t.replace(/帶隊幹部\s*[:：]/g, '');
  t = t.replace(/[\s　\n\r]/g, '');
  return t.trim();
}

function cleanPostLoc_(raw) {
  var s = String(raw).replace(/[\n\r]/g, '').replace(/[\s　]+/g, '');
  s = s.replace(/帶隊幹部\s*[:：]\s*/g, '帶隊幹部');
  return s;
}

var LOC_BLACKLIST_ = { '外圍': 1, '巡檢': 1, '哨位': 1, '姓名': 1, '帶班': 1 };

function fillMergedCells_(sh, values) {
  try {
    // 注意：getMergedRanges() 是 Range 的方法，不是 Sheet 的方法！
    // 2026-07-13 抓到：這裡原本寫 sh.getMergedRanges()，Sheet 物件根本沒有
    // 這個方法，每次呼叫都丟 TypeError，被外層 try/catch 整個吞掉——這個
    // 函式從一開始就沒有真正執行過，所有合併儲存格的哨位標籤，只有合併
    // 範圍左上角那一格讀得到值，其餘被合併蓋住的格子在 values 裡其實是
    // 空的。這就是哨位常常「未標示」、或往回找標籤時撲空、跨欄跨去搜到
    // 別排的哨位標籤（陳國榮被誤標成「帶隊幹部」「漢來飯店」）的真正原因。
    var ranges = sh.getDataRange().getMergedRanges();
    for (var i = 0; i < ranges.length; i++) {
      var rng = ranges[i];
      var r0 = rng.getRow() - 1, c0 = rng.getColumn() - 1;
      var nr = rng.getNumRows(), nc = rng.getNumColumns();
      if (r0 < 0 || c0 < 0 || !values[r0]) continue;
      var v = values[r0][c0];
      if (v === '' || v == null) continue;
      for (var r = r0; r < r0 + nr; r++) {
        if (!values[r]) continue;
        for (var c = c0; c < c0 + nc; c++) values[r][c] = v;
      }
    }
  } catch (e) {}
  return values;
}

// 逐欄判斷屬於早班區還是晚班區：直接看表頭列（合併儲存格已被
// fillMergedCells_ 展開複製到整個合併範圍）該欄底下寫的是「早班」還是
// 「晚班」，而不是用單一欄位數字當分界。
// 2026-07-13 踩坑：原本只用一個固定分界欄位數字（findLateBlockStartCol_
// 抓到的第一個「晚班」欄），但哨表模板每天的「早班增派」欄實際位置會
// 跟著當天人數浮動，只要早班增派欄位落在那個數字之後，就會被整批誤判
// 成晚班（症狀：晚班每個哨位都多一筆時間是「1200-2000」的人，那其實
// 是早班的8小時增派時段；陳國榮的1100-2200/2230也是早班12小時增派時段
// 被誤標成晚班的「帶隊幹部」「漢來飯店」）。改成逐欄直接讀表頭文字，
// 不管早班增派欄實際落在哪一欄，都能正確判斷。
function buildColBlockMap_(values) {
  var maxR = Math.min(values.length, 5);
  var maxC = 0;
  for (var r = 0; r < maxR; r++) if (values[r]) maxC = Math.max(maxC, values[r].length);
  var labelCol = {}; // 只記錄「表頭本身真的寫著早班/晚班」的欄位
  for (var c = 0; c < maxC; c++) {
    for (var r = 0; r < maxR; r++) {
      var row = values[r]; if (!row) continue;
      var v = String(row[c] == null ? '' : row[c]).trim();
      if (!v) continue;
      if (v.indexOf('晚班') !== -1) { labelCol[c] = 'late'; break; }
      if (v.indexOf('早班') !== -1) { labelCol[c] = 'early'; break; }
    }
  }
  // 2026-07-15 踩坑：表頭合併儲存格若沒蓋滿整個班別的欄位範圍（例如
  // 「晚班人員」那格只合併了1欄，右邊實際哨位資料的欄位都讀不到「晚班」
  // 字樣），逐欄比對法會把那些欄位當成「沒有表頭」整批跳過，導致該班別
  // 資料整批消失（症狀：晚班顯示0人，但原始儲存格裡明明有資料）。
  // 改成「往右延伸」：從找到表頭字樣的那一欄開始，把同一個班別往右
  // 填到遇到下一個表頭欄（早/晚班切換）為止，不再要求每一欄自己都要
  // 能讀到表頭文字——這樣即使表頭合併範圍設定不完整，也不會漏資料。
  // 安全上限：只往右延伸到「最後一個有表頭字樣的欄位」+6欄為止，避免
  // 萬一右側還殘留無關的輔助名單（2026-07-13 踩過的坑），被無限往右
  // 延伸吃進來——正常早/晚班一個區塊頂多5~6欄，+6剛好夠蓋滿又不過頭。
  var lastLabelCol = -1;
  for (var lc in labelCol) lastLabelCol = Math.max(lastLabelCol, Number(lc));
  var fillLimit = (lastLabelCol >= 0) ? Math.min(maxC, lastLabelCol + 6) : maxC;
  var map = {};
  var curBlock = null;
  for (var cc = 0; cc < fillLimit; cc++) {
    if (labelCol[cc]) curBlock = labelCol[cc];
    if (curBlock) map[cc] = curBlock;
  }
  return map;
}

function findPostLocation_(values, r, c, empSet, lateStartCol, colBlockMap) {
  var timeRe = /(\d{4}-\d{4})/;
  var row = values[r];
  var myBlock = colBlockMap ? colBlockMap[c] : undefined;
  // 邊界退回舊版單一分界欄位數字，只在該欄沒有表頭文字可判斷時當備援。
  var boundary = (typeof lateStartCol === 'number') ? lateStartCol : 8;
  var minC = (c >= boundary) ? boundary : 0;
  for (var cc = c - 1; cc >= minC; cc--) {
    // 逐欄表頭判斷優先：往回搜尋途中一旦跨到對面班別的欄位就停止，
    // 沒有表頭文字可判斷的欄位（間隔欄）不會誤擋，直接放行繼續往回找。
    if (colBlockMap && myBlock && colBlockMap[cc] && colBlockMap[cc] !== myBlock) break;
    var v = String(row[cc] == null ? '' : row[cc]).trim();
    if (!v) continue;
    if (timeRe.test(v)) continue;
    var vn = v.replace(/[\s　\n\r]/g, '');
    if (empSet[vn]) continue;
    if (LOC_BLACKLIST_[vn]) continue;
    return cleanPostLoc_(v);
  }
  return '未標示';
}

function parsePostDate_(values) {
  var roc = '', mo = '', dy = '', wd = '';
  if (values.length > 0) {
    var row0 = values[0];
    for (var c = 0; c < row0.length; c++) {
      var v = String(row0[c] == null ? '' : row0[c]).trim();
      var m = v.match(/^(\d+)年$/); if (m) roc = m[1];
      if (v === '月' && c > 0) mo = String(row0[c - 1]).trim();
      if (v.indexOf('日') !== -1 && c > 0 && /^\d+$/.test(String(row0[c - 1]).trim())) dy = String(row0[c - 1]).trim();
      if (v.indexOf('星期') !== -1 && c + 1 < row0.length) wd = String(row0[c + 1]).trim();
    }
  }
  var label = (mo && dy) ? (mo + '/' + dy + (wd ? '(' + wd + ')' : '')) : '';
  return { roc: roc, month: Number(mo) || 0, day: Number(dy) || 0, wd: wd, label: label };
}

function histYmd_(dateInfo) {
  function p(n){ return n < 10 ? '0' + n : '' + n; }
  var y = dateInfo.roc ? (Number(dateInfo.roc) + 1911) : Number(Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy'));
  return y + '/' + p(dateInfo.month || 0) + '/' + p(dateInfo.day || 0);
}

function buildHistoryLocMap_(ymd) {
  var map = {};
  try {
    var ss = SpreadsheetApp.openById(POST_SHEET_ID);
    var sh = ss.getSheetByName(POST_HISTORY_SHEET_NAME);
    if (!sh) return map;
    var data = sh.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      var d = data[r][0];
      var ds = (d instanceof Date) ? Utilities.formatDate(d, 'Asia/Taipei', 'yyyy/MM/dd') : String(d || '').trim().replace(/-/g, '/');
      if (ds !== ymd) continue;
      var loc = String(data[r][4] || '').replace(/[\s　]/g, '');
      var name = String(data[r][5] || '').replace(/[\s　]/g, '');
      var time = String(data[r][6] || '').replace(/[\s　]/g, '');
      if (!name || !loc) continue;
      map[name + '|' + time] = loc;
    }
  } catch (e) {}
  return map;
}

function fillUnmarkedHit_(hit, dateInfo) {
  var need = false;
  for (var eid in hit) { var ps = hit[eid].posts; for (var i = 0; i < ps.length; i++) if (ps[i].loc === '未標示') need = true; }
  if (!need) return;
  var hmap = buildHistoryLocMap_(histYmd_(dateInfo));
  for (var eid2 in hit) {
    var nm = hit[eid2].name, ps2 = hit[eid2].posts;
    for (var j = 0; j < ps2.length; j++) {
      if (ps2[j].loc === '未標示') { var k = nm + '|' + ps2[j].time; if (hmap[k]) ps2[j].loc = hmap[k]; }
    }
  }
}

function fillUnmarkedList_(items, dateInfo) {
  var need = false;
  for (var i = 0; i < items.length; i++) if (items[i].loc === '未標示') need = true;
  if (!need) return;
  var hmap = buildHistoryLocMap_(histYmd_(dateInfo));
  for (var j = 0; j < items.length; j++) {
    if (items[j].loc === '未標示') { var k = items[j].name + '|' + items[j].time; if (hmap[k]) items[j].loc = hmap[k]; }
  }
}

function parsePostSheet_(sheetName) {
  sheetName = sheetName || POST_SHEET_NAME;
  var ss = SpreadsheetApp.openById(POST_SHEET_ID);
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return { error: '找不到分頁：' + sheetName };
  var values = sh.getDataRange().getValues();
  values = fillMergedCells_(sh, values);
  var nameMap = buildEmpNameMap_();
  var empSet = {}; for (var k in nameMap) empSet[k] = true;
  var timeRe = /(\d{4}-\d{4})/;
  var lateStartCol = findLateBlockStartCol_(values);
  var colBlockMap = buildColBlockMap_(values);

  var hit = {};
  var noEmpId = {};

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    for (var c = 0; c < row.length; c++) {
      // 早/晚班表頭合併範圍以外的欄位（例如另外獨立列在旁邊的「巡檢增派」
      // 名單，跟哨位欄格完全脫鉤）直接跳過，不猜測歸屬、不亂貼哨位標籤。
      // 2026-07-13 抓到：陳國榮的「帶隊幹部」「漢來飯店」兩筆重複，就是
      // P欄一份獨立的增援名單被誤判成晚班資料，往回搜尋撞到晚班區最近
      // 的文字硬貼上去的（P欄根本沒有對應哨位，跟陳國榮的班表無關）。
      if (!colBlockMap[c]) continue;
      var raw = String(row[c] == null ? '' : row[c]).trim();
      if (!raw) continue;
      var name = extractPostName_(raw);
      if (!name) continue;
      if (!empSet[name]) {
        if (timeRe.test(raw) && name.length >= 2 && name.length <= 4) noEmpId[name] = true;
        continue;
      }
      var tm = raw.match(timeRe);
      var time = tm ? tm[1] : '依排班';
      var loc = (raw.indexOf('帶隊幹部') !== -1) ? '帶隊幹部' : findPostLocation_(values, r, c, empSet, lateStartCol, colBlockMap);
      var empId = nameMap[name];
      if (!hit[empId]) hit[empId] = { name: name, posts: [] };
      var dup = false;
      for (var p = 0; p < hit[empId].posts.length; p++) {
        if (hit[empId].posts[p].loc === loc && hit[empId].posts[p].time === time) { dup = true; break; }
      }
      if (!dup) hit[empId].posts.push({ loc: loc, time: time });
    }
  }
  var dateInfo = parsePostDate_(values);
  fillUnmarkedHit_(hit, dateInfo);
  return { hit: hit, noEmpId: Object.keys(noEmpId), dateInfo: dateInfo };
}

// 從表頭找出「晚班人員」實際落在第幾欄，當作早/晚班的分界欄。
// 找不到時退回舊的寫死欄位6，避免表頭文字被改掉時整個解析失效。
function findLateBlockStartCol_(values) {
  var maxR = Math.min(values.length, 5);
  for (var r = 0; r < maxR; r++) {
    var row = values[r];
    for (var c = 0; c < row.length; c++) {
      var v = String(row[c] == null ? '' : row[c]).trim();
      if (v.indexOf('晚班') !== -1) return c;
    }
  }
  return 7; // fallback：對應舊版 c<=6 為早班的邊界
}

function parsePostFullList_(sheetName) {
  sheetName = sheetName || POST_SHEET_NAME;
  var ss = SpreadsheetApp.openById(POST_SHEET_ID);
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return { error: '找不到分頁：' + sheetName, early: [], late: [] };
  var values = sh.getDataRange().getValues();
  values = fillMergedCells_(sh, values);
  var nameMap = buildEmpNameMap_();
  var empSet = {}; for (var k in nameMap) empSet[k] = true;
  var timeRe = /(\d{4}-\d{4})/;
  var cnRe = /^[一-龥]{2,4}$/;
  var lateStartCol = findLateBlockStartCol_(values);
  var colBlockMap = buildColBlockMap_(values);

  var early = [], late = [];
  // 合併儲存格會把同一個值複製到範圍內每一欄，同一筆資料可能被掃到不只
  // 一次；用「哨位+姓名+時間」去重，避免同一人在早/晚班區各自重複出現
  // （2026-07-13 踩坑：陳國榮在晚班區出現兩筆不同哨位/時間的重複資料）。
  var seenEarly = {}, seenLate = {};
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    for (var c = 0; c < row.length; c++) {
      // 早/晚班表頭合併範圍以外的欄位直接跳過（見上方 2026-07-13 註解：
      // 「巡檢增派」等獨立名單常常另外放在表格最右邊，沒有自己的哨位欄，
      // 硬塞進晚班只會產生誤標的重複資料）。
      if (!colBlockMap[c]) continue;
      var raw = String(row[c] == null ? '' : row[c]).trim();
      if (!raw || !timeRe.test(raw)) continue;
      var name = extractPostName_(raw);
      if (!cnRe.test(name)) continue;
      var time = raw.match(timeRe)[1];
      var loc = (raw.indexOf('帶隊幹部') !== -1) ? '帶隊幹部' : findPostLocation_(values, r, c, empSet, lateStartCol, colBlockMap);
      var item = { loc: loc, name: name, time: time, empId: nameMap[name] || '' };
      var key = loc + '|' + name + '|' + time;
      var block = colBlockMap[c];
      if (block === 'early') {
        if (!seenEarly[key]) { seenEarly[key] = true; early.push(item); }
      } else {
        if (!seenLate[key]) { seenLate[key] = true; late.push(item); }
      }
    }
  }
  var dateInfo = parsePostDate_(values);
  fillUnmarkedList_(early.concat(late), dateInfo);
  return { early: early, late: late, dateInfo: dateInfo };
}

// 比對某解析出的哨表日期，是否等於「今天+offsetDays」（Asia/Taipei）
/**
 * 哨表的「今天」以早上切換為換日點（2026-12-29）：過了午夜、06:00 的「明日→今日」還沒做之前，
 * 哨表試算表裡仍是前一天那兩張（晚班也還在上前一天的班），所以基準日要算前一天。
 * 切換做完沒看 postSwitchDate 標記（觸發器實際在 06:00~07:00 間才跑）；08:00 後一律視為已換日。
 */
function postBaseTime_() {
  var now = Date.now();
  var at = new Date(now);
  var hour = Number(Utilities.formatDate(at, 'Asia/Taipei', 'H'));
  if (hour >= 8) return now;
  var today = Utilities.formatDate(at, 'Asia/Taipei', 'yyyy-MM-dd');
  var marker = '';
  if (hour >= 6) {
    try { marker = getPostSwitchMarker_(SpreadsheetApp.openById(POST_SHEET_ID)); } catch (e) {}
    if (marker ? marker === today : hour >= 7) return now;
  }
  return now - 86400000;
}

function checkDateMatch_(dateInfo, offsetDays) {
  var target = new Date(postBaseTime_() + offsetDays * 86400000);
  var m = Number(Utilities.formatDate(target, 'Asia/Taipei', 'M'));
  var d = Number(Utilities.formatDate(target, 'Asia/Taipei', 'd'));
  return { match: (dateInfo.month === m && dateInfo.day === d), label: (m + '/' + d) };
}

// 2026-10-06 加快：今/明日哨表每次都要開哨表試算表＋整張讀＋拆合併格＋開主試算表讀帳號表
// （＋偶爾整張讀 3000 多列的歷史哨表），再加上這支 GAS 本身很大、冷啟動慢，手機上要轉好幾秒。
// 解析結果其實只有哨表內容變了才會變，所以用「哨表試算表最後修改時間＋今天日期」當快取鍵：
//   ・上傳新哨表、06:00 切換、手動改試算表 → 修改時間變了 → 自動重算，不會看到舊資料
//   ・跨日 → 日期變了 → 重算（「是不是今天/明天」的判斷跟日期有關）
// 讀 Drive 修改時間只要一次輕量呼叫，比整套解析快很多。快取 30 分鐘（帳號綁定等異動最晚 30 分鐘反映）。
var POST_CACHE_SEC_ = 1800;
function postCacheKey_(sheetName) {
  var upd = DriveApp.getFileById(POST_SHEET_ID).getLastUpdated().getTime();
  var today = Utilities.formatDate(new Date(postBaseTime_()), 'Asia/Taipei', 'yyyyMMdd');
  return 'post_' + (sheetName === POST_SHEET_NAME ? 'tmr' : 'today') + '_' + today + '_' + upd;
}
function cachedPostRes_(sheetName, build) {
  var cache = CacheService.getScriptCache(), key = null;
  try {
    key = postCacheKey_(sheetName);
    var hit = cache.get(key);
    if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  } catch (e) { key = null; } // 讀不到修改時間就不快取，照常重算
  var obj = build();
  if (key && obj && (obj.status === 'ok' || obj.status === 'notyet')) {
    try { cache.put(key, JSON.stringify(obj), POST_CACHE_SEC_); } catch (e) {} // 超過 100KB 等失敗不影響回應
  }
  return jsonRes(obj);
}

function getTomorrowPost(e) {
  return cachedPostRes_(POST_SHEET_NAME, function () {
    try {
      var full = parsePostFullList_(POST_SHEET_NAME);
      if (full.error) return { status: 'notyet', msg: full.error, early: [], late: [] };
      var dm = checkDateMatch_(full.dateInfo, 1);
      if (!dm.match) return { status: 'notyet', msg: '明日哨表尚未更新', date: full.dateInfo.label, early: [], late: [] };
      return { status: 'ok', date: full.dateInfo.label, early: full.early, late: full.late };
    } catch (err) {
      return { status: 'err', msg: err.toString(), early: [], late: [] };
    }
  });
}

function getTodayPost(e) {
  return cachedPostRes_(POST_TODAY_SHEET_NAME, function () {
    try {
      var full = parsePostFullList_(POST_TODAY_SHEET_NAME);
      if (full.error) return { status: 'notyet', msg: '今日哨表尚未產生', early: [], late: [] };
      var dm = checkDateMatch_(full.dateInfo, 0);
      if (!dm.match) return { status: 'notyet', msg: '今日哨表尚未更新', date: full.dateInfo.label, early: [], late: [] };
      return { status: 'ok', date: full.dateInfo.label, early: full.early, late: full.late };
    } catch (err) {
      return { status: 'err', msg: err.toString(), early: [], late: [] };
    }
  });
}

function buildTomorrowPostFlex_(name, dateLabel, posts, titlePrefix) {
  var body = [{ type: 'text', text: name + ' 您好', color: '#F5F5F5', size: 'sm', weight: 'bold' }];
  for (var i = 0; i < posts.length; i++) {
    if (i > 0) body.push({ type: 'separator', color: '#1F2937' });
    body.push({
      type: 'box', layout: 'vertical', spacing: 'xs', paddingTop: (i > 0 ? 'md' : 'sm'),
      contents: [
        { type: 'box', layout: 'baseline', spacing: 'sm', contents: [
          { type: 'text', text: '位置', color: '#8A95A8', size: 'sm', flex: 2 },
          { type: 'text', text: posts[i].loc, color: '#FFD700', size: 'sm', flex: 6, weight: 'bold', wrap: true }
        ]},
        { type: 'box', layout: 'baseline', spacing: 'sm', contents: [
          { type: 'text', text: '時段', color: '#8A95A8', size: 'sm', flex: 2 },
          { type: 'text', text: posts[i].time, color: '#F5F5F5', size: 'sm', flex: 6 }
        ]}
      ]
    });
  }
  return {
    type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#D4A800', paddingAll: '16px',
      contents: [{ type: 'text', text: (titlePrefix || '📍 明日哨點　') + (dateLabel || ''), color: '#0A0C10', weight: 'bold', size: 'md' }] },
    body: { type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'md', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', backgroundColor: '#0A0C10',
      contents: [
        { type: 'button', style: 'primary', color: '#818CF8', height: 'sm',
          action: { type: 'uri', label: '📋 看完整明日哨表', uri: postPageUrl_() } },
        { type: 'text', text: '天鷹保全 · 祝執勤順利', color: '#6B7280', size: 'xs', align: 'center' }
      ] }
  };
}

// 將 early/late 清單依「哨點」分組，回傳 Flex 用的內容區塊陣列
// 2026-09-15：早/晚班改左右並排（見buildFullPostFlex_），單欄變窄，姓名/時段
// 改上下堆疊（原本是baseline左右排，窄欄位會擠在一起看不清楚）。
function buildPostSectionRows_(items) {
  // 依哨點(loc)歸群：{ loc: [ {name,time}, ... ] }
  var byLoc = {};
  var order = [];
  for (var i = 0; i < items.length; i++) {
    var loc = items[i].loc || '未標示';
    if (!byLoc[loc]) { byLoc[loc] = []; order.push(loc); }
    byLoc[loc].push({ name: items[i].name, time: items[i].time });
  }
  var rows = [];
  for (var o = 0; o < order.length; o++) {
    var loc = order[o];
    var people = byLoc[loc];
    if (o > 0) rows.push({ type: 'separator', color: '#1F2937', margin: 'md' });
    // 哨點名稱
    rows.push({ type: 'text', text: '📍 ' + loc, color: '#FFD700', size: 'xs', weight: 'bold', wrap: true, margin: (o > 0 ? 'md' : 'none') });
    // 該哨點每個人：姓名/時段上下堆疊，窄欄位比左右baseline排版好讀
    for (var p = 0; p < people.length; p++) {
      rows.push({
        type: 'box', layout: 'vertical', spacing: 'xs', paddingStart: 'md', margin: 'xs',
        contents: [
          { type: 'text', text: people[p].name, color: '#F5F5F5', size: 'xs', weight: 'bold', wrap: true },
          { type: 'text', text: people[p].time || '依排班', color: '#8A95A8', size: 'xxs', wrap: true }
        ]
      });
    }
  }
  if (rows.length === 0) rows.push({ type: 'text', text: '（無資料）', color: '#6B7280', size: 'xs' });
  return rows;
}

// 組整張明日哨表 Flex：早班區 + 晚班區左右並排
// 2026-09-15：原本早班區整段疊在晚班區上面，卡片拉得很長，改跟排哨工具的
// 「逐格檢視」一樣分左右兩欄並排，縮短整張卡片高度。
function buildFullPostFlex_(dateLabel, early, late) {
  var earlyCol = [
    { type: 'box', layout: 'horizontal', backgroundColor: '#818CF826', cornerRadius: '6px', paddingAll: '6px',
      contents: [{ type: 'text', text: '🌅 早班（' + early.length + '）', color: '#818CF8', weight: 'bold', size: 'xs', wrap: true }] }
  ].concat(buildPostSectionRows_(early));
  var lateCol = [
    { type: 'box', layout: 'horizontal', backgroundColor: '#D4A80026', cornerRadius: '6px', paddingAll: '6px',
      contents: [{ type: 'text', text: '🌙 晚班（' + late.length + '）', color: '#FFD700', weight: 'bold', size: 'xs', wrap: true }] }
  ].concat(buildPostSectionRows_(late));

  var body = [{
    type: 'box', layout: 'horizontal', spacing: 'md',
    contents: [
      { type: 'box', layout: 'vertical', flex: 1, spacing: 'sm', contents: earlyCol },
      { type: 'separator', color: '#374151' },
      { type: 'box', layout: 'vertical', flex: 1, spacing: 'sm', contents: lateCol }
    ]
  }];

  return {
    type: 'bubble', size: 'giga',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#D4A800', paddingAll: '16px',
      contents: [
        { type: 'text', text: '📋 明日完整哨表', color: '#0A0C10', weight: 'bold', size: 'lg' },
        { type: 'text', text: dateLabel || '', color: '#0A0C10', size: 'sm', margin: 'xs' }
      ] },
    body: { type: 'box', layout: 'vertical', backgroundColor: '#111827', paddingAll: '16px', spacing: 'sm', contents: body },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', backgroundColor: '#0A0C10',
      contents: [
        { type: 'button', style: 'primary', color: '#818CF8', height: 'sm',
          action: { type: 'uri', label: '📋 看完整哨表頁', uri: postPageUrl_() } },
        { type: 'text', text: '天鷹保全 · 祝執勤順利', color: '#6B7280', size: 'xs', align: 'center' }
      ] }
  };
}

// 推播整張哨表到群組（回傳 HTTP 碼）
function pushFullPostToGroup_(groupId, dateLabel, early, late) {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token || !groupId) return -1;
  var flex = buildFullPostFlex_(dateLabel, early, late);
  var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post', contentType: 'application/json',
    headers: { 'Authorization': 'Bearer ' + token },
    payload: JSON.stringify({
      to: groupId,
      messages: [{ type: 'flex', altText: '📋 明日完整哨表 ' + (dateLabel || ''), contents: flex }]
    }),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  logPush_(groupId, '📋 明日完整哨表 ' + (dateLabel || ''), code);
  if (code !== 200) console.error('群組哨表推播失敗 HTTP ' + code + '：' + resp.getContentText());
  return code;
}

// 群組哨表推播核心：解析完整哨表 → 推到群組
function tomorrowPostGroupCore_(doPush) {
  var full = parsePostFullList_();
  if (full.error) return { status: 'err', msg: full.error };

  var di = full.dateInfo;
  var dm = checkDateMatch_(di, 1);

  var groupId = readSettingStr_('tomorrowPostGroupId', '');

  var result = {
    status: 'ok',
    dateLabel: di.label, dateMatch: dm.match, tomorrow: dm.label,
    earlyCount: full.early.length, lateCount: full.late.length,
    groupId: groupId ? (groupId.substring(0, 10) + '…') : '（未設定）',
    pushed: false, httpCode: null
  };

  if (doPush) {
    if (!groupId) { result.status = 'err'; result.msg = '尚未設定群組ID，請先把機器人加入群組'; return result; }
    var code = pushFullPostToGroup_(groupId, di.label, full.early, full.late);
    result.httpCode = code;
    result.pushed = (code === 200);
  }
  return result;
}

// 明日哨點：僅供預覽/診斷用（哪些人有排班、有無綁定LINE），不再逐人 push（額度吃太兇，改用群組版 tomorrowPostGroupCore_）
function tomorrowPostCore_() {
  var parsed = parsePostSheet_();
  if (parsed.error) return { status: 'err', msg: parsed.error };

  var di = parsed.dateInfo;
  var dm = checkDateMatch_(di, 1);

  var unbound = [], detail = [];
  for (var empId in parsed.hit) {
    var h = parsed.hit[empId];
    var lineUserId = getLineUserIdByEmpId_(empId);
    detail.push({ empId: empId, name: h.name, posts: h.posts, bound: !!lineUserId });
    if (!lineUserId) unbound.push(h.name + '(' + empId + ')');
  }
  return {
    status: 'ok',
    dateLabel: di.label, dateMatch: dm.match, tomorrow: dm.label,
    totalHit: detail.length,
    unboundCount: unbound.length, unbound: unbound,
    noEmpId: parsed.noEmpId, detail: detail
  };
}

function previewTomorrowPost(e) {
  try { return jsonRes(tomorrowPostCore_()); }
  catch (err) { return jsonRes({ status: 'err', msg: err.toString() }); }
}

function pushTomorrowPostAction_(e) {
  try {
    var force = (e && e.parameter && String(e.parameter.force) === '1');
    var pv = tomorrowPostGroupCore_(false);
    if (pv.status !== 'err' && !pv.dateMatch && !force) {
      return jsonRes({ status: 'warn', msg: '明日哨表日期(' + pv.dateLabel + ')與系統明天(' + pv.tomorrow + ')不符，未推播。確認無誤可加 &force=1 強制推播。', preview: pv });
    }
    return jsonRes(tomorrowPostGroupCore_(true));
  } catch (err) {
    return jsonRes({ status: 'err', msg: err.toString() });
  }
}

// ⛔ 2026-10-02 停用（咖哩決定）：群組推播是「群組有幾人就扣幾則」，每天推一次一個月要上千則，
//   免費 200 則幾天就燒光，連請假審核等個人通知都跟著發不出去。改成私訊機器人打「明日哨表」用回覆查（不扣額度，群組不回避免洗版）。
//   觸發器若還在也不會推播；執行一次「一鍵重建哨表觸發器」會把 21:00 觸發器刪掉。
//   要恢復：刪掉下面這行 return，並在一鍵重建哨表觸發器補回 21:00 觸發器。
function pushTomorrowPostScheduled_() {
  Logger.log('21:00 明日哨表群組推播已停用（2026-10-02），未推播');
  return;
  try {
    var pv = tomorrowPostGroupCore_(false);
    if (pv.status === 'err') { console.error('明日哨表群組推播失敗：' + pv.msg); return; }
    if (!pv.dateMatch) {
      console.error('明日哨表日期(' + pv.dateLabel + ') ≠ 系統明天(' + pv.tomorrow + ')，21:00自動推播已跳過，請確認哨表是否已更新為隔日。');
      return;
    }
    var r = tomorrowPostGroupCore_(true);
    if (r.pushed) {
      Logger.log('✅ 已推播完整哨表至群組（早' + r.earlyCount + '／晚' + r.lateCount + '）');
    } else {
      console.error('群組推播未成功：' + (r.msg || ('HTTP ' + r.httpCode)));
    }
  } catch (err) {
    console.error('pushTomorrowPostScheduled_ 失敗：' + err.toString());
  }
}

// ════════════════════════════════════════════════════════════
// 【每晚明日哨點手機提醒】（2026-12-13）
// 每人一則「明天你在哪個哨點」，只走手機推播（不扣 LINE 額度）。21:00 與 22:00 各排一次，
// 當天推過就不再推（指令碼屬性 MYPOST_PUSH_DATE）；明日哨表日期不是明天就不推（不拿舊的充數）。
// ════════════════════════════════════════════════════════════
function pushMyTomorrowPostScheduled_() {
  try {
    var props = PropertiesService.getScriptProperties();
    var todayStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
    if (props.getProperty('MYPOST_PUSH_DATE') === todayStr) { Logger.log('今天已推過明日哨點提醒，略過'); return; }
    var parsed = parsePostSheet_();
    if (parsed.error) { console.error('明日哨點提醒：' + parsed.error); return; }
    var dm = checkDateMatch_(parsed.dateInfo, 1);
    if (!dm.match) { Logger.log('明日哨表日期(' + parsed.dateInfo.label + ') ≠ 明天，略過（22:00 會再試一次）'); return; }
    var rows = [];
    for (var empId in parsed.hit) {
      var h = parsed.hit[empId];
      if (!h.posts || !h.posts.length) continue;
      rows.push({ empId: String(empId), open: 'post', title: '📍 明日哨點 ' + (parsed.dateInfo.label || ''),
        body: h.posts.map(function (p) { return p.loc + '　' + p.time; }).join('\n') });
    }
    var r = pushNoticeRows_(rows);
    if (r.configured) props.setProperty('MYPOST_PUSH_DATE', todayStr);
    Logger.log('明日哨點提醒：' + rows.length + ' 人有排班，手機收到 ' + Object.keys(r.delivered).length + ' 人');
  } catch (err) {
    console.error('pushMyTomorrowPostScheduled_ 失敗：' + err.toString());
  }
}

/** 只需執行一次：每天 21:00 與 22:00 各排一次明日哨點手機提醒 */
function 設定明日哨點手機提醒觸發器() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'pushMyTomorrowPostScheduled_') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pushMyTomorrowPostScheduled_').timeBased().everyDays(1).atHour(21).create();
  ScriptApp.newTrigger('pushMyTomorrowPostScheduled_').timeBased().everyDays(1).atHour(22).create();
  Logger.log('已設定：每天 21:00／22:00 推播「明日哨點」給當天有排班的人');
}

// 2026-10-02：21:00 推播停用，這支改成只刪除觸發器
function setupTomorrowPostTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'pushTomorrowPostScheduled_') ScriptApp.deleteTrigger(triggers[i]);
  }
  Logger.log('已刪除明日哨點 21:00 推播觸發器（推播已停用）');
}

// 用回覆送出明日完整哨表（reply 不扣免費額度）。哨表日期不是明天就明講，不拿舊的充數
function replyFullPost_(replyToken) {
  try {
    var full = parsePostFullList_();
    if (full.error) { replyLineMessage_(replyToken, '⚠️ 讀取明日哨表失敗：' + full.error); return; }
    var dm = checkDateMatch_(full.dateInfo, 1);
    if (!dm.match) {
      replyLineMessage_(replyToken, '⏳ 明日哨表尚未更新（目前是 ' + full.dateInfo.label + ' 的哨表），請稍後再查。');
      return;
    }
    replyLineFlex_(replyToken, '📋 明日完整哨表 ' + (full.dateInfo.label || ''),
      buildFullPostFlex_(full.dateInfo.label, full.early, full.late));
  } catch (err) {
    console.error('replyFullPost_ 失敗：' + err.toString());
  }
}

// 每日06:00：把當時的 明日哨表 內容原地覆寫進 今日哨表（保留分頁gid不變，完全靜默無推播），
// 接著把提前上傳的「明天」待生效哨表放進明日哨表（promotePendingPost_）。
// 兩步放同一個排程、固定先快照再補明天——順序反過來，明天的哨表會被當成今日哨表。
function snapshotTodayPostScheduled_() {
  var ss;
  try {
    ss = SpreadsheetApp.openById(POST_SHEET_ID);
  } catch (err) {
    console.error('snapshotTodayPostScheduled_ 開啟試算表失敗：' + err.toString());
    return;
  }
  // 一天只切換一次：手動補跑 runSnapshotTodayPostNow 之後觸發器才晚到，再切一次會把
  // 已放進明日哨表的「明天」快照成今日哨表（2026-10-06 觸發器沒跑、需手動補跑時想到的）
  var todayStr_ = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  if (getPostSwitchMarker_(ss) === todayStr_) {
    console.log('今天（' + todayStr_ + '）已切換過哨表，略過');
    return;
  }
  try {
    var src = ss.getSheetByName(POST_SHEET_NAME);
    var dst = ss.getSheetByName(POST_TODAY_SHEET_NAME);
    if (!src) console.error('快照今日哨表失敗：找不到分頁 ' + POST_SHEET_NAME);
    else if (!dst) console.error('快照今日哨表失敗：找不到分頁 ' + POST_TODAY_SHEET_NAME + '（請確認試算表分頁存在）');
    else {
      // dst.clear() 不會拆掉既有合併儲存格——前一天殘留的合併範圍如果跟今天
      // 來源的合併形狀對不上，會讓 copyTo 貼進去的值被舊合併範圍吃掉或錯位
      // （2026-07-14 踩坑：晚班表頭「晚班人員：20:00~08:00」複製後變成只剩
      // 「人員：20:00~08:00」，導致 buildColBlockMap_ 找不到「晚班」文字，
      // 整個晚班區塊被判定成沒資料）。先拆合併再清空，才能保證是乾淨貼上。
      dst.getDataRange().breakApart();
      dst.clear();
      var srcRange = src.getDataRange();
      srcRange.copyTo(dst.getRange(1, 1, srcRange.getNumRows(), srcRange.getNumColumns()));
    }
  } catch (err) {
    console.error('snapshotTodayPostScheduled_ 失敗：' + err.toString());
  }
  // 快照失敗也照樣補明天：明日哨表若沒更新，明天的 06:00 會快照到舊的
  try {
    SpreadsheetApp.flush();
    promotePendingPost_(ss);
  } catch (err) {
    console.error('promotePendingPost_ 失敗：' + err.toString());
  }
  // 標記「今天已切換」：觸發器 atHour(6) 實際是 06:00~07:00 間任一分鐘才跑，
  // 哨表上傳 GAS 靠這個標記判斷切換做完沒，決定明天的哨表要直接寫還是先排待生效
  try {
    setPostSwitchMarker_(ss, todayStr_);
  } catch (err) {
    console.error('寫入哨表切換標記失敗：' + err.toString());
  }
}

// 哨表切換標記（試算表層級 DeveloperMetadata，哨表上傳 GAS 讀同一個 key）
var POST_SWITCH_META_KEY = 'postSwitchDate';
function getPostSwitchMarker_(ss) {
  try {
    var found = ss.createDeveloperMetadataFinder().withKey(POST_SWITCH_META_KEY).find();
    return found.length ? String(found[0].getValue() || '') : '';
  } catch (e) { return ''; }
}
function setPostSwitchMarker_(ss, dateStr) {
  var found = ss.createDeveloperMetadataFinder().withKey(POST_SWITCH_META_KEY).find();
  if (found.length) {
    found[0].setValue(dateStr);
    for (var i = 1; i < found.length; i++) found[i].remove();
  } else {
    ss.addDeveloperMetadata(POST_SWITCH_META_KEY, dateStr);
  }
}

// 待生效哨表：哨表上傳 GAS（哨表上傳_GAS_v6.gs v7）把後天以後的哨表先存成
// 隱藏分頁「_待生效_yyyy-MM-dd」；這裡每天 06:00 快照後，把日期＝明天的那份
// 寫進明日哨表（只寫值，格式沿用明日哨表，跟直接上傳一樣），寫完刪掉該分頁。
// ⚠️ 前綴必須跟哨表上傳 GAS 的 PENDING_PREFIX 一模一樣。
var POST_PENDING_PREFIX = '_待生效_';
function promotePendingPost_(ss) {
  var now = new Date();
  var todayStr = Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM-dd');
  var tmrStr = Utilities.formatDate(new Date(now.getTime() + 86400000), 'Asia/Taipei', 'yyyy-MM-dd');
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = sh.getName();
    if (name.indexOf(POST_PENDING_PREFIX) !== 0) continue;
    var d = name.slice(POST_PENDING_PREFIX.length);
    var target = null;
    if (d === tmrStr) target = POST_SHEET_NAME;
    // 昨天的排程沒跑成（觸發器故障等）留下的「今天」那份：補進今日哨表，不讓今天顯示舊哨表
    else if (d === todayStr) target = POST_TODAY_SHEET_NAME;
    else if (d > tmrStr) continue; // 還沒輪到
    if (target) {
      var dst = ss.getSheetByName(target);
      if (!dst) { console.error('待生效哨表 ' + d + ' 放入失敗：找不到分頁 ' + target); continue; }
      var values = sh.getDataRange().getValues();
      dst.getRange(1, 1, values.length, values[0].length).setValues(values);
      console.log('待生效哨表 ' + d + ' 已放入「' + target + '」');
    } else {
      // 比今天還舊：已經過期沒有意義，歷史哨表上傳當下就寫過了，直接清掉避免分頁累積
      console.warn('待生效哨表 ' + d + ' 已過期，刪除');
    }
    ss.deleteSheet(sh);
  }
}

function setupTodaySnapshotTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'snapshotTodayPostScheduled_') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('snapshotTodayPostScheduled_')
    .timeBased().everyDays(1).atHour(6).inTimezone('Asia/Taipei').create();
  Logger.log('已建立今日哨表每日06:00快照觸發器');
}

function handleMyTomorrowPost_(lineUserId, replyToken) {
  var bound = getEmpIdByLineUserId_(lineUserId);
  if (!bound) {
    replyLineMessage_(replyToken, '⚠️ 您尚未綁定工號，請至 APP「設定」→「綁定 LINE 通知」完成綁定後再查詢。');
    return;
  }
  var name = getEmpNameByEmpId_(bound.empId) || bound.name;
  var parsed = parsePostSheet_();
  if (parsed.error) { replyLineMessage_(replyToken, '⚠️ ' + parsed.error); return; }
  var h = parsed.hit[bound.empId];
  if (!h || !h.posts.length) {
    replyLineMessage_(replyToken, '📍 明日哨表（' + (parsed.dateInfo.label || '') + '）查無您（' + name + '）的排班，如有疑問請洽帶班幹部。');
    return;
  }
  replyLineFlex_(replyToken, '📍 您的明日哨點 ' + (parsed.dateInfo.label || ''), buildTomorrowPostFlex_(name, parsed.dateInfo.label, h.posts));
}

function handleMyTodayPost_(lineUserId, replyToken) {
  var bound = getEmpIdByLineUserId_(lineUserId);
  if (!bound) {
    replyLineMessage_(replyToken, '⚠️ 您尚未綁定工號，請至 APP「設定」→「綁定 LINE 通知」完成綁定後再查詢。');
    return;
  }
  var name = getEmpNameByEmpId_(bound.empId) || bound.name;
  var parsed = parsePostSheet_(POST_TODAY_SHEET_NAME);
  if (parsed.error) { replyLineMessage_(replyToken, '⚠️ 今日哨表尚未產生，請稍後再試。'); return; }
  var h = parsed.hit[bound.empId];
  if (!h || !h.posts.length) {
    replyLineMessage_(replyToken, '📍 今日哨表（' + (parsed.dateInfo.label || '') + '）查無您（' + name + '）的排班，如有疑問請洽帶班幹部。');
    return;
  }
  replyLineFlex_(replyToken, '📍 您的今日哨點 ' + (parsed.dateInfo.label || ''), buildTomorrowPostFlex_(name, parsed.dateInfo.label, h.posts, '📍 今日哨點　'));
}

// 手動執行用包裝函式（無底線結尾，選單才會顯示）
function runSetupScheduleNotifyTriggers() {
  setupScheduleNotifyTriggers_();
}

function runProcessScheduleChangeQueue() {
  processScheduleChangeQueue_();
}

function runSetupTomorrowPostTrigger() {
  setupTomorrowPostTrigger_();
}

function runPreviewTomorrowPost() {
  Logger.log(JSON.stringify(tomorrowPostCore_()));
}

function runSetupTodaySnapshotTrigger() {
  setupTodaySnapshotTrigger_();
}

function runSnapshotTodayPostNow() {
  snapshotTodayPostScheduled_();
  Logger.log('已手動快照今日哨表（並放入明天的待生效哨表，若有）');
}

// ════════════════════════════════════════════════════════════
// 【一鍵重建哨表觸發器】── 清掉殘留的舊觸發器（含舊版21:00個人逐人推播），
//   只重建正確的兩個：21:00 群組版哨表推播、06:00 今日哨表快照。
//   ★ 重要觀念：時間觸發器執行的是「編輯器目前儲存的程式碼」，不是部署版本。
//     所以修掉個人版推播後，必須把新程式碼貼進 GAS 編輯器儲存，觸發器才會跑新版。
//   在編輯器選此函式執行一次，看 Log 確認清理結果。
// ════════════════════════════════════════════════════════════
function 一鍵重建哨表觸發器() {
  // 這個專案唯二需要的排程觸發器（其餘同名或舊版殘留一律刪除重建）
  var KILL_LIST = {
    'pushTomorrowPostScheduled_': 1,   // 21:00 哨表推播（舊版此函式是個人逐人push，同名觸發器一併清掉重建）
    'snapshotTodayPostScheduled_': 1,  // 06:00 今日哨表快照
    'onScheduleEdit_': 1,              // 已廢棄的班表偵測（改即時推播後不再需要）
    'processScheduleChangeQueue_': 1   // 已廢棄的5分鐘彙整推播
  };
  var triggers = ScriptApp.getProjectTriggers();
  var log = ['目前專案共 ' + triggers.length + ' 個觸發器：'];
  for (var i = 0; i < triggers.length; i++) {
    var fn = triggers[i].getHandlerFunction();
    if (KILL_LIST[fn]) {
      ScriptApp.deleteTrigger(triggers[i]);
      log.push('🗑️ 已刪除：' + fn);
    } else {
      log.push('⏭️ 保留（非哨表相關）：' + fn);
    }
  }
  // 2026-10-02：21:00 群組哨表推播停用（群組推播按人數扣額度），不再重建
  ScriptApp.newTrigger('snapshotTodayPostScheduled_')
    .timeBased().everyDays(1).atHour(6).inTimezone('Asia/Taipei').create();
  log.push('⛔ 不再建立：pushTomorrowPostScheduled_（21:00 群組哨表推播已停用，群組推播是按群組人數扣額度）');
  log.push('✅ 已重建：snapshotTodayPostScheduled_（每日06:00 今日哨表快照，無推播）');
  log.push('提醒：個人「哨點」查詢是 reply 回覆訊息，不佔每月200則推播額度，可放心使用。');
  Logger.log(log.join('\n'));
}
