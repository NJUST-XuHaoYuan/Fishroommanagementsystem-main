import { addDays, dayMs, scheduleError, startOfWeek } from "./schedule-calendar.mjs";
import { digest, restDatesOf } from "./schedule-rules.mjs";
import { statutoryDays } from "./schedule-holidays.mjs";

const conflict = message => { throw scheduleError(409, message); };
const monthOf = date => date.slice(0, 7);
export const grantKey = month => "rest-month:" + month;
export const nextMonth = month => monthOf(addDays(month + "-01", 31));

export function weeksLeft(week, month) {
  const last = addDays(nextMonth(month) + "-01", -1);
  return 1 + (Date.parse(startOfWeek(last)) - Date.parse(week)) / (7 * dayMs);
}

// Carry only unused days. All effective days (including already booked future
// weeks) come from the roster itself, so a cancellation credits exactly once.
function usage(records, from) {
  const totals = new Map();
  for (const [week, data] of records) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) continue;
    for (const row of [...data.rows,...(data.retiredRows ?? [])]) {
      for (const date of restDatesOf(row)) {
        const month = monthOf(date);
        if (month < from) continue;
        const counts = totals.get(row.id) ?? new Map();
        counts.set(month, (counts.get(month) ?? 0) + 1);
        totals.set(row.id, counts);
      }
    }
  }
  return totals;
}

export async function issueGrants(profiles, records, today, put) {
  const month = monthOf(today);
  const latestKey = [...records.keys()].filter(key => key.startsWith("rest-month:") && key <= grantKey(month)).sort().at(-1);
  let ledger = records.get(latestKey);
  // Never invent years of entitlement when installing or when adding a new account.
  // The period key and the schedule advisory lock make startup and retries idempotent.
  if (!ledger || ledger.month !== month) {
    const sums = ledger && usage(records, ledger.month);
    do {
      const target = ledger ? nextMonth(ledger.month) : month;
      const previous = new Map(ledger?.grants.map(entry => [entry.personId, entry]));
      const grants = [];
      for (const {id} of profiles) {
        const prior = previous.get(id);
        if (!prior && target !== month) continue;
        const used = sums?.get(id)?.get(ledger?.month) ?? 0;
        const carry = prior ? Math.max(0, prior.carry + ledger.base + ledger.holidays + prior.adjustment - used) : 0;
        grants.push({ personId:id, carry, adjustment:0 });
      }
      ledger = { month:target, base:4, holidays:statutoryDays(target), grants };
      await put(grantKey(target), ledger);
    } while (ledger.month < month);
  } else {
    const existing = new Set(ledger.grants.map(row => row.personId));
    const added = profiles.filter(row => !existing.has(row.id)).map(row => ({personId:row.id,carry:0,adjustment:0}));
    if (added.length) {
      ledger = { ...ledger, grants: [...ledger.grants, ...added] };
      await put(grantKey(month), ledger);
    }
  }
  return ledger;
}

export function allowanceBook(records, ledger, today = ledger.month + "-01") {
  // Only elapsed civil days count as taken. Today still allows a shift change.
  const taken = new Map();
  for (const [week, data] of records) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || week>=today) continue;
    for (const row of [...data.rows,...(data.retiredRows ?? [])]) {
      const days=restDatesOf(row).filter(d=>monthOf(d)===ledger.month && d<today).length;
      if (days) taken.set(row.id,(taken.get(row.id)??0)+days);
    }
  }
  const totals = usage(records, ledger.month);
  const grants = new Map(ledger.grants.map(entry => [entry.personId,entry]));
  const sums = new Map([[ledger.month, ledger.base + ledger.holidays]]);
  // Each full year has 12 monthly base grants and 13 statutory days. Work
  // only through the two partial years even for distant calendar navigation.
  function through(month) {
    if (sums.has(month)) return sums.get(month);
    let total = sums.get(ledger.month);
    let cursor = nextMonth(ledger.month);
    while (cursor <= month) {
      if (cursor.endsWith("-01") && cursor.slice(0,4) < month.slice(0,4)) {
        const years = Number(month.slice(0,4)) - Number(cursor.slice(0,4));
        total += years * (12 * 4 + 13);
        cursor = month.slice(0,4) + "-01";
      } else {
        total += 4 + statutoryDays(cursor);
        cursor = nextMonth(cursor);
      }
    }
    sums.set(month,total);
    return total;
  }
  function balance(personId, month) {
    const grant = grants.get(personId);
    if (!grant || month < ledger.month) conflict("休息额度已更新，请刷新后重试");
    const projected = month > ledger.month;
    const holidays = projected ? statutoryDays(month) : ledger.holidays;
    const base = projected ? 4 : ledger.base;
    const booked = totals.get(personId) ?? new Map();
    const used = booked.get(month) ?? 0;
    let remaining = grant.carry + grant.adjustment + through(month);
    for (const [key,count] of booked) if (key <= month) remaining -= count;
    const adjustment = projected ? 0 : grant.adjustment;
    const carry = remaining + used - base - holidays - adjustment;
    const entry = { personId, month, base, holidays, carry, adjustment, used, remaining, projected };
    return { ...entry, version:digest(entry) };
  }
  const available = (id, month) => {
    let free = balance(id, month).remaining;
    for (const key of totals.get(id)?.keys() ?? []) {
      if (key > month) free = Math.min(free, balance(id,key).remaining);
    }
    return Math.max(0,free);
  };
  function checkChange(before, after) {
    const removed = restDatesOf(before), added = restDatesOf(after);
    const months = new Set([...removed,...added].map(monthOf));
    for (const key of totals.get(after.id)?.keys() ?? []) months.add(key);
    for (const month of months) {
      if (month < ledger.month) continue;
      const count = dates => dates.filter(date => monthOf(date) <= month).length;
      const extra = count(added) - count(removed);
      if (extra > 0 && extra > balance(after.id,month).remaining) {
        conflict(month + " 休息额度不足，请核对该月及后续已排日期");
      }
    }
  }
  function adjust(body) {
    const { personId, month, delta, expected } = body;
    if (month !== ledger.month) conflict("仅可调整当前月份的额度，请刷新后重试");
    if (!Number.isSafeInteger(delta) || !delta || Math.abs(delta) > 10000) throw scheduleError(400,"请输入有效的增减天数");
    if (balance(personId, month).version !== expected) conflict("休息额度或已排天数已变更，请刷新后重试");
    if (-delta > available(personId,month)) conflict("扣减后额度不足，请先核对已安排的休息日");
    return { ...ledger, grants: ledger.grants.map(g => g.personId === personId ? { ...g, adjustment:g.adjustment + delta } : g) };
  }
  function quotaFor(week) {
    return (row, month) => {
      // The second part of a split week inherits only what the first part did not take.
      const prior = restDatesOf(row).filter(day => monthOf(day) < month).length;
      const free = Math.max(0,available(row.id,month) - prior);
      return Math.ceil(free / weeksLeft(week,month));
    };
  }
  function summary(id,month) {
    const entry = balance(id,month);
    const elapsed = entry.projected ? 0 : taken.get(id) ?? 0;
    const booked = entry.used - elapsed;
    return { ...entry, taken:elapsed, booked, unspent:entry.remaining+booked, available:available(id,month) };
  }
  return { balance, summary, checkChange, adjust, quotaFor };
}
