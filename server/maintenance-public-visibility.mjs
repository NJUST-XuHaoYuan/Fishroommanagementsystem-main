const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];

function invalid(message, statusCode = 400, code = "MAINTENANCE_VISIBILITY_INVALID") {
  return Object.assign(new Error(message), { statusCode, code });
}

function unique(rows, id, label) {
  const matches = list(rows).filter(row => text(row?.id) === id);
  if (!matches.length) throw invalid(`${label}不存在或已被删除`, 404);
  if (matches.length !== 1) throw invalid(`${label}编号重复，请管理员核对`, 409);
  return matches[0];
}

function groupFor(state, record) {
  const groups = list(state.tankGroups).filter(group => text(group.id) === text(record.tankGroupId) ||
    (!record.tankGroupId && list(group.subTanks).some(tank => text(tank.id) === text(record.subTankId))));
  if (groups.length > 1) throw invalid("记录所属缸组不明确，请管理员核对", 409);
  return groups[0];
}

function bioSite(state, record) {
  const stock = list(state.stock).filter(item => text(item.id) === text(record.stockItemId));
  if (stock.length > 1) throw invalid("库存鱼编号重复，请管理员核对", 409);
  const item = stock[0];
  const group = item ? groupFor(state, { subTankId: item.subTankId }) : null;
  return text(group?.siteId || item?.siteId || record.siteId || groupFor(state, record)?.siteId);
}

/** Visibility changes do not edit the maintenance content, media or its author. */
export function planMaintenancePublicVisibility(state, input) {
  const allowed = new Set(["kind", "recordId", "hidden", "expectedHidden"]);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.has(key)) ||
      !["bio", "daily"].includes(input.kind) || typeof input.hidden !== "boolean" || typeof input.expectedHidden !== "boolean") {
    throw invalid("请提交记录类型、编号和小程序展示状态");
  }
  const recordId = text(input.recordId);
  if (!recordId || recordId.length > 160) throw invalid("维护记录编号无效");
  const bioRecords = list(state.bioRecords), logs = list(state.logs);
  const record = unique(input.kind === "bio" ? bioRecords : logs, recordId, "维护记录");
  const siteIds = [];
  if (input.kind === "bio") siteIds.push(bioSite(state, record));
  const dailyId = input.kind === "daily" ? recordId : record.sourceType === "dailyLog" ? text(record.sourceLogId) : "";
  if (record.sourceType === "dailyLog" && !dailyId) throw invalid("原养护日志关联缺失，请管理员核对", 409);
  const log = dailyId ? unique(logs, dailyId, "原养护日志") : null;
  if (log) siteIds.push(text(groupFor(state, log)?.siteId || log.siteId));
  if (siteIds.some(id => !id)) throw invalid("记录所属场地不明确，请管理员核对", 409);
  const currentHidden = (log ?? record).publicHidden === true;
  if (currentHidden !== input.expectedHidden && currentHidden !== input.hidden) {
    throw invalid("小程序展示状态已被其他人修改，请刷新后重试", 409, "MAINTENANCE_VISIBILITY_STALE");
  }
  const targets = log ? bioRecords.filter(item => item.sourceType === "dailyLog" && text(item.sourceLogId) === dailyId) : [record];
  const targetIds = new Set();
  for (const target of targets) {
    const id = text(target.id);
    if (!id || targetIds.has(id) || bioRecords.filter(item => text(item.id) === id).length !== 1) {
      throw invalid("关联生物记录编号重复，请管理员核对", 409);
    }
    targetIds.add(id);
  }
  const idempotent = currentHidden === input.hidden && targets.every(item => (item.publicHidden === true) === input.hidden);
  const changedLog = log ? { ...log, publicHidden: input.hidden } : undefined;
  const bioRecordUpdates = targets.map(item => ({ ...item, publicHidden: input.hidden }));
  return { kind: log ? "daily" : "bio", recordId: dailyId || recordId, hidden: input.hidden, previousHidden: currentHidden,
    siteIds: [...new Set(siteIds)], idempotent, changedLog, bioRecordUpdates,
    logs: changedLog ? logs.map(item => text(item.id) === dailyId ? changedLog : item) : logs,
    bioRecords: bioRecords.map(item => targetIds.has(text(item.id)) ? { ...item, publicHidden: input.hidden } : item),
  };
}
