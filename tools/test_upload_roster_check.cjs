// 哨表 × 月班表核對純函式測試。用法：node tools/test_upload_roster_check.cjs
const fs=require('fs'), path=require('path');
const html=fs.readFileSync(path.join(__dirname,'..','tool_upload.html'),'utf8');
const gdEsc=v=>String(v==null?'':v);
const a=html.indexOf('function gdExtractPostPeople'), b=html.indexOf('async function gdRosterCall');
const { gdExtractPostPeople, gdCheckRoster, gdRosterHasIssue } = new Function(html.slice(a,b)+';return {gdExtractPostPeople,gdCheckRoster,gdRosterHasIssue};')();
let pass=0,fail=0; const t=(n,c)=>{c?pass++:(fail++,console.log('FAIL',n));};
const rows=[
 ['天鷹保全 哨表','','','','',''],
 ['警衛室','王小明\n0800-2000','B1F','李大華\n0800-2000','',''],
 ['帶隊幹部：','帶隊幹部：謝志遠\n0800-2000','','','',''],
 ['','','','潘伯威\n2000-0800','',''],
 ['','','','王小明\n0800-2000','',''],       // 重複
 ['','','','泊車','',''],                        // 無時間
 ['','','','A12\n0800-2000','',''],             // 非中文名
 ['','','','張三\n2000-0800','','']
];
const ppl=gdExtractPostPeople(rows);
t('1 抓到 5 人（去重、排除標籤與非中文）', ppl.length===5);
t('2 帶隊幹部前綴被拿掉', ppl.some(p=>p.name==='謝志遠'&&p.shift==='early'));
t('3 晚班依起始時間判斷', ppl.filter(p=>p.shift==='late').map(p=>p.name).sort().join()==='張三,潘伯威');
const roster={early:[{name:'王小明',code:'A'},{name:'謝志遠',code:'A'},{name:'陳阿明',code:'見'}],late:[{name:'潘伯威',code:'P'},{name:'李大華',code:'P'}]};
const all=['王小明','李大華','謝志遠','潘伯威','陳阿明','張三','休假人'];
const o=gdCheckRoster(ppl,roster,all);
t('4 張三班表休假卻被排 → offDuty', o.offDuty.join()==='張三');
t('5 李大華排早班、班表是晚班 → shiftMismatch', o.shiftMismatch.length===1&&o.shiftMismatch[0].name==='李大華'&&o.shiftMismatch[0].post==='early'&&o.shiftMismatch[0].roster==='late');
t('6 陳阿明有班沒排 → missing', o.missing.length===1&&o.missing[0].name==='陳阿明'&&o.missing[0].code==='見');
t('7 無不明人員', o.unknown.length===0);
t('8 有問題 → HasIssue', gdRosterHasIssue(o));
const o2=gdCheckRoster(ppl,roster,['王小明']);
t('9 不在員工名單 → unknown 而非 offDuty', o2.unknown.includes('張三')&&o2.offDuty.length===0);
const o3=gdCheckRoster(ppl,roster,null);
t('10 取不到員工名單 → 全歸 unknown', o3.unknown.includes('張三')&&o3.offDuty.length===0);
const clean=gdCheckRoster([{name:'王小明',shift:'early'},{name:'潘伯威',shift:'late'}],{early:[{name:'王小明',code:'A'}],late:[{name:'潘伯威',code:'P'}]},all);
t('11 完全一致 → 無問題', !gdRosterHasIssue(clean));
t('12 同人早晚班都排、班表只有早班 → 只報晚班不符', (()=>{const r=gdCheckRoster([{name:'王小明',shift:'early'},{name:'王小明',shift:'late'}],{early:[{name:'王小明',code:'A'}],late:[]},all);return r.shiftMismatch.length===1&&r.shiftMismatch[0].post==='late'&&!r.missing.length;})());
console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
