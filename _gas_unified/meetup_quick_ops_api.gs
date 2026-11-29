var MEETUP_VENDORS = {
  '王傳霞': [{ stall: 's1', label: '豆乾／肉桂捲' }],
  '周淑芬': [{ stall: 's1', label: '第一攤永生花／苔球' }, { stall: 's3', label: '第三攤永生花玻璃盅／花串' }],
  '馮惠英': [{ stall: 's3', label: '蛋捲' }],
  '江貞儀': [{ stall: 's3', label: '海苔' }]
};

var MEETUP_FINANCE = {
  's1': { name: '吳雨儂', label: '第一攤（吃心絕對）', rule: '僅交利潤' },
  's2': { name: '林筱雯', bankInfo: '台北富邦 (012) 707168733123', label: '第二攤（天父的暖暖包）', rule: '全額交財務' },
  's3': { name: '翁玲芝', label: '第三攤（啵啵快樂製造所）', rule: '依組內公告' }
};

function meetupRoute_(req) {
  var action = req && req.action ? String(req.action) : '';
  switch (action) {
    case 'meetupSummary': return meetupSummary_(req);
    case 'meetupCollectMoney': return meetupCollectMoney_(req);
    case 'meetupDeliver': return meetupDeliver_(req);
    case 'meetupSubmitClaim': return meetupSubmitClaim_(req);
    case 'meetupResolveClaim': return meetupResolveClaim_(req);
    default: return null;
  }
}

var MEETUP_LEDGER_SHEET = '碰面速辦紀錄';

function meetupAuth_(req) {
  var a = memberAuth_(req.name, req.code);
  if (!a || !a.ok || !a.me) return { ok: false, error: (a && a.error) || '身分驗證失敗' };
  var me = a.me;
  var name = me.name;
  var isEditor = false, isFinance = false;
  try {
    var ctx = loadCtxCached_(), fin = readFinCached_();
    ['s1', 's2', 's3'].forEach(function (st) {
      if (isEditor_(ctx, name, st)) isEditor = true;
      if ((fin[st] || {}).finance === name) isFinance = true;
    });
  } catch (e) {}
  if (name === '溫國政' || name === '温國政') isEditor = true;
  if (isEditor || name === '吳雨儂' || name === '林筱雯' || name === '翁玲芝') isFinance = true;
  return { ok: true, name: name, booth: me.booth || '', isEditor: isEditor, isFinance: isFinance };
}

function getLedgerSheet_() {
  var ss = codeSs_();
  var sh = ss.getSheetByName(MEETUP_LEDGER_SHEET);
  if (!sh) {
    sh = ss.insertSheet(MEETUP_LEDGER_SHEET);
    sh.appendRow(['時間', '紀錄ID', '攤位', '類型', '對象', '金額', '狀態', '操作者', '備註']);
  }
  return sh;
}

function readLedgerRows_() {
  var sh = getLedgerSheet_();
  if (sh.getLastRow() < 2) return [];
  var data = sh.getDataRange().getValues();
  var h = indexHeaders_(data[0]);
  var out = [];
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    out.push({
      rowIdx: i + 1,
      time: r[h['時間'] !== undefined ? h['時間'] : 0],
      id: String(r[h['紀錄ID'] !== undefined ? h['紀錄ID'] : 1] || ('R' + i)),
      stall: String(r[h['攤位'] !== undefined ? h['攤位'] : 2] || 's1'),
      type: String(r[h['類型'] !== undefined ? h['類型'] : 3] || ''),
      target: String(r[h['對象'] !== undefined ? h['對象'] : 4] || ''),
      amount: Number(r[h['金額'] !== undefined ? h['金額'] : 5] || 0),
      status: String(r[h['狀態'] !== undefined ? h['狀態'] : 6] || '已確認'),
      actor: String(r[h['操作者'] !== undefined ? h['操作者'] : 7] || ''),
      note: String(r[h['備註'] !== undefined ? h['備註'] : 8] || '')
    });
  }
  return out;
}

function calcStallDue_(stall, targetName) {
  var ss = getStallSpreadsheet_(stall);
  var oSheet = ss.getSheetByName('訂單');
  var dSheet = ss.getSheetByName('訂單明細');
  var pSheet = ss.getSheetByName('商品') || ss.getSheetByName('商品設定');
  var res = { stall: stall, revenue: 0, cost: 0, due: 0, paidOrders: [], pendingDelivery: [] };
  if (!oSheet || oSheet.getLastRow() < 2) return res;

  var oData = oSheet.getDataRange().getValues(), oh = indexHeaders_(oData[0]);
  var orderMap = {};
  for (var i = 1; i < oData.length; i++) {
    var r = oData[i];
    if (/取消|作廢/.test(String(r[oh['訂單狀態']] || ''))) continue;
    if (String(r[oh['介紹同學']] || '').trim() !== targetName) continue;
    var oid = String(r[oh['訂單編號']] || '');
    var amt = Number(r[oh['金額(元)']] || 0);
    var shipFee = oh['運費'] !== undefined ? Number(r[oh['運費']] || 0) : 0;
    var netRev = Math.max(0, amt - shipFee);
    res.revenue += netRev;
    var paid = String(r[oh['收款狀態']] || '') === '已收';
    var delivered = String(r[oh['已交貨']] || '').toUpperCase() === 'TRUE';
    if (paid) res.paidOrders.push(oid);
    if (!delivered) {
      res.pendingDelivery.push({
        orderId: oid,
        buyer: String(r[oh['訂購人']] || ''),
        amount: amt,
        paid: paid,
        logisticsState: oh['物流狀態'] !== undefined ? String(r[oh['物流狀態']] || '待備貨') : '待備貨'
      });
    }
    orderMap[oid] = true;
  }

  if (dSheet && pSheet && dSheet.getLastRow() > 1) {
    var pData = pSheet.getDataRange().getValues(), ph = indexHeaders_(pData[0]);
    var costMap = {};
    for (var p = 1; p < pData.length; p++) {
      var pc = String(pData[p][ph['商品代碼']] || '').trim();
      if (pc) costMap[pc] = Number(pData[p][ph['進貨價（內部，不顯示在網頁）']] || pData[p][ph['進貨價']] || pData[p][ph['成本']] || 0);
    }
    var dData = dSheet.getDataRange().getValues(), dh = indexHeaders_(dData[0]);
    for (var d = 1; d < dData.length; d++) {
      if (!orderMap[String(dData[d][dh['訂單編號']] || '')]) continue;
      if (/取消|作廢/.test(String(dData[d][dh['訂單狀態']] || ''))) continue;
      var code = String(dData[d][dh['商品代碼']] || '').trim();
      var qty = Number(dData[d][dh['數量']] || 0);
      res.cost += (costMap[code] || 0) * qty;
    }
  }

  res.due = (stall === 's2') ? res.revenue : Math.max(0, res.revenue - res.cost);
  return res;
}

function meetupSummary_(req) {
  var who = meetupAuth_(req);
  if (!who || !who.ok) return { ok: false, error: (who && who.error) || '身分驗證失敗' };

  var targetName = String(req.targetName || '').trim();
  var ledger = readLedgerRows_();
  var myPendingToApprove = [];
  for (var i = 0; i < ledger.length; i++) {
    var row = ledger[i];
    if (row.status !== '待確認') continue;
    if (row.actor === who.name) continue;
    var canApprove = who.isEditor || who.isFinance || Boolean(MEETUP_VENDORS[who.name]);
    if (canApprove) myPendingToApprove.push(row);
  }

  if (!targetName) {
    return {
      ok: true,
      me: { name: who.name, isEditor: !!who.isEditor, isFinance: !!who.isFinance, vendorRoles: MEETUP_VENDORS[who.name] || [] },
      pendingToApprove: myPendingToApprove,
      vendors: MEETUP_VENDORS,
      finance: MEETUP_FINANCE
    };
  }

  var stalls = ['s1', 's2', 's3'].map(function (st) {
    var calc = calcStallDue_(st, targetName);
    var confirmed = 0, pendingClaims = [];
    for (var j = 0; j < ledger.length; j++) {
      var lr = ledger[j];
      if (lr.stall !== st || lr.target !== targetName) continue;
      if (lr.type === '收款' || lr.type === '交利潤' || lr.type === '交款項') {
        if (lr.status === '已確認') confirmed += lr.amount;
        else if (lr.status === '待確認') pendingClaims.push(lr);
      }
    }
    return {
      stall: st,
      label: MEETUP_FINANCE[st].label,
      financeName: MEETUP_FINANCE[st].name,
      rule: MEETUP_FINANCE[st].rule,
      revenue: calc.revenue,
      cost: calc.cost,
      due: calc.due,
      confirmed: confirmed,
      remain: Math.max(0, calc.due - confirmed),
      pendingClaims: pendingClaims,
      pendingDelivery: calc.pendingDelivery
    };
  });

  return {
    ok: true,
    me: { name: who.name, isEditor: !!who.isEditor, isFinance: !!who.isFinance, vendorRoles: MEETUP_VENDORS[who.name] || [] },
    target: { name: targetName, vendorRoles: MEETUP_VENDORS[targetName] || [] },
    stalls: stalls,
    pendingToApprove: myPendingToApprove
  };
}

function meetupCollectMoney_(req) {
  var who = meetupAuth_(req);
  if (!who || !who.ok) return { ok: false, error: (who && who.error) || '身分驗證失敗' };
  if (!who.isEditor && !who.isFinance) return { ok: false, error: '僅財務或統籌可直接入帳，一般同學請使用「送出待確認」' };

  var stall = String(req.stall || 's1');
  var target = String(req.targetName || '').trim();
  var amount = Number(req.amount || 0);
  var note = String(req.note || '').trim();
  if (!target || isNaN(amount) || amount <= 0) return { ok: false, error: '收款金額必須大於 0' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: '系統忙碌中，請稍後再試' };
  try {
    var ledger = readLedgerRows_();
    var nowMs = new Date().getTime();
    var confirmedTotal = 0;

    for (var i = 0; i < ledger.length; i++) {
      var r = ledger[i];
      if (r.stall === stall && r.target === target && (r.type === '收款' || r.type === '交利潤' || r.type === '交款項')) {
        if (r.status === '待確認' && !req.ignorePending) {
          return { ok: false, needResolvePending: true, pending: r, error: '對方已有待確認紀錄 $' + r.amount + '，請確認要直接核准該筆或另計新收款' };
        }
        if (r.status === '已確認') {
          confirmedTotal += r.amount;
          var tMs = r.time instanceof Date ? r.time.getTime() : 0;
          if (r.actor === who.name && r.amount === amount && (nowMs - tMs) < 300000) {
            return { ok: false, error: '防手抖保護：5 分鐘內已登記過相同對象與金額 ($' + amount + ')' };
          }
        }
      }
    }

    var calc = calcStallDue_(stall, target);
    if ((confirmedTotal + amount) > calc.due && !req.allowOverpay) {
      return { ok: false, overpay: true, overpayDiff: (confirmedTotal + amount) - calc.due, error: '累計金額將溢繳 $' + ((confirmedTotal + amount) - calc.due) + '，請勾選確認溢繳並填寫備註' };
    }
    if ((confirmedTotal + amount) > calc.due && !note) {
      return { ok: false, error: '溢繳／預收必須填寫簡短備註' };
    }

    var recId = 'MQ-' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMddHHmmss');
    getLedgerSheet_().appendRow([new Date(), recId, stall, '收款', target, amount, '已確認', who.name, note]);
    appendFulfillmentAuditLog_(stall, who.name, recId, '碰面速辦收款(' + target + ')', confirmedTotal, confirmedTotal + amount);

    var autoMarkedOrders = 0;
    if ((confirmedTotal + amount) >= calc.due && calc.due > 0) {
      var ss = getStallSpreadsheet_(stall);
      var oSheet = ss.getSheetByName('訂單');
      var oData = oSheet.getDataRange().getValues(), oh = indexHeaders_(oData[0]);
      var handedCol = oh['已交出納'] !== undefined ? oh['已交出納'] : oh['已交麗如'];
      if (handedCol !== undefined) {
        for (var k = 1; k < oData.length; k++) {
          if (String(oData[k][oh['介紹同學']] || '').trim() !== target) continue;
          if (/取消|作廢/.test(String(oData[k][oh['訂單狀態']] || ''))) continue;
          if (String(oData[k][oh['收款狀態']] || '') === '已收' && String(oData[k][handedCol] || '').toUpperCase() !== 'TRUE') {
            oSheet.getRange(k + 1, handedCol + 1).setValue('TRUE');
            autoMarkedOrders++;
          }
        }
      }
    }

    if (autoMarkedOrders > 0 && typeof invalidatePerfCache_ === 'function') invalidatePerfCache_('orders');
    return {
      ok: true,
      recordId: recId,
      stall: stall,
      target: target,
      amount: amount,
      newConfirmedTotal: confirmedTotal + amount,
      remain: Math.max(0, calc.due - (confirmedTotal + amount)),
      autoMarkedOrders: autoMarkedOrders
    };
  } finally {
    lock.releaseLock();
  }
}

function meetupDeliver_(req) {
  var who = meetupAuth_(req);
  if (!who || !who.ok) return { ok: false, error: (who && who.error) || '身分驗證失敗' };
  var stall = String(req.stall || 's1');
  var target = String(req.targetName || '').trim();
  var orderIds = req.orderIds || [];
  var syncCost = req.syncCost !== false;
  var costAmount = Number(req.costAmount || 0);
  var note = String(req.note || '').trim();

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: '系統忙碌中，請稍後再試' };
  try {
    var updated = [];
    if (orderIds.length) {
      var ss = getStallSpreadsheet_(stall);
      var oSheet = ss.getSheetByName('訂單');
      var oData = oSheet.getDataRange().getValues(), oh = indexHeaders_(oData[0]);
      var idSet = {};
      for (var i = 0; i < orderIds.length; i++) idSet[String(orderIds[i])] = true;
      for (var r = 1; r < oData.length; r++) {
        var oid = String(oData[r][oh['訂單編號']] || '');
        if (!idSet[oid]) continue;
        if (/取消|作廢/.test(String(oData[r][oh['訂單狀態']] || ''))) continue;
        if (oh['物流狀態'] !== undefined) oSheet.getRange(r + 1, oh['物流狀態'] + 1).setValue('已交貨');
        if (oh['已交貨'] !== undefined) oSheet.getRange(r + 1, oh['已交貨'] + 1).setValue('TRUE');
        appendFulfillmentAuditLog_(stall, who.name, oid, '碰面速辦交貨', '待交貨', '已交貨');
        updated.push(oid);
      }
    }

    var costRecordId = '';
    if (syncCost && costAmount > 0) {
      costRecordId = 'MC-' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMddHHmmss');
      getLedgerSheet_().appendRow([new Date(), costRecordId, stall, '已繳成本', target, costAmount, '已確認', who.name, note || '交貨同步登記成本']);
      appendFulfillmentAuditLog_(stall, who.name, costRecordId, '碰面速辦已繳成本(' + target + ')', 0, costAmount);
    }

    if (updated.length && typeof invalidatePerfCache_ === 'function') invalidatePerfCache_('orders');
    return { ok: true, updatedOrders: updated, costRecordId: costRecordId, costAmount: syncCost ? costAmount : 0 };
  } finally {
    lock.releaseLock();
  }
}

function meetupSubmitClaim_(req) {
  var who = meetupAuth_(req);
  if (!who || !who.ok) return { ok: false, error: (who && who.error) || '身分驗證失敗' };
  var stall = String(req.stall || 's1');
  var type = String(req.claimType || '收款');
  var amount = Number(req.amount || 0);
  var note = String(req.note || '').trim();
  if (isNaN(amount) || amount <= 0) return { ok: false, error: '回報金額必須大於 0' };

  var recId = 'CL-' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMddHHmmss');
  getLedgerSheet_().appendRow([new Date(), recId, stall, type, who.name, amount, '待確認', who.name, note]);
  appendFulfillmentAuditLog_(stall, who.name, recId, '同學回報待確認(' + type + ')', 0, amount);
  return { ok: true, recordId: recId, status: '待確認' };
}

function meetupResolveClaim_(req) {
  var who = meetupAuth_(req);
  if (!who || !who.ok) return { ok: false, error: (who && who.error) || '身分驗證失敗' };
  if (!who.isEditor && !who.isFinance && !MEETUP_VENDORS[who.name]) return { ok: false, error: '無核准權限' };

  var recId = String(req.recordId || '');
  var decision = String(req.decision || 'approve');
  var sh = getLedgerSheet_();
  var ledger = readLedgerRows_();
  for (var i = 0; i < ledger.length; i++) {
    var r = ledger[i];
    if (r.id !== recId) continue;
    if (r.status !== '待確認') return { ok: false, error: '此筆紀錄已處理過' };
    if (r.actor === who.name) return { ok: false, error: '防呆攔截：禁止自我審核自己送出的待確認紀錄' };

    var newStatus = decision === 'approve' ? '已確認' : '已退回';
    var h = indexHeaders_(sh.getDataRange().getValues()[0]);
    sh.getRange(r.rowIdx, (h['狀態'] !== undefined ? h['狀態'] : 6) + 1).setValue(newStatus);
    appendFulfillmentAuditLog_(r.stall, who.name, recId, '審核待確認紀錄', '待確認', newStatus);
    return { ok: true, recordId: recId, status: newStatus };
  }
  return { ok: false, error: '找不到該筆待確認紀錄' };
}
