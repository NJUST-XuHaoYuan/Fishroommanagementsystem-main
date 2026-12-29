// Only SKU references, counts and the original intent for an uncertain checkout
// live on the device. Rehydrate all display values from a fresh bound shop response.
const { validId, integer, newMutationId } = require("./exchange-tickets");
const numberText = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const faces = [1000, 500, 200, 100, 88, 50, 10];
const sku = line => line.itemId + (line.voucherAmount ? ":face:" + line.voucherAmount : ":spec:" + (line.variantName || ""));
const fields = ({ itemId, variantName, voucherAmount, quantity, revision }) => ({
  itemId, revision, quantity, ...(variantName ? { variantName } : {}), ...(voucherAmount ? { voucherAmount } : {})
});
const validLine = line => line && typeof line === "object" && validId(line.itemId) && integer(line.revision) && line.revision > 0
  && integer(line.quantity) && line.quantity >= 1 && line.quantity <= 99
  && (line.voucherAmount === undefined || (faces.includes(line.voucherAmount) && line.variantName === undefined))
  && (line.variantName === undefined || (typeof line.variantName === "string" &&
    line.variantName.trim().length && Array.from(line.variantName).length <= 30));
const validList = (rows, limit) => Array.isArray(rows) && rows.length <= limit &&
  rows.every(validLine) && new Set(rows.map(sku)).size === rows.length;

function load(key, limit) {
  const stored = wx.getStorageSync(key);
  if (!stored) return { rows: [], pending: null };
  const { rows, pending } = stored;
  if (!validList(rows, limit) || !rows.every(row => typeof row.checked === "boolean")
       || (pending && (!validList(pending.lines, limit) || !pending.lines.length
       || !/^[a-z0-9-]{24,64}$/i.test(pending.mutationId)
       || !matches(rows.filter(row => row.checked), pending.lines)))) {
    throw new Error("购物车数据不完整，请先核对兑换记录");
  }
  return { rows, pending };
}

function persist(key, rows, pending = null) {
  if (!rows.length && !pending) return wx.removeStorageSync(key);
  wx.setStorageSync(key, { rows: rows.map(row => ({ ...fields(row), checked: !!row.checked })), pending });
}

function matches(rows, lines) {
  return rows.length === lines.length && rows.every((row, i) =>
    sku(row) === sku(lines[i]) && row.revision === lines[i].revision && row.quantity === lines[i].quantity);
}

function thumbnail(account, item, face) {
  if (!item) return "";
  if (!face || !item.banknote) return item.image;
  return account.media.get(item.id)?.find(path => path.endsWith("/" + face + ".jpg")) || item.image;
}

function snapshot(account, lines, pending = null) {
  const catalog = new Map(account.catalog.map(item => [item.id, item]));
  const rows = lines.map(line => {
    const item = catalog.get(line.itemId);
    const variant = item?.variants.find(option => option.name === line.variantName);
    const face = line.voucherAmount;
    const missing = !item || (item.voucherAmounts ? !item.voucherAmounts.includes(face)
      : face !== undefined || (item.variants.length ? !variant : line.variantName !== undefined));
    const stock = missing ? 0 : variant ? variant.stock : item.stock;
    const price = missing ? 0 : face ? face * 100 : variant ? variant.points : item.basePoints;
    const changed = !!item && item.revision !== line.revision;
    const max = stock ? Math.min(stock, 99, Math.floor(1000000 / price)) : 0;
    const quantity = line.quantity;
    const reason = !item ? "已下架" : missing ? "原规格已下架" : !stock ? "暂无库存"
      : item.retry ? "请先核对上次兑换" : quantity > max ? "最多可兑 " + max + " 件" : "";
    return { ...fields(line), key: sku(line), revision: item?.revision ?? line.revision,
      name: item?.name || "商品已下架", image: thumbnail(account, item, face), missing, reason, changed,
      checked: !reason && !changed && !!line.checked, stock, max, price,
      amount: price * quantity, unitCost: numberText(price), cost: numberText(price * quantity) };
  });
  const eligible = rows.filter(row => !row.reason);
  const chosen = eligible.filter(row => row.checked);
  return { rows, count: rows.reduce((n, r) => n + r.quantity, 0), retry: Boolean(pending),
    all: eligible.length > 0 && chosen.length === eligible.length, selectable: eligible.length > 0,
    ...totals(chosen, account.available) };
}

function totals(rows, available) {
  const quantity = rows.reduce((n, row) => n + row.quantity, 0);
  const cost = rows.reduce((n, row) => n + row.amount, 0);
  // All denominations draw from the same stock. Unchecked rows do not reserve units.
  const coupons = rows.filter(row => row.voucherAmount);
  const count = coupons.reduce((n, row) => n + row.quantity, 0);
  const blocked = !quantity ? "请选择商品" : count > coupons[0]?.stock ? "代金券合计最多可兑 " + coupons[0].stock + " 张"
    : cost > 1000000 ? "单次最多使用 100 万积分"
    : cost > available ? "还差 " + numberText(cost - available) + " 积分" : "";
  return { quantity, total: numberText(cost), after: numberText(Math.max(0, available - cost)), blocked };
}

// A committed batch includes all its receipts. Never send a new request
// automatically on a network error.
function restore(account, receipts) {
  const { cartKey, limit } = account;
  let { rows, pending } = load(cartKey, limit);
  let notice = "", confirmed = false;
  if (pending) {
    confirmed = receipts.some(row => row.mutationId?.startsWith(pending.mutationId + ":"));
    const fresh = snapshot(account, rows);
    const current = fresh.rows.filter(row => row.checked);
    if (confirmed || fresh.blocked || !matches(current, pending.lines)) {
      rows = confirmed ? rows.filter(row => !row.checked) : rows.map(row => ({ ...row, checked: false }));
      pending = null;
      persist(cartKey, rows);
      notice = confirmed ? "已查到上次的购物车兑换记录" : "商品或可用积分已变化，请先核对上次的兑换记录";
    } else notice = "上次结算结果未确认。请先查看「我的兑换」，必要时在购物车重试原单。";
  }
  const cart = snapshot(account, rows, pending);
  // Store the fresh revisions only with stale selections cleared. A second
  // launch must not reselect an item after a price/stock change.
  if (cart.rows.some((row, index) => row.changed || row.checked !== rows[index].checked)) {
    persist(cartKey, cart.rows, pending);
  }
  if (!notice && cart.rows.some(row => row.changed)) notice = "购物车商品有更新，请核对后重新勾选";
  return { cart, pending, notice, confirmed };
}

function add(account, cart, item) {
  if (item.voucherAmounts && !item.voucherAmounts.includes(item.voucherAmount)) throw new Error("请选择面额");
  const row = { ...fields({ ...item, itemId: item.id }), checked: true };
  const previous = cart.rows.find(r => r.key === sku(row));
  if (previous) row.quantity += previous.quantity;
  if (!previous && cart.rows.length >= account.limit) throw new Error("购物车已满，请先结算或移除商品");
  if (row.quantity < 1 || row.quantity > item.maxQuantity) {
    throw new Error("购物车中此规格最多可加 " + item.maxQuantity + " 件");
  }
  return previous ? cart.rows.map(r => r === previous ? row : r) : [...cart.rows, row];
}

function update(account, cart, rows) {
  const current = load(account.cartKey, account.limit);
  if (current.pending || !matches(current.rows, cart.rows)
      || current.rows.some((row, i) => row.checked !== cart.rows[i].checked)) return false;
  persist(account.cartKey, rows);
  return true;
}

function begin(account, cart, review) {
  const current = load(account.cartKey, account.limit);
  const selected = current.rows.filter(r => r.checked);
  if (!matches(selected, review.rows) || !matches(current.rows, cart.rows)
      || current.pending?.mutationId !== account.pending?.mutationId) {
    throw new Error("购物车已更新，请刷新后重新确认");
  }
  const ticket = current.pending || { mutationId: newMutationId(), lines: selected.map(fields) };
  persist(account.cartKey, current.rows, ticket);
  return ticket;
}

function finish(account, ticket, success) {
  const current = load(account.cartKey, account.limit);
  if (current.pending?.mutationId !== ticket.mutationId) return;
  persist(account.cartKey, success ? current.rows.filter(r => !r.checked) : current.rows);
}

// Match every receipt before clearing a pending cart. One physical SKU is
// delivered together, while individual vouchers can be used on separate orders.
function verifyReceipts(rows, receipts) {
  if (!Array.isArray(receipts)) return false;
  let index = 0;
  const ids = new Set();
  for (const row of rows) {
    const units = row.voucherAmount ? row.quantity : 1;
    for (let i = 0; i < units; i++) {
      const record = receipts[index++];
      if (!validId(record?.id) || ids.has(record.id) || record.itemId !== row.itemId ||
          record.voucherAmount !== row.voucherAmount || record.variantName !== row.variantName ||
          record.quantity !== (row.voucherAmount ? 1 : row.quantity) ||
          record.points !== (row.voucherAmount ? row.voucherAmount * 100 : row.amount) ||
          (row.voucherAmount && record.status !== "fulfilled")) return false;
      ids.add(record.id);
    }
  }
  return index === receipts.length;
}

module.exports = { numberText, faces, thumbnail, snapshot, restore, update, add, begin, finish, verifyReceipts };
