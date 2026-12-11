import { resolveUniqueOrderMutationTarget } from "./order-shipment-mutation-targets.mjs";
import { buildReadonlyOrderDetail } from "./purchase-batch-details.mjs";

const text = (value) => String(value ?? "").trim();
const list = (value) => Array.isArray(value) ? value : [];
const fail = (statusCode, code, message) => { throw Object.assign(new Error(message), { statusCode, code }); };
const statusLabels = { pending: "未完成", confirmed: "已确认", shipped: "发货中", completed: "已完成", cancelled: "已取消", damaged: "已报损" };
const customerView = customer => Object.fromEntries(["id", "name", "customerType", "addedDate", "phone", "wechat", "douyin", "source", "address", "notes"].map(key => [key, text(customer[key])]));

function siteAuthorizer(state, visible) {
  return order => {
    const siteId = text(order.siteId);
    const matches = list(state.sites).filter(site => text(site.id) === siteId);
    if (!siteId || matches.length !== 1 || !visible.has(siteId)) fail(403, "SITE_FORBIDDEN", "不能查看未授权场地的订单");
    return matches[0];
  };
}

function customerOrderHistory(state, customerId, visible, authorizedSite) {
  const orderCounts = new Map();
  for (const order of list(state.orders)) orderCounts.set(text(order.id), (orderCounts.get(text(order.id)) ?? 0) + 1);
  return list(state.orders).filter(order => text(order.customerId) === customerId && visible.has(text(order.siteId)))
    .map(order => {
      const site = authorizedSite(order);
      if (!text(order.id) || orderCounts.get(text(order.id)) !== 1) fail(409, "ORDER_ID_NOT_UNIQUE", "关联订单编号不唯一，无法安全查看，请联系管理员核对");
      return { id: text(order.id), orderNo: text(order.orderNo), date: text(order.date), createdAt: text(order.createdAt),
        status: text(order.status), statusLabel: statusLabels[order.status] || text(order.status), siteId: text(site.id), siteName: text(site.name) };
    }).sort((a, b) => (b.createdAt || b.date).localeCompare(a.createdAt || a.date) || a.id.localeCompare(b.id));
}

/** Membership review selects an existing customer directly, including one
 * with no orders. The route must freshly authorize an administrator first. */
export function buildMembershipCustomerDetail(state, { customerId, targetOrderId, visibleSiteIds }, feeBreakdownForOrder) {
  const selectedId = text(customerId);
  if (!selectedId || selectedId.length > 160 || /[\p{Cc}\p{Cf}]/u.test(selectedId)) fail(400, "MEMBERSHIP_CUSTOMER_ID_INVALID", "请选择有效客户档案");
  const selectedOrderId = text(targetOrderId);
  if (targetOrderId != null && (!selectedOrderId || selectedOrderId.length > 160 || /[\p{Cc}\p{Cf}]/u.test(selectedOrderId))) fail(400, "MEMBERSHIP_ORDER_ID_INVALID", "请选择有效历史订单");
  const customers = list(state.customers).filter(customer => text(customer.id) === selectedId);
  if (!customers.length) fail(404, "MEMBERSHIP_CUSTOMER_NOT_FOUND", "客户档案已不存在，请刷新候选列表");
  if (customers.length !== 1) fail(409, "MEMBERSHIP_CUSTOMER_NOT_UNIQUE", "客户编号不唯一，无法安全查看，请联系管理员核对");
  if (selectedOrderId) {
    const { order } = resolveUniqueOrderMutationTarget(state, selectedOrderId);
    if (text(order.customerId) !== selectedId) fail(404, "MEMBERSHIP_CUSTOMER_ORDER_NOT_FOUND", "订单不属于该客户或已不存在");
    const detail = buildNewCustomerLinkedDetail(state, { orderId: selectedOrderId, kind: "order", visibleSiteIds }, feeBreakdownForOrder);
    return { ok: true, kind: "order", customerId: selectedId, order: detail.order };
  }
  const visible = new Set(list(visibleSiteIds).map(text));
  const orders = customerOrderHistory(state, selectedId, visible, siteAuthorizer(state, visible))
    .map(({ id, orderNo, date, statusLabel, siteName }) => ({ id, orderNo, date, statusLabel, siteName }));
  return { ok: true, kind: "customer", customer: customerView(customers[0]), orders };
}

/** Read-only approval navigation. No client-supplied customer/site IDs are authority. */
export function buildNewCustomerLinkedDetail(state, { orderId, targetOrderId, kind, visibleSiteIds }, feeBreakdownForOrder) {
  if (!["order", "customer"].includes(kind)) fail(400, "NEW_CUSTOMER_DETAIL_KIND_INVALID", "请选择查看订单或客户资料");
  const visible = new Set(list(visibleSiteIds).map(text));
  const authorizedSite = siteAuthorizer(state, visible);
  const { order: contextOrder } = resolveUniqueOrderMutationTarget(state, orderId);
  authorizedSite(contextOrder);
  const customerId = text(contextOrder.customerId);
  const base = { ok: true, kind, approvalOrderId: text(contextOrder.id) };
  if (kind === "order") {
    const { order } = resolveUniqueOrderMutationTarget(state, text(targetOrderId) || text(contextOrder.id));
    const site = authorizedSite(order);
    if (text(order.id) !== text(contextOrder.id) && (!customerId || text(order.customerId) !== customerId)) {
      fail(404, "NEW_CUSTOMER_LINKED_ORDER_NOT_FOUND", "订单不属于该客户或无权查看");
    }
    // Restrict the presentation context too: unrelated malformed data must not
    // expose or prevent inspection of an otherwise authorized order.
    const productIds = new Set(list(order.items).map((item) => text(item.productId)));
    const products = list(state.products).filter((item) => productIds.has(text(item.id)));
    const speciesIds = new Set(products.map((item) => text(item.speciesId)));
    return { ...base, order: buildReadonlyOrderDetail({
      products, species: list(state.species).filter((item) => speciesIds.has(text(item.id))),
      shipments: list(state.shipments).filter((item) => text(item.orderId) === text(order.id)),
      customers: list(state.customers).filter((item) => text(item.id) === text(order.customerId)),
    }, order, feeBreakdownForOrder, { siteName: text(site.name), includeReviewContext: true }) };
  }
  if (!customerId) fail(404, "NEW_CUSTOMER_CUSTOMER_UNLINKED", "该订单未关联客户档案，请先核对订单中的客户识别信息");
  const customers = list(state.customers).filter((customer) => text(customer.id) === customerId);
  if (customers.length === 0) fail(404, "NEW_CUSTOMER_CUSTOMER_NOT_FOUND", "关联客户档案已不存在，请先核对客户资料");
  if (customers.length !== 1) fail(409, "NEW_CUSTOMER_CUSTOMER_NOT_UNIQUE", "客户编号不唯一，无法安全查看，请联系管理员核对");
  const customer = customerView(customers[0]);
  const orders = customerOrderHistory(state, customerId, visible, authorizedSite);
  return { ...base, customer, orders };
}
