const auth = require("../../utils/customer-auth");
const { buildUrl, getApiBaseUrl } = require("../../utils/api");
const { returnToParent } = require("../../utils/navigation");
const { readTickets, newTicket, clearTicket, saveTicket, validId, integer } = require("../../utils/exchange-tickets");

const faces = [1000, 500, 200, 100, 88, 50, 10];
const empty = { points: "", total: "", count: 0, available: [], history: [], offers: [],
  selected: null, notice: "", error: "", loading: true, submitting: false };
const format = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
function time(value) {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
}
function note(amount) {
  return { voucherAmount: amount, value: format(amount), image: buildUrl("/assets/vouchers-v1/" + amount + ".jpg"),
    cost: format(amount * 100) };
}

function walletData(result) {
  const invalid = new Error("暂时无法读取券包，请下拉刷新");
  if (!result || !integer(result.points) || !/^MF\d{8}$/.test(result.memberNo) || !/^[a-f0-9]{64}$/i.test(result.bindingKey)
    || !Array.isArray(result.items) || result.items.length > 1 || !Array.isArray(result.redemptions)) throw invalid;
  const offers = [], available = [], history = [], seen = new Set();
  const item = result.items[0];
  if (result.items.length) {
    if (!item || !validId(item.id) || !integer(item.stock) || !integer(item.revision) || !item.revision ||
        !Array.isArray(item.voucherAmounts) || item.variants) throw invalid;
    const values = faces.filter(n => item.voucherAmounts.includes(n));
    if (!values.length || values.length !== item.voucherAmounts.length || item.points !== values[values.length - 1] * 100) throw invalid;
    for (const n of values) {
      const after = result.points - n * 100;
      offers.push({ ...note(n), id: item.id, revision: item.revision, offer: true, after: format(Math.max(0, after)),
        description: typeof item.description === "string" ? item.description.trim() : "",
        blocked: !item.stock ? "已兑完" : after < 0 ? "还差 " + format(-after) + " 积分" : "" });
    }
  }
  let total = 0;
  for (const r of result.redemptions) {
    if (!r || !validId(r.id) || seen.has(r.id) || !faces.includes(r.voucherAmount) || r.points !== r.voucherAmount * 100
        || !["fulfilled", "pending", "cancelled"].includes(r.status) || (r.quantity ?? 1) !== 1 ||
        (r.usedAt != null && (r.status !== "fulfilled" || !time(r.usedAt) || typeof r.orderNo !== "string"))) throw invalid;
    seen.add(r.id);
    const active = r.status === "fulfilled" && r.usedAt == null;
    const label = active ? "可使用" : r.usedAt ? "已使用" : r.status === "pending" ? "待发放" : "已取消";
    const row = { ...note(r.voucherAmount), id: r.id, label, active, orderNo: r.usedAt ? r.orderNo : "",
      issued: time(r.completedAt || r.createdAt), created: time(r.createdAt), used: time(r.usedAt),
      note: typeof r.note === "string" ? r.note.trim() : "" };
    if (active) {
      total += r.voucherAmount;
      available.push(row);
    } else history.push(row);
  }
  available.sort((a, b) => b.voucherAmount - a.voucherAmount);
  history.sort((a, b) => (b.used || b.issued).localeCompare(a.used || a.issued));
  return { offers, available, history, points: format(result.points), count: available.length, total: format(total) };
}

Page({
  data: { ...empty, tab: "available" },
  onLoad(options = {}) {
    // The native title bar already has a back arrow on a normal page stack.
    // Keep a named fallback only for direct launches or unexpected parents.
    const fromShop = options.from === "shop";
    const stack = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const parent = fromShop ? "pages/points-shop/index" : "pages/account/index";
    this.setData({ fromShop, nativeBack: stack[stack.length - 2]?.route === parent });
    if (!fromShop) return;
    this.chosenTab = "offers";
    const amount = Number(options.amount), revision = Number(options.revision);
    if (validId(options.itemId) && faces.includes(amount) && integer(revision) && revision > 0) {
      this.shopOffer = { id: options.itemId, revision, amount };
    }
  },
  onShow() {
    this.hidden = false;
    if (!this.sending) return this.reload();
  },
  onHide() {
    this.hidden = true;
    this.request = this.context = null;
    this.setData({ ...empty });
  },
  onUnload() { this.hidden = true; this.request = this.context = null; },
  onBackTap() { returnToParent(this.data.fromShop ? "pages/points-shop/index" : "pages/account/index"); },
  async onPullDownRefresh() {
    try { if (!this.data.selected && !this.sending) await this.reload(); }
    finally { wx.stopPullDownRefresh(); }
  },
  onRefresh() { if (!this.data.loading && !this.sending) return this.reload(); },
  async reload(notice = "", target) {
    const request = this.request = {};
    this.context = null;
    this.setData({ ...empty, notice });
    try {
      const result = await auth.currentVouchers();
      if (this.request !== request) return;
      const wallet = walletData(result);
      const { memberNo, bindingKey } = result;
      const key = "marineforest.shop.v1:" + getApiBaseUrl() + ":" + bindingKey;
      this.context = { key, memberNo, bindingKey };
      let tab = target || this.chosenTab || (wallet.count ? "available" : wallet.history.some(r => r.label === "待发放") ? "history" : "offers");
      for (const pending of readTickets(key)) {
        if (pending.voucherAmount === undefined) continue;
        const confirmed = result.redemptions.find(r => r.mutationId === pending.mutationId);
        const retry = wallet.offers.find(r => r.id === pending.itemId && r.revision === pending.revision && r.voucherAmount === pending.voucherAmount);
        if (confirmed || !retry) {
          clearTicket(key, pending);
          tab = confirmed && wallet.available.some(r => r.id === confirmed.id) ? "available" : "history";
          notice = confirmed ? "已查到上次的兑换记录" : "兑换信息已变化，请先核对券包和记录";
        } else {
          retry.retry = true;
          tab = "offers";
          for (const offer of wallet.offers) if (offer !== retry) offer.blocked = "请先核对上次兑换";
          notice = "上次兑换结果未确认，可点 " + retry.value + " 元券重试，不会重复扣分。";
        }
      }
      const requested = this.shopOffer;
      this.shopOffer = null;
      if (requested && !notice && tab === "offers") {
        const match = wallet.offers.find(offer => offer.id === requested.id && offer.revision === requested.revision &&
          offer.voucherAmount === requested.amount);
        if (!match) notice = "商品已更新，请重新选择面额";
        else if (match.blocked) notice = match.blocked;
        else wallet.selected = match;
      }
      this.chosenTab = tab;
      this.setData({ ...wallet, notice, tab, loading: false });
    } catch (error) {
      if (this.request !== request) return;
      this.context = null;
      this.setData({ loading: false, error: error.status === 401 ? "请返回会员中心重新登录"
        : error.status === 403 ? "请先在会员中心完成会员关联" : error.message || "券包加载失败，请重试" });
    }
  },
  onTabTap(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!this.context || this.sending || this.data.selected || !["available", "offers", "history"].includes(tab)) return;
    this.chosenTab = tab;
    this.setData({ tab, notice: "" });
  },
  onNoteTap(event) {
    if (!this.context || this.sending || this.data.selected) return;
    const { id, amount } = event.currentTarget.dataset;
    const selected = this.data[this.data.tab].find(row => row.id === id && row.voucherAmount === Number(amount));
    if (selected) this.setData({ selected });
  },
  onImageError(event) {
    const src = event.currentTarget.dataset.src;
    if (!src) return;
    const patch = {};
    for (const key of ["offers", "available", "history"]) {
      this.data[key].forEach((r, i) => { if (r.image === src) patch[key + "[" + i + "].image"] = ""; });
    }
    if (this.data.selected?.image === src) patch["selected.image"] = "";
    if (Object.keys(patch).length) this.setData(patch);
  },
  onCloseNote() { if (this.data.selected) this.setData({ selected: null }); },
  async onRedeem() {
    const item = this.data.selected, account = this.context;
    if (!item?.offer || !account || this.sending || this.hidden || item.blocked) return;
    const previous = readTickets(account.key).find(t => t.itemId === item.id);
    if (Boolean(item.retry) !== Boolean(previous) || (previous &&
        (previous.revision !== item.revision || previous.voucherAmount !== item.voucherAmount))) {
      return this.reload("请先核对上次的兑换记录");
    }
    const ticket = previous || newTicket(item);
    try { saveTicket(account.key, ticket); }
    catch (_) { wx.showToast({ title: "无法保存兑换请求，请清理存储空间后重试", icon: "none" }); return; }
    this.sending = true;
    this.setData({ submitting: true });
    let notice, tab = "offers";
    try {
      const result = await auth.redeemVoucher({ ...ticket, memberNo: account.memberNo, bindingKey: account.bindingKey });
      const r = result?.redemption;
      if (!validId(r?.id) || r.itemId !== item.id || r.voucherAmount !== item.voucherAmount ||
          r.points !== item.voucherAmount * 100 || r.status !== "fulfilled") throw new Error();
      clearTicket(account.key, ticket);
      tab = "available";
      notice = item.value + " 元抵扣券已到账，建单时请告诉客服。";
    } catch (error) {
      if ([400, 401, 403, 404, 409, 422].includes(error.status)) {
        clearTicket(account.key, ticket);
        notice = error.message || "兑换未成功，请核对面额与积分";
      } else notice = "正在核对兑换结果，请勿重复提交";
    } finally { this.sending = false; }
    if (this.hidden) return;
    if (this.context !== account) return this.reload();
    return this.reload(notice, tab);
  }
});
