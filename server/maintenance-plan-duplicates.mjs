// Shared by the editor and the locked write. A fish keeps its identity when
// moved. Recurrences have no end date, so starting later still overlaps.
const text = value => typeof value === "string" ? value.trim() : "";
function scheduleKey(plan) {
  const fish = plan.targetType === "fish" || (!plan.targetType && plan.stockItemId);
  const weekdays = plan.frequency === "weekly" ? [...new Set(plan.weekdays || [])].sort() : [];
  return JSON.stringify([
    plan.siteId, fish ? "fish" : "group", fish ? plan.stockItemId : plan.tankId,
    plan.type, plan.frequency, weekdays, text(plan.dueTime) || "23:59",
    text(plan.assignedTo), text(plan.notes),
  ]);
}

/** Return one representative per affected target, in the user's selection order. */
export function duplicateMaintenancePlans(plans, candidates) {
  const matches = new Map();
  for (const candidate of candidates) {
    if (candidate.enabled !== false) matches.set(scheduleKey(candidate), { candidate, count: 0 });
  }
  for (const plan of plans) {
    if (!plan.enabled || plan.subTankId) continue;
    const key = scheduleKey(plan);
    const match = matches.get(key);
    if (!match) continue;
    if (!match.count) match.plan = plan;
    match.count++;
  }
  return [...matches.values()].filter(match => match.count > 0);
}
