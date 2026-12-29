export const siteNames = { nanjing: "南京", jiangyin: "江阴" } as const;
export const shiftNames = { early: "早班", late: "晚班", rest: "休息" } as const;
export const planNames = { arrival: "到货", shipping: "预期发货", maintenance: "维护" } as const;
export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export type SiteId = keyof typeof siteNames;
export type Shift = "early" | "late";
export type PlanKind = keyof typeof planNames;
export type Profile = { id: string; name: string; siteId: SiteId | ""; shift: Shift; restWeekday?: number };
export type Member = Profile & {
  source: "default" | "admin" | "self" | "open";
  wishDates?: string[]; flexDates?: string[];
  restDates?: string[]; restDate?: string; restChosen?: boolean;
  restSource: "self" | "admin" | "auto" | "approved" | "";
  days: Record<string, Shift>;
  version: string;
};
export type Need = { early: number | null; late: number | null; version:string };
export type DayNeed = Need & { date:string; siteId:SiteId; custom:boolean };
export type WeekWork = { needs:DayNeed[]; plans:Plan[] };
export type Plan = { shift?: Shift | ""; assignees?: Pick<Profile,"id" | "name">[]; id: string; note: string; siteId: SiteId; date: string; kind: PlanKind; version: string };
export type Forecast = { siteId: SiteId; date: string; orders: number; fish: number };
type Capacity = Record<SiteId, { limit: number; joiningLimit: number; leavingLimit: number }>;
export type RestBalance = {
  personId: string; month: string; base: number; holidays: number; carry: number;
  taken:number; booked:number; unspent:number; available:number;
  adjustment: number; used: number; remaining: number; projected: boolean; version: string;
};
export type RestApplication = {
  id: string; personId: string; name: string; siteId: SiteId; week: string;
  addDates: string[]; removeDates: string[]; reason: string;
  status: "pending" | "approved" | "rejected"; createdAt: string;
};
export type Schedule = {
  rotaStart?: string; plannedThrough?: string;
  earlier?: { until: string; rows: Member[]; capacity: Capacity };
  admin: boolean; me: string; week: string; dates: string[];
  today: string; currentWeek: string; nextWeek: string;
  currentRows: Member[]; currentCapacity: Capacity; nextClosed: boolean;
  balances: RestBalance[]; applications: RestApplication[];
  rows: Member[]; nextRows?: Member[]; capacity: Capacity; nextCapacity: Capacity;
  standards: Record<SiteId,Need>; coverage:Record<string,WeekWork>;
  plans: Plan[]; forecast: Forecast[]; profiles?: Profile[]; defaultsVersion?: string;
};
export function firstEditable(board: Schedule) {
  return board.rotaStart && board.rotaStart > board.today ? board.rotaStart : board.today;
}

export function dayRoster(board: Schedule, date: string) {
  return board.earlier && date < board.earlier.until ? board.earlier : board;
}

export const signedDays = (days: number) => (days > 0 ? "+" : "") + days;

export type Panel =
  | { type: "choose" }
  | { type: "needs"; date?: string }
  | { type: "request"; week: string; date?: string }
  | { type: "applications" }
  | { type: "balances" }
  | { type: "adjust"; personId: string }
  | { type: "review"; application: RestApplication; approve: boolean }
  | { type: "assign"; personId: string; date?: string; week?: string }
  | { type: "defaults" }
  | { type: "day"; date: string }
  | { type: "plan"; date: string; plan?: Plan };
export type Command = { action: "choose" | "signal" | "standards" | "needs" | "assign" | "defaults" | "requestRest" | "reviewRest" | "adjustRest" | "savePlan" | "removePlan"; week: string; [key: string]: unknown };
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

// Older, already settled weeks may still carry a single restDate.
export function restDays(member: Pick<Member, "restDates" | "restDate">) {
  return member.restDates ?? (member.restDate ? [member.restDate] : []);
}

export function toggleRest(dates: string[], date: string) {
  return dates.includes(date) ? dates.filter(day => day !== date) : [...dates, date].sort();
}

export function restChanges(previous: string[], selected: string[]) {
  return {
    addDates: selected.filter(day => !previous.includes(day)),
    removeDates: previous.filter(day => !selected.includes(day)),
  };
}

export function canChooseNext(board: Schedule, member: Member) {
  return !board.nextClosed && member.source !== "admin";
}

export function pendingRest(board: Schedule, week: string) {
  return board.applications.find(item => item.status === "pending" && item.personId === board.me && item.week === week);
}

// Show the after-selection balance, counting the original dates only once.
// Changes in an earlier month also affect the following month's carry.
export function restPreview(balances: RestBalance[], member: Member, week: string, selected: string[]) {
  const changes = restChanges(restDays(member), selected);
  const first = week.slice(0, 7);
  const last = offsetDate(week, 6).slice(0, 7);
  const entries = balances.filter(entry => entry.personId === member.id && entry.month >= first && entry.month <= last)
    .sort((a, b) => a.month.localeCompare(b.month))
    .map(entry => {
      const count = (dates: string[]) => dates.filter(day => day.slice(0, 7) <= entry.month).length;
      const after = entry.remaining + count(changes.removeDates) - count(changes.addDates);
      return { ...entry, after, bookableAfter:after };
    });
  return entries;
}

export function restSlots(rows: Member[], member: Member, siteId: SiteId, capacity: Capacity, week: string) {
  const limit = siteId === member.siteId ? capacity[siteId].limit : capacity[siteId].joiningLimit;
  return weekdays.map((weekday, index) => {
    const date = offsetDate(week, index);
    const others = rows.filter(row => row.siteId === siteId && restDays(row).includes(date) && row.id !== member.id);
    const keeping = siteId === member.siteId && restDays(member).includes(date);
    return { weekday, date, others, limit, full: !keeping && others.length >= limit };
  });
}

export function shiftOn(member: Member, date: string) {
  return restDays(member).includes(date) ? "rest" : member.days[date] || member.shift;
}

export function scheduleRequestId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}

// Yesterday needs to be available even on a Monday. Keep the other three
// weeks ahead of the focus week for taller displays and forward scrolling.
export const timelineBefore = 1;
export const timelineWeeks = 5;
export const firstScheduleMonday = "2000-01-03";
export const lastScheduleMonday = "2099-12-28";

export type TimelineTarget = "day" | "week";

export function firstVisibleDate(date: string, target: TimelineTarget = "day") {
  const first = target === "week" ? monday(date) : offsetDate(date, -1);
  return first < firstScheduleMonday ? firstScheduleMonday : first;
}

export function visibleWeek(first: string) {
  return monday(offsetDate(first, 1));
}

export function timelineStart(date: string) {
  const first = offsetDate(monday(date), -timelineBefore * 7);
  const latest = offsetDate(lastScheduleMonday, -7 * (timelineWeeks - 1));
  return first < firstScheduleMonday ? firstScheduleMonday : first > latest ? latest : first;
}

type ScheduleSlice = Pick<Schedule, "week" | "dates" | "rows" | "capacity" | "plans" | "forecast" | "earlier">;
export type SchedulePage = Schedule & { weeks: ScheduleSlice[] };

export function scheduleBoards(page: SchedulePage): Schedule[] {
  // The server omits nextRows when the FIRST requested week itself is next week.
  const { weeks, earlier: _firstWeekArchive, ...shared } = page;
  const nextRows = shared.nextRows ?? shared.rows;
  const coverage = {...shared.coverage};
  for (const slice of weeks) coverage[slice.week] = {needs:coverage[slice.week]?.needs ?? [], plans:slice.plans};
  return weeks.map(slice => ({ ...shared, ...slice, coverage, nextRows }));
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
