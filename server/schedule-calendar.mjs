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

export function restLimit(headcount) {
  return headcount ? 1 + Math.ceil(headcount / 7) : 0;
}
