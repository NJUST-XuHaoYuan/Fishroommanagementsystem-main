// Pure rules shared with the PC preview. The server always recomputes the
// result from the locked roster. Wishes and availability never count as leave.
export function plannedShift(row, date) {
  if (!row) return "";
  const rest = row.restDates ?? (row.restDate ? [row.restDate] : []);
  return rest.includes(date) ? "rest" : row.days?.[date] || row.shift;
}

export function onDuty(row, plan) {
  const shift = plannedShift(row, plan.date);
  return !!row && row.siteId === plan.siteId && shift !== "rest" && (!plan.shift || plan.shift === shift);
}

export function coverageDay(rows, work, siteId, date) {
  const need = work?.needs?.find(n => n.siteId === siteId && n.date === date);
  const plans = work?.plans?.filter(p => p.siteId === siteId && p.date === date) ?? [];
  const people = rows.filter(row => row.siteId === siteId);
  const early = people.filter(row => plannedShift(row,date) === "early");
  const late = people.filter(row => plannedShift(row,date) === "late");
  const missing = plans.flatMap(plan => (plan.assignees ?? [])
    .filter(person => !onDuty(people.find(row => row.id === person.id), plan))
    .map(person => ({ id:person.id, name:person.name, planId:plan.id, kind:plan.kind })));
  const short = {
    early:Math.max(0,(need?.early ?? 0) - early.length),
    late:Math.max(0,(need?.late ?? 0) - late.length),
  };
  return { early, late, need, short, missing, plans, rest:people.length - early.length - late.length };
}

// Only block a new shortage. An existing shortage should never prevent a
// staff member from returning to work or fixing another day.
export function coverageIssues(before, after, work, dates) {
  const issues = [];
  for (const date of dates) {
    for (const siteId of ["nanjing","jiangyin"]) {
      const prev = coverageDay(before,work,siteId,date);
      const next = coverageDay(after,work,siteId,date);
      for (const shift of ["early","late"]) {
        if (next.short[shift] > prev.short[shift]) issues.push({ siteId,date,shift,
          message:(shift === "early" ? "早班" : "晚班") + "会缺 " + next.short[shift] + " 人" });
      }
      for (const person of next.missing) {
        if (!prev.missing.some(p => p.id === person.id && p.planId === person.planId)) {
          issues.push({ siteId,date,shift:"",message:person.name + "负责的" +
            ({arrival:"到货",shipping:"发货",maintenance:"维护"})[person.kind] + "需交接" });
        }
      }
    }
  }
  return issues;
}

// Automatic allocation only removes a person from one shift at a time.
export function canAutoRest(rows, row, date, work, minimum = 0) {
  if (!minimum && !work?.needs?.length && !work?.plans?.length) return true;
  const shift = plannedShift(row,date);
  const need = Math.max(minimum,work?.needs?.find(n => n.siteId === row.siteId && n.date === date)?.[shift] ?? 0);
  if (need && rows.filter(r=>r.siteId === row.siteId && plannedShift(r,date) === shift).length <= need) return false;
  return !work?.plans?.some(plan => plan.date === date && onDuty(row,plan) &&
    plan.assignees?.some(person => person.id === row.id));
}
