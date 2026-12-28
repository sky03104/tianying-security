// 哨表換日點測試：午夜到早上切換前仍算前一天。用法：node tools/test_post_day.cjs
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', '天鷹保全APP_後端_GAS.gs'), 'utf8');
let NOW = 0, marker = '';
const tw = (d, z, f) => {
  const t = new Date(d.getTime() + 8 * 3600e3), p = n => String(n).padStart(2, '0');
  const y = t.getUTCFullYear(), M = t.getUTCMonth() + 1, D = t.getUTCDate();
  return f === 'H' ? String(t.getUTCHours()) : f === 'M' ? String(M) : f === 'd' ? String(D) : f === 'yyyyMMdd' ? `${y}${p(M)}${p(D)}` : `${y}-${p(M)}-${p(D)}`;
};
class FakeDate extends Date { constructor(...a) { a.length ? super(...a) : super(NOW); } static now() { return NOW; } }
const ctx = { Date: FakeDate, console: { log() {}, error() {} }, Utilities: { formatDate: tw }, SpreadsheetApp: { openById: () => ({}) } };
vm.createContext(ctx); vm.runInContext(src, ctx);
ctx.getPostSwitchMarker_ = () => marker;
let pass = 0, fail = 0;
function at(time, mk, today, tomorrow, name) {
  NOW = Date.parse(time + '+08:00'); marker = mk;
  const ok = (d, off) => ctx.checkDateMatch_({ month: +d.split('/')[0], day: +d.split('/')[1] }, off).match;
  if (ok(today, 0) && ok(tomorrow, 1)) pass++; else { fail++; console.log('FAIL', name); }
}
at('2026-12-29T00:22:00', '2026-12-28', '12/28', '12/29', '半夜仍是前一天');
at('2026-12-29T05:59:00', '2026-12-28', '12/28', '12/29', '06:00 前');
at('2026-12-29T06:10:00', '2026-12-28', '12/28', '12/29', '06 點但還沒切換');
at('2026-12-29T06:30:00', '2026-12-29', '12/29', '12/30', '切換完成');
at('2026-12-29T07:30:00', '', '12/29', '12/30', '沒有標記 7 點後換日');
at('2026-12-29T08:00:00', '2026-12-28', '12/29', '12/30', '排程故障 8 點照樣換日');
at('2026-12-29T21:00:00', '2026-12-29', '12/29', '12/30', '晚上推播');
at('2027-01-01T00:30:00', '2026-12-31', '12/31', '1/1', '跨年半夜');
// 上傳端同一套時間
const up = {}; vm.createContext(up); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '哨表上傳_GAS_v6.gs'), 'utf8'), up);
[['2026-12-28', 7, false], ['2026-12-28', 8, true], ['2026-12-29', 6, true], ['', 6, false], ['', 7, true]].forEach(([mk, h, want]) => {
  if (up.isSwitchedToday_(mk, '2026-12-29', h) === want) pass++; else { fail++; console.log('FAIL 上傳端', mk, h); }
});
console.log(pass + '/' + (pass + fail)); process.exit(fail ? 1 : 0);
