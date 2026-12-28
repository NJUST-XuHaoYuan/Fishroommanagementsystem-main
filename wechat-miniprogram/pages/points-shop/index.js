const auth = require("../../utils/customer-auth");
const { buildUrl, getApiBaseUrl } = require("../../utils/api");
const { returnToParent } = require("../../utils/navigation");

const filters = { query: "", categoryIndex: 0, stockOnly: false, enoughOnly: false };
const empty = { ...filters, points: null, items: [], categories: [], hasFilters: false, records: [], selected: null, notice: "", error: "" };
const statusNames = { pending: "待发放", fulfilled: "已发放", cancelled: "已取消" };
const validId = value => typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const pointsPerYuan = 100;
const voucherOptions = [10, 50, 88, 100, 200, 500, 1000];
const voucherImage = amount => buildUrl("/assets/vouchers-v1/" + amount + ".jpg");
const numberText = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const timeText = value => {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
};

function pricedItem(item, available, selection = {}, retry = false) {
  const { voucherAmount, variantName, quantity = 1 } = selection;
  const variant = item.variants.find(v => v.name === variantName);
  const price = voucherAmount ? voucherAmount * pointsPerYuan : variant ? variant.points : item.basePoints;
  const optionStock = variant ? variant.stock : item.stock;
  const maxQuantity = voucherAmount ? 1 : Math.min(99, optionStock, Math.floor(1_000_000 / price));
  const points = price * quantity;
  const difference = available - points;
  const choose = (item.voucherAmounts.length > 1 || item.variants.length > 1) && !retry;
  const fromPrice = choose && (voucherAmount || item.variants.some(v => v.stock && v.points > price));
  let blocked = "";
  if (!optionStock) blocked = "已兑完";
  else if (!quantity) blocked = "请输入兑换数量";
  else if (quantity > maxQuantity) blocked = "本次最多兑换 " + maxQuantity + " 件";
  else if (difference < 0) blocked = "还差 " + numberText(-difference) + " 积分";
  return {
    ...item, retry, choose, fromPrice: !!fromPrice, quantity, maxQuantity, optionStock, blocked,
    ...(variant ? { variantName: variant.name } : {}),
    ...(voucherAmount ? {
      voucherAmount, image: voucherImage(voucherAmount),
      caption: choose ? item.voucherAmounts.length + " 种面额可选" : (retry ? "上次选择 " : "面额 ") + voucherAmount + " 元"
    } : { caption: choose ? item.variants.length + " 种规格可选" : variant ? variant.name : item.description }),
    unitCost: numberText(price), points, cost: numberText(points), after: numberText(Math.max(0, difference))
  };
}

function visibleItems(catalog, filter, category, available) {
  const terms = filter.query.trim().toLowerCase().split(/\s+/);
  return catalog.filter(item => {
    if (category && item.category !== category) return false;
    if (filter.stockOnly && !item.stock) return false;
    if (filter.enoughOnly && item.points > available) return false;
    const text = [item.name, item.category, item.description, ...item.variants.map(v => v.name),
      ...item.voucherAmounts.map(amount => amount + "元")].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  });
}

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
    let voucherAmounts = [];
    if (item.voucherAmounts !== undefined) {
      if (!Array.isArray(item.voucherAmounts)) throw invalid;
      voucherAmounts = voucherOptions.filter(amount => item.voucherAmounts.includes(amount));
      if (!voucherAmounts.length || voucherAmounts.length !== item.voucherAmounts.length
        || voucherAmounts[0] * pointsPerYuan !== points) throw invalid;
    }
    let variants = [];
    if (item.variants !== undefined) {
      if (voucherAmounts.length || !Array.isArray(item.variants) || !item.variants.length || item.variants.length > 20
        || item.variants.some(v => !v || typeof v.name !== "string" || !v.name.trim() || !integer(v.stock)
          || !integer(v.points) || !v.points || v.points > 1_000_000)
        || new Set(item.variants.map(v => v.name)).size !== item.variants.length
        || Math.min(...item.variants.map(v => v.points)) !== points
        || item.variants.reduce((sum, v) => sum + v.stock, 0) !== stock) throw invalid;
      variants = item.variants.map(v => ({ name: v.name, stock: v.stock, points: v.points, cost: numberText(v.points) }));
    }
    // Show the lowest price that can actually be redeemed, ignoring sold-out options.
    const first = variants.filter(v => !stock || v.stock > 0).sort((a, b) => a.points - b.points)[0];
    return pricedItem({
      id, name, basePoints: points, stock, revision, image, voucherAmounts, variants,
      category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "其他",
      description: typeof item.description === "string" ? item.description.trim() : ""
    }, result.points, { voucherAmount: voucherAmounts[0], variantName: first?.name });
  });
  const records = result.redemptions.map(record => {
    if (!record || !validId(record.id) || typeof record.itemName !== "string" || !integer(record.points)
      || !record.points || !Object.prototype.hasOwnProperty.call(statusNames, record.status)) throw invalid;
    return {
      id: record.id, itemName: record.itemName, cost: numberText(record.points), status: record.status,
      image: voucherOptions.includes(record.voucherAmount) ? voucherImage(record.voucherAmount) : "",
      label: statusNames[record.status], time: timeText(record.createdAt), completed: timeText(record.completedAt),
      note: typeof record.note === "string" ? record.note.trim() : ""
    };
  });
  return { items, records, points: numberText(result.points), hasFilters: items.length > 1,
    categories: ["全部分类", ...new Set(items.map(item => item.category))] };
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
  return {
    itemId: item.id, revision: item.revision, mutationId: Date.now().toString(36) + "-" + random() + random() + random(),
    ...(item.voucherAmount ? { voucherAmount: item.voucherAmount } : {}),
    ...(item.variantName ? { variantName: item.variantName } : {}),
    ...(item.quantity > 1 ? { quantity: item.quantity } : {})
  };
}

function canRetry(item, ticket) {
  const { voucherAmount, variantName, quantity = 1 } = ticket;
  if (item.voucherAmounts.length) return quantity === 1 && variantName === undefined && item.voucherAmounts.includes(voucherAmount);
  return voucherAmount === undefined && integer(quantity) && quantity >= 1 && quantity <= 99
    && (item.variants.length ? item.variants.some(v => v.name === variantName) : variantName === undefined);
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
      this.context = { key, memberNo, bindingKey, available: result.points, catalog: shop.items };
      for (const ticket of readTickets(key)) {
        const confirmed = result.redemptions.some(entry => entry.mutationId === ticket.mutationId);
        const unchanged = shop.items.find(item => item.id === ticket.itemId && item.revision === ticket.revision);
        if (confirmed || !unchanged || !canRetry(unchanged, ticket)) {
          clearTicket(key, ticket);
          this.setData({ tab: "records" });
          notice = confirmed ? "已查到上次的兑换记录" : "商品已变动，请先核对上次的兑换记录";
        } else {
          // Retrying must preserve exactly the original face value, specification and quantity.
          Object.assign(unchanged, pricedItem(unchanged, result.points, ticket, true));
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
  filterShop(patch) {
    if (!this.context || !this.data.hasFilters || this.sending || this.data.selected) return;
    const next = { ...this.data, ...patch };
    const category = next.categoryIndex ? next.categories[next.categoryIndex] : "";
    this.setData({ ...patch, items: visibleItems(this.context.catalog, next, category, this.context.available) });
  },
  onSearch(event) { this.filterShop({ query: event.detail.value }); },
  onClearSearch() { this.filterShop({ query: "" }); },
  onChangeCategory(event) { this.filterShop({ categoryIndex: Number(event.detail.value) }); },
  onStockFilter() { this.filterShop({ stockOnly: !this.data.stockOnly }); },
  onPointsFilter() { this.filterShop({ enoughOnly: !this.data.enoughOnly }); },
  onResetFilters() { this.filterShop(filters); },
  onImageError(event) {
    const { id, src, record } = event.currentTarget.dataset;
    const collection = record ? "records" : "items";
    const index = this.data[collection].findIndex(item => item.id === id && (!src || item.image === src));
    const patch = {};
    if (index >= 0) patch[collection + "[" + index + "].image"] = "";
    if (!record) {
      const cached = this.context?.catalog.find(item => item.id === id);
      if (cached && (!src || cached.image === src)) cached.image = "";
    }
    const selected = this.data.selected;
    if (!record && selected?.id === id && (!src || selected.image === src)) patch["selected.image"] = "";
    if (Object.keys(patch).length) this.setData(patch);
  },
  onItemTap(event) {
    if (!this.context || this.sending || this.data.selected) return;
    const selected = this.data.items.find(item => item.id === event.currentTarget.dataset.id);
    if (selected) this.setData({ selected });
  },
  onVoucherTap(event) {
    const item = this.data.selected;
    const amount = Number(event.currentTarget.dataset.amount);
    if (!this.context || !item || this.sending || item.retry || !item.voucherAmounts.includes(amount)) return;
    this.setData({ selected: pricedItem(item, this.context.available, { voucherAmount: amount }) });
  },
  onVariantTap(event) {
    const item = this.data.selected;
    const variantName = event.currentTarget.dataset.name;
    if (!this.context || !item || this.sending || item.retry || item.variantName === variantName
      || !item.variants.some(v => v.name === variantName && v.stock)) return;
    this.setData({ selected: pricedItem(item, this.context.available, { variantName }) });
  },
  updateQuantity(quantity) {
    const item = this.data.selected;
    if (!this.context || !item || this.sending || item.retry || item.voucherAmount || !item.optionStock
      || !integer(quantity) || quantity > 99) return;
    this.setData({ selected: pricedItem(item, this.context.available, { variantName: item.variantName, quantity }) });
  },
  onQuantityStep(event) {
    const item = this.data.selected;
    const step = Number(event.currentTarget.dataset.step);
    if (!item || ![1, -1].includes(step)) return;
    this.updateQuantity(Math.max(1, Math.min(item.maxQuantity, item.quantity + step)));
  },
  onQuantityInput(event) {
    const value = event.detail.value;
    this.updateQuantity(/^\d{1,2}$/.test(value) ? Number(value) : 0);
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
    if ((item.retry && !previous) || (previous && (previous.voucherAmount !== item.voucherAmount
      || previous.variantName !== item.variantName || (previous.quantity ?? 1) !== item.quantity))) {
      return this.reload("请重新核对兑换记录");
    }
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
      if (!validId(result?.redemption?.id) || result.redemption.itemId !== item.id
        || result.redemption.voucherAmount !== item.voucherAmount || result.redemption.variantName !== item.variantName
        || (result.redemption.quantity ?? 1) !== item.quantity) throw new Error();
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
