/**
 * 巴拿巴宣教募款｜三攤整合查詢 API（獨立的新 Apps Script 專案）
 *
 * 設計原則：
 *  - 只「讀」三份訂單試算表（openById + getValues），完全不寫入、不呼叫三攤原本的程式，
 *    所以不會影響現有訂單與訂單明細。
 *  - 每位同學一組專屬通關碼，存在這個專案自己建立的「整合查詢_通關碼」試算表。
 *  - 同學只能看到「介紹同學＝自己」的訂單；連續輸錯會暫時鎖定。
 *
 * 前端（GitHub Pages）以 POST（text/plain）呼叫：
 *   {action:'names'}                       → 同學名單（下拉選單用，不含通關碼）
 *   {action:'login', name:'溫國政', code:'123456'} → 該同學三攤訂單與統計
 */

// ===== 設定 =====
var SOURCES = [
  { key: 's1', booth: '第一攤', name: '吃心絕對',       id: '1Wg4fqZCf7qoMWno9rBU8CTLtOyXzbdCVq6nyO18NYF0' }, // 聯合團購_訂單試算表
  { key: 's2', booth: '第二攤', name: '天父的暖暖包',   id: '1rWiP9HcPxKnH6bdJaNXg4wXcanoB-Ndq7dXIdJ8wtko' }, // 天父的暖暖包_訂購單試算表
  { key: 's3', booth: '第三攤', name: '啵啵 快樂製造所', id: '1H7hoko3RH1Gr8vqL79uagLSa-tOw4OzHeFa5GCUZ9Xo' }  // 啵啵快樂製造所_第三攤訂購單試算表
];
var ORDER_SHEET = '訂單';
var CODE_SHEET = '通關碼';
var MAX_FAILS = 5;          // 同一個名字連續輸錯幾次就鎖定
var LOCK_SECONDS = 600;     // 鎖定秒數（10 分鐘）
var TZ = 'Asia/Taipei';

// 同學名單、GitHub 連結代碼、初始通關碼（setup() 會把它寫進「通關碼」分頁；之後以試算表為準）
var MEMBERS = [
  { "name": "溫國政", "booth": "第一攤", "slug": "guozheng", "code": "735162" },
  { "name": "李玉雯", "booth": "第一攤", "slug": "yuwen", "code": "968564" },
  { "name": "李益芬", "booth": "第一攤", "slug": "yifen", "code": "180643" },
  { "name": "呂衣綵", "booth": "第一攤", "slug": "yicai", "code": "462263" },
  { "name": "房惠純", "booth": "第一攤", "slug": "huichun", "code": "230393" },
  { "name": "吳雨儂", "booth": "第一攤", "slug": "h3k9", "code": "383929" },
  { "name": "王傳霞", "booth": "第一攤", "slug": "chuanxia", "code": "393960" },
  { "name": "楊雯祺", "booth": "第一攤", "slug": "wenqi", "code": "797481" },
  { "name": "周淑芬", "booth": "第二攤", "slug": "shufen", "code": "777568" },
  { "name": "曾雅玲", "booth": "第二攤", "slug": "yaling", "code": "227359" },
  { "name": "陳麗如", "booth": "第二攤", "slug": "liru", "code": "412640" },
  { "name": "符玉華", "booth": "第二攤", "slug": "yuhua", "code": "728822" },
  { "name": "Feibi 君愛", "booth": "第二攤", "slug": "feibi", "code": "740734" },
  { "name": "房惠敏", "booth": "第二攤", "slug": "huimin", "code": "240457" },
  { "name": "林筱雯", "booth": "第二攤", "slug": "xiaowen", "code": "401378" },
  { "name": "劉乃一", "booth": "第三攤", "slug": "naiyi", "code": "886395" },
  { "name": "劉玉萍", "booth": "第三攤", "slug": "yuping", "code": "241058" },
  { "name": "馮惠英", "booth": "第三攤", "slug": "huiying", "code": "694112" },
  { "name": "沈盈暄", "booth": "第三攤", "slug": "yingxuan", "code": "191270" },
  { "name": "翁玲芝", "booth": "第三攤", "slug": "lingzhi", "code": "819030" },
  { "name": "陳湘盈", "booth": "第三攤", "slug": "xiangying", "code": "701939" },
  { "name": "李乃青", "booth": "第三攤", "slug": "naiqing", "code": "593135" },
  { "name": "江貞儀", "booth": "第三攤", "slug": "zhenyi", "code": "935628" }
];

// ===== 一次性設定：建立通關碼試算表 =====
/** 第一次部署前，在編輯器選 setup 按「執行」。重複執行是安全的：已存在的同學不會被覆蓋。 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CODE_SS_ID');
  var ss;
  if (id) { ss = SpreadsheetApp.openById(id); }
  else { ss = SpreadsheetApp.create('整合查詢_通關碼'); props.setProperty('CODE_SS_ID', ss.getId()); }
  var sh = ss.getSheetByName(CODE_SHEET);
  if (!sh) {
    sh = ss.getSheets()[0]; sh.setName(CODE_SHEET);
    sh.getRange(1, 1, 1, 5).setValues([['姓名', '所屬攤位', '通關碼', '連結代碼', '備註（改通關碼直接改 C 欄；「通關碼」請維持文字格式）']]);
    sh.setFrozenRows(1);
  }
  sh.getRange('C:C').setNumberFormat('@');
  var have = {};
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { have[String(r[0]).trim()] = true; });
  var add = MEMBERS.filter(function (m) { return !have[m.name]; })
    .map(function (m) { return [m.name, m.booth, String(m.code), m.slug, '']; });
  if (add.length) {
    var start = sh.getLastRow() + 1;
    sh.getRange(start, 3, add.length, 1).setNumberFormat('@');
    sh.getRange(start, 1, add.length, 5).setValues(add);
  }
  Logger.log('通關碼試算表：' + ss.getUrl() + '（新增 ' + add.length + ' 位）');
  return ss.getUrl();
}

// ===== 網頁進入點 =====
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'guideMeta') return json_({ ok: true, guideVars: buildGuideVars_(null, null, p.nocache === '1') });
  return json_({ ok: true, service: '三攤整合查詢 API', time: new Date().toISOString() });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var noCache = !!req.fresh || !!req.nocache;
    if (req.action === 'names') out = { ok: true, names: listMembersCached_(noCache).map(function (m) { return { name: m.name, booth: m.booth, slug: m.slug }; }) };
    else if (req.action === 'login') out = login_(req.name, req.code, noCache);
    else if (req.action === 'vendor') out = vendorView_(req.name, req.code, noCache);
    else if (req.action === 'booth') out = boothView_(req.name, req.code, noCache);
    else if (req.action === 'boothSave') out = boothSave_(req);
    else if (req.action === 'changeCode') out = changeMyCode_(req);
    else if (req.action === 'guideMeta') out = { ok: true, guideVars: buildGuideVars_(null, null, noCache) };
    else if ((isStatusAction_(req.action) || /^meetup/.test(String(req.action || "")))) out = statusRoute_(req);   // 2026/11/20 收款狀態與結算
    else if (/^admin/.test(String(req.action))) out = adminRoute_(req);
    else {
      out = fulfillmentRoute_(req);
      if (out === null) out = reconcileRoute_(req);
      if (out === null) out = { ok: false, error: '未知的操作' };
      else if (out && out.ok && (req.action === 'setLogisticsStatus' || req.action === 'assignBatch' || req.action === 'flagOrderIssue')) invalidatePerfCache_('orders');
    }
  } catch (err) {
    out = { ok: false, error: '系統忙碌，請稍後再試' };
    console.error(err && err.stack || err);
  }
  return json_(out);
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ===== 通關碼 =====
function codeSheet_() {
  return codeSs_().getSheetByName(CODE_SHEET);
}

function listMembers_() {
  var sh = codeSheet_(), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 4).getValues()
    .filter(function (r) { return String(r[0]).trim(); })
    .map(function (r) { return { name: String(r[0]).trim(), booth: String(r[1]).trim(), code: String(r[2]).trim(), slug: String(r[3]).trim() }; });
}

function login_(name, code, noCache) {
  name = String(name || '').trim(); code = String(code || '').trim();
  if (!name || !code) return { ok: false, error: '請選擇名字並輸入通關碼' };
  var cache = CacheService.getScriptCache(), key = 'fail_' + Utilities.base64EncodeWebSafe(name);
  var fails = parseInt(cache.get(key) || '0', 10);
  if (fails >= MAX_FAILS) return { ok: false, locked: true, error: '輸入錯誤次數過多，請 10 分鐘後再試' };
  var me = listMembersCached_(noCache).filter(function (m) { return m.name === name; })[0];
  if (!me || !me.code || me.code !== code) {
    cache.put(key, String(fails + 1), LOCK_SECONDS);
    var left = MAX_FAILS - fails - 1;
    return { ok: false, error: '通關碼不正確' + (left > 0 ? '（還可再試 ' + left + ' 次）' : '，請 10 分鐘後再試') };
  }
  cache.remove(key);
  var ctx = loadCtxCached_(noCache), fin = readFinCached_(noCache);
  var allOrders = readAllOrdersCached_(noCache);
  var mine = allOrders.filter(function (o) { return o.seller === me.name; });
  var stalls = SOURCES.map(function (src) {
    var orders = mine.filter(function (o) { return o.stall === src.key; });
    return { key: src.key, booth: src.booth, name: src.name, orders: orders, summary: summarize_(orders), error: '' };
  });
  var isVendor = vendorTabs_(ctx, me.name).length > 0;
  var isBooth = (ctx.booths || []).some(function (b) { return b.name === me.name; });
  var led = null;
  try { led = ledgerMine_(me, ctx, fin, mine); } catch (e) {}
  return { ok: true, name: me.name, booth: me.booth, slug: me.slug, isVendor: isVendor, isBooth: isBooth, stalls: stalls, total: sumTotals_(stalls), led: led, guideVars: buildGuideVars_(ctx, fin, noCache), updated: Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') };
}

// ===== 讀取單一攤位（唯讀） =====
function readStall_(src, seller) {
  var res = { key: src.key, booth: src.booth, name: src.name, orders: [], summary: null, error: '' };
  try {
    var sh = SpreadsheetApp.openById(src.id).getSheetByName(ORDER_SHEET);
    var values = sh.getDataRange().getValues();
    res.orders = parseOrders_(values, seller);
  } catch (err) {
    res.error = '這一攤的資料暫時讀不到，請稍後再試';
    console.error(src.key, err && err.stack || err);
  }
  res.summary = summarize_(res.orders);
  return res;
}

// ===== 純邏輯（可在本機測試） =====
function findCol_(headers, names, exclude) {
  for (var i = 0; i < headers.length; i++) {
    var h = String(headers[i]).trim();
    if (!h) continue;
    for (var j = 0; j < names.length; j++) {
      if (h === names[j] && !(exclude && exclude.indexOf(h) >= 0)) return i;
    }
  }
  return -1;
}

function findHandedCol_(headers) {
  for (var i = 0; i < headers.length; i++) {
    var h = String(headers[i]).trim();
    if (h.indexOf('已交') === 0 && h !== '已交貨') return i;
  }
  return -1;
}

function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

function fmtTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'MM/dd HH:mm');
  var s = String(v || '').trim();
  var m = s.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s*(上午|下午)?\s*(\d{1,2}):(\d{2})/);
  if (!m) return s;
  var h = parseInt(m[5], 10);
  if (m[4] === '下午' && h < 12) h += 12;
  if (m[4] === '上午' && h === 12) h = 0;
  return ('0' + m[2]).slice(-2) + '/' + ('0' + m[3]).slice(-2) + ' ' + ('0' + h).slice(-2) + ':' + m[6];
}

function fixPhone_(v) {
  var s = String(v == null ? '' : v).replace(/^'/, '').trim();
  return /^9\d{8}$/.test(s) ? '0' + s : s;
}

/** values：「訂單」分頁整張的二維陣列（第一列是標題）。依「標題文字」找欄位，欄位順序變動也不怕。 */
function parseOrders_(values, seller) {
  if (!values || values.length < 2) return [];
  var h = values[0];
  var c = {
    id: findCol_(h, ['訂單編號']), time: findCol_(h, ['下單時間']), buyer: findCol_(h, ['訂購人']), phone: findCol_(h, ['手機']),
    seller: findCol_(h, ['介紹同學']), content: findCol_(h, ['訂購內容']), qty: findCol_(h, ['總件數']), amount: findCol_(h, ['金額(元)', '金額']),
    pickup: findCol_(h, ['取貨方式']), address: findCol_(h, ['配送地址']), note: findCol_(h, ['備註']), status: findCol_(h, ['訂單狀態']),
    paid: findCol_(h, ['收款狀態']), handed: findHandedCol_(h), delivered: findCol_(h, ['已交貨']), fee: findCol_(h, ['運費'])
  };
  var get = function (r, k) { return c[k] >= 0 ? r[c[k]] : ''; };
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var id = String(get(r, 'id')).trim();
    if (!id || (seller !== null && String(get(r, 'seller')).trim() !== seller)) continue;
    var status = String(get(r, 'status')).trim();
    var amount = Number(get(r, 'amount')) || 0;
    var fee = Number(get(r, 'fee')) || 0;
    out.push({
      id: id, seller: String(get(r, 'seller')).trim(), time: fmtTime_(get(r, 'time')), buyer: String(get(r, 'buyer')).trim(), phone: fixPhone_(get(r, 'phone')),
      content: String(get(r, 'content')).trim(), qty: Number(get(r, 'qty')) || 0, amount: amount, fee: fee,
      pickup: String(get(r, 'pickup')).trim(), address: String(get(r, 'address')).trim(), note: String(get(r, 'note')).trim(),
      cancelled: /取消|作廢/.test(status), paid: String(get(r, 'paid')).trim() === '已收',
      handed: c.handed >= 0 && truthy_(r[c.handed]), handedLabel: c.handed >= 0 ? String(h[c.handed]).trim() : '',
      delivered: c.delivered >= 0 && truthy_(r[c.delivered])
    });
  }
  return out;
}

function summarize_(orders) {
  var s = { count: 0, qty: 0, amount: 0, paidAmount: 0, unpaidAmount: 0, handedAmount: 0, deliveredCount: 0, pendingCount: 0, cancelledCount: 0 };
  orders.forEach(function (o) {
    if (o.cancelled) { s.cancelledCount++; return; }
    s.count++; s.qty += o.qty; s.amount += o.amount;
    if (o.paid) s.paidAmount += o.amount; else s.unpaidAmount += o.amount;
    if (o.handed) s.handedAmount += o.amount;
    if (o.delivered) s.deliveredCount++; else s.pendingCount++;
  });
  return s;
}

function sumTotals_(stalls) {
  var t = { count: 0, qty: 0, amount: 0, paidAmount: 0, unpaidAmount: 0, handedAmount: 0, deliveredCount: 0, pendingCount: 0 };
  stalls.forEach(function (st) { Object.keys(t).forEach(function (k) { t[k] += st.summary[k]; }); });
  return t;
}

// ===== 管理員小工具（在編輯器手動執行） =====
/** 改某位同學的通關碼（寫在試算表 C 欄），例：resetCode('溫國政', '654321') */
function resetCode(name, code) {
  var sh = codeSheet_(), last = sh.getLastRow();
  var names = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < names.length; i++) if (String(names[i][0]).trim() === name) {
    sh.getRange(i + 2, 3).setNumberFormat('@').setValue(String(code));
    CacheService.getScriptCache().remove('fail_' + Utilities.base64EncodeWebSafe(name));
    return '已更新 ' + name;
  }
  return '找不到 ' + name;
}

/** 解除鎖定（同學一直打錯、想立刻重試時） */
function unlock(name) {
  CacheService.getScriptCache().remove('fail_' + Utilities.base64EncodeWebSafe(String(name)));
}

/** 部署前自我檢查：確認三份試算表都讀得到、欄位對得上（只讀，不寫） */
function selfCheck() {
  SOURCES.forEach(function (src) {
    var sh = SpreadsheetApp.openById(src.id).getSheetByName(ORDER_SHEET);
    var v = sh.getDataRange().getValues();
    var all = parseOrders_(v, '溫國政');
    Logger.log(src.booth + '：標題 ' + v[0].join('｜') + '；溫國政名下 ' + all.length + ' 筆');
  });
}


/* =====================================================================
 * 廠商專區＋通知提醒機制（2026/11/18 新增）
 *  - 只「唯讀」開啟三份訂單試算表；設定與紀錄都放在「整合查詢_通關碼」試算表的新分頁。
 *  - 通知用 MailApp 寄 email；由定時觸發器掃描新訂單，不改任何一攤的訂單程式。
 *  - 前端：/vendor/（廠商專區，沿用個人通關碼）、/admin/（管理後台，管理者通關碼）。
 * ===================================================================== */

var SHEET_VENDOR = '廠商', SHEET_MAP = '商品對照', SHEET_NOTIFY = '同學通知', SHEET_SET = '通知設定', SHEET_REM = '提醒', SHEET_LOG = '通知紀錄';
var DETAIL_SHEET = '訂單明細', PRODUCT_SHEET = '商品';
var MAIL_SENDER = '巴拿巴市集預購通知';
var SITE_BASE = 'https://nickwn1982.github.io/chixin/';
var VENDOR_HEADERS = ['廠商', '負責同學', 'email', '啟用通知', '備註'];
var MAP_HEADERS = ['攤位', '商品代碼', '品名', '規格', '廠商'];
var NOTIFY_HEADERS = ['姓名', 'email', '即時通知', '每晚彙整'];
var REM_HEADERS = ['日期', '類型', '說明', '啟用'];
var LOG_HEADERS = ['時間', '類型', '攤位', '訂單編號', '收件人', 'email', '結果'];
var SET_HEADERS = ['項目', '值', '說明'];
var SET_INTERVAL = '掃描間隔(分鐘)', SET_HOUR = '每晚彙整時間(時)', SET_ADMIN_MAIL = '統籌email', SET_ON = '通知總開關', SET_DEADLINE = '預購截止日';
var DEFAULT_VENDORS = [
  ['十二籃', '王傳霞', '', true, '豆乾、肉桂捲'],
  ['永生花＋苔球', '周淑芬', '', true, '永生花束、玻璃盅、花串、苔球'],
  ['希望種子咖啡', '周淑芬', '', true, ''],
  ['法鉑', '周淑芬', '', true, ''],
  ['蛋捲', '陳湘盈', '', true, '暫定，待確認'],
  ['海苔', '江貞儀', '', true, '暫定，待確認']
];
var DEFAULT_CATEGORY_VENDOR = { '豆乾': '十二籃', '肉桂捲': '十二籃', '永生花': '永生花＋苔球', '苔球': '永生花＋苔球', '咖啡': '希望種子咖啡', '肥皂': '法鉑', '法國香皂': '法鉑', '蛋捲': '蛋捲', '海苔': '海苔' };
var DEFAULT_SETTINGS = [
  [SET_INTERVAL, '5', '新單掃描頻率（分鐘），只能填 1、5、10、15、30'],
  [SET_HOUR, '20', '每晚彙整信的寄送時間（0–23 時）'],
  [SET_ADMIN_MAIL, '', '統籌的 email：每晚總覽與異常警示寄到這裡'],
  [SET_ON, 'FALSE', '要在後台按「開始通知」才會變成 TRUE（會先建立基準，不補寄舊訂單）'],
  [SET_DEADLINE, '2026-12-13', '預購截止日（僅供顯示）']
];
var DEFAULT_REMINDERS = [
  ['2026-12-06', 'deadline', '預購將於 12/13（日）截止，還有一週', true],
  ['2026-12-12', 'deadline', '預購明天（12/13）截止', true],
  ['2026-12-14', 'final', '預購已截止：最終出貨單（供向廠商下單）', true],
  ['2026-12-15', 'payment', '請盡快完成收款，並與出納／負責同學對帳', true]
];
var REMINDER_TYPES = ['deadline', 'final', 'payment'];
var INTERVALS = [1, 5, 10, 15, 30];

/* ---------- 純邏輯（可在本機測試） ---------- */

function isEmail_(s) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(s || '').trim()); }
function bool_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

function dateKey_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var m = String(v || '').trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}

function parseDetail_(values) {
  if (!values || values.length < 2) return [];
  var h = values[0];
  var c = { id: findCol_(h, ['訂單編號']), code: findCol_(h, ['商品代碼']), cat: findCol_(h, ['分類']), name: findCol_(h, ['品名']), spec: findCol_(h, ['規格', '規格／口味']),
    price: findCol_(h, ['單價']), qty: findCol_(h, ['數量']), sub: findCol_(h, ['小計']) };
  var get = function (r, k) { return c[k] >= 0 ? r[c[k]] : ''; };
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i], id = String(get(r, 'id')).trim();
    if (!id) continue;
    out.push({ id: id, code: String(get(r, 'code')).trim(), cat: String(get(r, 'cat')).trim(), name: String(get(r, 'name')).trim(), spec: String(get(r, 'spec')).trim(),
      price: Number(get(r, 'price')) || 0, qty: Number(get(r, 'qty')) || 0, sub: Number(get(r, 'sub')) || 0 });
  }
  return out;
}

/** 訂單（parseOrders_(values, null)）＋明細（parseDetail_）→ 每筆訂單帶 lines */
function joinOrders_(src, orders, details) {
  var by = {};
  details.forEach(function (d) { (by[d.id] = by[d.id] || []).push(d); });
  return orders.map(function (o) {
    o.stall = src.key; o.stallName = src.name; o.booth = src.booth; o.lines = by[o.id] || [];
    return o;
  });
}

function vendorOf_(map, stall, line) {
  var k = stall + ':' + line.code;
  if (map[k]) return map[k];
  return DEFAULT_CATEGORY_VENDOR[line.cat] || '';
}

function vendorEmail_(v, members) {
  var e = String(v.email || '').trim();
  if (e) return e;
  var m = members[v.owner];
  return m && m.email ? m.email : '';
}

/** 一筆訂單該通知誰：介紹同學（整張）＋各廠商負責人（只含該廠商品項）；同一個 email 合併成一封 */

/** 依姓名回傳「我的預購總覽」專屬連結（?s=拼音代碼）；查不到（例如「統籌」）就用通用連結 */
function myLink_(name) {
  var n = String(name || '').trim();
  if (n === '統籌') n = '溫國政';   // 統籌＝溫國政本人，統籌信也帶他的專屬連結
  for (var i = 0; i < MEMBERS.length; i++) {
    if (MEMBERS[i].name === n && MEMBERS[i].slug) return SITE_BASE + 'my/?s=' + MEMBERS[i].slug;
  }
  return SITE_BASE + 'my/';
}

function money_(n) { return '$' + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function lineText_(l) { return l.name + (l.spec ? '（' + l.spec + '）' : '') + ' × ' + l.qty + '　' + money_(l.sub); }

function buildOrderMail_(kind, order, rec) {
  var cancel = kind === 'cancel';
  var L = [];
  L.push(rec.name + ' 您好，' + (cancel ? '以下訂單已被取消，請勿備貨／交貨：' : '有一筆新的預購訂單：'));
  L.push('');
  L.push('訂單編號：' + order.id + '（' + order.stallName + '）');
  L.push('下單時間：' + order.time);
  L.push('訂購人：' + order.buyer + '　' + order.phone);
  L.push('介紹同學：' + order.seller);
  if (rec.seller) {
    L.push(''); L.push('【這張訂單的全部品項】');
    order.lines.forEach(function (l) { L.push('・' + lineText_(l)); });
    L.push('訂單金額：' + money_(order.amount));
  }
  Object.keys(rec.vendors).forEach(function (vn) {
    var sum = 0;
    L.push(''); L.push('【您負責的廠商：' + vn + '】');
    rec.vendors[vn].forEach(function (l) { L.push('・' + lineText_(l)); sum += l.sub; });
    L.push('此廠商品項小計：' + money_(sum));
  });
  L.push('');
  L.push('取貨方式：' + order.pickup + (order.address ? '：' + order.address : ''));
  if (order.note) L.push('備註：' + order.note);
  L.push('收款：' + (order.paid ? '已收款' : '尚未收款') + '　交貨：' + (order.delivered ? '已交貨' : '待交貨'));
  L.push('');
  L.push('我的預購總覽：' + myLink_(rec.name));
  if (Object.keys(rec.vendors).length) L.push('廠商專區：' + SITE_BASE + 'vendor/');
  L.push('（系統自動通知，內含買家個資，請勿轉寄。）');
  return { subject: (cancel ? '【訂單取消】' : '【新訂單】') + order.stallName + '｜' + order.id + '｜' + order.buyer, body: L.join('\n') };
}

function keyOf_(type, stall, id, email) { return type + '|' + stall + '|' + id + '|' + String(email || '').toLowerCase(); }

/** 規劃這一輪要寄哪些信、要標記哪些訂單為「已處理」。seen：{stall|id: 'seen'|'base'}；done：已寄過的 key 集合 */
function planScan_(orders, ctx, seen, done) {
  var mails = [], marks = [], warnUnmapped = [];
  orders.forEach(function (o) {
    var sk = o.stall + '|' + o.id;
    if (!seen[sk]) {
      if (o.cancelled) { marks.push({ order: o, silent: true, mails: [] }); return; }
      var r = recipientsFor_(o, ctx), ms = [];
      Object.keys(r.recs).forEach(function (k) {
        var key = keyOf_('new', o.stall, o.id, r.recs[k].email);
        if (!done[key]) ms.push({ type: 'new', order: o, rec: r.recs[k], key: key });
      });
      if (r.unmapped) warnUnmapped.push(o);
      marks.push({ order: o, silent: false, mails: ms });
    } else if (seen[sk] === 'seen' && o.cancelled) {
      var r2 = recipientsFor_(o, ctx), ms2 = [];
      Object.keys(r2.recs).forEach(function (k) {
        var key = keyOf_('cancel', o.stall, o.id, r2.recs[k].email);
        if (!done[key]) ms2.push({ type: 'cancel', order: o, rec: r2.recs[k], key: key });
      });
      if (ms2.length) marks.push({ order: o, silent: false, cancelOnly: true, mails: ms2 });
    }
  });
  return { marks: marks, warnUnmapped: warnUnmapped };
}

function validOrders_(orders) { return orders.filter(function (o) { return !o.cancelled; }); }

/** 某廠商的出貨單：跨三攤、有效訂單的品項總量 */


function totalsText_(t) {
  if (!t.items.length) return ['（目前沒有訂單）'];
  var L = t.items.map(function (i) { return '・' + i.name + (i.spec ? '（' + i.spec + '）' : '') + '　共 ' + i.qty + '　' + money_(i.amount) + '　[' + i.stallName + ']'; });
  L.push('合計：' + t.totalQty + ' 件　' + money_(t.totalAmount));
  return L;
}

function mailEnvelope_(name, intro, bodyLines) {
  return name + ' 您好，\n' + intro + '\n\n' + bodyLines.join('\n') + '\n\n我的預購總覽：' + myLink_(name) + '\n（系統自動通知，內含買家個資，請勿轉寄。）';
}

function vendorOwners_(ctx) {
  var out = [];
  ctx.vendors.forEach(function (v) {
    if (!v.enabled) return;
    var em = vendorEmail_(v, ctx.members);
    if (em) out.push({ vendor: v, email: em, name: v.owner || v.name });
  });
  return out;
}

/** 每晚彙整：介紹同學（要勾彙整）＋廠商負責人 */
function buildDigestMails_(orders, ctx, set, today) {
  var md = today.slice(5).replace('-', '/'), people = {};
  function person(email, name) { var k = email.toLowerCase(); return people[k] || (people[k] = { email: email, name: name, orders: [], vendors: [] }); }
  orders.forEach(function (o) {
    var sm = ctx.members[o.seller];
    if (sm && sm.email && sm.digest) person(sm.email, o.seller).orders.push(o);
  });
  vendorOwners_(ctx).forEach(function (vo) {
    var p = person(vo.email, vo.name);
    if (p.vendors.indexOf(vo.vendor.name) < 0) p.vendors.push(vo.vendor.name);
  });
  var mails = [];
  Object.keys(people).forEach(function (k) {
    var p = people[k], L = [], any = false;
    var valid = validOrders_(p.orders);
    if (p.orders.length) {
      var today_ = valid.filter(function (o) { return String(o.time).indexOf(md) === 0; });
      var unpaid = valid.filter(function (o) { return !o.paid; });
      var pending = valid.filter(function (o) { return !o.delivered; });
      L.push('【我名下的訂單】有效 ' + valid.length + ' 筆，今天新增 ' + today_.length + ' 筆，待交貨 ' + pending.length + ' 筆。');
      if (unpaid.length) { L.push('尚未收款（' + unpaid.length + ' 筆）：'); unpaid.forEach(function (o) { L.push('・' + o.id + '　' + o.buyer + '　' + money_(o.amount)); }); }
      else L.push('目前沒有未收款的訂單。');
      if (valid.length) any = true;
    }
    p.vendors.forEach(function (vn) {
      var t = vendorTotals_(orders, ctx, vn);
      var vo = vendorOrders_(orders, ctx, vn).filter(function (x) { return !x.cancelled; });
      var todayN = vo.filter(function (x) { return String(x.time).indexOf(md) === 0; }).length;
      var pend = vo.filter(function (x) { return !x.delivered; }).length;
      L.push(''); L.push('【廠商：' + vn + '】今天新增 ' + todayN + ' 筆，待交貨 ' + pend + ' 筆。目前出貨單：');
      totalsText_(t).forEach(function (x) { L.push(x); });
      if (t.items.length) any = true;
    });
    if (!any) return;
    mails.push({ type: 'digest', stall: '-', id: today, name: p.name, email: p.email, key: keyOf_('digest', '-', today, p.email),
      subject: '【每晚彙整】' + md + ' 預購狀況', body: mailEnvelope_(p.name, '這是今晚的預購彙整：', L) });
  });
  if (set.adminEmail) {
    var L2 = [], unm = 0;
    var by = {};
    orders.forEach(function (o) { (by[o.stall] = by[o.stall] || { name: o.stallName, n: 0, amt: 0, unpaid: 0 }); });
    validOrders_(orders).forEach(function (o) { var s = by[o.stall]; s.n++; s.amt += o.amount; if (!o.paid) s.unpaid++; o.lines.forEach(function (l) { if (!vendorOf_(ctx.map, o.stall, l)) unm++; }); });
    Object.keys(by).forEach(function (k) { L2.push('・' + by[k].name + '：有效 ' + by[k].n + ' 筆，' + money_(by[k].amt) + '，未收款 ' + by[k].unpaid + ' 筆'); });
    if (unm) L2.push('⚠ 有 ' + unm + ' 個品項還沒對照到廠商，請到後台「商品對照」設定。');
    mails.push({ type: 'digest', stall: '-', id: today, name: '統籌', email: set.adminEmail, key: keyOf_('digest', '-', today, set.adminEmail),
      subject: '【統籌總覽】' + md + ' 三攤預購狀況', body: mailEnvelope_('統籌', '這是三攤總覽：', L2) });
  }
  return mails;
}

/** 提醒（deadline／final／payment） */
function buildReminderMails_(rm, orders, ctx, set) {
  var mails = [], id = rm.date + '|' + rm.type;
  function push(email, name, subject, intro, lines) {
    mails.push({ type: 'rem', stall: '-', id: id, name: name, email: email, key: keyOf_('rem', '-', id, email), subject: subject, body: mailEnvelope_(name, intro, lines) });
  }
  var sellerSeen = {}, owners = vendorOwners_(ctx), ownerSeen = {};
  if (rm.type === 'deadline') {
    Object.keys(ctx.members).forEach(function (n) {
      var m = ctx.members[n]; if (!m.email) return;
      var cnt = validOrders_(orders).filter(function (o) { return o.seller === n; }).length;
      push(m.email, n, '【提醒】' + rm.desc, rm.desc + '。', ['目前您名下有效訂單 ' + cnt + ' 筆。', '連結：' + SITE_BASE + '?s=（您的代碼）　可用「我的預購總覽」頁複製專屬連結轉貼。']);
    });
  } else if (rm.type === 'final') {
    owners.forEach(function (vo) {
      var k = vo.email.toLowerCase(); if (ownerSeen[k]) return; ownerSeen[k] = true;
      var L = [];
      owners.filter(function (x) { return x.email.toLowerCase() === k; }).forEach(function (x) {
        L.push('【廠商：' + x.vendor.name + '】'); totalsText_(vendorTotals_(orders, ctx, x.vendor.name)).forEach(function (t) { L.push(t); }); L.push('');
      });
      L.push('永生花約需 3 天製作，請盡快向廠商下單。');
      push(vo.email, vo.name, '【最終出貨單】' + rm.desc, rm.desc + '。以下是各廠商的總量：', L);
    });
    if (set.adminEmail) {
      var L3 = [];
      ctx.vendors.forEach(function (v) { L3.push('【' + v.name + '（' + (v.owner || '—') + '）】'); totalsText_(vendorTotals_(orders, ctx, v.name)).forEach(function (t) { L3.push(t); }); L3.push(''); });
      push(set.adminEmail, '統籌', '【最終出貨單（總覽）】' + rm.desc, rm.desc + '：', L3);
    }
  } else if (rm.type === 'payment') {
    Object.keys(ctx.members).forEach(function (n) {
      var m = ctx.members[n]; if (!m.email) return;
      var un = validOrders_(orders).filter(function (o) { return o.seller === n && !o.paid; });
      if (!un.length) return;
      var L = un.map(function (o) { return '・' + o.id + '　' + o.buyer + '　' + money_(o.amount) + '（' + o.stallName + '）'; });
      push(m.email, n, '【收款提醒】您名下還有 ' + un.length + ' 筆未收款', rm.desc + '。', L);
    });
    if (set.adminEmail) {
      var un2 = validOrders_(orders).filter(function (o) { return !o.paid; }), tot = 0;
      un2.forEach(function (o) { tot += o.amount; });
      push(set.adminEmail, '統籌', '【收款提醒（總覽）】尚有 ' + un2.length + ' 筆未收款', rm.desc + '。', ['三攤合計未收款 ' + un2.length + ' 筆，共 ' + money_(tot) + '。']);
    }
  }
  return mails;
}

/** 管理後台儲存前的驗證與整理（純邏輯）。回傳 {ok, rows|error} */

/* ---------- 試算表存取 ---------- */

function codeSs_() {
  var id = PropertiesService.getScriptProperties().getProperty('CODE_SS_ID');
  if (!id) throw new Error('尚未執行 setup()');
  return openSsCached_(id);
}

function getOrMake_(ss, name, headers, rows, textCols) {
  var sh = ss.getSheetByName(name);
  if (sh) return sh;
  sh = ss.insertSheet(name);
  (textCols || []).forEach(function (c) { sh.getRange(1, c, 1000, 1).setNumberFormat('@'); });
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows && rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
  return sh;
}

function readTable_(sh, ncols) {
  if (!sh) return [];
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, ncols).getValues();
}

function writeTable_(sh, ncols, rows) {
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, ncols).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, ncols).setValues(rows);
}

function appendRows_(sh, ncols, rows) {
  if (!rows.length) return;
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, ncols).setValues(rows);
}

function readSettings_(ss) {
  var map = {};
  readTable_(ss.getSheetByName(SHEET_SET), 3).forEach(function (r) { map[String(r[0]).trim()] = r[1]; });
  var iv = parseInt(map[SET_INTERVAL], 10), hr = parseInt(map[SET_HOUR], 10);
  return { interval: INTERVALS.indexOf(iv) >= 0 ? iv : 5, hour: hr >= 0 && hr <= 23 ? hr : 20, adminEmail: String(map[SET_ADMIN_MAIL] || '').trim(), on: bool_(map[SET_ON]) };
}

function setSetting_(ss, key, value) {
  var sh = ss.getSheetByName(SHEET_SET), last = sh.getLastRow();
  var keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues() : [];
  for (var i = 0; i < keys.length; i++) if (String(keys[i][0]).trim() === key) { sh.getRange(i + 2, 2).setValue(value); return; }
  sh.getRange(last + 1, 1, 1, 3).setValues([[key, value, '']]);
}


function readReminders_(ss) {
  return readTable_(ss.getSheetByName(SHEET_REM), 4).filter(function (r) { return r[0] !== ''; })
    .map(function (r) { return { date: dateKey_(r[0]), type: String(r[1]).trim(), desc: String(r[2] || ''), enabled: bool_(r[3]) }; });
}

function readStallFull_(src) {
  var ss = openSsCached_(src.id);
  var ord = parseOrders_(ss.getSheetByName(ORDER_SHEET).getDataRange().getValues(), null);
  var det = ss.getSheetByName(DETAIL_SHEET);
  return joinOrders_(src, ord, parseDetail_(det ? det.getDataRange().getValues() : []));
}

function readAllOrders_() {
  var all = [];
  SOURCES.forEach(function (src) {
    try { all = all.concat(readStallFull_(src)); }
    catch (err) { console.error('讀取失敗 ' + src.key, err && err.stack || err); }
  });
  return all;
}

function readProducts_() {
  var out = [];
  SOURCES.forEach(function (src) {
    try {
      var sh = openSsCached_(src.id).getSheetByName(PRODUCT_SHEET);
      var v = sh.getDataRange().getValues(), h = v[0];
      var c = { code: findCol_(h, ['商品代碼']), cat: findCol_(h, ['分類']), name: findCol_(h, ['品名']), spec: findCol_(h, ['規格／口味', '規格']), status: findCol_(h, ['狀態']), price: findCol_(h, ['售價']) };
      for (var i = 1; i < v.length; i++) {
        var r = v[i], code = c.code >= 0 ? String(r[c.code]).trim() : '';
        var status = c.status >= 0 ? String(r[c.status]).trim() : '';
        if (!code || status === '下架') continue;
        out.push({ stall: src.key, stallName: src.name, code: code, cat: c.cat >= 0 ? String(r[c.cat]).trim() : '', name: c.name >= 0 ? String(r[c.name]).trim() : '',
          spec: c.spec >= 0 ? String(r[c.spec]).trim() : '', price: c.price >= 0 ? Number(r[c.price]) || 0 : 0, status: status });
      }
    } catch (err) { console.error('讀取商品失敗 ' + src.key, err && err.stack || err); }
  });
  return out;
}

function readLog_(ss) {
  var seen = {}, done = {};
  readTable_(ss.getSheetByName(SHEET_LOG), 7).forEach(function (r) {
    var type = String(r[1]), res = String(r[6] || '');
    if (type === 'seen') seen[r[2] + '|' + r[3]] = 'seen';
    else if (type === 'base') { if (!seen[r[2] + '|' + r[3]]) seen[r[2] + '|' + r[3]] = 'base'; }
    else if (res.indexOf('已寄') === 0) done[keyOf_(type, r[2], r[3], r[5])] = true;
  });
  return { seen: seen, done: done };
}

function nowText_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }

function sendMail_(to, subject, body) {
  MailApp.sendEmail({ to: to, subject: subject, body: body, name: MAIL_SENDER });
}

/** 寄出一批信並寫紀錄；回傳 {sent, failed, stopped}。額度用完就停（下一輪再補） */
function deliver_(ss, mails) {
  var res = { sent: 0, failed: 0, stopped: false }, rows = [];
  for (var i = 0; i < mails.length; i++) {
    var m = mails[i], result;
    if (MailApp.getRemainingDailyQuota() < 1) { res.stopped = true; break; }
    try { sendMail_(m.email, m.subject, m.body); result = '已寄出'; res.sent++; }
    catch (err) { result = '失敗：' + String(err && err.message || err).slice(0, 100); res.failed++; }
    rows.push([nowText_(), m.type, m.stall || m.order.stall, m.id || m.order.id, m.name || (m.rec && m.rec.name) || '', m.email, result]);
  }
  appendRows_(ss.getSheetByName(SHEET_LOG), 7, rows);
  return res;
}

/* ---------- 定時觸發器入口 ---------- */

/** 每 N 分鐘：掃描三攤新訂單並寄通知 */
function scanOrders() {
  PropertiesService.getScriptProperties().setProperty('LAST_SCAN', new Date().toISOString());
  var ss = codeSs_(), set = readSettings_(ss);
  if (!set.on) return { skipped: 'off' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { skipped: 'busy' };
  try { return scanOnce_(ss, set); } finally { lock.releaseLock(); }
}

function scanOnce_(ss, set) {
  var ctx = loadCtx_(), log = readLog_(ss), orders = readAllOrders_();
  var plan = planScan_(orders, ctx, log.seen, log.done);
  var sentTotal = 0, failedTotal = 0, rows = [];
  for (var i = 0; i < plan.marks.length; i++) {
    var mk = plan.marks[i], o = mk.order;
    var mails = mk.mails.map(function (m) { var b = buildOrderMail_(m.type, o, m.rec); return { type: m.type, stall: o.stall, id: o.id, order: o, name: m.rec.name, email: m.rec.email, key: m.key, rec: m.rec,
      subject: b.subject, body: b.body }; });
    var r = deliver_(ss, mails);
    sentTotal += r.sent; failedTotal += r.failed;
    if (r.stopped) { PropertiesService.getScriptProperties().setProperty('LAST_WARN', nowText_() + ' 今日寄信額度用完，剩餘通知將於額度恢復後補寄'); break; }
    if (!mk.cancelOnly) rows.push([nowText_(), 'seen', o.stall, o.id, '', '', mk.silent ? '略過（已取消）' : (mails.length ? '' : '無收件人')]);
  }
  appendRows_(ss.getSheetByName(SHEET_LOG), 7, rows);
  if (plan.warnUnmapped.length && set.adminEmail) {
    var L = plan.warnUnmapped.map(function (o) { return '・' + o.stallName + ' ' + o.id; });
    var key = keyOf_('warn', '-', plan.warnUnmapped[0].id, set.adminEmail);
    if (!log.done[key]) deliver_(ss, [{ type: 'warn', stall: '-', id: plan.warnUnmapped[0].id, name: '統籌', email: set.adminEmail, subject: '【注意】有訂單商品尚未對照廠商',
      body: mailEnvelope_('統籌', '以下訂單含有尚未對照廠商的商品，廠商負責人不會收到這些品項的通知，請到後台「商品對照」設定：', L) }]);
  }
  return { sent: sentTotal, failed: failedTotal };
}

/** 每天固定時間：提醒（符合今天日期者）＋每晚彙整 */
function dailyTick() {
  var ss = codeSs_(), set = readSettings_(ss);
  if (!set.on) return { skipped: 'off' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { skipped: 'busy' };
  try {
    var ctx = loadCtx_(), log = readLog_(ss), orders = readAllOrders_();
    var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), mails = [];
    readReminders_(ss).forEach(function (rm) { if (rm.enabled && rm.date === today) mails = mails.concat(buildReminderMails_(rm, orders, ctx, set)); });
    mails = mails.concat(buildDigestMails_(orders, ctx, set, today));
    mails = mails.filter(function (m) { return !log.done[m.key]; });
    return deliver_(ss, mails);
  } finally { lock.releaseLock(); }
}

function applyTriggers_(set) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'scanOrders' || fn === 'dailyTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('scanOrders').timeBased().everyMinutes(set.interval).create();
  ScriptApp.newTrigger('dailyTick').timeBased().atHour(set.hour).everyDays(1).inTimezone(TZ).create();
}

/* ---------- 一次性設定（在編輯器執行 setupVendor） ---------- */

function setupVendor() {
  var ss = codeSs_(), props = PropertiesService.getScriptProperties();
  getOrMake_(ss, SHEET_VENDOR, VENDOR_HEADERS, DEFAULT_VENDORS);
  var names = listMembers_().map(function (m) { return [m.name, '', true, true]; });
  getOrMake_(ss, SHEET_NOTIFY, NOTIFY_HEADERS, names);
  getOrMake_(ss, SHEET_SET, SET_HEADERS, DEFAULT_SETTINGS, [2]);
  getOrMake_(ss, SHEET_REM, REM_HEADERS, DEFAULT_REMINDERS, [1]);
  getOrMake_(ss, SHEET_LOG, LOG_HEADERS, [], [1, 4]);
  if (!ss.getSheetByName(SHEET_MAP)) {
    var rows = readProducts_().map(function (p) { return [p.stall, p.code, p.name, p.spec, DEFAULT_CATEGORY_VENDOR[p.cat] || '']; });
    getOrMake_(ss, SHEET_MAP, MAP_HEADERS, rows, [2]);
  }
  var code = props.getProperty('ADMIN_CODE');
  if (!code) { code = String(Math.floor(10000000 + Math.random() * 90000000)); props.setProperty('ADMIN_CODE', code); }
  Logger.log('廠商專區設定完成。管理者通關碼：' + code + '（可在後台更改）');
  return code;
}

/* ---------- 驗證 ---------- */

function memberAuth_(name, code) {
  name = String(name || '').trim(); code = String(code || '').trim();
  if (!name || !code) return { ok: false, error: '請輸入名字與通關碼' };
  var cache = CacheService.getScriptCache(), key = 'fail_' + Utilities.base64EncodeWebSafe(name);
  var fails = parseInt(cache.get(key) || '0', 10);
  if (fails >= MAX_FAILS) return { ok: false, locked: true, error: '輸入錯誤次數過多，請 10 分鐘後再試' };
  var me = listMembersCached_().filter(function (m) { return m.name === name; })[0];
  if (!me || !me.code || me.code !== code) { cache.put(key, String(fails + 1), LOCK_SECONDS); return { ok: false, error: '通關碼不正確' }; }
  cache.remove(key);
  return { ok: true, me: me };
}

function adminAuth_(code) {
  var cache = CacheService.getScriptCache(), key = 'fail_admin_pw';
  var fails = parseInt(cache.get(key) || '0', 10);
  if (fails >= MAX_FAILS) return { ok: false, locked: true, error: '輸入錯誤次數過多，請 10 分鐘後再試' };
  var real = PropertiesService.getScriptProperties().getProperty('ADMIN_CODE');
  if (!real) return { ok: false, error: '尚未執行 setupVendor()' };
  if (String(code || '').trim() !== real) { cache.put(key, String(fails + 1), LOCK_SECONDS); return { ok: false, error: '管理者通關碼不正確' }; }
  cache.remove(key);
  return { ok: true };
}


/* ---------- 廠商專區 API ---------- */


/* ---------- 管理後台 API ---------- */


function triggerInfo_() {
  var s = false, d = false;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'scanOrders') s = true;
    if (t.getHandlerFunction() === 'dailyTick') d = true;
  });
  return { scan: s, daily: d };
}



function adminTest_(email) {
  email = String(email || '').trim();
  if (!isEmail_(email)) return { ok: false, error: 'email 格式不正確' };
  var ss = codeSs_();
  var r = deliver_(ss, [{ type: 'test', stall: '-', id: 'test', name: '測試', email: email, subject: '【測試信】巴拿巴市集預購通知',
    body: '這是一封測試信。如果您收到這封信，代表預購通知可以寄到這個信箱。\n若在垃圾郵件匣，請標記「非垃圾郵件」，之後的新訂單通知才不會被擋。' }]);
  return r.sent ? { ok: true } : { ok: false, error: r.stopped ? '今日寄信額度已用完' : '寄送失敗，請看通知紀錄' };
}

/** 開始通知：先把「目前已有的所有訂單」記為基準（不補寄），再開啟總開關並建立觸發器 */
function adminEnable_() {
  var ss = codeSs_(), lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var log = readLog_(ss), rows = [];
    readAllOrders_().forEach(function (o) { if (!log.seen[o.stall + '|' + o.id]) rows.push([nowText_(), 'base', o.stall, o.id, '', '', '基準（不通知）']); });
    appendRows_(ss.getSheetByName(SHEET_LOG), 7, rows);
    setSetting_(ss, SET_ON, 'TRUE');
    applyTriggers_(readSettings_(ss));
    return { ok: true, baseline: rows.length };
  } finally { lock.releaseLock(); }
}

function adminChangeCode_(newCode) {
  newCode = String(newCode || '').trim();
  if (newCode.length < 6) return { ok: false, error: '新通關碼至少 6 碼' };
  PropertiesService.getScriptProperties().setProperty('ADMIN_CODE', newCode);
  return { ok: true };
}

/* =====================================================================
 * 各攤管理＋成本利潤＋對接同學（2026/11/18 新增）
 *  - 「攤位管理」分頁：誰能進哪一攤的管理頁（view 檢視／edit 可編輯）。
 *  - 「商品對照」分頁擴充為 8 欄：…廠商、接洽組、對接同學、成本。
 *  - 以下函式取代 Vendor 區塊中同名的舊版（舊版已被移除）。
 * ===================================================================== */

var SHEET_BOOTH = '攤位管理';
var BOOTH_HEADERS = ['攤位', '姓名', '角色'];
var MAP8_HEADERS = ['攤位', '商品代碼', '品名', '規格', '廠商', '接洽組', '對接同學', '成本'];
var BOOTH_LABEL = { s1: '第一攤', s2: '第二攤', s3: '第三攤' };
var BOOTH_TITLE = { s1: '第一攤 吃心絕對', s2: '第二攤 天父的暖暖包', s3: '第三攤 啵啵 快樂製造所' };
var DEFAULT_BOOTH_ROLES = [['s1', '溫國政', 'edit'], ['s1', '李玉雯', 'view'], ['s2', '林筱雯', 'edit'], ['s2', '周淑芬', 'view'], ['s3', '江貞儀', 'edit'], ['s3', '陳湘盈', 'view']];
var DEFAULT_COSTS = { 's1:A01': 40, 's1:A02': 40, 's1:A21': 100, 's1:A11': 150, 's1:A12': 500, 's1:A31': 100 };
var DEFAULT_LIAISON = { 's3:C13': '沈盈暄', 's3:C14': '沈盈暄' };
var DEFAULT_OWNER_UPDATE = { '蛋捲': '馮惠英', '海苔': '江貞儀' };

/* ---------- 純邏輯 ---------- */

function prodOf_(ctx, stall, code) {
  var p = (ctx.prod || {})[stall + ':' + code];
  return p || { booth: stall, liaison: '', cost: null };
}

function parseCost_(v) {
  if (v === '' || v === null || v === undefined) return { ok: true, value: '' };
  var n = Number(v);
  if (!isFinite(n) || n < 0 || n > 1000000) return { ok: false };
  return { ok: true, value: n };
}

/** 一個人在廠商專區看到哪些分頁：自己是負責人的整個廠商＋自己是「對接同學」的商品 */
function vendorTabs_(ctx, name) {
  var tabs = [], liaV = {};
  ctx.vendors.forEach(function (v) {
    if (v.owner === name) tabs.push({ name: v.name, note: v.note, pred: function (st, l) { return vendorOf_(ctx.map, st, l) === v.name; } });
  });
  Object.keys(ctx.prod || {}).forEach(function (k) {
    if (ctx.prod[k].liaison === name && ctx.map[k]) liaV[ctx.map[k]] = true;
  });
  Object.keys(liaV).forEach(function (vn) {
    var v = ctx.vendors.filter(function (x) { return x.name === vn; })[0];
    if (!v || v.owner === name) return;
    tabs.push({ name: vn + '（我對接的）', note: v.note, pred: function (st, l) { return vendorOf_(ctx.map, st, l) === vn && prodOf_(ctx, st, l.code).liaison === name; } });
  });
  return tabs;
}

function recipientsFor_(order, ctx) {
  var recs = {}, unmapped = 0;
  function add(email, name) {
    var k = String(email).toLowerCase();
    if (!recs[k]) recs[k] = { email: email, name: name, seller: false, vendors: {} };
    return recs[k];
  }
  function addLine(rec, vn, l) { var a = rec.vendors[vn] = rec.vendors[vn] || []; if (a.indexOf(l) < 0) a.push(l); }
  var sm = ctx.members[order.seller];
  if (sm && sm.email && sm.instant) add(sm.email, order.seller).seller = true;
  var by = {};
  ctx.vendors.forEach(function (v) { by[v.name] = v; });
  order.lines.forEach(function (l) {
    var vn = vendorOf_(ctx.map, order.stall, l);
    if (!vn) { unmapped++; return; }
    var v = by[vn];
    if (!v || !v.enabled) return;
    var em = vendorEmail_(v, ctx.members);
    if (em) addLine(add(em, v.owner || vn), vn, l);
    var lia = prodOf_(ctx, order.stall, l.code).liaison, lm = lia ? ctx.members[lia] : null;
    if (lm && lm.email && lm.email.toLowerCase() !== String(em || '').toLowerCase()) addLine(add(lm.email, lia), vn, l);
  });
  return { recs: recs, unmapped: unmapped };
}

function totalsBy_(orders, pred) {
  var items = {}, totalQty = 0, totalAmount = 0, list = [];
  validOrders_(orders).forEach(function (o) {
    o.lines.forEach(function (l) {
      if (!pred(o.stall, l)) return;
      var k = o.stall + ':' + l.code;
      if (!items[k]) { items[k] = { stall: o.stall, stallName: o.stallName, code: l.code, name: l.name, spec: l.spec, qty: 0, amount: 0 }; list.push(items[k]); }
      items[k].qty += l.qty; items[k].amount += l.sub; totalQty += l.qty; totalAmount += l.sub;
    });
  });
  list.sort(function (a, b) { return a.stall < b.stall ? -1 : a.stall > b.stall ? 1 : (a.code < b.code ? -1 : 1); });
  return { items: list, totalQty: totalQty, totalAmount: totalAmount };
}

function ordersBy_(orders, pred) {
  var out = [];
  orders.forEach(function (o) {
    var ls = o.lines.filter(function (l) { return pred(o.stall, l); });
    if (!ls.length) return;
    var amt = 0; ls.forEach(function (l) { amt += l.sub; });
    out.push({ stall: o.stall, stallName: o.stallName, id: o.id, time: o.time, buyer: o.buyer, phone: o.phone, seller: o.seller, note: o.note,
      cancelled: o.cancelled, paid: o.paid, delivered: o.delivered, vendorAmount: amt,
      lines: ls.map(function (l) { return { name: l.name, spec: l.spec, qty: l.qty, sub: l.sub }; }) });
  });
  return out;
}

function vendorTotals_(orders, ctx, vendorName) {
  return totalsBy_(orders, function (st, l) { return vendorOf_(ctx.map, st, l) === vendorName; });
}
function vendorOrders_(orders, ctx, vendorName) {
  return ordersBy_(orders, function (st, l) { return vendorOf_(ctx.map, st, l) === vendorName; });
}

/* ----- 營收／成本／利潤 ----- */

function newFacts_() { return { qty: 0, revenue: 0, costedRevenue: 0, cost: 0, uncostedRevenue: 0 }; }
function sumSub_(o) { var s = 0; o.lines.forEach(function (l) { s += l.sub; }); return s; }
/** 訂單金額（扣運費）與明細小計的差額（例如整單折扣）。有差額就依小計比例分攤，讓營收總和等於訂單金額 */
function orderAdj_(o) {
  if (!o.lines.length) return 0;
  var adj = (o.amount - (o.fee || 0)) - sumSub_(o);
  return Math.abs(adj) >= 1 ? adj : 0;
}
function lineFacts_(o, l, ctx, adj, ssum) {
  var rev = l.sub + (ssum > 0 && adj ? adj * l.sub / ssum : 0);
  var c = prodOf_(ctx, o.stall, l.code).cost;
  return { qty: l.qty, revenue: rev, cost: (c === null || c === undefined) ? null : c * l.qty };
}
function addFacts_(t, f) {
  t.qty += f.qty; t.revenue += f.revenue;
  if (f.cost === null) t.uncostedRevenue += f.revenue; else { t.costedRevenue += f.revenue; t.cost += f.cost; }
}
function finishFacts_(t) {
  ['revenue', 'costedRevenue', 'cost', 'uncostedRevenue'].forEach(function (k) { t[k] = Math.round(t[k]); });
  t.profit = t.costedRevenue - t.cost;
  return t;
}
function factsExtend_(base, extra) { for (var k in extra) base[k] = extra[k]; return base; }

/** 一批訂單的銷售統計：總計、各商品、各介紹同學 */
function statsFor_(orders, ctx, seedMembers) {
  var agg = factsExtend_(newFacts_(), { orders: 0, paid: 0, unpaid: 0, pending: 0 });
  var prods = {}, sellers = {};
  function seller(name, booth) { return sellers[name] || (sellers[name] = factsExtend_(newFacts_(), { name: name, booth: booth || '', orders: 0, paid: 0, unpaid: 0 })); }
  (seedMembers || []).forEach(function (m) { seller(m.name, m.booth); });
  validOrders_(orders).forEach(function (o) {
    agg.orders++; if (o.paid) agg.paid += o.amount; else agg.unpaid += o.amount; if (!o.delivered) agg.pending++;
    var s = seller(o.seller, '');
    s.orders++; if (o.paid) s.paid += o.amount; else s.unpaid += o.amount;
    var adj = orderAdj_(o), ssum = sumSub_(o);
    o.lines.forEach(function (l) {
      var f = lineFacts_(o, l, ctx, adj, ssum), k = o.stall + ':' + l.code;
      var p = prods[k] || (prods[k] = factsExtend_(newFacts_(), { stall: o.stall, stallName: o.stallName, code: l.code, name: l.name, spec: l.spec, unitCost: prodOf_(ctx, o.stall, l.code).cost }));
      addFacts_(agg, f); addFacts_(s, f); addFacts_(p, f);
    });
  });
  var plist = Object.keys(prods).map(function (k) { return finishFacts_(prods[k]); });
  plist.sort(function (a, b) { return b.revenue - a.revenue; });
  var slist = Object.keys(sellers).map(function (k) { return finishFacts_(sellers[k]); });
  slist.sort(function (a, b) { return b.revenue - a.revenue || (a.name < b.name ? -1 : 1); });
  return { summary: finishFacts_(agg), products: plist, sellers: slist };
}

/** 本組「接洽」的商品（不論在哪一攤賣），依廠商彙整 */
function liaisonStats_(orders, ctx, booth) {
  var vs = {}, tot = factsExtend_(newFacts_(), { orders: 0 }), seen = {};
  var ownerOf = {}; ctx.vendors.forEach(function (v) { ownerOf[v.name] = v.owner; });
  validOrders_(orders).forEach(function (o) {
    var adj = orderAdj_(o), ssum = sumSub_(o);
    o.lines.forEach(function (l) {
      if (prodOf_(ctx, o.stall, l.code).booth !== booth) return;
      var vn = vendorOf_(ctx.map, o.stall, l) || '（未對照廠商）';
      var f = lineFacts_(o, l, ctx, adj, ssum);
      var v = vs[vn] || (vs[vn] = factsExtend_(newFacts_(), { name: vn, owner: ownerOf[vn] || '', items: {} }));
      var k = o.stall + ':' + l.code;
      var it = v.items[k] || (v.items[k] = factsExtend_(newFacts_(), { stall: o.stall, stallName: o.stallName, code: l.code, name: l.name, spec: l.spec }));
      addFacts_(v, f); addFacts_(it, f); addFacts_(tot, f);
      if (!seen[o.stall + '|' + o.id]) { seen[o.stall + '|' + o.id] = 1; tot.orders++; }
    });
  });
  var list = Object.keys(vs).map(function (k) {
    var v = vs[k];
    v.items = Object.keys(v.items).map(function (x) { return finishFacts_(v.items[x]); });
    return finishFacts_(v);
  });
  list.sort(function (a, b) { return b.revenue - a.revenue; });
  return { total: finishFacts_(tot), vendors: list };
}

function boothMembers_(members, booth) { return members.filter(function (m) { return m.booth === BOOTH_LABEL[booth]; }); }

function boothPayload_(orders, ctx, members, booth) {
  var own = orders.filter(function (o) { return o.stall === booth; });
  return { booth: booth, label: BOOTH_TITLE[booth], stats: statsFor_(own, ctx, boothMembers_(members, booth)), liaison: liaisonStats_(orders, ctx, booth) };
}

/* ---------- 試算表存取 ---------- */

function readTableN_(sh, n) {
  if (!sh) return [];
  var last = sh.getLastRow();
  if (last < 2) return [];
  var w = Math.min(n, sh.getLastColumn());
  var rows = sh.getRange(2, 1, last - 1, w).getValues();
  return rows.map(function (r) { while (r.length < n) r.push(''); return r; });
}

function loadCtx_() {
  var ss = codeSs_();
  var vendors = readTable_(ss.getSheetByName(SHEET_VENDOR), 5).filter(function (r) { return String(r[0]).trim(); })
    .map(function (r) { return { name: String(r[0]).trim(), owner: String(r[1]).trim(), email: String(r[2]).trim(), enabled: bool_(r[3]), note: String(r[4] || '') }; });
  var members = {};
  readTable_(ss.getSheetByName(SHEET_NOTIFY), 4).forEach(function (r) {
    var n = String(r[0]).trim(); if (n) members[n] = { email: String(r[1]).trim(), instant: bool_(r[2]), digest: bool_(r[3]) };
  });
  var map = {}, prod = {};
  readTableN_(ss.getSheetByName(SHEET_MAP), 8).forEach(function (r) {
    var stall = String(r[0]).trim(), key = stall + ':' + String(r[1]).trim(), v = String(r[4]).trim();
    if (v) map[key] = v;
    var c = parseCost_(r[7]);
    prod[key] = { booth: String(r[5] || '').trim() || stall, liaison: String(r[6] || '').trim(), cost: (c.ok && c.value !== '') ? c.value : null };
  });
  var booths = readTableN_(ss.getSheetByName(SHEET_BOOTH), 3).filter(function (r) { return String(r[0]).trim() && String(r[1]).trim(); })
    .map(function (r) { return { booth: String(r[0]).trim(), name: String(r[1]).trim(), role: String(r[2]).trim() === 'edit' ? 'edit' : 'view' }; });
  return { vendors: vendors, members: members, map: map, prod: prod, booths: booths, settings: readSettings_(ss) };
}

function validateSection_(section, rows, ctx) {
  rows = rows || [];
  var names = {}, i, r;
  var memberNames = ctx.memberNames || {};
  if (section === 'vendors') {
    var out = [];
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      var name = String(r.name || '').trim(), owner = String(r.owner || '').trim(), email = String(r.email || '').trim();
      if (!name) return { ok: false, error: '第 ' + (i + 1) + ' 列：廠商名稱不能空白' };
      if (names[name]) return { ok: false, error: '廠商名稱重複：' + name };
      names[name] = true;
      if (owner && !memberNames[owner]) return { ok: false, error: '第 ' + (i + 1) + ' 列：負責同學「' + owner + '」不在同學名單內' };
      if (email && !isEmail_(email)) return { ok: false, error: '第 ' + (i + 1) + ' 列：email 格式不正確' };
      out.push([name.slice(0, 30), owner, email, !!r.enabled, String(r.note || '').slice(0, 100)]);
    }
    return { ok: true, rows: out };
  }
  if (section === 'members') {
    var out2 = [], seen = {};
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      var n = String(r.name || '').trim(), e = String(r.email || '').trim();
      if (!memberNames[n]) return { ok: false, error: '找不到同學：' + n };
      if (seen[n]) return { ok: false, error: '同學重複：' + n };
      seen[n] = true;
      if (e && !isEmail_(e)) return { ok: false, error: n + ' 的 email 格式不正確' };
      out2.push([n, e, !!r.instant, !!r.digest]);
    }
    return { ok: true, rows: out2 };
  }
  if (section === 'products') {
    var vn = ctx.vendorNames || {}, out3 = [];
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      var v = String(r.vendor || '').trim(), booth = String(r.booth || r.stall || '').trim(), lia = String(r.liaison || '').trim();
      if (v && !vn[v]) return { ok: false, error: '商品「' + r.name + '」的廠商「' + v + '」不存在' };
      if (!/^s[123]$/.test(String(r.stall)) || !String(r.code || '').trim()) return { ok: false, error: '商品資料不完整' };
      if (!/^s[123]$/.test(booth)) return { ok: false, error: '商品「' + r.name + '」的接洽組不正確' };
      if (lia && !memberNames[lia]) return { ok: false, error: '商品「' + r.name + '」的對接同學「' + lia + '」不在同學名單內' };
      var c = parseCost_(r.cost);
      if (!c.ok) return { ok: false, error: '商品「' + r.name + '」的成本請填 0 以上的數字' };
      out3.push([r.stall, String(r.code).trim(), String(r.name || '').slice(0, 60), String(r.spec || '').slice(0, 60), v, booth, lia, c.value]);
    }
    return { ok: true, rows: out3 };
  }
  if (section === 'booths') {
    var out5 = [], dup = {};
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      var bn = String(r.name || '').trim(), bb = String(r.booth || '').trim(), role = String(r.role || '').trim();
      if (!/^s[123]$/.test(bb)) return { ok: false, error: '第 ' + (i + 1) + ' 列：攤位不正確' };
      if (!memberNames[bn]) return { ok: false, error: '第 ' + (i + 1) + ' 列：找不到同學「' + bn + '」' };
      if (role !== 'view' && role !== 'edit') return { ok: false, error: '第 ' + (i + 1) + ' 列：角色不正確' };
      if (dup[bb + bn]) return { ok: false, error: bn + ' 在同一攤重複' };
      dup[bb + bn] = true;
      out5.push([bb, bn, role]);
    }
    return { ok: true, rows: out5 };
  }
  if (section === 'reminders') {
    var out4 = [];
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      var d = dateKey_(r.date);
      if (!d) return { ok: false, error: '第 ' + (i + 1) + ' 列：日期請填 2026-12-06 這種格式' };
      if (REMINDER_TYPES.indexOf(r.type) < 0) return { ok: false, error: '第 ' + (i + 1) + ' 列：類型不正確' };
      out4.push([d, r.type, String(r.desc || '').slice(0, 100), !!r.enabled]);
    }
    return { ok: true, rows: out4 };
  }
  if (section === 'settings') {
    var s = rows[0] || {}, interval = parseInt(s.interval, 10), hour = parseInt(s.hour, 10), am = String(s.adminEmail || '').trim();
    if (INTERVALS.indexOf(interval) < 0) return { ok: false, error: '掃描間隔只能是 1、5、10、15、30 分鐘' };
    if (!(hour >= 0 && hour <= 23)) return { ok: false, error: '彙整時間請填 0–23' };
    if (am && !isEmail_(am)) return { ok: false, error: '統籌 email 格式不正確' };
    return { ok: true, rows: [{ interval: interval, hour: hour, adminEmail: am }] };
  }
  return { ok: false, error: '未知的區塊' };
}

function ownedVendors_(name) {
  try { return vendorTabs_(loadCtx_(), name).map(function (t) { return t.name; }); } catch (err) { return []; }
}

function isBooth_(name) {
  try { return readTableN_(codeSs_().getSheetByName(SHEET_BOOTH), 3).some(function (r) { return String(r[1]).trim() === name; }); } catch (err) { return false; }
}

/* ---------- 廠商專區 API（含對接同學） ---------- */

function vendorView_(name, code, noCache) {
  var a = memberAuth_(name, code);
  if (!a.ok) return a;
  var ctx = loadCtxCached_(noCache), fin = readFinCached_(noCache), upd = Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm');
  var tabs = vendorTabs_(ctx, a.me.name);
  if (!tabs.length) return { ok: true, name: a.me.name, vendors: [], cost: null, guideVars: buildGuideVars_(ctx, fin, noCache), updated: upd };
  var orders = readAllOrdersCached_(noCache);
  var cost = null;
  try { cost = vendorCost_(a.me, ctx, orders); } catch (e) {}
  return { ok: true, name: a.me.name, updated: upd, cost: cost, guideVars: buildGuideVars_(ctx, fin, noCache),
    vendors: tabs.map(function (t) { return { name: t.name, note: t.note, totals: totalsBy_(orders, t.pred), orders: ordersBy_(orders, t.pred).reverse() }; }) };
}

/* ---------- 各攤管理頁 API ---------- */

function boothView_(name, code, noCache) {
  var a = memberAuth_(name, code);
  if (!a.ok) return a;
  var ctx = loadCtxCached_(noCache), fin = readFinCached_(noCache), upd = Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm');
  var mine = ctx.booths.filter(function (b) { return b.name === a.me.name; });
  if (!mine.length) return { ok: true, name: a.me.name, booths: [], roles: null, guideVars: buildGuideVars_(ctx, fin, noCache), updated: upd };
  var orders = readAllOrdersCached_(noCache), members = listMembersCached_(noCache);
  var vendorNames = ctx.vendors.map(function (v) { return v.name; });
  var memberNames = members.map(function (m) { return m.name; });
  var roles = null;
  try { roles = myRoles_(a.me, ctx, fin); } catch (e) {}
  return { ok: true, name: a.me.name, updated: upd, roles: roles, guideVars: buildGuideVars_(ctx, fin, noCache),
    booths: mine.map(function (b) {
      var p = boothPayload_(orders, ctx, members, b.booth);
      p.role = b.role;
      if (b.role === 'edit') p.edit = boothEditData_(ctx, b.booth, vendorNames, memberNames);
      return p;
    }) };
}

function boothEditData_(ctx, booth, vendorNames, memberNames) {
  var prods = [], names = {};
  readProductsCached_().forEach(function (p) { names[p.stall + ':' + p.code] = p; });
  Object.keys(ctx.prod).forEach(function (k) {
    var pr = ctx.prod[k]; if (pr.booth !== booth) return;
    var p = names[k]; if (!p) return;
    prods.push({ stall: p.stall, code: p.code, name: p.name, spec: p.spec, vendor: ctx.map[k] || '', liaison: pr.liaison, cost: pr.cost === null ? '' : pr.cost });
  });
  var tot = {}, inB = {};
  Object.keys(ctx.map).forEach(function (k) { var vn = ctx.map[k]; tot[vn] = (tot[vn] || 0) + 1; if ((ctx.prod[k] || {}).booth === booth) inB[vn] = (inB[vn] || 0) + 1; });
  var vendors = ctx.vendors.filter(function (v) { return tot[v.name] && tot[v.name] === inB[v.name]; })
    .map(function (v) { return { name: v.name, owner: v.owner, email: v.email, enabled: v.enabled }; });
  return { products: prods, vendors: vendors, vendorNames: vendorNames, memberNames: memberNames };
}

function boothSave_(req) {
  var a = memberAuth_(req.name, req.code);
  if (!a.ok) return a;
  var ctx = loadCtx_(), booth = String(req.booth || '');
  var role = ctx.booths.filter(function (b) { return b.name === a.me.name && b.booth === booth; })[0];
  if (!role || role.role !== 'edit') return { ok: false, error: '您沒有這一攤的編輯權限' };
  var ss = codeSs_(), lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var rows = req.rows || [], i, r;
    if (req.section === 'products') {
      var sh = ss.getSheetByName(SHEET_MAP), data = readTableN_(sh, 8), idx = {};
      data.forEach(function (x, n) { idx[String(x[0]).trim() + ':' + String(x[1]).trim()] = n; });
      var vn = {}, mn = {};
      ctx.vendors.forEach(function (v) { vn[v.name] = true; });
      listMembers_().forEach(function (m) { mn[m.name] = true; });
      for (i = 0; i < rows.length; i++) {
        r = rows[i];
        var key = String(r.stall) + ':' + String(r.code), at = idx[key];
        if (at === undefined) return { ok: false, error: '找不到商品 ' + key };
        var cur = data[at], pb = String(cur[5] || '').trim() || String(cur[0]).trim();
        if (pb !== booth) return { ok: false, error: '商品 ' + key + ' 不是本攤接洽的，不能修改' };
        var v = String(r.vendor || '').trim(), lia = String(r.liaison || '').trim(), c = parseCost_(r.cost);
        if (v && !vn[v]) return { ok: false, error: '廠商「' + v + '」不存在' };
        if (lia && !mn[lia]) return { ok: false, error: '對接同學「' + lia + '」不在同學名單內' };
        if (!c.ok) return { ok: false, error: '成本請填 0 以上的數字' };
        cur[4] = v; cur[6] = lia; cur[7] = c.value;
      }
      if (data.length) sh.getRange(2, 1, data.length, 8).setValues(data);
      return { ok: true };
    }
    if (req.section === 'vendors') {
      var ed = boothEditData_(ctx, booth, [], []), allowed = {};
      ed.vendors.forEach(function (v) { allowed[v.name] = true; });
      var vsh = ss.getSheetByName(SHEET_VENDOR), vdata = readTable_(vsh, 5), vidx = {};
      vdata.forEach(function (x, n) { vidx[String(x[0]).trim()] = n; });
      for (i = 0; i < rows.length; i++) {
        r = rows[i];
        var nm = String(r.name || '').trim(), em = String(r.email || '').trim();
        if (!allowed[nm] || vidx[nm] === undefined) return { ok: false, error: '廠商「' + nm + '」不是本攤專屬，請聯絡統籌修改' };
        if (em && !isEmail_(em)) return { ok: false, error: '廠商「' + nm + '」的 email 格式不正確' };
        vdata[vidx[nm]][2] = em; vdata[vidx[nm]][3] = !!r.enabled;
      }
      if (vdata.length) vsh.getRange(2, 1, vdata.length, 5).setValues(vdata);
      return { ok: true };
    }
    return { ok: false, error: '未知的區塊' };
  } finally { lock.releaseLock(); invalidatePerfCache_('meta'); }
}

/* ---------- 管理後台 API ---------- */

function adminRoute_(req) {
  var a = adminAuth_(req.code);
  if (!a.ok) return a;
  try {
    switch (req.action) {
      case 'adminLogin': return { ok: true };
      case 'adminGet': return adminGet_(!!req.fresh);
      case 'adminBoards': return adminBoards_(!!req.fresh);
      case 'adminMembers': return adminMembers_();
      case 'adminResetCode': return adminResetCode_(req);
      case 'adminUnlock': return adminUnlock_(req);
      case 'adminSave': return adminSave_(req.section, req.rows);
      case 'adminTest': return adminTest_(req.email);
      case 'adminEnable': return adminEnable_();
      case 'adminDisable': setSetting_(codeSs_(), SET_ON, 'FALSE'); invalidatePerfCache_('meta'); return { ok: true };
      case 'adminTriggers': applyTriggers_(readSettings_(codeSs_())); return { ok: true };
      case 'adminScan': return { ok: true, result: scanOrders() };
      case 'adminCode': return adminChangeCode_(req.newCode);
      default: var _p1 = fulfillmentRoute_(req); if (_p1 !== null) return _p1;
 var _p2 = reconcileRoute_(req); if (_p2 !== null) return _p2;
 return { ok: false, error: '未知的操作' };
    }
  } catch (err) {
    console.error(err && err.stack || err);
    return { ok: false, error: '系統忙碌或設定尚未完成：' + String(err && err.message || err).slice(0, 80) };
  }
}

function adminBoards_(noCache) {
  var ctx = loadCtxCached_(noCache), orders = readAllOrdersCached_(noCache), members = listMembersCached_(noCache);
  return { ok: true, total: { label: '三攤合計', stats: statsFor_(orders, ctx, members), liaison: null },
    booths: BOOTH_KEYS_().map(function (b) { return boothPayload_(orders, ctx, members, b); }) };
}
function BOOTH_KEYS_() { return ['s1', 's2', 's3']; }

function adminGet_(noCache) {
  var ss = codeSs_(), ctx = loadCtxCached_(noCache), fin = readFinCached_(noCache), props = PropertiesService.getScriptProperties();
  var listed = listMembersCached_(noCache);
  var members = listed.map(function (m) {
    var n = ctx.members[m.name] || { email: '', instant: true, digest: true };
    return { name: m.name, booth: m.booth, slug: m.slug, email: n.email, instant: n.instant, digest: n.digest };
  });
  var products = readProductsCached_(noCache).map(function (p) {
    var k = p.stall + ':' + p.code, mapped = ctx.map[k] || '', auto = '', pr = prodOf_(ctx, p.stall, p.code);
    if (!mapped) auto = DEFAULT_CATEGORY_VENDOR[p.cat] || '';
    return { stall: p.stall, stallName: p.stallName, code: p.code, name: p.name, spec: p.spec, price: p.price, status: p.status, vendor: mapped || auto, auto: !mapped && !!auto, unmapped: !mapped && !auto,
      booth: pr.booth, liaison: pr.liaison, cost: pr.cost === null ? '' : pr.cost };
  });
  var logRows = readTable_(ss.getSheetByName(SHEET_LOG), 7).filter(function (r) { return r[1] !== 'seen' && r[1] !== 'base'; }).slice(-50).reverse()
    .map(function (r) { return { time: String(r[0]), type: String(r[1]), stall: String(r[2]), id: String(r[3]), name: String(r[4]), email: String(r[5]), result: String(r[6]) }; });
  var set = ctx.settings;
  var quota = -1; try { quota = MailApp.getRemainingDailyQuota(); } catch (e) {}
  return { ok: true,
    vendors: ctx.vendors.map(function (v) { return { name: v.name, owner: v.owner, email: v.email, enabled: v.enabled, note: v.note }; }),
    members: members, products: products, booths: ctx.booths,
    reminders: readReminders_(ss),
    settings: { interval: set.interval, hour: set.hour, adminEmail: set.adminEmail, on: set.on },
    status: { lastScan: props.getProperty('LAST_SCAN') || '', lastWarn: props.getProperty('LAST_WARN') || '', quota: quota, triggers: triggerInfo_(), now: new Date().toISOString() },
    guideVars: buildGuideVars_(ctx, fin, noCache),
    log: logRows };
}

function adminSave_(section, rows) {
  var ss = codeSs_(), ctx = loadCtx_();
  var vendorNames = {}; ctx.vendors.forEach(function (v) { vendorNames[v.name] = true; });
  var memberNames = {}; listMembers_().forEach(function (m) { memberNames[m.name] = true; });
  var v = validateSection_(section, rows, { vendorNames: vendorNames, memberNames: memberNames });
  if (!v.ok) return v;
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (section === 'vendors') writeTable_(ss.getSheetByName(SHEET_VENDOR), 5, v.rows);
    else if (section === 'members') {
      var now = {}; v.rows.forEach(function (r) { now[r[0]] = r; });
      var all = listMembers_().map(function (m) { return now[m.name] || [m.name, (ctx.members[m.name] || {}).email || '', true, true]; });
      writeTable_(ss.getSheetByName(SHEET_NOTIFY), 4, all);
    } else if (section === 'products') {
      var sh = ss.getSheetByName(SHEET_MAP), existing = readTableN_(sh, 8), idx = {}, merged = [];
      existing.forEach(function (r) { var row = [String(r[0]), String(r[1]), String(r[2]), String(r[3]), String(r[4]), String(r[5]), String(r[6]), r[7]]; idx[row[0] + ':' + row[1]] = merged.length; merged.push(row); });
      v.rows.forEach(function (r) { var k = r[0] + ':' + r[1]; if (idx[k] !== undefined) merged[idx[k]] = r; else merged.push(r); });
      sh.getRange(1, 2, 1000, 1).setNumberFormat('@');
      writeTable_(sh, 8, merged);
    } else if (section === 'booths') {
      writeTable_(getOrMake_(ss, SHEET_BOOTH, BOOTH_HEADERS, []), 3, v.rows);
    } else if (section === 'reminders') {
      ss.getSheetByName(SHEET_REM).getRange(1, 1, 1000, 1).setNumberFormat('@');
      writeTable_(ss.getSheetByName(SHEET_REM), 4, v.rows);
    } else if (section === 'settings') {
      var s = v.rows[0];
      setSetting_(ss, SET_INTERVAL, String(s.interval)); setSetting_(ss, SET_HOUR, String(s.hour)); setSetting_(ss, SET_ADMIN_MAIL, s.adminEmail);
      if (readSettings_(ss).on) applyTriggers_(readSettings_(ss));
    }
  } finally { lock.releaseLock(); }
  invalidatePerfCache_('meta');
  return { ok: true };
}

/* ---------- 一次性升級（在編輯器執行 upgradeBooth） ---------- */

function upgradeBooth() {
  var ss = codeSs_();
  var sh = ss.getSheetByName(SHEET_MAP);
  if (sh.getMaxColumns() < 8) sh.insertColumnsAfter(sh.getMaxColumns(), 8 - sh.getMaxColumns());
  sh.getRange(1, 1, 1, 8).setValues([MAP8_HEADERS]).setFontWeight('bold');
  var data = readTableN_(sh, 8);
  data.forEach(function (r) {
    var key = String(r[0]).trim() + ':' + String(r[1]).trim();
    if (String(r[5]).trim() === '') r[5] = String(r[0]).trim();
    if (String(r[6]).trim() === '' && DEFAULT_LIAISON[key]) r[6] = DEFAULT_LIAISON[key];
    if (String(r[7]) === '' && DEFAULT_COSTS[key] !== undefined) r[7] = DEFAULT_COSTS[key];
  });
  if (data.length) sh.getRange(2, 1, data.length, 8).setValues(data);
  getOrMake_(ss, SHEET_BOOTH, BOOTH_HEADERS, DEFAULT_BOOTH_ROLES);
  var vsh = ss.getSheetByName(SHEET_VENDOR), vd = readTable_(vsh, 5);
  vd.forEach(function (r) {
    var nm = String(r[0]).trim();
    if (DEFAULT_OWNER_UPDATE[nm]) { r[1] = DEFAULT_OWNER_UPDATE[nm]; r[4] = ''; }
  });
  if (vd.length) vsh.getRange(2, 1, vd.length, 5).setValues(vd);
  var msg = '升級完成：商品對照 ' + data.length + ' 列、蛋捲／海苔負責人已更新、攤位管理已建立';
  Logger.log(msg);
  return msg;
}


/* =====================================================================
 * 個人通關碼：同學自己更改／統籌重設（2026/11/18 新增）
 * 通關碼存在「整合查詢_通關碼」試算表「通關碼」分頁 C 欄。
 * ===================================================================== */

var CODE_RE = /^[A-Za-z0-9]{6,12}$/;

function memberRow_(name) {
  var sh = codeSheet_(), last = sh.getLastRow();
  if (last < 2) return null;
  var names = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < names.length; i++) if (String(names[i][0]).trim() === name) return { sh: sh, row: i + 2 };
  return null;
}

function writeCode_(name, code) {
  var at = memberRow_(name);
  if (!at) return false;
  at.sh.getRange(at.row, 3).setNumberFormat('@').setValue(String(code));
  CacheService.getScriptCache().remove('fail_' + Utilities.base64EncodeWebSafe(name));
  invalidatePerfCache_('meta');
  return true;
}

/** 同學自己改通關碼：要先用舊碼驗證 */
function changeMyCode_(req) {
  var a = memberAuth_(req.name, req.code);
  if (!a.ok) return a;
  var nc = String(req.newCode || '').trim();
  if (!CODE_RE.test(nc)) return { ok: false, error: '新通關碼請用 6～12 個英文字母或數字' };
  if (nc === a.me.code) return { ok: false, error: '新通關碼不能和舊的一樣' };
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (!writeCode_(a.me.name, nc)) return { ok: false, error: '找不到您的資料，請聯絡統籌' };
  } finally { lock.releaseLock(); }
  return { ok: true };
}

function randomCode_(taken) {
  for (var i = 0; i < 50; i++) {
    var c = String(Math.floor(100000 + Math.random() * 900000));
    if (!taken[c]) return c;
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

/** 統籌重設：newCode 留空就產生 6 位數隨機碼；回傳新通關碼（只在這次顯示） */
function adminResetCode_(req) {
  var name = String(req.name || '').trim(), members = listMembers_();
  if (!members.some(function (m) { return m.name === name; })) return { ok: false, error: '找不到同學：' + name };
  var nc = String(req.newCode || '').trim();
  if (nc && !CODE_RE.test(nc)) return { ok: false, error: '通關碼請用 6～12 個英文字母或數字' };
  if (!nc) { var taken = {}; members.forEach(function (m) { taken[m.code] = true; }); nc = randomCode_(taken); }
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { writeCode_(name, nc); } finally { lock.releaseLock(); }
  return { ok: true, name: name, code: nc };
}

function adminUnlock_(req) {
  var name = String(req.name || '').trim();
  CacheService.getScriptCache().remove('fail_' + Utilities.base64EncodeWebSafe(name));
  return { ok: true };
}

function adminMembers_() {
  return { ok: true, members: listMembers_().map(function (m) { return { name: m.name, booth: m.booth, slug: m.slug }; }) };
}
