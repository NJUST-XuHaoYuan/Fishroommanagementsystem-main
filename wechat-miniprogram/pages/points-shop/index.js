const auth = require("../../utils/customer-auth");
const { buildUrl, getApiBaseUrl } = require("../../utils/api");
const { returnToParent } = require("../../utils/navigation");

const empty = { points: null, items: [], records: [], selected: null, notice: "", error: "" };
const statusNames = { pending: "待发放", fulfilled: "已发放", cancelled: "已取消" };
const validId = value => typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const numberText = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const timeText = value => {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
};

function shopData(result) {
  const invalid = new Error("暂时无法读取商城，请下拉刷新");
  if (!result || !integer(result.points) || !/^MF\d{8}$/.test(result.memberNo) || !/^[a-f0-9]{64}$/i.test(result.bindingKey)
    || !Array.isArray(result.items) || !Array.isArray(result.redemptions)) throw invalid;
  const items = result.items.map(item => {
    if (!item || !validId(item.id) || !integer(item.points) || !item.points || !integer(item.stock)
      || !integer(item.revision) || !item.revision || typeof item.name !== "string" || !item.name.trim()) throw invalid;
    const { id, name, points, stock, revision, imageUrl } = item;
    const prefix = "/api/mini/points-shop/images/";
    const image = typeof imageUrl === "string" && imageUrl.startsWith(prefix) && validId(imageUrl.slice(prefix.length))
      ? buildUrl(imageUrl) : "";
    const difference = result.points - points;
    return {
      id, name, points, stock, revision, image, cost: numberText(points),
      description: typeof item.description === "string" ? item.description.trim() : "",
      after: numberText(Math.max(0, difference)),
      blocked: !stock ? "已兑完" : difference < 0 ? "还差 " + numberText(-difference) + " 积分" : ""
    };
  });
  const records = result.redemptions.map(record => {
    if (!record || !validId(record.id) || typeof record.itemName !== "string" || !integer(record.points)
      || !record.points || !Object.prototype.hasOwnProperty.call(statusNames, record.status)) throw invalid;
    return {
      id: record.id, itemName: record.itemName, cost: numberText(record.points), status: record.status,
      label: statusNames[record.status], time: timeText(record.createdAt), completed: timeText(record.completedAt),
      note: typeof record.note === "string" ? record.note.trim() : ""
    };
  });
  return { items, records, points: numberText(result.points) };
}

// Keep independent retry keys when exchanges for several products lose their responses.
// A relink must never adopt the previous archive's requests.
function readTickets(key) {
  try {
    const tickets = wx.getStorageSync(key);
    if (Array.isArray(tickets)) return tickets.filter(ticket => ticket && validId(ticket.itemId)
      && integer(ticket.revision) && ticket.revision > 0 && /^[a-z0-9-]{24,64}$/i.test(ticket.mutationId));
  } catch (_) {}
  return [];
}

function clearTicket(key, ticket) {
  const remaining = readTickets(key).filter(t => t.mutationId !== ticket.mutationId);
  try {
    if (remaining.length) wx.setStorageSync(key, remaining);
    else wx.removeStorageSync(key);
  } catch (_) {}
}

function newTicket(item) {
  const random = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return { itemId: item.id, revision: item.revision, mutationId: Date.now().toString(36) + "-" + random() + random() + random() };
}

Page({
  data: { ...empty, tab: "items", loading: true, submitting: false },
  onShow() {
    this.hidden = false;
    if (!this.sending) return this.reload();
  },
  onHide() {
    this.hidden = true;
    this.request = this.context = null;
    this.setData({ ...empty, loading: true });
  },
  onUnload() { this.hidden = true; this.request = this.context = null; },
  onBackTap() { returnToParent("pages/account/index"); },
  async onPullDownRefresh() {
    try { if (!this.data.selected && !this.sending) await this.reload(); }
    finally { wx.stopPullDownRefresh(); }
  },
  onRefresh() { if (!this.data.loading && !this.sending) return this.reload(); },
  async reload(notice = "") {
    const request = this.request = {};
    this.context = null;
    this.setData({ ...empty, loading: true, submitting: false, notice });
    try {
      const result = await auth.currentPointsShop();
      if (this.request !== request) return;
      const shop = shopData(result);
      const { memberNo, bindingKey } = result;
      const key = "marineforest.shop.v1:" + getApiBaseUrl() + ":" + bindingKey;
      this.context = { key, memberNo, bindingKey };
      for (const ticket of readTickets(key)) {
        const confirmed = result.redemptions.some(entry => entry.mutationId === ticket.mutationId);
        const unchanged = shop.items.find(item => item.id === ticket.itemId && item.revision === ticket.revision);
        if (confirmed || !unchanged) {
          clearTicket(key, ticket);
          this.setData({ tab: "records" });
          notice = confirmed ? "已查到上次的兑换记录" : "商品已变动，请先核对上次的兑换记录";
        } else {
          unchanged.retry = true;
          notice = "上次兑换结果未确认，请先核对「我的兑换」。如仍需兑换，可选择原商品重试。";
        }
      }
      this.setData({ ...shop, loading: false, notice });
    } catch (error) {
      if (this.request !== request) return;
      this.context = null;
      const message = error.status === 401 ? "请返回会员中心重新登录"
        : error.status === 403 ? "请先在会员中心完成会员关联" : error.message || "商城加载失败，请重试";
      this.setData({ loading: false, error: message });
    }
  },
  onTabTap(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!this.sending && (tab === "items" || tab === "records")) this.setData({ tab });
  },
  onImageError(event) {
    const { id } = event.currentTarget.dataset;
    const index = this.data.items.findIndex(item => item.id === id);
    if (index < 0) return;
    this.setData({ ["items[" + index + "].image"]: "", ...(this.data.selected?.id === id ? { "selected.image": "" } : {}) });
  },
  onItemTap(event) {
    if (!this.context || this.sending || this.data.selected) return;
    const selected = this.data.items.find(item => item.id === event.currentTarget.dataset.id);
    if (selected) this.setData({ selected });
  },
  onCloseItem() {
    if (this.data.selected) this.setData({ selected: null });
  },
  async onRedeem() {
    const item = this.data.selected;
    const account = this.context;
    if (!item || !account || item.blocked || this.sending || this.hidden) return;
    const tickets = readTickets(account.key);
    const previous = tickets.find(t => t.itemId === item.id && t.revision === item.revision);
    if (item.retry && !previous) return this.reload("请重新核对兑换记录");
    const ticket = previous || newTicket(item);
    try { wx.setStorageSync(account.key, [...tickets.filter(t => t.itemId !== item.id), ticket]); }
    catch (_) {
      wx.showToast({ title: "无法保存兑换请求，请清理存储空间后重试", icon: "none" });
      return;
    }
    this.sending = true;
    this.setData({ submitting: true });
    let notice;
    let records = true;
    try {
      const result = await auth.redeemPoints({ ...ticket, memberNo: account.memberNo, bindingKey: account.bindingKey });
      if (!validId(result?.redemption?.id) || result.redemption.itemId !== item.id) throw new Error();
      clearTicket(account.key, ticket);
      notice = "兑换已提交，可在「我的兑换」查看进度";
    } catch (error) {
      if ([400, 401, 403, 404, 409, 422].includes(error.status)) {
        clearTicket(account.key, ticket);
        records = false;
        notice = error.message || "兑换未成功，请核对商品与积分";
      } else {
        notice = "兑换结果尚未确认，请先核对记录";
      }
    } finally {
      this.sending = false;
    }
    if (this.hidden) return;
    if (this.context !== account) return this.reload();
    this.setData({ tab: records ? "records" : "items" });
    return this.reload(notice);
  }
});
