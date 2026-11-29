/* =====================================================================
 * 操作說明動態變數（2026/11/21 優化版）
 *  - 三層優先序（改 Google 試算表即全站自動連動，含四區操作說明與圖解簡報）：
 *      1. 「操作說明設定」分頁（選配，可跑 setupGuideConfig() 一鍵建立，
 *         支援自訂：系統統籌、預購截止日、利潤繳交期限，及各攤組長／財務／
 *         收款方式／收款說明／廠商窗口／截單日）
 *      2. 既有試算表分頁自動推導（攤位財務、攤位管理、廠商、商品對照、通知設定）
 *      3. 安全預設值防呆（欄位空白時退回預設值，絕不出現空白或 undefined）
 *  - 內建 5 分鐘快取（ScriptCache）；前端傳 nocache:true 或後台儲存設定時自動清除。
 * ===================================================================== */

var SHEET_GUIDE_CFG = '操作說明設定';
var GUIDE_CFG_HEADERS = ['項目', '攤位', '值', '說明'];
var GUIDE_CACHE_KEY = 'guide_vars_v2';
var GUIDE_CACHE_SEC = 300;

var GUIDE_COORDINATOR_DEFAULT = '溫國政';
var GUIDE_DEADLINE_DEFAULT = '2026-12-13';
var GUIDE_SETTLE_DEADLINE_DEFAULT = '待公告';

var GUIDE_FALLBACK_STALLS = {
  s1: {
    booth: '第一攤', name: '吃心絕對', title: '第一攤 吃心絕對',
    finance: '吳雨儂', finMode: '利潤', finNote: '成本於取貨時交廠商窗口，利潤交財務',
    leads: '溫國政、李玉雯', vendors: '十二籃（王傳霞）', cutoffDate: ''
  },
  s2: {
    booth: '第二攤', name: '天父的暖暖包', title: '第二攤 天父的暖暖包',
    finance: '林筱雯', finMode: '全額', finNote: '款項全額交林筱雯',
    leads: '周淑芬、陳麗如', vendors: '永生花＋苔球（周淑芬）、希望種子咖啡（周淑芬）、法鉑（周淑芬）', cutoffDate: ''
  },
  s3: {
    booth: '第三攤', name: '啵啵 快樂製造所', title: '第三攤 啵啵 快樂製造所',
    finance: '翁玲芝', finMode: '待定', finNote: '交全額或交利潤待確認',
    leads: '江貞儀、陳湘盈', vendors: '蛋捲（馮惠英）、海苔（江貞儀）', cutoffDate: ''
  }
};

/** 讀取「通知設定」分頁的 key-value（同時支援 預購截止日、系統統籌、利潤繳交期限） */
function readNotifyExtras_() {
  var out = {};
  try {
    var rows = readTable_(codeSs_().getSheetByName(SHEET_SET), 3);
    for (var i = 0; i < rows.length; i++) {
      var k = String(rows[i][0] || '').trim();
      if (!k) continue;
      var raw = rows[i][1];
      var val = (raw instanceof Date) ? dateKey_(raw) : String(raw == null ? '' : raw).trim();
      if (val) out[k] = val;
    }
  } catch (e) {}
  return out;
}

/** 讀取選配的「操作說明設定」分頁（若尚未建立則回傳空物件，完全不報錯） */
function readGuideConfigSheet_() {
  var out = { global: {}, stalls: { s1: {}, s2: {}, s3: {} } };
  try {
    var sh = codeSs_().getSheetByName(SHEET_GUIDE_CFG);
    if (!sh) return out;
    var rows = readTableN_(sh, 4);
    var stallAlias = { 's1': 's1', '第一攤': 's1', 's2': 's2', '第二攤': 's2', 's3': 's3', '第三攤': 's3' };
    var keyMap = {
      '系統統籌': 'coordinator', '統籌': 'coordinator',
      '預購截止日': 'deadline', '截止日': 'deadline',
      '利潤繳交期限': 'settleDeadline', '繳交期限': 'settleDeadline',
      '財務': 'finance', '出納': 'finance',
      '收款方式': 'finMode',
      '收款說明': 'finNote', '說明': 'finNote',
      '組長': 'leads', '負責人': 'leads',
      '廠商窗口': 'vendors',
      '截單日': 'cutoffDate', '各攤截單日': 'cutoffDate'
    };
    rows.forEach(function (r) {
      var item = String(r[0] || '').trim();
      var stRaw = String(r[1] || '').trim();
      var val = (r[2] instanceof Date) ? dateKey_(r[2]) : String(r[2] == null ? '' : r[2]).trim();
      if (!item || !val) return;
      var field = keyMap[item];
      if (!field) return;
      var sk = stallAlias[stRaw];
      if (sk && out.stalls[sk]) out.stalls[sk][field] = val;
      else out.global[field] = val;
    });
  } catch (e) {}
  return out;
}

/** 清除操作說明快取（後台儲存權限／廠商／設定時呼叫，確保改完立刻生效） */
function clearGuideVarsCache_() {
  try { CacheService.getScriptCache().remove(GUIDE_CACHE_KEY); } catch (e) {}
}

/** 彙整三攤動態變數，供前端 guide_ui.js 與 tutorial.html 即時替換 {{變數}} */
function buildGuideVars_(ctx, fin, noCache) {
  var cache = null;
  if (!noCache && !ctx && !fin) {
    try {
      cache = CacheService.getScriptCache();
      var hit = cache.get(GUIDE_CACHE_KEY);
      if (hit) return JSON.parse(hit);
    } catch (e) {}
  }

  try { ctx = ctx || loadCtx_(); } catch (e) { ctx = { booths: [], vendors: [], prod: {}, map: {} }; }
  try { fin = fin || readFin_(); } catch (e) { fin = {}; }
  // 第一次執行時自動建立「操作說明設定」分頁（免手動進 Apps Script 編輯器點執行）
  try { ensureGuideConfigSheet_(); } catch (e) {}
  var extras = readNotifyExtras_();
  var cfg = readGuideConfigSheet_();

  var ownerOf = {};
  (ctx.vendors || []).forEach(function (v) { if (v.name) ownerOf[v.name] = v.owner || ''; });

  var deadline = cfg.global.deadline || extras[SET_DEADLINE] || extras['預購截止日'] || GUIDE_DEADLINE_DEFAULT;
  var coordinator = cfg.global.coordinator || extras['系統統籌'] || GUIDE_COORDINATOR_DEFAULT;
  var settleDeadline = cfg.global.settleDeadline || extras['利潤繳交期限'] || GUIDE_SETTLE_DEADLINE_DEFAULT;

  var stalls = {};
  SOURCES.forEach(function (src) {
    var k = src.key;
    var fb = GUIDE_FALLBACK_STALLS[k] || {};
    var f = fin[k] || {};
    var sc = (cfg.stalls && cfg.stalls[k]) || {};

    var financeName = sc.finance || String(f.finance || '').trim() || fb.finance || '本組財務';
    var finMode = sc.finMode || String(f.mode || '').trim() || fb.finMode || '待定';
    var finNote = sc.finNote || String(f.note || '').trim() || fb.finNote || '款項繳交方式請依本組公告辦理';

    // 從「攤位管理」推導組長／負責人（edit 優先，其次非純財務的 view）
    var boothRows = (ctx.booths || []).filter(function (b) { return b.booth === k; });
    var editors = boothRows.filter(function (b) { return b.role === 'edit'; }).map(function (b) { return b.name; });
    var viewers = boothRows.filter(function (b) { return b.role !== 'edit' && b.name !== financeName; }).map(function (b) { return b.name; });
    var leadList = editors.concat(viewers).filter(function (n, idx, arr) { return n && arr.indexOf(n) === idx; });
    var leads = sc.leads || (leadList.length ? leadList.join('、') : (fb.leads || '本組組長'));

    // 從「商品對照」＋「廠商」推導本組接洽廠商與負責人
    var vSeen = {}, vList = [];
    Object.keys(ctx.prod || {}).forEach(function (pk) {
      if ((ctx.prod[pk] || {}).booth !== k) return;
      var vn = (ctx.map || {})[pk];
      if (!vn || vSeen[vn]) return;
      vSeen[vn] = true;
      vList.push(ownerOf[vn] ? (vn + '（' + ownerOf[vn] + '）') : vn);
    });
    var vendors = sc.vendors || (vList.length ? vList.join('、') : (fb.vendors || '本組廠商窗口'));
    var cutoffDate = sc.cutoffDate || fb.cutoffDate || deadline;

    stalls[k] = {
      key: k,
      booth: src.booth || fb.booth || '',
      name: src.name || fb.name || '',
      title: (BOOTH_TITLE && BOOTH_TITLE[k]) || fb.title || (src.booth + ' ' + src.name),
      finance: financeName,
      finMode: finMode,
      finNote: finNote,
      leads: leads,
      vendors: vendors,
      cutoffDate: cutoffDate
    };
  });

  var result = {
    coordinator: coordinator,
    deadline: deadline,
    settleDeadline: settleDeadline,
    stalls: stalls,
    updatedAt: Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm')
  };

  try {
    (cache || CacheService.getScriptCache()).put(GUIDE_CACHE_KEY, JSON.stringify(result), GUIDE_CACHE_SEC);
  } catch (e) {}
  return result;
}

/** 自動確保「操作說明設定」分頁存在（已存在時立即返回，僅首次建立一次） */
function ensureGuideConfigSheet_() {
  var ss = codeSs_();
  if (ss.getSheetByName(SHEET_GUIDE_CFG)) return false;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try {
    if (ss.getSheetByName(SHEET_GUIDE_CFG)) return false;
    var defaults = [
      ['系統統籌', '全班', GUIDE_COORDINATOR_DEFAULT, '忘記通關碼、取消訂單聯絡窗口'],
      ['預購截止日', '全班', GUIDE_DEADLINE_DEFAULT, '全班預購截止日（各攤有獨立截單日時可填下方）'],
      ['利潤繳交期限', '全班', GUIDE_SETTLE_DEADLINE_DEFAULT, '定案後改成日期（如 2026-12-16），各頁會自動更新'],
      ['組長', 's1', '', '留空＝自動從「攤位管理」讀取；填寫則以此欄為準'],
      ['財務', 's1', '', '留空＝自動從「攤位財務」讀取；填寫則以此欄為準'],
      ['截單日', 's1', '', '留空＝沿用全班預購截止日'],
      ['組長', 's2', '', '留空＝自動從「攤位管理」讀取'],
      ['財務', 's2', '', '留空＝自動從「攤位財務」讀取'],
      ['截單日', 's2', '', '留空＝沿用全班預購截止日'],
      ['組長', 's3', '', '留空＝自動從「攤位管理」讀取'],
      ['財務', 's3', '', '留空＝自動從「攤位財務」讀取'],
      ['截單日', 's3', '', '留空＝沿用全班預購截止日']
    ];
    getOrMake_(ss, SHEET_GUIDE_CFG, GUIDE_CFG_HEADERS, defaults, [1, 2, 3]);
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * 保留手動呼叫入口（重複執行安全）；實際上部署後首次有人開啟網頁就會自動建好，不需手動執行。
 */
function setupGuideConfig() {
  var created = ensureGuideConfigSheet_();
  clearGuideVarsCache_();
  var msg = created ? '已建立「操作說明設定」分頁！之後改值就會自動連動全站操作說明。' : '「操作說明設定」分頁已存在（未覆蓋），已清除快取。';
  Logger.log(msg);
  return msg;
}
