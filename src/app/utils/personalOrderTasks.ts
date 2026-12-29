import type { LinkedOrderTarget } from "./linkedOrderNavigation";

export type OrderTaskFilter = "cash" | "ship" | "complete" | "all";
export type OrderTaskReadingState = { filter?: OrderTaskFilter; page?: number };
export type PersonalOrderTask = {
  orderId: string;
  orderNo: string;
  siteId: string;
  customer: string;
  createdDate: string;
  stage: string;
  remaining: number;
  cash: { since: number; balance: number; missingCount: number } | null;
  shipAt: number | null;
  completeAt: number | null;
};
export type PersonalOrderSnapshot = { asOf: number; rows: PersonalOrderTask[] };
export type OpenTaskOrder = (orderId: string, siteId: string, target: LinkedOrderTarget) => void;

const present = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const count = (v: number) => Number.isSafeInteger(v) && v >= 0;
const moment = (v: number | null) => v === null || Number.isFinite(v);

export function parsePersonalOrderTasks(value: unknown): PersonalOrderSnapshot {
  const data = value as Partial<PersonalOrderSnapshot> & { ok?: boolean } | null;
  const seen = new Set<string>();
  if (data?.ok !== true || !Number.isFinite(data.asOf) || !Array.isArray(data.rows) || data.rows.some(row => {
    if (!row || ![row.orderId, row.orderNo, row.siteId, row.customer, row.stage].every(present)
        || seen.has(row.orderId) || typeof row.createdDate !== "string" || !count(row.remaining)
        || !moment(row.shipAt) || !moment(row.completeAt)
        || (row.cash !== null && (!Number.isFinite(row.cash?.since) || !Number.isFinite(row.cash?.balance)
          || !count(row.cash?.missingCount)))) return true;
    seen.add(row.orderId);
    return false;
  })) throw new Error("订单待办暂时无法加载，请重试");
  return { asOf: data.asOf!, rows: data.rows };
}

export const orderTaskGroups = [
  { key: "cash", label: "待传凭证", rule: "收付超 2 天" },
  { key: "ship", label: "待发货", rule: "建单满 7 天" },
  { key: "complete", label: "待完单", rule: "发货满 5 天" },
] as const;

function since(row: PersonalOrderTask, filter: OrderTaskFilter) {
  if (filter === "cash") return row.cash?.since ?? null;
  if (filter === "ship") return row.shipAt;
  if (filter === "complete") return row.completeAt;
  return null;
}

const pageSize = 5;
export function orderTaskPage(rows: PersonalOrderTask[], reading: OrderTaskReadingState) {
  const counts = { cash: 0, ship: 0, complete: 0, all: rows.length };
  let attention = 0;
  for (const row of rows) {
    if (row.cash || row.shipAt !== null || row.completeAt !== null) attention++;
    for (const { key } of orderTaskGroups) if (since(row, key) !== null) counts[key]++;
  }
  const filter = reading.filter ?? orderTaskGroups.find(g => counts[g.key])?.key ?? "all";
  const ordered = rows.filter(row => filter === "all" || since(row, filter) !== null);
  ordered.sort((a, b) => filter === "all"
    ? b.createdDate.localeCompare(a.createdDate) || b.orderNo.localeCompare(a.orderNo)
    : since(a, filter)! - since(b, filter)! || a.orderNo.localeCompare(b.orderNo));
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
  const page = Math.min(pages, Math.max(1, reading.page ?? 1));
  return { filter, counts, attention, pages, page, visible: ordered.slice((page - 1) * pageSize, page * pageSize) };
}

const money = (v: number) => "¥" + Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function orderTaskDetail(row: PersonalOrderTask, filter: OrderTaskFilter, asOf: number) {
  const at = since(row, filter);
  const days = at === null ? 0 : Math.floor((asOf - at) / 86_400_000);
  if (filter === "cash" && row.cash) {
    const { balance, missingCount } = row.cash;
    const detail = [balance ? (balance > 0 ? "应收 " : "应退 ") + money(balance) : "",
      missingCount ? "补传 " + missingCount + " 笔收款凭证" : ""].filter(Boolean).join(" · ");
    return { detail, age: "未传 " + days + " 天", action: "去收银台", target: "cashier" as const };
  }
  if (filter === "ship") {
    const detail = row.stage + (row.remaining ? " · " + row.remaining + " 件" : "");
    return { detail, age: "建单 " + days + " 天", action: "处理物流", target: "logistics" as const };
  }
  if (filter === "complete") {
    return { detail: row.stage, age: (row.stage === "已自提" ? "自提 " : "发货 ") + days + " 天",
      action: "查看完成条件", target: "completion" as const };
  }
  return { detail: row.stage, age: row.createdDate || "建单日期待核实", action: "查看订单", target: "info" as const };
}
