/* =====================================================================
 * 效能優化與短時快取層（2026/11/21 新增）
 *  - 單次執行內（In-memory）：重複呼叫 openById / loadCtx / readFin 只開一次表。
 *  - 跨請求（ScriptCache）：訂單 45 秒、設定／名單／商品 60 秒快取（自動分片防 100KB 上限）。
 *  - 任何寫入操作（改狀態、結算、後台儲存、梯次／異常更新）皆即時清除快取。
 *  - 前端按「重新整理」帶 fresh:true 時強制略過快取，確保取得最新試算表資料。
 * ===================================================================== */

var PERF_TTL_ORDERS = 45;
var PERF_TTL_META = 60;
var PERF_CHUNK_SIZE = 80000;

var _SS_MEM = {};
var _REQ_MEM = {};

/** 單次請求內快取 SpreadsheetApp.openById，避免重複開啟同一份試算表 */
function openSsCached_(id) {
  if (!_SS_MEM[id]) _SS_MEM[id] = SpreadsheetApp.openById(id);
  return _SS_MEM[id];
}

function cachePutLarge_(key, obj, ttl) {
  try {
    var s = JSON.stringify(obj);
    var cache = CacheService.getScriptCache();
    if (s.length <= PERF_CHUNK_SIZE) {
      cache.put(key, JSON.stringify({ n: 0, d: s }), ttl);
      return;
    }
    var n = Math.ceil(s.length / PERF_CHUNK_SIZE);
    if (n > 8) return; // 超過 640KB 不硬塞快取，安全退回直讀
    var map = {};
    for (var i = 0; i < n; i++) map[key + '_c' + i] = s.slice(i * PERF_CHUNK_SIZE, (i + 1) * PERF_CHUNK_SIZE);
    map[key] = JSON.stringify({ n: n });
    cache.putAll(map, ttl);
  } catch (e) {}
}

function cacheGetLarge_(key) {
  try {
    var cache = CacheService.getScriptCache();
    var metaStr = cache.get(key);
    if (!metaStr) return null;
    var meta = JSON.parse(metaStr);
    if (meta.n === 0) return JSON.parse(meta.d);
    var keys = [];
    for (var i = 0; i < meta.n; i++) keys.push(key + '_c' + i);
    var got = cache.getAll(keys);
    var full = '';
    for (var j = 0; j < meta.n; j++) {
      if (got[keys[j]] == null) return null;
      full += got[keys[j]];
    }
    return JSON.parse(full);
  } catch (e) {
    return null;
  }
}

function cacheDelLarge_(key) {
  try {
    var cache = CacheService.getScriptCache();
    var keys = [key];
    for (var i = 0; i < 8; i++) keys.push(key + '_c' + i);
    cache.removeAll(keys);
  } catch (e) {}
}

/** 清除所有效能快取（寫入資料後呼叫） */
function invalidatePerfCache_(scope) {
  _REQ_MEM = {};
  if (!scope || scope === 'all' || scope === 'orders') {
    cacheDelLarge_('pf_orders_v1');
  }
  if (!scope || scope === 'all' || scope === 'meta') {
    cacheDelLarge_('pf_ctx_v1');
    cacheDelLarge_('pf_members_v1');
    cacheDelLarge_('pf_products_v1');
    cacheDelLarge_('pf_fin_v1');
    if (typeof clearGuideVarsCache_ === 'function') clearGuideVarsCache_();
  }
}

/** 快取版：讀取全部三攤訂單與明細 */
function readAllOrdersCached_(noCache) {
  if (!noCache && _REQ_MEM.orders) return _REQ_MEM.orders;
  if (!noCache) {
    var hit = cacheGetLarge_('pf_orders_v1');
    if (hit) { _REQ_MEM.orders = hit; return hit; }
  }
  var data = readAllOrders_();
  _REQ_MEM.orders = data;
  cachePutLarge_('pf_orders_v1', data, PERF_TTL_ORDERS);
  return data;
}

/** 快取版：讀取同學名單與通關碼 */
function listMembersCached_(noCache) {
  if (!noCache && _REQ_MEM.members) return _REQ_MEM.members;
  if (!noCache) {
    var hit = cacheGetLarge_('pf_members_v1');
    if (hit) { _REQ_MEM.members = hit; return hit; }
  }
  var data = listMembers_();
  _REQ_MEM.members = data;
  cachePutLarge_('pf_members_v1', data, PERF_TTL_META);
  return data;
}

/** 快取版：讀取系統設定（廠商、通知、商品對照、攤位管理） */
function loadCtxCached_(noCache) {
  if (!noCache && _REQ_MEM.ctx) return _REQ_MEM.ctx;
  if (!noCache) {
    var hit = cacheGetLarge_('pf_ctx_v1');
    if (hit) { _REQ_MEM.ctx = hit; return hit; }
  }
  var data = loadCtx_();
  _REQ_MEM.ctx = data;
  cachePutLarge_('pf_ctx_v1', data, PERF_TTL_META);
  return data;
}

/** 快取版：讀取攤位財務設定 */
function readFinCached_(noCache) {
  if (!noCache && _REQ_MEM.fin) return _REQ_MEM.fin;
  if (!noCache) {
    var hit = cacheGetLarge_('pf_fin_v1');
    if (hit) { _REQ_MEM.fin = hit; return hit; }
  }
  var data = readFin_();
  _REQ_MEM.fin = data;
  cachePutLarge_('pf_fin_v1', data, PERF_TTL_META);
  return data;
}

/** 快取版：讀取三攤商品清單 */
function readProductsCached_(noCache) {
  if (!noCache && _REQ_MEM.products) return _REQ_MEM.products;
  if (!noCache) {
    var hit = cacheGetLarge_('pf_products_v1');
    if (hit) { _REQ_MEM.products = hit; return hit; }
  }
  var data = readProducts_();
  _REQ_MEM.products = data;
  cachePutLarge_('pf_products_v1', data, PERF_TTL_META);
  return data;
}
