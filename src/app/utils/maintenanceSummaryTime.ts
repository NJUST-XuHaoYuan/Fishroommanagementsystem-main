export type MaintenanceSummaryTime = {
  dateLabel: string;
  timeLabel: string;
  tone: "today" | "yesterday" | "dayBefore" | "older";
  fullLabel: string;
};

type CalendarTime = { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number };
const DAY_MS = 86_400_000;
const pad = (value: number, length = 2) => String(value).padStart(length, "0");
const shanghaiFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", calendar: "gregory", numberingSystem: "latn",
  era: "short", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function shanghaiTime(timestamp: number): CalendarTime | null {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(shanghaiFormatter.formatToParts(date).map(part => [part.type, part.value]));
  if (parts.era !== "AD" || Number(parts.year) < 1 || Number(parts.year) > 9999) return null;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second), millisecond: date.getUTCMilliseconds(),
  };
}

// UTC is only used as a calendar-day index, so DST cannot turn yesterday into today.
function dayIndex(value: CalendarTime): number {
  const date = new Date(0);
  date.setUTCFullYear(value.year, value.month - 1, value.day);
  return date.getTime() / DAY_MS;
}

function timeOfDay(value: CalendarTime): number {
  return ((value.hour * 60 + value.minute) * 60 + value.second) * 1000 + value.millisecond;
}

function parseTime(value: string): { calendar: CalendarTime; hasTime: boolean; timestamp: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value.trim());
  if (!match) return null;
  let calendar: CalendarTime = {
    year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4] || 0), minute: Number(match[5] || 0), second: Number(match[6] || 0),
    millisecond: Number((match[7] || "").padEnd(3, "0").slice(0, 3)),
  };
  const { year, month, day, hour, minute, second } = calendar;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1] || hour > 23 || minute > 59 || second > 59) return null;
  const zone = match[8];
  const wallClock = dayIndex(calendar) * DAY_MS + timeOfDay(calendar);
  let timestamp = wallClock;
  if (zone) {
    const offset = zone.toUpperCase() === "Z" ? "0000" : zone.slice(1).replace(":", "");
    const offsetHours = Number(offset.slice(0, 2)), offsetMinutes = Number(offset.slice(2));
    if (offsetHours > 23 || offsetMinutes > 59) return null;
    const offsetMs = (offsetHours * 60 + offsetMinutes) * 60_000 * (zone.startsWith("-") ? -1 : 1);
    timestamp = wallClock - offsetMs;
    const converted = shanghaiTime(timestamp);
    if (!converted) return null;
    calendar = converted;
  } else {
    // Resolve the Shanghai offset, including historical DST, without using the device timezone.
    timestamp = wallClock - 8 * 3_600_000;
    for (let attempt = 0; attempt < 2; attempt++) {
      const observed = shanghaiTime(timestamp);
      if (!observed) return null;
      const correction = wallClock - (dayIndex(observed) * DAY_MS + timeOfDay(observed));
      if (!correction) break;
      timestamp += correction;
    }
    const resolved = shanghaiTime(timestamp);
    if (!resolved || dayIndex(resolved) * DAY_MS + timeOfDay(resolved) !== wallClock) return null;
  }
  // Stored timestamps without a zone are already Shanghai wall-clock times.
  return { calendar, hasTime: match[4] !== undefined, timestamp };
}

/** Full-resolution instant for ordering records; display labels intentionally omit seconds. */
export function maintenanceSummaryTimestamp(value: string): number | null {
  return typeof value === "string" ? parseTime(value)?.timestamp ?? null : null;
}

export function formatMaintenanceSummaryTime(value: string, now: Date | number = Date.now()): MaintenanceSummaryTime | null {
  if (typeof value !== "string") return null;
  const parsed = parseTime(value), current = shanghaiTime(now instanceof Date ? now.getTime() : now);
  if (!parsed || !current) return null;
  const { calendar, hasTime } = parsed;
  const daysAgo = dayIndex(current) - dayIndex(calendar);
  const future = daysAgo < 0 || daysAgo === 0 && hasTime && timeOfDay(calendar) > timeOfDay(current);
  const tone = !future && daysAgo === 0 ? "today" : daysAgo === 1 ? "yesterday" : daysAgo === 2 ? "dayBefore" : "older";
  const date = `${pad(calendar.year, 4)}-${pad(calendar.month)}-${pad(calendar.day)}`;
  const timeLabel = hasTime ? `${pad(calendar.hour)}:${pad(calendar.minute)}` : "";
  return {
    dateLabel: tone === "today" ? "今天" : tone === "yesterday" ? "昨天" : tone === "dayBefore" ? "前天" : date,
    timeLabel, tone, fullLabel: `${date}${timeLabel ? ` ${timeLabel}` : ""}`,
  };
}
