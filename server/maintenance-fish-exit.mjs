import { randomUUID } from "node:crypto";
import { projectedShippedOutStockIds } from "./shipment-inventory-integrity.mjs";

const messages = { loss: "鱼只已报损", outbound: "鱼只已出库" };
const rows = value => Array.isArray(value) ? value : [];

// A duplicate identifier must never attach a plan to whichever fish came first.
export function indexMaintenanceStock(stock) {
  const byId = new Map();
  for (const fish of rows(stock)) {
    if (fish?.id) byId.set(fish.id, byId.has(fish.id) ? null : fish);
  }
  return byId;
}

// Only a confirmed loss or stock departure is final for a plan. An unavailable
// location, a transfer, a sale, a treatment bucket or a missing ID is not.
export function fishExitReasons(state, siteId) {
  const shipped = state.maintenanceShippedIds ?? projectedShippedOutStockIds(state);
  const reasons = new Map();
  for (const [id, fish] of state.maintenanceStock ?? indexMaintenanceStock(state.stock)) {
    if (!fish || (fish.siteId || "nanjing") !== siteId) continue;
    if (fish.lost === true) reasons.set(id, "loss");
    else if (shipped.has(id)) reasons.set(id, "outbound");
  }
  return reasons;
}

export function stopExitedFishWork(stored, siteId, reasons, now) {
  const events = [];
  const reasonFor = item => item.targetType === "fish" && item.siteId === siteId && reasons.get(item.stockItemId);
  const record = (item, action, detail, links) => events.push({
    id: "mwh-" + randomUUID(), action, title: item.title, operator: "system", operatorName: "系统",
    at: now, ...links, detail,
  });
  const plans = rows(stored.plans).map(plan => {
    const reason = plan.enabled && reasonFor(plan);
    if (!reason) return plan;
    const detail = messages[reason] + "，系统已暂停后续计划";
    record(plan, "auto_pause_plan", detail, { planId: plan.id });
    return { ...plan, enabled: false, updatedAt: now, updatedBy: "system", autoPauseReason: detail };
  });
  const tasks = rows(stored.tasks).map(task => {
    const reason = task.status === "pending" && !task.startedAt && !task.completion && reasonFor(task);
    if (!reason) return task;
    const detail = messages[reason] + "，系统已取消未开始的任务";
    record(task, "auto_cancel_task", detail, { taskId: task.id, ...(task.planId ? { planId: task.planId } : {}) });
    return { ...task, status: "cancelled", cancelledAt: now, cancelledBy: "system", cancelledByName: "系统", reason: detail };
  });
  if (!events.length) return stored;
  return { ...stored, plans, tasks, history: [...events, ...rows(stored.history)] };
}

// The caller owns the app_state row lock. Lock the same site's workbench next,
// in stable site order, so stock changes and their task history commit together.
export async function stopFishWorkForMutation(client, stateId, targets, reason, now) {
  const bySite = new Map();
  for (const { siteId, stockItemId } of targets) {
    if (!siteId || !stockItemId) continue;
    if (!bySite.has(siteId)) bySite.set(siteId, new Map());
    bySite.get(siteId).set(stockItemId, reason);
  }
  if (!bySite.size) return;
  // The workbench table is created lazily on the first use of the module.
  const table = await client.query("SELECT to_regclass('maintenance_workbench_sites') AS workbench");
  if (!table.rows[0]?.workbench) return;
  const result = await client.query(`SELECT site_id, data FROM maintenance_workbench_sites
    WHERE state_id=$1 AND site_id=ANY($2::text[]) ORDER BY site_id FOR UPDATE`, [stateId,[...bySite.keys()]]);
  for (const row of result.rows) {
    const data = stopExitedFishWork(row.data, row.site_id, bySite.get(row.site_id), now);
    if (data === row.data) continue;
    const write = await client.query(`UPDATE maintenance_workbench_sites
      SET data=$3::jsonb, revision=revision+1, updated_at=now() WHERE state_id=$1 AND site_id=$2`,
      [stateId, row.site_id, JSON.stringify(data)]);
    if (write.rowCount !== 1) throw new Error("维护计划已变化，请刷新后核对");
  }
}
