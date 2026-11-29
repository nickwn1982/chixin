var ISSUE_STATES = ['正常', '申請取消', '金額/內容異常', '已覆核處理'];

function reconcileRoute_(req) {
  var action = req && req.action ? String(req.action) : '';
  switch (action) {
    case 'orderSplitGuide': return orderSplitGuide_(req);
    case 'financeReconcileView': return financeReconcileView_(req);
    case 'flagOrderIssue': return flagOrderIssue_(req);
    case 'listFlaggedOrders': return listFlaggedOrders_(req);
    case 'lineReminderBatch': return lineReminderBatch_(req);
    default: return null;
  }
}

function orderSplitGuide_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var ss = getStallSpreadsheet_(req.stall);
  var orderSheet = ss.getSheetByName('訂單');
  var detailSheet = ss.getSheetByName('訂單明細');
  if (!orderSheet || !detailSheet) return { ok: false, error: '找不到訂單或明細工作表' };
  var winMap = readProductWindows_(ss);
  var finInfo = readBoothFinanceRule_(req.stall);
  var dData = detailSheet.getDataRange().getValues(), dh = indexHeaders_(dData[0]);
  var items = [], shipMap = {}, costMap = {};
  for (var i = 1; i < dData.length; i++) {
    if (String(dData[i][dh['訂單編號']]) !== String(req.orderId)) continue;
    var code = String(dData[i][dh['商品代碼']] || '');
    var name = String(dData[i][dh['品名']] || '') + (dData[i][dh['規格']] ? '-' + dData[i][dh['規格']] : '');
    var qty = Number(dData[i][dh['數量']] || 0);
    var w = winMap[code] || { shipWindow: '依攤位預設', costWindow: '依攤位預設' };
    var sw = (w.shipWindow && w.shipWindow !== '依攤位預設') ? w.shipWindow : finInfo.defaultShip;
    var cw = (w.costWindow && w.costWindow !== '依攤位預設') ? w.costWindow : finInfo.defaultCost;
    items.push({ itemCode: code, itemName: name, qty: qty, shipWindow: sw, costWindow: cw });
    shipMap[sw] = true; costMap[cw] = true;
  }
  return {
    ok: true,
    orderId: req.orderId,
    profitReceiver: finInfo.financeName + '（' + finInfo.mode + '）',
    shipWindows: Object.keys(shipMap),
    costWindows: Object.keys(costMap),
    items: items
  };
}

function financeReconcileView_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  if (!who.isEditor && !who.isFinance) return { ok: false, error: '僅限財務或管理員可檢視對帳視圖' };
  var ss = getStallSpreadsheet_(req.stall);
  var orderSheet = ss.getSheetByName('訂單');
  var detailSheet = ss.getSheetByName('訂單明細');
  var prodSheet = ss.getSheetByName('商品') || ss.getSheetByName('商品設定');
  if (!orderSheet) return { ok: false, error: '找不到訂單工作表' };

  var oData = orderSheet.getDataRange().getValues(), oh = indexHeaders_(oData[0]);
  var handedCol = typeof findHandedCol_ === 'function' ? findHandedCol_(oh) : (oh['已交出納'] !== undefined ? oh['已交出納'] : oh['已交麗如']);
  var totalRevenue = 0, paidRevenue = 0, handedRevenue = 0;
  var anomalies = [];

  for (var i = 1; i < oData.length; i++) {
    var r = oData[i];
    if (/取消|作廢/.test(String(r[oh['訂單狀態']] || ''))) continue;
    var oid = String(r[oh['訂單編號']] || '');
    if (!oid) continue;
    var amt = Number(r[oh['金額(元)']] || 0);
    var paid = String(r[oh['收款狀態']] || '') === '已收';
    var delivered = String(r[oh['已交貨']] || '').toUpperCase() === 'TRUE';
    var handed = handedCol !== undefined ? String(r[handedCol] || '').toUpperCase() === 'TRUE' : false;
    var issue = oh['異常標記'] !== undefined ? String(r[oh['異常標記']] || '正常') : '正常';
    var issueNote = oh['異常說明'] !== undefined ? String(r[oh['異常說明']] || '') : '';

    totalRevenue += amt;
    if (paid) paidRevenue += amt;
    if (handed) handedRevenue += amt;

    var reasons = [];
    if (paid && !handed) reasons.push('已收款未交財務');
    if (delivered && !paid) reasons.push('已交貨未收款');
    if (issue !== '正常' && issue !== '已覆核處理') reasons.push(issue + (issueNote ? '：' + issueNote : ''));
    if (reasons.length) {
      anomalies.push({ orderId: oid, buyer: String(r[oh['訂購人']] || ''), seller: String(r[oh['介紹同學']] || ''), amount: amt, reasons: reasons });
    }
  }

  var costByWindow = {}, totalCost = 0;
  if (detailSheet && prodSheet) {
    var pData = prodSheet.getDataRange().getValues(), ph = indexHeaders_(pData[0]);
    var costLookup = {};
    for (var p = 1; p < pData.length; p++) {
      var pc = String(pData[p][ph['商品代碼']] || '').trim();
      if (!pc) continue;
      var unitCost = Number(pData[p][ph['進貨價（內部，不顯示在網頁）']] || pData[p][ph['進貨價']] || pData[p][ph['成本']] || 0);
      var cw = ph['成本收款窗口'] !== undefined ? String(pData[p][ph['成本收款窗口']] || '依攤位預設') : '依攤位預設';
      costLookup[pc] = { unitCost: unitCost, costWindow: cw };
    }
    var dData = detailSheet.getDataRange().getValues(), dh = indexHeaders_(dData[0]);
    for (var d = 1; d < dData.length; d++) {
      if (/取消|作廢/.test(String(dData[d][dh['訂單狀態']] || ''))) continue;
      var dc = String(dData[d][dh['商品代碼']] || '').trim();
      var qty = Number(dData[d][dh['數量']] || 0);
      var info = costLookup[dc] || { unitCost: 0, costWindow: '依攤位預設' };
      var subCost = info.unitCost * qty;
      totalCost += subCost;
      if (!costByWindow[info.costWindow]) costByWindow[info.costWindow] = 0;
      costByWindow[info.costWindow] += subCost;
    }
  }

  return {
    ok: true,
    stall: req.stall,
    financeRule: readBoothFinanceRule_(req.stall),
    receivableSummary: { totalRevenue: totalRevenue, paidRevenue: paidRevenue, handedRevenue: handedRevenue, unhandedPaid: paidRevenue - handedRevenue },
    costSummary: { totalCost: totalCost, byWindow: costByWindow, estimatedProfit: totalRevenue - totalCost },
    anomalies: anomalies
  };
}

function flagOrderIssue_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var issue = String(req.issueState || '申請取消');
  if (ISSUE_STATES.indexOf(issue) === -1) return { ok: false, error: '無效的異常標記狀態' };
  if (issue === '已覆核處理' && !who.isEditor && !who.isFinance) return { ok: false, error: '僅管理員或財務可標記已覆核處理' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: '系統忙碌中' };
  try {
    var ss = getStallSpreadsheet_(req.stall);
    var sheet = ss.getSheetByName('訂單');
    var data = sheet.getDataRange().getValues(), h = indexHeaders_(data[0]);
    ensureColumn_(sheet, h, '異常標記', '正常');
    ensureColumn_(sheet, h, '異常說明', '');
    data = sheet.getDataRange().getValues(); h = indexHeaders_(data[0]);
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][h['訂單編號']]) !== String(req.orderId)) continue;
      var oldVal = String(data[i][h['異常標記']] || '正常');
      sheet.getRange(i + 1, h['異常標記'] + 1).setValue(issue);
      sheet.getRange(i + 1, h['異常說明'] + 1).setValue(String(req.note || ''));
      appendFulfillmentAuditLog_(req.stall, who.name, req.orderId, '異常標記', oldVal, issue + (req.note ? '(' + req.note + ')' : ''));
      return { ok: true, orderId: req.orderId, issueState: issue };
    }
    return { ok: false, error: '找不到訂單：' + req.orderId };
  } finally {
    lock.releaseLock();
  }
}

function listFlaggedOrders_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var ss = getStallSpreadsheet_(req.stall);
  var sheet = ss.getSheetByName('訂單');
  var data = sheet.getDataRange().getValues(), h = indexHeaders_(data[0]);
  var out = [];
  if (h['異常標記'] === undefined) return { ok: true, items: out };
  for (var i = 1; i < data.length; i++) {
    var flag = String(data[i][h['異常標記']] || '正常');
    if (flag !== '正常' && flag !== '') {
      out.push({
        orderId: String(data[i][h['訂單編號']]),
        buyer: String(data[i][h['訂購人']] || ''),
        seller: String(data[i][h['介紹同學']] || ''),
        amount: Number(data[i][h['金額(元)']] || 0),
        issueState: flag,
        note: h['異常說明'] !== undefined ? String(data[i][h['異常說明']] || '') : ''
      });
    }
  }
  return { ok: true, items: out };
}

function lineReminderBatch_(req) {
  var who = phaseAuth_(req);
  if (!who || !who.ok) return { ok: false, error: '身分驗證失敗' };
  var ss = getStallSpreadsheet_(req.stall);
  var sheet = ss.getSheetByName('訂單');
  var data = sheet.getDataRange().getValues(), h = indexHeaders_(data[0]);
  var bySeller = {};
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    if (/取消|作廢/.test(String(r[h['訂單狀態']] || ''))) continue;
    var paid = String(r[h['收款狀態']] || '') === '已收';
    if (paid) continue;
    var seller = String(r[h['介紹同學']] || '未指定');
    if (!bySeller[seller]) bySeller[seller] = [];
    bySeller[seller].push({
      orderId: String(r[h['訂單編號']]),
      buyer: String(r[h['訂購人']] || ''),
      amount: Number(r[h['金額(元)']] || 0)
    });
  }
  var lines = ['【待收款／確認提醒】'];
  for (var s in bySeller) {
    var total = 0;
    var items = bySeller[s].map(function (o) { total += o.amount; return o.orderId + ' ' + o.buyer + '($' + o.amount + ')'; });
    lines.push('@' + s + ' 共 ' + bySeller[s].length + ' 筆待收（合計 $' + total + '）：' + items.join('、'));
  }
  return { ok: true, message: lines.length > 1 ? lines.join('\n') : '目前無待收款訂單 🎉', bySeller: bySeller };
}

function readBoothFinanceRule_(stall) {
  var rules = {
    s1: { financeName: '吳雨儂', mode: '僅交利潤（成本於取貨時交產品窗口）', defaultShip: '依各產品窗口', defaultCost: '傳霞姐／淑芬班長' },
    s2: { financeName: '林筱雯', bankCode: '012', bankName: '台北富邦', accountNo: '707168733123', mode: '全額交財務', defaultShip: '學院自取／介紹同學', defaultCost: '林筱雯' },
    s3: { financeName: '翁玲芝', mode: '依組內收款公告', defaultShip: '介紹同學／組長窗口', defaultCost: '翁玲芝' }
  };
  return rules[normStallKey_(stall)] || rules.s1;
}
