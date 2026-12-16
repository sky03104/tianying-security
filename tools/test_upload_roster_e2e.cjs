// 哨表上傳核對月班表 端到端：真的 tool_upload.html＋假 GAS。用法：node tools/test_upload_roster_e2e.cjs <xlsx路徑> <xlsx函式庫路徑>
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const fs=require('fs');
const [XL, LIB] = process.argv.slice(2); const PORT=8771, BASE='http://localhost:'+PORT+'/';
let pass=0,fail=0; const t=(n,c)=>{c?pass++:(fail++,console.log('FAIL',n));}; const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const srv=spawn('python3',['-m','http.server',String(PORT)],{cwd:require('path').join(__dirname,'..'),stdio:'ignore'}); await sleep(800);
  const b=await chromium.launch(); const ctx=await b.newContext({viewport:{width:393,height:800},isMobile:true,hasTouch:true});
  let uploads=0, clean=false;
  await ctx.route('**/*',async r=>{
    const u=r.request().url();
    if(u.startsWith('http://localhost'))return r.continue();
    if(u.includes('xlsx.full.min.js'))return r.fulfill({status:200,contentType:'application/javascript',body:fs.readFileSync(LIB)});
    if(u.includes('script.google.com')){
      const body=JSON.parse(r.request().postData()||'{}'); const J=o=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(o)});
      if(body.action==='getEmployeeNames')return J({status:'ok',data:['王小明','張三','謝志遠','陳阿明']});
      if(body.action==='getMonthlyRoster')return J({status:'ok',data:{missing:false,early:clean?[{name:'王小明',code:'A'},{name:'謝志遠',code:'A'}]:[{name:'王小明',code:'A'},{name:'謝志遠',code:'A'},{name:'陳阿明',code:'見'}],late:clean?[{name:'張三',code:'P'}]:[]}});
      if(body.action==='guardUpload'){uploads++;return J({success:true,targetSheet:'待生效',pending:true,sheets:[]});}
      if(body.action==='listPending')return J({success:true,pending:[]});
      return J({status:'ok'});
    }
    return r.fulfill({status:200,body:''});
  });
  const p=await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  await p.goto(BASE+'tool_upload.html'); await sleep(1200);
  // 進入哨表上傳工具
  await p.evaluate(()=>{const el=[...document.querySelectorAll('.hb-btn-title')].find(e=>e.textContent==='哨表上傳'); if(el)el.closest('[onclick]')?el.closest('[onclick]').click():el.click();});
  await sleep(500);
  await p.setInputFiles('#gd-file-input',XL);
  await p.waitForSelector('#gd-roster-modal:not(.hidden)',{timeout:8000}).catch(()=>{});
  t('1 有出入 → 跳核對視窗', await p.locator('#gd-roster-modal:not(.hidden)').count()===1);
  const txt=await p.locator('#gd-roster-body').innerText();
  t('2 列出張三休假被排', txt.includes('張三')&&txt.includes('休假'));
  t('3 列出陳阿明有班沒排', txt.includes('陳阿明')&&txt.includes('見'));
  t('4 視窗開著時尚未上傳', uploads===0);
  await p.locator('#gd-roster-modal .modal-btn-cancel').click(); await sleep(500);
  t('5 取消 → 不上傳', uploads===0 && await p.locator('#gd-roster-modal.hidden').count()===1);
  await p.setInputFiles('#gd-file-input',XL);
  await p.waitForSelector('#gd-roster-modal:not(.hidden)',{timeout:8000});
  await p.locator('#gd-roster-modal .modal-btn-print').click(); await sleep(1500);
  t('6 仍要上傳 → 實際上傳', uploads===1);
  clean=true; uploads=0;
  await p.evaluate(()=>gdClearAll()); await p.setInputFiles('#gd-file-input',XL); await sleep(2500);
  t('7 一致 → 不跳視窗直接上傳', await p.locator('#gd-roster-modal.hidden').count()===1 && uploads===1);
  t('8 無頁面錯誤', errs.length===0); if(errs.length)console.log(errs);
  await b.close(); srv.kill(); console.log(pass+'/'+(pass+fail)); process.exit(fail?1:0);
})();
