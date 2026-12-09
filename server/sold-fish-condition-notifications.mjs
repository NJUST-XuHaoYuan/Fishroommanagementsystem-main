import { createHash } from "node:crypto";
import { stockFeeding } from "./stock-condition.mjs";
import { resolveOrderBusinessOwner } from "./order-mutation-ownership.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const health = item => item?.status === "sick" ? "疾病" : ["healthy", "feeding"].includes(item?.status) ? "健康" : null;
const appetite = value => value === true ? "开口" : value === false ? "不开口" : "未标注";

// Called only after validation, under the stock mutation's database lock. The
// persisted order association (not the sold flag) identifies the current owner.
export function soldFishConditionNotifications({ state = {}, before = state.stock, after = [], account,
  eventId, changedAt = new Date().toISOString() } = {}) {
  const notifications = list(state.notifications);
  const previous = new Map(list(before).map(item => [text(item?.id), item]));
  const changes = new Map();
  for (const item of list(after)) {
    const stockItemId = text(item?.id), old = previous.get(stockItemId);
    if (!stockItemId || !old) continue; // New stock has no previous condition.
    const descriptions = [];
    const previousHealth = health(old), nextHealth = health(item);
    if (previousHealth && nextHealth && previousHealth !== nextHealth) descriptions.push(`${previousHealth} → ${nextHealth}`);
    const previousFeeding = stockFeeding(old), nextFeeding = stockFeeding(item);
    if (typeof nextFeeding === "boolean" && previousFeeding !== nextFeeding) descriptions.push(`${appetite(previousFeeding)} → ${appetite(nextFeeding)}`);
    if (!old.lost && item.lost) descriptions.push("未报损 → 已报损");
    if (descriptions.length) changes.set(stockItemId, { item, descriptions });
  }
  if (!changes.size) return { notifications, added: [] };
  if (!text(eventId) || !text(account?.id) || !text(account?.username)) throw new Error("鱼只状态通知缺少已认证的操作记录");
  const ids = new Set(notifications.map(item => text(item?.id))), added = [];
  for (const order of list(state.orders)) {
    if (!text(order?.id) || order.status === "cancelled") continue;
    const owner = resolveOrderBusinessOwner(state, order);
    if (!owner) continue;
    for (const line of list(order.items)) {
      const stockItemId = text(line?.stockItemId), change = changes.get(stockItemId);
      if (!change || text(line?.inventoryRemovedAt)) continue;
      const id = `fish-condition_${createHash("sha256").update(JSON.stringify([eventId, order.id, stockItemId, owner.id, owner.username])).digest("hex").slice(0, 32)}`;
      if (ids.has(id)) continue;
      ids.add(id);
      const product = list(state.products).find(product => text(product?.id) === text(change.item.productId));
      const fishName = text(product?.name) || text(line.productName) || "鱼只";
      const fishCode = text(change.item.code) || text(line.fishCode) || stockItemId;
      const orderNo = text(order.orderNo) || text(order.id), operatorName = text(account.name) || text(account.username);
      added.push({ id, type: "sold_fish_condition", status: "completed", readAt: "",
        title: `订单 ${orderNo} 鱼只状态变化`,
        message: `${fishName}（${fishCode}，库存编号 ${stockItemId}）：${change.descriptions.join("；")}。操作人：${operatorName}（${text(account.username)}）；操作时间：${new Date(changedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}。请查看关联订单。`,
        createdAt: changedAt, createdBy: text(account.username), createdByName: operatorName,
        recipientUsername: text(owner.username), recipientName: text(owner.name) || text(owner.username),
        orderId: text(order.id), orderNo, stockItemId, siteId: text(order.siteId) || text(change.item.siteId),
      });
    }
  }
  return { notifications: added.length ? [...added, ...notifications]
    .sort((a, b) => String(b.updatedAt ?? b.createdAt ?? "").localeCompare(String(a.updatedAt ?? a.createdAt ?? ""))).slice(0, 5000) : notifications, added };
}
