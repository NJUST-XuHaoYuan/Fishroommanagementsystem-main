const auth = require("../../utils/customer-auth");
const { returnToParent, hasNativeBack } = require("../../utils/navigation");

const filters = [
  { key: "all", title: "全部" },
  { key: "in", title: "收入" },
  { key: "out", title: "支出" }
];
const empty = () => ({ points: "", chunks: [], hasMore: false, error: "", loading: true });
const format = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const badData = () => new Error("未能核实积分记录，请重新查询");

function displayEntry(entry, key) {
  if (!entry || !Number.isSafeInteger(entry.points) || !entry.points) throw badData();
  const { kind, orderNo, days, points } = entry;
  const time = Date.parse(entry.createdAt);
  // Show the same business day even on devices outside China.
  const stamp = Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString() : "";
  const month = stamp ? stamp.slice(0, 4) + " 年 " + Number(stamp.slice(5, 7)) + " 月" : "日期不详";
  const date = stamp ? stamp.slice(5, 10) + "  " + stamp.slice(11, 16) : "时间不详";
  const labels = { analysis: "AI 鱼病分析", gift: "赠送积分", redeem: "积分兑换", return: "兑换取消退回", checkin: "每日签到" };
  const order = kind === "order" || kind === "legacy";
  const title = order ? "订单积分" : labels[kind] || "积分调整";
  const reason = kind === "analysis" ? "生成分析报告" : order ? (orderNo ? "订单 " + orderNo : "")
    : kind === "checkin" ? (Number.isSafeInteger(days) && days > 0 ? "连续第 " + days + " 天" : "")
    : typeof entry.reason === "string" ? entry.reason.trim() : "";
  return { key, title, reason, points, month, date, amount: format(Math.abs(points)) };
}

function historyPage(result, previousMonth = "") {
  if (!result || !Number.isSafeInteger(result.points) || result.points < 0 || !Array.isArray(result.entries)
      || typeof result.nextCursor !== "string" || result.nextCursor.length > 120
      || (result.nextCursor && !result.entries.length)) throw badData();
  let month = previousMonth;
  const rows = result.entries.map((entry, key) => {
    const row = displayEntry(entry, key);
    row.newMonth = row.month !== month;
    month = row.month;
    return row;
  });
  return { rows, month, points: format(result.points), cursor: result.nextCursor };
}

Page({
  data: { ...empty(), filters, direction: "all", showRules: false },
  onLoad() { this.setData({ nativeBack: hasNativeBack("pages/account/index") }); },
  onShow() { this.hidden = false; return this.load(); },
  onHide() {
    this.hidden = true;
    this.request = this.cursor = this.month = null;
    this.setData({ ...empty(), showRules: false });
  },
  onUnload() { this.hidden = true; this.request = this.cursor = this.month = null; },
  onBackTap() { returnToParent("pages/account/index"); },
  async onPullDownRefresh() {
    try { await this.load(); } finally { wx.stopPullDownRefresh(); }
  },
  onToggleRules() { this.setData({ showRules: !this.data.showRules }); },
  onFilterTap(event) {
    const { direction } = event.currentTarget.dataset;
    if (direction === this.data.direction || !filters.some(f => f.key === direction)) return;
    this.setData({ direction, showRules: false });
    return this.load();
  },
  onReachBottom() {
    if (!this.data.error && this.data.hasMore && !this.request) return this.load(true);
  },
  onRetry() {
    if (!this.request) return this.load(Boolean(this.cursor));
  },
  async load(append = false) {
    if (this.hidden || (append && (!this.cursor || this.request))) return;
    const request = this.request = {};
    if (append) this.setData({ loading: true, error: "" });
    else {
      this.cursor = this.month = "";
      this.setData(empty());
    }
    try {
      const result = await auth.pointsHistory(this.data.direction, this.cursor);
      if (this.request !== request) return;
      const { rows, points, cursor, month } = historyPage(result, this.month);
      if (cursor && cursor === this.cursor) throw badData();
      this.cursor = cursor;
      this.month = month;
      // Append one page only, keeping long histories out of individual setData payloads.
      this.setData({ points, hasMore: Boolean(cursor), loading: false,
        ...(rows.length ? { ["chunks[" + this.data.chunks.length + "]"]: { id: this.data.chunks.length, rows } } : {}) });
    } catch (error) {
      if (this.request !== request) return;
      const changed = [400, 401, 403, 409].includes(error.status);
      if (changed) this.cursor = this.month = "";
      this.setData({ ...(changed ? empty() : {}), loading: false, error: error.status === 401
        ? "请返回会员中心重新登录" : error.message || "暂时无法读取积分记录" });
    } finally {
      if (this.request === request) this.request = null;
    }
  }
});
