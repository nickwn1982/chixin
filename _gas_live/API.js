/**
 * API.gs —— 給 GitHub Pages 版預購單呼叫用
 * 用法：在 Apps Script 專案新增一個指令碼檔案「API」，整段貼上，
 *       再到「部署 → 管理部署作業 → 編輯 → 版本：新版本 → 部署」。
 *       （網址不會變，原本的 script.google.com 預購單也照樣能用）
 *
 * 不需要改動原本的 doGet / submitOrder：
 *   - action=boot   ：呼叫原本的 doGet()，從產生的頁面取出 BOOT 設定（商品、同學名單…）
 *   - action=submit ：直接呼叫原本的 submitOrder()
 */
function doPost(e) {
  var res;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.action === 'boot') res = apiBoot_(req.params || {});
    else if (req.action === 'submit') res = submitOrder(req.order || {});
    else res = { ok: false, errors: ['未知的動作'] };
  } catch (err) {
    console.error(err);
    res = { ok: false, errors: ['系統忙碌中，請稍後再試一次。'] };
  }
  return ContentService.createTextOutput(JSON.stringify(res))
    .setMimeType(ContentService.MimeType.JSON);
}

function apiBoot_(params) {
  var p = {}, ps = {}, qs = [];
  Object.keys(params).forEach(function (k) {
    var v = String(params[k]);
    p[k] = v; ps[k] = [v];
    qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  });
  var html = doGet({ parameter: p, parameters: ps, queryString: qs.join('&'),
                     contextPath: '', contentLength: -1 }).getContent();
  var m = html.match(/var BOOT = (\{.*\});\s*$/m);
  if (!m) throw new Error('找不到 BOOT 設定');
  return { ok: true, boot: JSON.parse(m[1]) };
}
