const auth = require("../../utils/customer-auth");
const { buildUrl, getApiBaseUrl } = require("../../utils/api");
const { readTickets, newTicket, clearTicket, saveTicket, validId, integer } = require("../../utils/exchange-tickets");
const { returnToParent, getNavigationMetrics } = require("../../utils/navigation");

const basket = require("../../utils/points-cart");
const { numberText, faces: voucherFaces } = basket;
const notePath = amount => "/assets/vouchers-v1/" + amount + ".jpg";
const imagePath = "/api/mini/points-shop/images/";
function productMedia(item, faces) {
  const paper = faces.map(notePath);
  const gallery = Array.isArray(item.galleryUrls) ? item.galleryUrls.slice(0, 8) : [];
  const valid = path => typeof path === "string" && (paper.includes(path)
    || (path.startsWith(imagePath) && validId(path.slice(imagePath.length))));
  const paths = [...new Set([item.imageUrl, ...gallery].filter(valid))];
  if (!paths.length) paths.push(...paper);
  return { photos: paths.map(path => buildUrl(path)), banknote: !!paper.length && paper.includes(paths[0]) };
}
const filters = { sort: 0, query: "", categoryIndex: 0, stockOnly: false, enoughOnly: false };
const empty = { ...filters, filterOpen: false, points: null, items: [], categories: [], hasFilters: false, records: [], status: "", selected: null, review: null, cart: null, cartError: "", notice: "", error: "" };
const statusNames = { pending: "待发放", fulfilled: "已发放", cancelled: "已取消" };
const statusOptions = Object.entries(statusNames).map(([value, label]) => ({ value, label }));
const notify = title => wx.showToast({ title, icon: "none" });
const resetScroll = () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
const rejected = error => [400, 401, 403, 404, 409, 422].includes(error.status);
const timeText = value => {
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
};

function delivery(rows) {
  const count = rows.filter(row => row.voucherAmount).length;
  return !count ? "regular" : count === rows.length ? "digital" : "mixed";
}

function submitted(mode) {
  if (mode === "digital") return "兑换成功，代金券已存入「我的券包」";
  if (mode === "mixed") return "代金券已到账，其余商品由客服确认领取方式";
  return "兑换已提交，可在「我的兑换」查看进度";
}

function pricedItem(item, available, selection = {}, retry = false) {
  const { variantName, quantity = 1 } = selection;
  const variant = item.variants.find(v => v.name === variantName);
  const face = item.voucherAmounts?.find(n => n === selection.voucherAmount);
  const price = face ? face * 100 : variant ? variant.points : item.basePoints;
  const optionStock = variant ? variant.stock : item.stock;
  const maxQuantity = Math.min(99, optionStock, Math.floor(1_000_000 / price));
  const points = price * quantity;
  const difference = available - points;
  const choose = item.variants.length > 1 && !retry;
  const fromPrice = item.voucherAmounts ? !face && item.voucherAmounts.length > 1 : choose && item.variants.some(v => v.stock && v.points > price);
  let blocked = "";
  if (!optionStock) blocked = "暂无库存";
  else if (item.voucherAmounts && !face) blocked = "请选择面额";
  else if (!quantity) blocked = "请输入兑换数量";
  else if (quantity > maxQuantity) blocked = "本次最多兑换 " + maxQuantity + " 件";
  else if (difference < 0) blocked = "还差 " + numberText(-difference) + " 积分";
  return {
    ...item, retry, choose, fromPrice: !!fromPrice, quantity, maxQuantity, optionStock, blocked,
    ...(variant ? { variantName: variant.name } : {}),
    ...(face ? { voucherAmount: face } : {}),
    caption: item.voucherAmounts ? (item.voucherAmounts.length === 1 ? item.voucherAmounts[0] + " 元" : item.voucherAmounts.length + " 种面额") + " · 即时到账"
      : choose ? item.variants.length + " 种规格可选" : variant ? variant.name : item.description === item.name ? "" : item.description.split(/\r?\n/, 1)[0],
    unitCost: numberText(price), points, cost: numberText(points), after: numberText(Math.max(0, difference))
  };
}

// Keep the native search input as the only input in this WebView. Build a
// bounded picker range for the open detail, never for every catalog item.
function detailItem(item) {
  const limit = item.retry || (item.voucherAmounts && !item.voucherAmount) ? 0 : item.maxQuantity;
  const quantities = Array.from({ length: limit }, (_, index) => String(index + 1));
  return { ...item, quantities };
}

function visibleItems(catalog, filter, category, available) {
  const terms = filter.query.trim().toLowerCase().split(/\s+/);
  const items = catalog.filter(item => {
    if (category && item.category !== category) return false;
    if (filter.stockOnly && !item.stock) return false;
    if (filter.enoughOnly && item.points > available) return false;
    const text = [item.name, item.category, item.description, ...item.variants.map(v => v.name),
      item.voucherAmounts ? "代金券 抵扣券 " + item.voucherAmounts.join("元 ") + "元" : ""].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  });
  return filter.sort ? items.sort((a, b) => filter.sort * (a.points - b.points)) : items;
}

function shopData(result) {
  const invalid = new Error("暂时无法读取商城，请下拉刷新");
  if (!result || !integer(result.points) || !/^MF\d{8}$/.test(result.memberNo) || !/^[a-f0-9]{64}$/i.test(result.bindingKey)
    || !Array.isArray(result.items) || !Array.isArray(result.redemptions)) throw invalid;
  const media = new Map();
  let hasVoucher = false;
  const items = result.items.map(item => {
    if (!item || !validId(item.id) || !integer(item.points) || !item.points || item.points > 1_000_000 || !integer(item.stock)
      || !integer(item.revision) || !item.revision || typeof item.name !== "string" || !item.name.trim()) throw invalid;
    const { id, name, points, stock, revision } = item;
    if (media.has(id)) throw invalid;
    let faces = [];
    if (item.voucherAmounts !== undefined) {
      if (hasVoucher || !Array.isArray(item.voucherAmounts) || item.variants !== undefined) throw invalid;
      faces = voucherFaces.filter(n => item.voucherAmounts.includes(n));
      if (!faces.length || faces.length !== item.voucherAmounts.length || points !== faces[faces.length - 1] * 100) throw invalid;
      hasVoucher = true;
    }
    const { photos, banknote } = productMedia(item, faces);
    media.set(id, photos);
    const image = photos[0] || "";
    let variants = [];
    if (item.variants !== undefined) {
      if (!Array.isArray(item.variants) || !item.variants.length || item.variants.length > 20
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
      id, name, basePoints: points, stock, revision, image, variants,
      ...(faces.length ? { voucherAmounts: faces, banknote, backNote: banknote && photos[1] && faces.some(n => buildUrl(notePath(n)) === photos[1]) ? photos[1] : "" } : {}),
      category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "其他",
      description: typeof item.description === "string" ? item.description.trim() : ""
    }, result.points, { variantName: first?.name });
  });
  const byId = new Map(items.map(item => [item.id, item]));
  const records = result.redemptions.filter(r => r?.voucherAmount === undefined || r.mutationId?.includes(":")).map(record => {
    if (!record || !validId(record.id) || typeof record.itemName !== "string" || !integer(record.points)
      || !record.points || !Object.prototype.hasOwnProperty.call(statusNames, record.status)) throw invalid;
    const item = byId.get(record.itemId);
    const face = record.voucherAmount;
    if (face !== undefined && (!voucherFaces.includes(face) || record.points !== face * 100 ||
      record.status !== "fulfilled" || record.quantity !== 1 || record.variantName !== undefined)) throw invalid;
    const image = face ? buildUrl(notePath(face)) : item && (record.itemName === item.name || record.itemName.startsWith(item.name + " · ")
      || record.itemName.startsWith(item.name + " × ")) ? item.image : "";
    return {
      itemId: item?.id || "", image, id: record.id, itemName: record.itemName, cost: numberText(record.points), status: record.status,
      voucherAmount: face || 0, label: face ? "已发至券包" : statusNames[record.status], time: timeText(record.createdAt), completed: timeText(record.completedAt),
      note: typeof record.note === "string" ? record.note.trim() : ""
    };
  });
  return { media, items, records, points: numberText(result.points), hasFilters: items.length > 1,
    categories: ["全部分类", ...new Set(items.map(item => item.category))] };
}

function canRetry(item, ticket) {
  const { voucherAmount, variantName, quantity = 1 } = ticket;
  if (!integer(quantity) || quantity < 1 || quantity > 99) return false;
  if (item.voucherAmounts) return item.voucherAmounts.includes(voucherAmount) && variantName === undefined;
  return voucherAmount === undefined && (item.variants.length ? item.variants.some(v => v.name === variantName) : variantName === undefined);
}

Page({
  data: { ...empty, steps: [{ value: "", label: "全部" }, ...statusOptions], tab: "items", loading: true, submitting: false },
  onLoad() { this.updateNavigation(); },
  onResize() { this.updateNavigation(); },
  updateNavigation() {
    const { statusBarHeight, navigationHeight, navBarHeight } = getNavigationMetrics(44);
    this.setData({ shopHeader: { statusBarHeight, navigationHeight, navBarHeight } });
  },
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
    try { if (!this.data.selected && !this.data.review && !this.data.filterOpen && !this.sending) await this.reload(); }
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
      const { media, ...shop } = shopData(result);
      const { memberNo, bindingKey } = result;
      const key = "marineforest.shop.v1:" + getApiBaseUrl() + ":" + bindingKey;
      const limit = integer(result.cartLimit) ? Math.min(result.cartLimit, 20) : 0;
      const cartKey = "marineforest.cart.v1:" + getApiBaseUrl() + ":" + bindingKey;
      // Wallet-only single-coupon retries retain the previous key and protocol.
      const voucherKey = key + ":shop-vouchers";
      this.context = { key, voucherKey, memberNo, bindingKey, available: result.points, catalog: shop.items, media,
        records: shop.records, cartKey, limit, pending: null };
      const direct = readTickets(key).filter(t => t.voucherAmount === undefined);
      const coupons = readTickets(voucherKey).filter(t => t.voucherAmount !== undefined);
      for (const ticket of [...direct, ...coupons]) {
        const slot = ticket.voucherAmount !== undefined ? ticket.mutationId + ":0" : ticket.mutationId;
        const confirmed = result.redemptions.some(entry => entry.mutationId === slot);
        const unchanged = shop.items.find(item => item.id === ticket.itemId && item.revision === ticket.revision);
        if (confirmed || !unchanged || !canRetry(unchanged, ticket)) {
          clearTicket(ticket.voucherAmount !== undefined ? voucherKey : key, ticket);
          this.setData({ tab: "records" });
          notice = confirmed ? "已查到上次的兑换记录" : "商品已变动，请先核对上次的兑换记录";
        } else {
          // Retrying must preserve exactly the original face value, specification and quantity.
          Object.assign(unchanged, pricedItem(unchanged, result.points, ticket, true));
          notice = "上次兑换结果未确认，请先核对「我的兑换」。如仍需兑换，可选择原商品重试。";
        }
      }
      // Older servers do not advertise multi-item checkout. Keep the direct
      // redemption flow available without exposing unsupported controls.
      if (limit) {
        try {
          const recovered = basket.restore(this.context, result.redemptions);
          shop.cart = recovered.cart;
          this.context.pending = recovered.pending;
          if (recovered.confirmed) shop.tab = "records";
          if (recovered.notice) notice = recovered.notice;
        } catch (_) {
          shop.cartError = "购物车读取异常，请先核对「我的兑换」";
        }
      } else if (this.data.tab === "cart") shop.tab = "items";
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
    if (!this.context || this.sending || this.data.selected || this.data.review || this.data.filterOpen) return;
    if (tab !== "items" && tab !== "records" && !(tab === "cart" && this.context.limit)) return;
    this.setData({ tab });
    resetScroll();
  },
  onStatus(event) {
    const status = event.currentTarget.dataset.status;
    if (!this.context || !this.data.steps.some(step => step.value === status)) return;
    this.setData({ status, records: this.context.records.filter(item => !status || item.status === status) });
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
  onOpenFilters() {
    if (!this.context || this.sending || this.data.tab !== "items" || !this.data.hasFilters || this.data.selected || this.data.review) return;
    wx.hideKeyboard?.();
    this.setData({ filterOpen: true });
  },
  onStockFilter() { this.filterShop({ stockOnly: !this.data.stockOnly }); },
  onPointsFilter() { this.filterShop({ enoughOnly: !this.data.enoughOnly }); },
  onDefaultSort() { this.filterShop({ sort: 0 }); },
  onSort(event) {
    const direction = Number(event?.currentTarget?.dataset?.direction);
    this.filterShop({ sort: direction === 1 || direction === -1 ? direction : this.data.sort === 1 ? -1 : 1 });
  },
  onResetFilters() { this.filterShop(filters); },
  onImageError(event) {
    const { id, src } = event.currentTarget.dataset;
    const matches = item => item && (item.id === id || item.itemId === id) && (!src || item.image === src);
    const patch = {};
    const clearRows = (rows, key) => rows?.forEach((row, i) => {
      if (matches(row)) patch[key + "[" + i + "].image"] = "";
    });
    clearRows(this.data.items, "items");
    clearRows(this.data.records, "records");
    clearRows(this.data.cart?.rows, "cart.rows");
    clearRows(this.data.review?.rows, "review.rows");
    const selected = this.data.selected;
    if (matches(selected)) patch["selected.image"] = "";
    if (src && selected?.id === id && selected.photos?.includes(src)) {
      const photos = selected.photos.filter(path => path !== src);
      patch["selected.photos"] = photos;
      patch["selected.photoIndex"] = Math.max(0, Math.min(selected.photoIndex, photos.length - 1));
    }
    if (Object.keys(patch).length) this.setData(patch);
    for (const item of [...(this.context?.catalog || []), ...(this.context?.records || [])]) {
      if (matches(item)) item.image = "";
    }
  },
  onItemTap(event) {
    if (!this.context || this.sending || this.data.selected || this.data.review || this.data.filterOpen) return;
    const selected = this.data.items.find(item => item.id === event.currentTarget.dataset.id);
    if (!selected) return;
    const photos = this.context.media.get(selected.id) || [];
    const faces = selected.voucherAmounts?.map(amount => ({ amount, value: numberText(amount), cost: numberText(amount * 100) })) || [];
    const item = faces.length === 1 && !selected.retry
      ? pricedItem(selected, this.context.available, { voucherAmount: faces[0].amount }) : selected;
    const photoIndex = item.voucherAmount ? Math.max(0, photos.indexOf(buildUrl(notePath(item.voucherAmount)))) : 0;
    this.setData({ selected: detailItem({ ...item, photos, photoIndex, faces }) });
  },
  onPhotoChange(event) {
    const selected = this.data.selected;
    const current = event.detail.current;
    if (selected && !selected.retry && !this.data.review && !this.sending && selected.id === event.currentTarget.dataset.id && integer(current)
      && current < selected.photos.length && selected.photoIndex !== current && event.detail.source === "touch") {
      // A deliberate swipe to another printed denomination must not leave an
      // old amount on the confirmation button. Custom artwork is display only.
      const amount = selected.voucherAmounts?.find(n => selected.photos[current] === buildUrl(notePath(n)));
      if (amount && this.context) {
        const next = pricedItem(selected, this.context.available, { voucherAmount: amount });
        this.setData({ selected: detailItem({ ...next, photoIndex: current }) });
      } else this.setData({ "selected.photoIndex": current });
    }
  },
  onFaceTap(event) {
    const item = this.data.selected;
    const voucherAmount = Number(event.currentTarget.dataset.amount);
    if (!this.context || !item?.voucherAmounts?.includes(voucherAmount) || this.sending || this.hidden
        || item.retry || this.data.review || item.voucherAmount === voucherAmount) return;
    const selected = pricedItem(item, this.context.available, { voucherAmount });
    const slide = item.photos.indexOf(buildUrl(notePath(voucherAmount)));
    if (slide >= 0) selected.photoIndex = slide;
    this.setData({ selected: detailItem(selected) });
  },
  onViewWallet() {
    if (!this.context || this.hidden || this.sending || this.openingWallet || this.data.review || this.data.selected) return;
    this.openingWallet = true;
    wx.navigateTo({
      url: "/pages/vouchers/index?from=shop",
      fail: () => notify("券包打开失败，请重试"),
      complete: () => { this.openingWallet = false; }
    });
  },
  onVariantTap(event) {
    const item = this.data.selected;
    const variantName = event.currentTarget.dataset.name;
    if (!this.context || !item || this.data.review || this.sending || item.retry || item.variantName === variantName
      || !item.variants.some(v => v.name === variantName && v.stock)) return;
    this.setData({ selected: detailItem(pricedItem(item, this.context.available, { variantName })) });
  },
  updateQuantity(quantity) {
    const item = this.data.selected;
    if (!this.context || !item || this.data.review || this.sending || item.retry || (item.voucherAmounts && !item.voucherAmount) || !item.optionStock
      || !integer(quantity) || !quantity || quantity > item.maxQuantity || quantity === item.quantity) return;
    this.setData({ selected: pricedItem(item, this.context.available, { variantName: item.variantName, voucherAmount: item.voucherAmount, quantity }) });
  },
  onQuantityStep(event) {
    const item = this.data.selected;
    const step = Number(event.currentTarget.dataset.step);
    if (!item || ![1, -1].includes(step)) return;
    this.updateQuantity(Math.max(1, Math.min(item.maxQuantity, item.quantity + step)));
  },
  onQuantityPick(event) {
    const index = event.detail?.value;
    if (integer(index) || (typeof index === "string" && /^(0|[1-9]\d?)$/.test(index))) {
      this.updateQuantity(Number(index) + 1);
    }
  },
  onCloseItem() {
    if (!this.sending && (this.data.review || this.data.selected || this.data.filterOpen)) {
      this.setData({ review: null, selected: null, filterOpen: false });
    }
  },
  onCloseReview() {
    if (!this.sending) this.setData({ review: null });
  },
  onViewCart() {
    if (!this.sending && this.context?.limit && !this.data.review) {
      this.setData({ tab: "cart", selected: null });
      resetScroll();
    }
  },
  onResetCart() {
    const account = this.context;
    if (!account || !this.data.cartError || this.sending) return;
    wx.showModal({
      title: "清空本机购物车？", content: "请先核对上次兑换是否成功。清空不会撤销已提交的兑换。",
      confirmText: "清空", success: ({ confirm }) => {
        if (!confirm || this.context !== account || this.sending) return;
        try { wx.removeStorageSync(account.cartKey); }
        catch (_) { return notify("无法清空，请检查本机存储空间"); }
        this.reload();
      }
    });
  },
  saveCart(rows, close = false) {
    try {
      if (!basket.update(this.context, this.data.cart, rows)) {
        this.reload("购物车已在别处修改，请重新核对");
        return false;
      }
    } catch (_) { notify("购物车保存失败，请检查本机存储空间"); return false; }
    this.setData({ cart: basket.snapshot(this.context, rows), ...(close ? { selected: null } : {}) });
    return true;
  },
  onQuickAdd(event) {
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id);
    if (!item || this.data.selected || this.data.filterOpen || !item.stock) return;
    if (item.voucherAmounts || item.choose || item.retry || !this.data.cart || this.data.cart.retry) return this.onItemTap(event);
    this.addItem(item);
  },
  onAddCart() { this.addItem(this.data.selected); },
  addItem(item) {
    const { cart, review } = this.data;
    if (!this.context || !item || item.retry || !cart || cart.retry || review || this.sending || this.hidden) return;
    if (item.voucherAmounts && !item.voucherAmount) return notify("请选择面额");
    if (!item.quantity || item.quantity > item.maxQuantity) return notify(item.blocked || "请核对数量");
    try {
      const rows = basket.add(this.context, cart, item);
      if (this.saveCart(rows, true)) notify("已加入购物车");
    } catch (error) { notify(error.message); }
  },
  onEditCart(event) {
    const { cart, review } = this.data;
    if (!cart || cart.retry || !this.context || this.sending || review || this.hidden) return;
    const { action, index } = event.currentTarget.dataset;
    const rows = cart.rows.slice();
    const row = rows[index];
    if (action === "all") {
      return this.saveCart(rows.map(line => ({ ...line, checked: !line.reason && !cart.all })));
    }
    if (!row) return;
    if (action === "remove") rows.splice(index, 1);
    else if (action === "check" && !row.reason) rows[index] = { ...row, checked: !row.checked };
    else if ((action === "minus" || action === "plus") && row.max) {
      const quantity = Math.min(row.max, row.quantity + (action === "plus" ? 1 : -1));
      if (quantity < 1 || quantity === row.quantity) return;
      rows[index] = { ...row, quantity };
    } else return;
    this.saveCart(rows);
  },
  onCartCheckout() {
    const { cart, selected, review } = this.data;
    if (!this.context || this.sending || !cart || cart.blocked || selected || review || this.hidden) return;
    const { total, after, quantity, retry } = cart;
    const rows = cart.rows.filter(row => row.checked);
    this.setData({ review: { cart: true, retry, rows, total, after, quantity, delivery: delivery(rows) } });
  },
  onBuyNow() {
    const { selected: item, review, cart, cartError } = this.data;
    if (!this.context || !item || item.blocked || this.sending || this.hidden || review) return;
    if (cart?.retry || cartError) return notify("请先核对上次的购物车兑换");
    const { name, voucherAmount, variantName, id, quantity, unitCost, cost, after, retry } = item;
    const image = basket.thumbnail(this.context, item, voucherAmount);
    const row = { key: id, itemId: id, name, image, quantity, unitCost, cost,
      ...(variantName ? { variantName } : {}), ...(voucherAmount ? { voucherAmount } : {}) };
    this.setData({ review: { cart: false, retry, rows: [row], quantity, total: cost, after, delivery: delivery([row]) } });
  },
  async submitCart(account, review) {
    let ticket;
    try { ticket = basket.begin(account, this.data.cart, review); }
    catch (_) {
      return this.reload("无法保存结算信息，请核对购物车和本机存储空间");
    }
    this.sending = true;
    this.setData({ submitting: true });
    let notice = submitted(review.delivery), tab = "records";
    try {
      const result = await auth.redeemCart({ ...ticket, memberNo: account.memberNo, bindingKey: account.bindingKey });
      if (!basket.verifyReceipts(review.rows, result?.redemptions)) throw new Error();
      basket.finish(account, ticket, true);
    } catch (error) {
      if (rejected(error)) {
        try { basket.finish(account, ticket, false); } catch (_) { /* Reconcile from the server on reload. */ }
        tab = "cart";
        notice = error.message || "兑换未成功，请核对商品与积分";
      } else notice = "兑换结果尚未确认，请先核对记录";
    } finally {
      this.sending = false;
    }
    if (this.hidden) return;
    if (this.context !== account) return this.reload();
    this.setData({ tab });
    resetScroll();
    return this.reload(notice);
  },
  async onRedeem() {
    const item = this.data.selected;
    const account = this.context;
    const review = this.data.review;
    if (!account || !review || this.sending || this.hidden) return;
    if (review.cart) return this.submitCart(account, review);
    if (!item || item.blocked || this.data.cart?.retry || this.data.cartError) return;
    const key = item.voucherAmount ? account.voucherKey : account.key;
    const tickets = readTickets(key);
    const previous = tickets.find(t => t.itemId === item.id && t.revision === item.revision);
    if ((item.retry && !previous) || (previous && (previous.voucherAmount !== item.voucherAmount
      || previous.variantName !== item.variantName || (previous.quantity ?? 1) !== item.quantity))) {
      return this.reload("请重新核对兑换记录");
    }
    const ticket = previous || newTicket(item);
    try { saveTicket(key, ticket); }
    catch (_) {
      wx.showToast({ title: "无法保存兑换请求，请清理存储空间后重试", icon: "none" });
      return;
    }
    this.sending = true;
    this.setData({ submitting: true });
    let notice;
    let records = true;
    try {
      const order = { ...ticket, memberNo: account.memberNo, bindingKey: account.bindingKey };
      if (item.voucherAmount) {
        const result = await auth.redeemCart({ ...order, lines: [{ ...ticket, quantity: item.quantity }] });
        if (!basket.verifyReceipts(review.rows, result?.redemptions)) throw new Error();
      } else {
        const result = await auth.redeemPoints(order);
        if (!validId(result?.redemption?.id) || result.redemption.itemId !== item.id || result.redemption.points !== item.points
          || result.redemption.voucherAmount !== undefined || result.redemption.variantName !== item.variantName
          || (result.redemption.quantity ?? 1) !== item.quantity) throw new Error();
      }
      clearTicket(key, ticket);
      notice = submitted(review.delivery);
    } catch (error) {
      if (rejected(error)) {
        clearTicket(key, ticket);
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
    resetScroll();
    return this.reload(notice);
  }
});
