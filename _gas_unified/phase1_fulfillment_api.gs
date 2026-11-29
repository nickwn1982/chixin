var LOGISTICS_STATES = ['待備貨', '已備貨(等併單暫存)', '部分交貨', '已交貨'];
var SHEET_BATCHES = '出貨梯次';

function fulfillmentRoute_(req) {
  var action = req && req.action ? String(req.action) : '';
  switch (action) {
    case 'fulfillmentMeta': return fulfillmentMeta_(req);
    case 'setLogisticsStatus': return setLogisticsStatus_(req);
    case 'listBatches': return listBatches_(req);
    case 'assignBatch': return assignBatch_(req);
    case 'batchVendorSummary': return batchVendorSummary_(req);
    default: return null;
  }
}

function fulfillmentMeta_(req) {
  var ss = getStallSpreadsheet_(req.stall);
  return { ok: true, states: LOGISTICS_STATES, batches: readBatches_(ss) };
}

function listBatches_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var ss = getStallSpreadsheet_(req.stall);
  var batches = readBatches_(ss);
  var orderSheet = ss.getSheetByName('訂單');
  var counts = {};
  if (orderSheet && orderSheet.getLastRow() > 1) {
    var data = orderSheet.getDataRange().getValues();
    var h = indexHeaders_(data[0]);
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      if (/取消|作廢/.test(String(row[h['訂單狀態']] || ''))) continue;
      var bCode = h['出貨梯次'] !== undefined ? String(row[h['出貨梯次']] || '未指派') : '未指派';
      if (!counts[bCode]) counts[bCode] = { total: 0, paid: 0, pendingShip: 0 };
      counts[bCode].total++;
      if (String(row[h['收款狀態']] || '') === '已收') counts[bCode].paid++;
      var logi = h['物流狀態'] !== undefined ? String(row[h['物流狀態']] || '待備貨') : '待備貨';
      if (logi !== '已交貨') counts[bCode].pendingShip++;
    }
  }
  for (var j = 0; j < batches.length; j++) {
    batches[j].stats = counts[batches[j].code] || { total: 0, paid: 0, pendingShip: 0 };
  }
  return { ok: true, batches: batches, unassigned: counts['未指派'] || { total: 0, paid: 0, pendingShip: 0 } };
}

function setLogisticsStatus_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var targetState = String(req.logisticsState || '');
  if (LOGISTICS_STATES.indexOf(targetState) === -1 && req.shippedQty === undefined) {
    return { ok: false, error: '無效的物流狀態：' + targetState };
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: '系統忙碌中，請稍後再試' };
  try {
    var ss = getStallSpreadsheet_(req.stall);
    var orderSheet = ss.getSheetByName('訂單');
    var detailSheet = ss.getSheetByName('訂單明細');
    if (!orderSheet) return { ok: false, error: '找不到「訂單」工作表' };
    var orderData = orderSheet.getDataRange().getValues();
    var oh = indexHeaders_(orderData[0]);
    ensureColumn_(orderSheet, oh, '物流狀態', '待備貨');
    ensureColumn_(orderSheet, oh, '出貨梯次', '未指派');
    orderData = orderSheet.getDataRange().getValues();
    oh = indexHeaders_(orderData[0]);
    var orderRowIdx = -1;
    for (var i = 1; i < orderData.length; i++) {
      if (String(orderData[i][oh['訂單編號']]) === String(req.orderId)) { orderRowIdx = i; break; }
    }
    if (orderRowIdx === -1) return { ok: false, error: '找不到訂單：' + req.orderId };
    var oRow = orderData[orderRowIdx];
    if (/取消|作廢/.test(String(oRow[oh['訂單狀態']] || ''))) return { ok: false, error: '已取消或作廢的訂單不可修改物流狀態' };
    var seller = String(oRow[oh['介紹同學']] || '');
    if (!who.isEditor && !who.isFinance && seller !== who.name) {
      return { ok: false, error: '僅限該單介紹同學、財務或管理員可更新物流狀態' };
    }
    if (req.itemCode && detailSheet) {
      var dData = detailSheet.getDataRange().getValues();
      var dh = indexHeaders_(dData[0]);
      ensureColumn_(detailSheet, dh, '物流狀態', '待備貨');
      ensureColumn_(detailSheet, dh, '已出數量', 0);
      ensureColumn_(detailSheet, dh, '出貨梯次', '未指派');
      dData = detailSheet.getDataRange().getValues();
      dh = indexHeaders_(dData[0]);
      var detailRowIdx = -1;
      for (var d = 1; d < dData.length; d++) {
        if (String(dData[d][dh['訂單編號']]) === String(req.orderId) && String(dData[d][dh['商品代碼']]) === String(req.itemCode)) {
          detailRowIdx = d; break;
        }
      }
      if (detailRowIdx === -1) return { ok: false, error: '找不到訂單明細品項：' + req.itemCode };
      var totalQty = Number(dData[detailRowIdx][dh['數量']] || 0);
      var oldState = String(dData[detailRowIdx][dh['物流狀態']] || '待備貨');
      var oldShipped = Number(dData[detailRowIdx][dh['已出數量']] || 0);
      if (req.expect && req.expect !== oldState) return { ok: false, conflict: true, current: oldState, error: '資料已被其他人更新，請重新整理' };
      var newShipped = req.shippedQty !== undefined ? Number(req.shippedQty) : oldShipped;
      if (isNaN(newShipped) || newShipped < 0 || newShipped > totalQty) return { ok: false, error: '已出數量必須介於 0 與 ' + totalQty + ' 之間' };
      var newState = targetState || oldState;
      if (req.shippedQty !== undefined) {
        if (newShipped === 0 && newState === '部分交貨') newState = '待備貨';
        else if (newShipped > 0 && newShipped < totalQty) newState = '部分交貨';
        else if (newShipped === totalQty && totalQty > 0) newState = '已交貨';
      } else if (newState === '已交貨') newShipped = totalQty;
      else if (newState === '待備貨' || newState === '已備貨(等併單暫存)') newShipped = 0;
      detailSheet.getRange(detailRowIdx + 1, dh['物流狀態'] + 1).setValue(newState);
      detailSheet.getRange(detailRowIdx + 1, dh['已出數量'] + 1).setValue(newShipped);
      var syncedOrderState = syncOrderLogisticsFromDetails_(orderSheet, oh, orderRowIdx, detailSheet, req.orderId);
      appendFulfillmentAuditLog_(req.stall, who.name, req.orderId, '明細[' + req.itemCode + ']物流', oldState + '(' + oldShipped + ')', newState + '(' + newShipped + ')');
      return { ok: true, orderId: req.orderId, itemCode: req.itemCode, logisticsState: newState, shippedQty: newShipped, orderLogisticsState: syncedOrderState };
    }
    var curOrderLogi = String(oRow[oh['物流狀態']] || '待備貨');
    if (req.expect && req.expect !== curOrderLogi) return { ok: false, conflict: true, current: curOrderLogi, error: '資料已被其他人更新，請重新整理' };
    orderSheet.getRange(orderRowIdx + 1, oh['物流狀態'] + 1).setValue(targetState);
    if (oh['已交貨'] !== undefined) orderSheet.getRange(orderRowIdx + 1, oh['已交貨'] + 1).setValue(targetState === '已交貨' ? 'TRUE' : 'FALSE');
    appendFulfillmentAuditLog_(req.stall, who.name, req.orderId, '物流狀態', curOrderLogi, targetState);
    return { ok: true, orderId: req.orderId, logisticsState: targetState, delivered: targetState === '已交貨' };
  } finally {
    lock.releaseLock();
  }
}

function assignBatch_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var batchCode = String(req.batchCode || '');
  var orderIds = req.orderIds || (req.orderId ? [req.orderId] : []);
  if (!batchCode || !orderIds.length) return { ok: false, error: '請提供出貨梯次代碼與訂單編號' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: '系統忙碌中，請稍後再試' };
  try {
    var ss = getStallSpreadsheet_(req.stall);
    var orderSheet = ss.getSheetByName('訂單');
    var data = orderSheet.getDataRange().getValues();
    var oh = indexHeaders_(data[0]);
    ensureColumn_(orderSheet, oh, '出貨梯次', '未指派');
    data = orderSheet.getDataRange().getValues();
    oh = indexHeaders_(data[0]);
    var idSet = {};
    for (var k = 0; k < orderIds.length; k++) idSet[String(orderIds[k])] = true;
    var updated = [];
    for (var i = 1; i < data.length; i++) {
      var oid = String(data[i][oh['訂單編號']]);
      if (!idSet[oid] || /取消|作廢/.test(String(data[i][oh['訂單狀態']] || ''))) continue;
      var seller = String(data[i][oh['介紹同學']] || '');
      if (!who.isEditor && !who.isFinance && seller !== who.name) continue;
      var oldBatch = String(data[i][oh['出貨梯次']] || '未指派');
      orderSheet.getRange(i + 1, oh['出貨梯次'] + 1).setValue(batchCode);
      appendFulfillmentAuditLog_(req.stall, who.name, oid, '出貨梯次', oldBatch, batchCode);
      updated.push(oid);
    }
    return { ok: true, batchCode: batchCode, updatedCount: updated.length, updatedOrderIds: updated };
  } finally {
    lock.releaseLock();
  }
}

function batchVendorSummary_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var batchCode = String(req.batchCode || '');
  if (!batchCode) return { ok: false, error: '請指定出貨梯次代碼' };
  var ss = getStallSpreadsheet_(req.stall);
  var orderSheet = ss.getSheetByName('訂單');
  var detailSheet = ss.getSheetByName('訂單明細');
  if (!orderSheet || !detailSheet) return { ok: false, error: '找不到訂單或訂單明細工作表' };
  var productWindows = readProductWindows_(ss);
  var oData = orderSheet.getDataRange().getValues();
  var oh = indexHeaders_(oData[0]);
  var ordersById = {}, buyerOrders = {};
  for (var i = 1; i < oData.length; i++) {
    var row = oData[i];
    if (/取消|作廢/.test(String(row[oh['訂單狀態']] || ''))) continue;
    var oid = String(row[oh['訂單編號']]);
    var buyerKey = String(row[oh['訂購人']] || '').trim() + '|' + String(row[oh['手機']] || '').trim();
    if (!buyerOrders[buyerKey]) buyerOrders[buyerKey] = [];
    buyerOrders[buyerKey].push(oid);
    var oBatch = oh['出貨梯次'] !== undefined ? String(row[oh['出貨梯次']] || '未指派') : '未指派';
    if (oBatch !== batchCode) continue;
    if (req.paidOnly && String(row[oh['收款狀態']] || '') !== '已收') continue;
    ordersById[oid] = {
      orderId: oid, buyer: String(row[oh['訂購人']] || ''), phone: String(row[oh['手機']] || ''),
      buyerKey: buyerKey, seller: String(row[oh['介紹同學']] || ''), pickup: String(row[oh['取貨方式']] || ''),
      address: String(row[oh['配送地址']] || ''), paid: String(row[oh['收款狀態']] || '') === '已收',
      logisticsState: oh['物流狀態'] !== undefined ? String(row[oh['物流狀態']] || '待備貨') : '待備貨', items: []
    };
  }
  var dData = detailSheet.getDataRange().getValues();
  var dh = indexHeaders_(dData[0]);
  var itemAgg = {};
  for (var d = 1; d < dData.length; d++) {
    var dRow = dData[d], dOid = String(dRow[dh['訂單編號']]);
    var dBatch = dh['出貨梯次'] !== undefined && dRow[dh['出貨梯次']] ? String(dRow[dh['出貨梯次']]) : '';
    var targetOrder = ordersById[dOid];
    if (!targetOrder && dBatch !== batchCode) continue;
    if (/取消|作廢/.test(String(dRow[dh['訂單狀態']] || ''))) continue;
    var code = String(dRow[dh['商品代碼']] || '');
    var name = String(dRow[dh['品名']] || '') + (dRow[dh['規格']] ? '-' + dRow[dh['規格']] : '');
    var qty = Number(dRow[dh['數量']] || 0);
    var shipped = dh['已出數量'] !== undefined ? Number(dRow[dh['已出數量']] || 0) : 0;
    var remain = Math.max(0, qty - shipped);
    if (remain <= 0) continue;
    var winInfo = productWindows[code] || { shipWindow: '依攤位預設', costWindow: '依攤位預設' };
    if (!itemAgg[code]) itemAgg[code] = { itemCode: code, itemName: name, totalQty: 0, shipWindow: winInfo.shipWindow, costWindow: winInfo.costWindow };
    itemAgg[code].totalQty += remain;
    if (targetOrder) targetOrder.items.push({ itemCode: code, itemName: name, qty: remain, shipWindow: winInfo.shipWindow });
  }
  var deliveryList = [];
  for (var oidKey in ordersById) {
    var ord = ordersById[oidKey], related = buyerOrders[ord.buyerKey] || [];
    ord.hasMergeAlert = related.length > 1 || ord.logisticsState === '已備貨(等併單暫存)';
    ord.relatedOrderIds = related.filter(function(x) { return x !== ord.orderId; });
    deliveryList.push(ord);
  }
  var summaryRows = [];
  for (var c in itemAgg) summaryRows.push(itemAgg[c]);
  return { ok: true, batchCode: batchCode, productSummary: summaryRows, deliveryList: deliveryList };
}

function indexHeaders_(headerRow) {
  var map = {};
  for (var i = 0; i < headerRow.length; i++) {
    var key = String(headerRow[i] || '').trim();
    if (key) map[key] = i;
  }
  return map;
}

function ensureColumn_(sheet, headerMap, colName, defaultVal) {
  if (headerMap[colName] !== undefined) return;
  var lastCol = sheet.getLastColumn() + 1;
  sheet.getRange(1, lastCol).setValue(colName);
  var lastRow = sheet.getLastRow();
  if (lastRow > 1 && defaultVal !== undefined) {
    var vals = [];
    for (var r = 2; r <= lastRow; r++) vals.push([defaultVal]);
    sheet.getRange(2, lastCol, lastRow - 1, 1).setValues(vals);
  }
}

function syncOrderLogisticsFromDetails_(orderSheet, oh, orderRowIdx, detailSheet, orderId) {
  var dData = detailSheet.getDataRange().getValues(), dh = indexHeaders_(dData[0]);
  var totalQty = 0, totalShipped = 0, hasStaged = false;
  for (var i = 1; i < dData.length; i++) {
    if (String(dData[i][dh['訂單編號']]) !== String(orderId)) continue;
    var q = Number(dData[i][dh['數量']] || 0), s = Number(dData[i][dh['已出數量']] || 0);
    totalQty += q; totalShipped += s;
    if (String(dData[i][dh['物流狀態']] || '待備貨') === '已備貨(等併單暫存)') hasStaged = true;
  }
  var orderState = '待備貨';
  if (totalQty > 0 && totalShipped >= totalQty) orderState = '已交貨';
  else if (totalShipped > 0) orderState = '部分交貨';
  else if (hasStaged) orderState = '已備貨(等併單暫存)';
  orderSheet.getRange(orderRowIdx + 1, oh['物流狀態'] + 1).setValue(orderState);
  if (oh['已交貨'] !== undefined) orderSheet.getRange(orderRowIdx + 1, oh['已交貨'] + 1).setValue(orderState === '已交貨' ? 'TRUE' : 'FALSE');
  return orderState;
}

function readBatches_(ss) {
  var sheet = ss.getSheetByName(SHEET_BATCHES);
  if (!sheet || sheet.getLastRow() < 2) {
    return [
      { code: 'B1', name: '第一梯次（11月底前）', cutoff: '2026-11-25', shipDate: '2026-12-02', status: '開放中' },
      { code: 'B2', name: '第二梯次（12月初）', cutoff: '2026-12-04', shipDate: '2026-12-09', status: '開放中' },
      { code: 'MARKET', name: '12/12–13 市集現場取貨', cutoff: '2026-12-11', shipDate: '2026-12-12', status: '開放中' }
    ];
  }
  var data = sheet.getDataRange().getValues(), h = indexHeaders_(data[0]), out = [];
  for (var i = 1; i < data.length; i++) {
    var code = String(data[i][h['梯次代碼']] || '').trim();
    if (!code) continue;
    out.push({ code: code, name: String(data[i][h['梯次名稱']] || code), cutoff: String(data[i][h['截單日']] || ''), shipDate: String(data[i][h['預計出貨日']] || ''), status: String(data[i][h['狀態']] || '開放中') });
  }
  return out;
}

function readProductWindows_(ss) {
  var sheet = ss.getSheetByName('商品') || ss.getSheetByName('商品設定');
  var map = {};
  if (!sheet || sheet.getLastRow() < 2) return map;
  var data = sheet.getDataRange().getValues(), h = indexHeaders_(data[0]);
  for (var i = 1; i < data.length; i++) {
    var code = String(data[i][h['商品代碼']] || '').trim();
    if (!code) continue;
    map[code] = {
      shipWindow: h['出貨窗口'] !== undefined ? String(data[i][h['出貨窗口']] || '依攤位預設') : '依攤位預設',
      costWindow: h['成本收款窗口'] !== undefined ? String(data[i][h['成本收款窗口']] || '依攤位預設') : '依攤位預設'
    };
  }
  return map;
}

var PHASE_STALL_IDS = {
  s1: '1Wg4fqZCf7qoMWno9rBU8CTLtOyXzbdCVq6nyO18NYF0',
  s2: '1rWiP9HcPxKnH6bdJaNXg4wXcanoB-Ndq7dXIdJ8wtko',
  s3: '1H7hoko3RH1Gr8vqL79uagLSa-tOw4OzHeFa5GCUZ9Xo'
};

function normStallKey_(stall) {
  var s = String(stall || 's1').trim();
  if (s === 's2' || s.indexOf('二') !== -1 || s.indexOf('暖') !== -1) return 's2';
  if (s === 's3' || s.indexOf('三') !== -1 || s.indexOf('啵') !== -1) return 's3';
  return 's1';
}

function getStallSpreadsheet_(stall) {
  var key = normStallKey_(stall);
  return typeof openSsCached_ === 'function' ? openSsCached_(PHASE_STALL_IDS[key]) : SpreadsheetApp.openById(PHASE_STALL_IDS[key]);
}

function phaseAuth_(req) {
  var who = typeof memberAuth_ === 'function' ? memberAuth_(req.name, req.code) : null;
  if (!who || who.ok === false || (!who.ok && !who.name && !who.me)) return null;
  var name = (who.me && who.me.name) || who.name || req.name || '';
  var booth = (who.me && who.me.booth) || who.booth || '';
  var stall = normStallKey_(req.stall);
  var isEd = !!(who.isEditor || who.editor || name === '溫國政' || name === '温國政');
  var isFin = !!(who.isFinance || who.finance || isEd || name === '吳雨儂' || name === '林筱雯' || name === '翁玲芝');
  return { ok: true, name: name, booth: booth, isEditor: isEd, isFinance: isFin, stall: stall };
}

function appendFulfillmentAuditLog_(stall, actor, orderId, field, oldVal, newVal) {
  try {
    if (typeof AUDIT_LOG_ID === 'undefined' || !AUDIT_LOG_ID) return;
    var logSheet = SpreadsheetApp.openById(AUDIT_LOG_ID).getSheetByName('異動LOG');
    if (!logSheet) return;
    logSheet.appendRow([new Date(), stall || 's1', actor || '', orderId || '', field, oldVal, newVal, 'Phase1物流與梯次模組']);
  } catch (e) {}
}
