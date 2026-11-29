/** @OnlyCurrentDoc 只存取綁定的這一份試算表 */
/**
 * 巴拿巴宣教募款｜三攤聯合預購網頁
 * 商品、價格、上下架：改「商品」分頁。同學名單：改「同學名單」分頁。都不用動程式。
 * 截止時間、取貨方式：改下面 CONFIG。第一次使用：執行 setup() → 部署為網頁應用程式。
 */
var CONFIG = {
  TITLE: '巴拿巴宣教募款｜吃心絕對 預購單',
  // 數量優惠：同一分類（各口味合計、單筆訂單）達門檻，整筆該分類每包折價。不要優惠就把 tiers 改成 []
  BULK: { cat: '豆乾', unit: '包', tiers: [{ min: 30, off: 5 }, { min: 50, off: 10 }] },
  DEADLINE: '2026-12-13T23:59:59+08:00',
  MAX_PER_ITEM: 200,               // 單筆單一品項上限（防手滑）
  PICKUPS: [
    { id: 'seller', label: '由介紹您的同學交貨（時間地點另約）' },
    { id: 'mail', label: '郵寄／超商店到店（運費 $65，與貨款一起付）', fee: 65, needAddress: true, optIn: true }   // fee：加在應付金額，不計入商品統計
    // 市集攤位取貨待漢堡確認後再加：{ id:'market', label:'12/12–13 大安森林公園市集攤位自取' }
  ],
  BOOTHS: [                        // 網址 ?b=1／2／3 會先展開該攤商品（給各攤 DM 的 QR Code 用）
    { id: '1', key: '第一攤', name: '吃心絕對',     // small／big：頁面上該攤區塊的小標與大標（不填就顯示 key／name）
      small: '12/12～12/13 大安森林公園　攤位名：吃心絕對', big: '販售商品：豆乾／肉桂捲／永生花束／苔球' },
    { id: '2', key: '第二攤', name: '天父的暖暖包' },
    { id: '3', key: '第三攤', name: '啵啵 快樂製造所' }
  ],
  OTHER_SELLER: '其他同學（請在備註寫名字）',
  DUP_WINDOW_MIN: 10               // 幾分鐘內同手機、同內容視為重複送出
};

var SHEET_ORDERS = '訂單';
var SHEET_LINES = '訂單明細';
var SHEET_PRODUCTS = '商品';
var SHEET_SELLERS = '同學名單';
var SHEET_STATS = '統計';
var SHEET_SETTINGS = '設定';
var HEADERS = ['訂單編號', '下單時間', '訂購人', '手機', '介紹同學', '同學攤位', '來源DM', '訂購內容',
  '總件數', '金額(元)', '取貨方式', '配送地址', '備註', '訂單狀態', '收款狀態', '已交出納', '已交貨', '運費'];
var LINE_HEADERS = ['訂單編號', '下單時間', '介紹同學', '商品代碼', '負責攤位', '分類', '品名', '規格',
  '單價', '數量', '小計', '訂單狀態', '收款狀態'];
var PRODUCT_HEADERS = ['商品代碼', '負責攤位', '分類', '品名', '規格／口味', '售價', '單位', '狀態', '說明（顯示在頁面上）', '圖片網址'];

/* ---------- 純邏輯（不碰試算表，可單獨測試） ---------- */

function normalizePhone_(s) {
  s = String(s == null ? '' : s).replace(/[０-９]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
  }).replace(/[\s\-－()（）']/g, '');
  if (s.indexOf('+886') === 0) s = '0' + s.slice(4);
  return s;
}

function parseQty_(v) {
  if (v === '' || v == null) return 0;
  var s = String(v).trim();
  if (!/^\d{1,4}$/.test(s)) return NaN;
  return parseInt(s, 10);
}

/** 文字寫入試算表前處理：去頭尾空白、限制長度、避免被當成公式 */
function cleanText_(v, maxLen) {
  var s = String(v == null ? '' : v).replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, maxLen);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

/** 圖片網址：Google 雲端硬碟的分享連結會轉成可直接顯示的縮圖網址；其他 https 圖片網址原樣使用。 */
function toImgUrl_(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return '';
  var m = s.match(/\/d\/([\w-]{20,})/) || s.match(/[?&]id=([\w-]{20,})/);
  if (m) return 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w800';
  return /^https:\/\//.test(s) ? s : '';
}

/** 「商品」分頁的列 → 商品物件。狀態＝上架且有售價才能訂；下架不顯示；其餘顯示「即將開放」。 */
function rowsToProducts_(rows) {
  var out = [];
  (rows || []).forEach(function (r) {
    var code = String(r[0] == null ? '' : r[0]).trim(), name = String(r[3] == null ? '' : r[3]).trim();
    var status = String(r[7] == null ? '' : r[7]).trim();
    if (!code || !name || status === '下架') return;
    var price = Number(r[5]);
    if (!(price > 0) || price !== Math.floor(price)) price = 0;
    out.push({
      code: code, booth: String(r[1]).trim(), cat: String(r[2]).trim(), name: name,
      spec: String(r[4] == null ? '' : r[4]).trim(), price: price, unit: String(r[6] == null ? '' : r[6]).trim() || '份',
      note: String(r[8] == null ? '' : r[8]).trim(), img: toImgUrl_(r[9]), open: status === '上架' && price > 0
    });
  });
  return out;
}

/**
 * @param p {name, phone, seller, items:{商品代碼:數量}, pickup, address, note, src}
 * @param sellers [{name, booth}]  @param products rowsToProducts_ 的結果
 */
function validateOrder_(cfg, p, sellers, products, nowMs) {
  var errors = [];
  p = p || {};
  if (nowMs > new Date(cfg.DEADLINE).getTime()) {
    return { ok: false, closed: true, errors: ['預購已於 12/13 截止，謝謝您的支持！'] };
  }
  var name = cleanText_(p.name, 20);
  if (!name) errors.push('請填寫訂購人姓名');
  var phone = normalizePhone_(p.phone);
  if (!/^09\d{8}$/.test(phone)) errors.push('手機請填 10 碼，例如 0912345678');

  var byCode = {};
  (products || []).forEach(function (x) { byCode[x.code] = x; });
  var lines = [], qtyTotal = 0, total = 0, badQty = false, gone = [], tooMany = false;
  var items = (p.items && typeof p.items === 'object') ? p.items : {};
  Object.keys(items).forEach(function (code) {
    var q = parseQty_(items[code]);
    if (isNaN(q)) { badQty = true; return; }
    if (q === 0) return;
    var prod = byCode[code];
    if (!prod || !prod.open) { gone.push(prod ? prod.name : code); return; }
    if (q > cfg.MAX_PER_ITEM) tooMany = true;
    lines.push({ code: prod.code, booth: prod.booth, cat: prod.cat, name: prod.name, spec: prod.spec,
      price: prod.price, qty: q, sub: q * prod.price });
    qtyTotal += q; total += q * prod.price;
  });
  if (badQty) errors.push('數量請填數字');
  if (gone.length) errors.push('「' + gone.join('、') + '」目前無法訂購，請重新整理頁面後再試');
  if (tooMany) errors.push('單一品項一次最多 ' + cfg.MAX_PER_ITEM + ' 件，更大量請直接聯絡介紹您的同學');
  if (!badQty && !gone.length && qtyTotal < 1) errors.push('請至少選 1 件商品');
  // 依商品表順序排列，重複單比對才穩定
  var order = {};
  (products || []).forEach(function (x, i) { order[x.code] = i; });
  lines.sort(function (a, b) { return order[a.code] - order[b.code]; });

  // 數量優惠：折在單價上，明細與統計的金額就會是折扣後金額
  var bulkOff = 0, bulkQty = 0, bulkMin = 0, bulkText = '';
  if (cfg.BULK && cfg.BULK.tiers) {
    lines.forEach(function (l) { if (l.cat === cfg.BULK.cat) bulkQty += l.qty; });
    cfg.BULK.tiers.forEach(function (t) {
      if (bulkQty >= t.min && t.off > bulkOff) { bulkOff = t.off; bulkMin = t.min; }
    });
    if (bulkOff > 0) {
      total = 0;
      lines.forEach(function (l) {
        if (l.cat === cfg.BULK.cat && l.price > bulkOff) { l.price = l.price - bulkOff; l.sub = l.qty * l.price; }
        total += l.sub;
      });
      bulkText = '【' + cfg.BULK.cat + '滿 ' + bulkMin + ' ' + cfg.BULK.unit + '，每' + cfg.BULK.unit + '折 $' + bulkOff + '，共折 $' + (bulkOff * bulkQty) + '】';
    }
  }

  var note = cleanText_(p.note, 200);
  var sellerName = String(p.seller == null ? '' : p.seller).trim();
  var booth = '';
  if (sellerName === cfg.OTHER_SELLER) {
    booth = '待確認';
    if (!note) errors.push('請在備註寫下介紹您的同學名字');
  } else {
    var hit = null;
    (sellers || []).forEach(function (s) { if (s.name === sellerName) hit = s; });
    if (!hit) errors.push('請選擇介紹您的同學');
    else booth = hit.booth;
  }

  var pickup = null;
  cfg.PICKUPS.forEach(function (k) { if (k.id === p.pickup) pickup = k; });
  var address = '';
  if (!pickup) {
    errors.push('請選擇取貨方式');
  } else {
    if (pickup.minAmount && total < pickup.minAmount) errors.push('「' + pickup.label + '」需滿 $' + pickup.minAmount);
    if (pickup.optIn && !(hit && hit.mail)) errors.push('這位同學目前沒有提供郵寄，請改選其他取貨方式');
    if (pickup.needAddress) {
      address = cleanText_(p.address, 100);
      if (!address) errors.push('請填寫收件地址或門市名稱');
    }
  }
  var fee = pickup && pickup.fee ? pickup.fee : 0;   // 運費只加在訂單總額，明細（商品統計）不含
  total += fee;
  var src = '';
  cfg.BOOTHS.forEach(function (b) { if (b.id === String(p.src)) src = b.key; });

  return {
    ok: errors.length === 0, errors: errors,
    order: {
      name: name, phone: phone, seller: sellerName, booth: booth, src: src, lines: lines,
      itemsText: lines.map(function (l) { return l.name + (l.spec ? '-' + l.spec : '') + '×' + l.qty; }).join('、') + bulkText,
      qty: qtyTotal, total: total, fee: fee, discount: bulkOff * bulkQty, pickup: pickup ? pickup.label : '', address: address, note: note
    }
  };
}

/** 在既有訂單列中找重複單。rows 為不含表頭的二維陣列。 */
function findDuplicate_(cfg, rows, order, nowMs) {
  var win = cfg.DUP_WINDOW_MIN * 60000;
  for (var i = rows.length - 1; i >= 0; i--) {
    var r = rows[i];
    if (!r[0]) continue;
    var t = r[1] instanceof Date ? r[1].getTime() : new Date(r[1]).getTime();
    if (nowMs - t > win) break;
    if (normalizePhone_(r[3]) === order.phone && r[4] === order.seller &&
        r[7] === order.itemsText && r[13] !== '取消') {
      return String(r[0]);
    }
  }
  return null;
}

function makeOrderNo_(dateObj, seq, tz) {
  var md = Utilities.formatDate(dateObj, tz || 'Asia/Taipei', 'MMdd');
  return 'P' + md + '-' + ('000' + seq).slice(-3);
}

function orderToRow_(orderNo, dateObj, o) {
  return [orderNo, dateObj, o.name, "'" + o.phone, o.seller, o.booth, o.src, o.itemsText,
    o.qty, o.total, o.pickup, o.address, o.note, '有效', '未收', false, false, o.fee || 0];
}

/** 明細列；startRow 是第一列要寫入的列號（狀態欄用公式回查訂單，改訂單狀態明細就跟著變） */
function orderToLineRows_(orderNo, dateObj, o, startRow) {
  return o.lines.map(function (l, i) {
    var r = startRow + i;
    return [orderNo, dateObj, o.seller, l.code, l.booth, l.cat, l.name, l.spec, l.price, l.qty, l.sub,
      "=IFERROR(VLOOKUP(A" + r + ",'" + SHEET_ORDERS + "'!A:O,14,FALSE),\"\")",
      "=IFERROR(VLOOKUP(A" + r + ",'" + SHEET_ORDERS + "'!A:O,15,FALSE),\"\")"];
  });
}

/* ---------- 網頁 ---------- */

function doGet(e) {
  var prm = (e && e.parameter) || {};
  var s = prm.s ? String(prm.s).trim() : '', b = prm.b ? String(prm.b).trim() : '';
  var sellers = getSellers_();
  var names = sellers.map(function (x) { return x.name; });
  var locked = names.indexOf(s) >= 0 ? s : '';
  var src = '';
  CONFIG.BOOTHS.forEach(function (x) { if (x.id === b) src = x.id; });
  var focus = src;
  if (!focus && locked) {
    var sb = sellers[names.indexOf(locked)].booth;
    CONFIG.BOOTHS.forEach(function (x) { if (x.key === sb) focus = x.id; });
  }
  var boot = {
    title: CONFIG.TITLE, max: CONFIG.MAX_PER_ITEM, pickups: CONFIG.PICKUPS, booths: CONFIG.BOOTHS,
    otherSeller: CONFIG.OTHER_SELLER, bulk: CONFIG.BULK || null, sellers: names, mailSellers: sellers.filter(function (x) { return x.mail; }).map(function (x) { return x.name; }), lockedSeller: locked, src: src, focus: focus,
    products: getProducts_(), closed: Date.now() > new Date(CONFIG.DEADLINE).getTime()
  };
  var t = HtmlService.createTemplateFromFile('Index');
  t.boot = JSON.stringify(boot).replace(/</g, '\\x3c');
  return t.evaluate().setTitle(CONFIG.TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 前端呼叫：送出訂單 */
function submitOrder(payload) {
  var now = new Date();
  var v = validateOrder_(CONFIG, payload, getSellers_(), getProducts_(), now.getTime());
  if (!v.ok) return { ok: false, closed: !!v.closed, errors: v.errors };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActive();
    var sh = ss.getSheetByName(SHEET_ORDERS);
    var last = sh.getLastRow();
    var rows = last > 1 ? sh.getRange(Math.max(2, last - 49), 1, Math.min(50, last - 1), HEADERS.length).getValues() : [];
    var dup = findDuplicate_(CONFIG, rows, v.order, now.getTime());
    if (dup) return { ok: true, duplicate: true, orderNo: dup, order: v.order };
    var orderNo = makeOrderNo_(now, last, 'Asia/Taipei');   // last = 表頭 + 既有筆數 → 第 n 筆
    sh.appendRow(orderToRow_(orderNo, now, v.order));
    sh.getRange(sh.getLastRow(), 16, 1, 2).insertCheckboxes();
    var ln = ss.getSheetByName(SHEET_LINES);
    var start = ln.getLastRow() + 1;
    var lineRows = orderToLineRows_(orderNo, now, v.order, start);
    ln.getRange(start, 1, lineRows.length, LINE_HEADERS.length).setValues(lineRows);
    return { ok: true, orderNo: orderNo, order: v.order };
  } finally {
    lock.releaseLock();
  }
}

function getSellers_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET_SELLERS);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues()
    .filter(function (r) { return String(r[0]).trim(); })
    .map(function (r) { return { name: String(r[0]).trim(), booth: String(r[1]).trim(), mail: r[4] === true }; });   // E 欄「開放郵寄」打勾才有郵寄選項
}

function getProducts_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET_PRODUCTS);
  if (!sh || sh.getLastRow() < 2) return [];
  return rowsToProducts_(sh.getRange(2, 1, sh.getLastRow() - 1, PRODUCT_HEADERS.length).getValues());
}

/* ---------- 初始化（在編輯器執行一次） ---------- */

function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('Asia/Taipei');
  var head = function (sh, arr) {
    sh.getRange(1, 1, 1, arr.length).setValues([arr]).setFontWeight('bold').setBackground('#f3e6d3');
    sh.setFrozenRows(1);
  };
  var list = function (vals) { return SpreadsheetApp.newDataValidation().requireValueInList(vals, true).build(); };

  var o = ss.getSheetByName(SHEET_ORDERS) || ss.insertSheet(SHEET_ORDERS);
  if (o.getLastRow() === 0) {
    head(o, HEADERS);
    o.getRange('B2:B').setNumberFormat('m/d HH:mm');
    o.getRange('D2:D').setNumberFormat('@');
    o.getRange('N2:N').setDataValidation(list(['有效', '取消']));
    o.getRange('O2:O').setDataValidation(list(['未收', '已收']));
    o.setColumnWidth(8, 320);
  }

  var ln = ss.getSheetByName(SHEET_LINES) || ss.insertSheet(SHEET_LINES);
  if (ln.getLastRow() === 0) {
    head(ln, LINE_HEADERS);
    ln.getRange('B2:B').setNumberFormat('m/d HH:mm');
  }

  var p = ss.getSheetByName(SHEET_PRODUCTS) || ss.insertSheet(SHEET_PRODUCTS);
  if (p.getLastRow() === 0) {
    head(p, PRODUCT_HEADERS);
    var items = [
      ['A01', '第一攤', '豆乾', '十二籃手工豆乾', '原味', 100, '包', '上架', '手工・100% 全素・真空包裝'],
      ['A02', '第一攤', '豆乾', '十二籃手工豆乾', '辣味', 100, '包', '上架', '手工・100% 全素・真空包裝'],
      ['A11', '第一攤', '永生花', '永生花', '手掌大小花束', 450, '束', '上架', '手作，約需 3 天製作（品項價格暫定）'],
      ['A12', '第一攤', '永生花', '永生花', '受洗花束', 850, '束', '上架', '手作，約需 3 天製作（品項價格暫定）'],
      ['A21', '第一攤', '肉桂捲', '十二籃手工肉桂捲', '一盒 3 個', 200, '盒', '上架', '（品項價格暫定）'],
      ['B01', '第二攤', '咖啡', '希望種子濾掛咖啡禮盒', '', '', '盒', '即將開放', '品項與價格確認後開放'],
      ['B11', '第二攤', '法柏', '法鉑商品', '', '', '份', '即將開放', '品項與價格確認後開放'],
      ['C01', '第三攤', '蛋捲', '手工蛋捲', '原味', 200, '份', '即將開放', '待第三攤確認後開放'],
      ['C02', '第三攤', '蛋捲', '手工蛋捲', '肉鬆', 200, '份', '即將開放', '待第三攤確認後開放'],
      ['C03', '第三攤', '蛋捲', '手工蛋捲', '可可', 200, '份', '即將開放', '待第三攤確認後開放'],
      ['C04', '第三攤', '蛋捲', '手工蛋捲', '咖啡', 200, '份', '即將開放', '待第三攤確認後開放'],
      ['C05', '第三攤', '蛋捲', '手工蛋捲', '抹茶', 200, '份', '即將開放', '待第三攤確認後開放'],
      ['C11', '第三攤', '海苔', '嚴選海苔', '椒鹽（胡椒辣）', 100, '份', '即將開放', '待第三攤確認後開放'],
      ['C12', '第三攤', '海苔', '嚴選海苔', '香酥（原味）', 100, '份', '即將開放', '待第三攤確認後開放']
    ];
    p.getRange(2, 1, items.length, items[0].length).setValues(items);
    p.getRange('B2:B').setDataValidation(list(CONFIG.BOOTHS.map(function (b) { return b.key; })));
    p.getRange('H2:H').setDataValidation(list(['上架', '即將開放', '下架']));
    p.getRange('K1').setValue('怎麼改：直接改這張表，存檔後重新整理訂購頁就生效。\n' +
      '・狀態「上架」且有售價 → 可以訂；「即將開放」→ 看得到但不能訂；「下架」→ 不顯示。\n' +
      '・同一個品名的多種口味，各佔一列（品名要打得一模一樣）。\n' +
      '・商品代碼不要重複，已經有人訂過的代碼不要改也不要刪列，要停賣請改「下架」。\n' +
      '・列的順序就是頁面上的順序。');
    p.setColumnWidth(4, 180); p.setColumnWidth(9, 280); p.setColumnWidth(11, 520);
    p.getRange('K1').setWrap(true).setVerticalAlignment('top');
  }

  var s = ss.getSheetByName(SHEET_SELLERS) || ss.insertSheet(SHEET_SELLERS);
  if (s.getLastRow() === 0) {
    head(s, ['姓名', '所屬攤位', '專屬預購連結（轉發給親友用）']);
    var people = [['溫國政', '第一攤'], ['李玉雯', '第一攤'], ['李益芬', '第一攤'], ['呂衣綵', '第一攤'],
      ['房惠純', '第一攤'], ['吳雨儂', '第一攤'], ['王傳霞', '第一攤'], ['楊雯祺', '第一攤'],
      ['周淑芬', '第二攤'], ['陳麗如', '第二攤'], ['陳湘盈', '第三攤'], ['江貞儀', '第三攤']];
    s.getRange(2, 1, people.length, 2).setValues(people);
    s.getRange('C2').setFormula('=ARRAYFORMULA(IF(A2:A="","",IF(' + SHEET_SETTINGS + '!B1="","（請先在「設定」貼上網頁網址）",' +
      SHEET_SETTINGS + '!B1&"?s="&ENCODEURL(A2:A))))');
  }

  var c = ss.getSheetByName(SHEET_SETTINGS) || ss.insertSheet(SHEET_SETTINGS);
  if (c.getLastRow() === 0) {
    c.getRange('A1:B6').setValues([
      ['網頁應用程式網址（/exec 結尾）', ''],
      ['第一攤 DM 用連結', '=IF(B1="","",B1&"?b=1")'],
      ['第二攤 DM 用連結', '=IF(B1="","",B1&"?b=2")'],
      ['第三攤 DM 用連結', '=IF(B1="","",B1&"?b=3")'],
      ['分享短網址', ''],
      ['說明', '改商品與價格 →「商品」分頁；新增同學 →「同學名單」加一列；改截止時間 → 擴充功能 → Apps Script 的 CONFIG。']]);
    c.setColumnWidth(1, 240); c.setColumnWidth(2, 620);
  }

  var st = ss.getSheetByName(SHEET_STATS) || ss.insertSheet(SHEET_STATS);
  if (st.getLastRow() === 0) {
    var L = "'" + SHEET_LINES + "'!A2:M";
    st.getRange('A1').setValue('① 各商品數量（向廠商下單用）');
    st.getRange('A2').setFormula('=IFERROR(QUERY(' + L + ',"select E, G, H, sum(J), sum(K) where L=\'有效\' group by E, G, H ' +
      'label E \'負責攤位\', G \'品名\', H \'規格\', sum(J) \'數量\', sum(K) \'金額\'",0),"尚無訂單")');
    st.getRange('G1').setValue('② 各攤商品金額（利潤歸負責攤位）');
    st.getRange('G2').setFormula('=IFERROR(QUERY(' + L + ',"select E, sum(J), sum(K) where L=\'有效\' group by E ' +
      'label E \'負責攤位\', sum(J) \'件數\', sum(K) \'金額\'",0),"尚無訂單")');
    st.getRange('K1').setValue('③ 各同學經手金額 × 應交給哪一攤（結算用）');
    st.getRange('K2').setFormula('=IFERROR(QUERY(' + L + ',"select C, sum(K) where L=\'有效\' group by C pivot E label C \'介紹同學\'",0),"尚無訂單")');
    st.getRange('P1').setValue('④ 其中已收款的部分');
    st.getRange('P2').setFormula('=IFERROR(QUERY(' + L + ',"select C, sum(K) where L=\'有效\' and M=\'已收\' group by C pivot E label C \'介紹同學\'",0),"尚無已收款訂單")');
    st.getRange('A1:P1').setFontWeight('bold');
    st.setFrozenRows(1);
  }
  ['工作表1', 'Sheet1'].forEach(function (n) {
    var def = ss.getSheetByName(n);
    if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
  });
}
