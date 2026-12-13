/* 天鷹保全 · 函式庫延後載入（2026-12-13 效能健檢 P2）
   Excel／截圖這類大型函式庫只有按「下載／上傳／截圖」才用得到，
   改成第一次用到時才下載，開工具不用先等它。
   用法：tyLoadScript(網址, '全域變數名').then(() => { ...用 XLSX... })
   同一個網址只會下載一次；下載失敗會 reject，下次呼叫會重試。 */
(function () {
  var pending = {};
  window.tyLoadScript = function (url, globalName) {
    if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
    if (pending[url]) return pending[url];
    pending[url] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = function () {
        if (!globalName || window[globalName]) resolve(globalName ? window[globalName] : true);
        else { delete pending[url]; reject(new Error('函式庫載入後找不到 ' + globalName)); }
      };
      s.onerror = function () {
        delete pending[url];
        s.remove();
        reject(new Error('函式庫下載失敗，請檢查網路後再試一次'));
      };
      document.head.appendChild(s);
    });
    return pending[url];
  };
})();
