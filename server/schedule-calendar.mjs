// Dates are civil dates in China. UTC arithmetic on the date portion avoids
// local clock, DST and year-boundary differences between the app and database.
export const scheduleSites = ["nanjing", "jiangyin"];
export const workShifts = ["early", "late"];
export const dayMs = 86_400_000;

export function scheduleError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode, schedule: true });
}

export function isScheduleDay(value) {
  return typeof value === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function chinaToday(now = Date.now()) {
  return new Date(Number(now) + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function addDays(day, amount) {
  return new Date(Date.parse(day) + amount * dayMs).toISOString().slice(0, 10);
}

// The choice window closes at noon on the Saturday before the target week.
// Keep the same instant for self-service, automatic allocation and timer retries.
export function restCutoffTime(week) {
  return Date.parse(addDays(week, -2) + "T12:00:00+08:00");
}

export function isRestCutoff(week, now = Date.now()) {
  return Number(now) >= restCutoffTime(week);
}

export function startOfWeek(day) {
  return addDays(day, -((new Date(day).getUTCDay() + 6) % 7));
}

export function scheduleCalendar(weekStart, now = Date.now()) {
  const today = chinaToday(now);
  const currentWeek = startOfWeek(today);
  const nextWeek = addDays(currentWeek, 7);
  const week = weekStart === undefined || weekStart === null ? currentWeek : weekStart;
  if (!isScheduleDay(week) || startOfWeek(week) !== week) throw scheduleError(400, "请选择有效的周一日期");
  const dates = Array.from({ length: 7 }, (_, index) => addDays(week, index));
  return { today, currentWeek, nextWeek, week, dates };
}

// A missing range preserves the legacy single-week response. A relative
// window is resolved after locking, so the server owns the week boundary.
export function scheduleRange(params) {
  const counts = params.getAll("weeks");
  const offsets = params.getAll("before");
  if (!counts.length && !offsets.length) return undefined;
  if (counts.length !== 1 || !/^[1-5]$/.test(counts[0])) {
    throw scheduleError(400, "请一次查看 1 至 5 周排班");
  }
  if (params.getAll("week").length > 1 || (offsets.length && params.has("week"))) {
    throw scheduleError(400, "请只指定一个排班起点");
  }
  const count = Number(counts[0]);
  const offset = offsets[0] ?? "0";
  if (offsets.length > 1 || !/^[0-4]$/.test(offset) || Number(offset) >= count) {
    throw scheduleError(400, "回看周数应小于总周数");
  }
  return { count, before: Number(offset) };
}

export function scheduleCalendars(weekStart, range, now = Date.now()) {
  const first = scheduleCalendar(weekStart, now);
  if (!range) return [first];
  return Array.from({ length: range.count }, (_, index) => {
    const offset = index - range.before;
    return offset === 0 ? first : scheduleCalendar(addDays(first.week, offset * 7), now);
  });
}

export function restLimit(headcount) {
  return headcount ? 1 + Math.ceil(headcount / 7) : 0;
}
