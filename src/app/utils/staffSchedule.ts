export const siteNames = { nanjing: "南京", jiangyin: "江阴" } as const;
export const shiftNames = { early: "早班", late: "晚班", rest: "休息" } as const;
export const planNames = { arrival: "到货", shipping: "预期发货", maintenance: "维护" } as const;
export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export type SiteId = keyof typeof siteNames;
export type Shift = "early" | "late";
export type PlanKind = keyof typeof planNames;
export type Profile = { id: string; name: string; siteId: SiteId | ""; shift: Shift };
export type Member = Profile & {
  source: "default" | "admin" | "self" | "open";
  restDate: string;
  restSource: "self" | "admin" | "auto" | "";
  days: Record<string, Shift>;
  version: string;
};
export type Plan = { id: string; note: string; siteId: SiteId; date: string; kind: PlanKind; version: string };
export type Forecast = { siteId: SiteId; date: string; orders: number; fish: number };
type Capacity = Record<SiteId, { limit: number; joiningLimit: number; leavingLimit: number }>;
export type Schedule = {
  admin: boolean; me: string; week: string; dates: string[];
  today: string; currentWeek: string; nextWeek: string;
  rows: Member[]; nextRows?: Member[]; capacity: Capacity; nextCapacity: Capacity;
  plans: Plan[]; forecast: Forecast[]; profiles?: Profile[]; defaultsVersion?: string;
};
export type Panel =
  | { type: "choose" }
  | { type: "assign"; personId: string; date?: string }
  | { type: "defaults" }
  | { type: "day"; date: string }
  | { type: "plan"; date: string; plan?: Plan };
export type Command = { action: "choose" | "assign" | "defaults" | "savePlan" | "removePlan"; week: string; [key: string]: unknown };
export type SubmitSchedule = (command: Command, message: string, siteId?: SiteId) => void;

export function offsetDate(value: string, days: number): string {
  return new Date(Date.parse(value) + days * 86_400_000).toISOString().slice(0, 10);
}

export function monday(value: string): string {
  return offsetDate(value, -((new Date(value).getUTCDay() + 6) % 7));
}

export const shortDate = (day: string) => day.slice(5).replace("-", "/");
export const displayDay = (day: string) => shortDate(day) + " " + weekdays[(new Date(day).getUTCDay() + 6) % 7];
export function weekRange(week: string) {
  const end = offsetDate(week, 6);
  const label = (date: string, year: boolean) => (year ? date.slice(0, 4) + " 年 " : "") +
    Number(date.slice(5, 7)) + " 月 " + Number(date.slice(8)) + " 日";
  return label(week, true) + " – " + label(end, week.slice(0, 4) !== end.slice(0, 4));
}

export function siteMembers(rows: Member[], siteId: string, me: string) {
  const members = rows.filter(row => row.siteId === siteId);
  return members.sort((a, b) => Number(b.id === me) - Number(a.id === me));
}

export function restSlots(rows: Member[], member: Member, siteId: SiteId, capacity: Capacity, week: string) {
  const limit = siteId === member.siteId ? capacity[siteId].limit : capacity[siteId].joiningLimit;
  return weekdays.map((weekday, index) => {
    const date = offsetDate(week, index);
    const others = rows.filter(row => row.siteId === siteId && row.restDate === date && row.id !== member.id);
    const keeping = siteId === member.siteId && date === member.restDate;
    return { weekday, date, others, limit, full: !keeping && others.length >= limit };
  });
}

export function shiftOn(member: Member, date: string) {
  return member.restDate === date ? "rest" : member.days[date] || member.shift;
}

export function scheduleRequestId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}

// Place the focus date in week four so even a tall display has enough rows
// above it, with at least one more week below for continuous scrolling.
export const timelineBefore = 3;
export const timelineWeeks = 5;
export const firstScheduleMonday = "2000-01-03";
export const lastScheduleMonday = "2099-12-28";

export function timelineStart(date: string) {
  const first = offsetDate(monday(date), -timelineBefore * 7);
  const latest = offsetDate(lastScheduleMonday, -7 * (timelineWeeks - 1));
  return first < firstScheduleMonday ? firstScheduleMonday : first > latest ? latest : first;
}

type ScheduleSlice = Pick<Schedule, "week" | "dates" | "rows" | "capacity" | "plans" | "forecast">;
export type SchedulePage = Schedule & { weeks: ScheduleSlice[] };

export function scheduleBoards(page: SchedulePage): Schedule[] {
  // The server omits nextRows when the FIRST requested week itself is next week.
  const { weeks, ...shared } = page;
  const nextRows = shared.nextRows ?? shared.rows;
  return weeks.map(slice => ({ ...shared, ...slice, nextRows }));
}

export function staffColumns(weeks: Schedule[], site: SiteId) {
  const columns = new Map<string, Member>();
  // A person can change sites between weeks. Keep one column per employee
  // and look up the actual row separately for every date.
  for (const board of weeks) {
    for (const row of board.rows) {
      if (row.siteId === site) columns.set(row.id, row);
    }
  }
  return siteMembers([...columns.values()], site, weeks[0]?.me);
}
