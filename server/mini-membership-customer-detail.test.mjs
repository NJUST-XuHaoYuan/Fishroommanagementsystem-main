import assert from "node:assert/strict";
import test from "node:test";
import { buildMembershipCustomerDetail } from "./new-customer-linked-detail.mjs";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

const path = (customerId = "customer-a", targetOrderId) => `/api/customers/mini-memberships/customer-detail?${new URLSearchParams({ customerId, ...(targetOrderId === undefined ? {} : { targetOrderId }) })}`;
const ok = response => assert.equal(response.response.status, 200, JSON.stringify(response.body));
const failCode = status => error => error?.statusCode === status;
const feeCalculation = () => ({ itemSubtotal: 123.45, discount: 0, goodsNetTotal: 123.45, packagingFee: 0,
  billableShippingFee: 0, customerShippingFee: 0, damageRefundAdjustment: 0, calculatedReceivable: 123.45 });

function fixture() {
  const f = structuredClone(stockPricingFixture);
  f.state.personnel[1].permissions.customers = { create: true, update: true, delete: true };
  f.state.customers = [{ id: "customer-a", name: "同名客户", customerType: "B", addedDate: "2025-01-01", phone: "13000000000", wechat: "wechat-a", douyin: "douyin-a", source: "微信", address: "测试地址", notes: "核对用客户备注", secret: "PRIVATE_CUSTOMER_SECRET" },
    { id: "customer-b", name: "同名客户", phone: "PRIVATE_OTHER_PHONE" }, { id: "customer-empty", name: "无订单客户" }];
  const order = f.state.orders[0];
  f.state.orders = [
    { ...order, id: "old", orderNo: "SO-OLD", customerId: "customer-a", customerName: "旧名称", date: "2025-01-01", status: "completed", secret: "PRIVATE_ORDER_SECRET" },
    { ...order, id: "cancelled", orderNo: "SO-CANCELLED", customerId: "customer-a", date: "2026-12-10", status: "cancelled" },
    { ...order, id: "other-site", orderNo: "SO-JIANGYIN", customerId: "customer-a", date: "2026-12-11", siteId: "jiangyin" },
    { ...order, id: "same-name", orderNo: "PRIVATE_SAME_NAME_ORDER", customerId: "customer-b", customerName: "同名客户", date: "2026-12-12" },
    { ...order, id: "unlinked", orderNo: "PRIVATE_UNLINKED_ORDER", customerId: "", customerName: "同名客户", date: "2026-12-12" },
  ];
  f.state.orders[0].payments = [{ id: "paid", type: "balance", amount: 100, verificationStatus: "verified", account: "PRIVATE_PAYMENT_ACCOUNT", proof: ["PRIVATE_PAYMENT_PROOF"] }];
  f.state.shipments = [{ id: "old-shipment", orderId: "old", siteId: "nanjing", status: "delivered", carrier: "顺丰", trackingNo: "SF-OLD",
    itemStockIds: ["ordered-confirmed"], packingProof: ["PRIVATE_PACKING_PROOF"], secret: "PRIVATE_SHIPMENT_SECRET" }];
  return f;
}

test("customer projection contains exact-ID historical and cancelled orders without fuzzy-name joins", () => {
  const state = fixture().state, before = structuredClone(state);
  const detail = buildMembershipCustomerDetail(state, { customerId: "customer-a", visibleSiteIds: ["nanjing", "jiangyin"] }, feeCalculation);
  assert.equal(detail.kind, "customer");
  assert.deepEqual(Object.keys(detail.customer).sort(), ["id", "name", "customerType", "addedDate", "phone", "wechat", "douyin", "source", "address", "notes"].sort());
  assert.deepEqual(detail.orders.map(order => order.id), ["other-site", "cancelled", "old"]);
  assert.equal(detail.orders[1].statusLabel, "已取消");
  assert.deepEqual(Object.keys(detail.orders[0]).sort(), ["id", "orderNo", "date", "statusLabel", "siteName"].sort());
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE_|payments|password|approvalOrderId/);
  assert.deepEqual(state, before);
});

test("customers without orders are inspectable and missing or ambiguous identities fail closed", () => {
  const state = fixture().state;
  assert.deepEqual(buildMembershipCustomerDetail(state, { customerId: "customer-empty", visibleSiteIds: ["nanjing"] }, feeCalculation).orders, []);
  assert.throws(() => buildMembershipCustomerDetail(state, { customerId: "absent", visibleSiteIds: ["nanjing"] }, feeCalculation), failCode(404));
  state.customers.push({ ...state.customers[0] });
  assert.throws(() => buildMembershipCustomerDetail(state, { customerId: "customer-a", visibleSiteIds: ["nanjing"] }, feeCalculation), failCode(409));
});

test("selected history cannot escape its customer or authorized sites, including duplicate order IDs", () => {
  const state = fixture().state, options = { customerId: "customer-a", visibleSiteIds: ["nanjing"] };
  assert.deepEqual(buildMembershipCustomerDetail(state, options, feeCalculation).orders.map(order => order.id), ["cancelled", "old"]);
  for (const targetOrderId of ["same-name", "unlinked", "missing"]) {
    assert.throws(() => buildMembershipCustomerDetail(state, { ...options, targetOrderId }, feeCalculation), failCode(404));
  }
  assert.throws(() => buildMembershipCustomerDetail(state, { ...options, targetOrderId: "other-site" }, feeCalculation), failCode(403));
  state.orders.push({ ...state.orders[0], customerId: "customer-b" });
  assert.throws(() => buildMembershipCustomerDetail(state, options, feeCalculation), failCode(409));
  assert.throws(() => buildMembershipCustomerDetail(state, { ...options, targetOrderId: "old" }, feeCalculation), failCode(409));
});

test("readonly order reuses fee presentation while omitting private accounts, media and raw snapshots", () => {
  const state = fixture().state;
  const detail = buildMembershipCustomerDetail(state, { customerId: "customer-a", targetOrderId: "old", visibleSiteIds: ["nanjing"] }, feeCalculation);
  assert.equal(detail.customerId, "customer-a"); assert.equal(detail.kind, "order"); assert.equal(detail.order.id, "old");
  assert.equal(detail.order.customerName, "同名客户"); assert.equal(detail.order.totals.received, 100);
  assert.equal(detail.order.totals.balance, 23.45); assert.equal(detail.order.shipments[0].trackingNo, "SF-OLD");
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE_|password|approvalOrderId|packingProof|paymentAccount/);
  const cancelled = buildMembershipCustomerDetail(state, { customerId: "customer-a", targetOrderId: "cancelled", visibleSiteIds: ["nanjing"] }, feeCalculation);
  assert.equal(cancelled.order.status, "cancelled");
  assert.ok(cancelled.order.warnings.some(warning => warning.includes("已取消")));
});

test("customer detail query IDs reject missing, ambiguous and malformed targets", () => {
  const state = fixture().state;
  for (const customerId of [undefined, "", " ", "x".repeat(161), "customer-a\u200b"]) {
    assert.throws(() => buildMembershipCustomerDetail(state, { customerId, visibleSiteIds: ["nanjing"] }, feeCalculation), failCode(400));
  }
  for (const targetOrderId of ["", " ", "x".repeat(161), "old\u0000"]) {
    assert.throws(() => buildMembershipCustomerDetail(state, { customerId: "customer-a", targetOrderId, visibleSiteIds: ["nanjing"] }, feeCalculation), failCode(400));
  }
});

test("real HTTP route allows sales with site filtering, remains read-only and denies nonsales", async t => {
  const server = await startMutableRouteServer(fixture()); t.after(() => server.stop());
  const admin = await server.login("pricing-admin", PRICING_TEST_PASSWORD);
  const editor = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  const viewer = await server.login("pricing-viewer", PRICING_TEST_PASSWORD);
  const before = await server.readPersistedState();
  assert.equal((await server.request(path())).response.status, 401);
  assert.equal((await server.request(path(), { token: viewer })).response.status, 403);
  const salesCustomer = await server.request(path(), { token: editor }); ok(salesCustomer);
  assert.deepEqual(salesCustomer.body.orders.map(order => order.id), ["cancelled", "old"]);
  assert.equal((await server.request(path("customer-a", "other-site"), { token: editor })).response.status, 403);
  assert.equal((await server.request(path("customer-a", "same-name"), { token: editor })).response.status, 404);
  const customer = await server.request(path(), { token: admin }); ok(customer);
  assert.equal(customer.response.headers.get("cache-control"), "no-store, private");
  assert.deepEqual(customer.body.orders.map(order => order.id), ["other-site", "cancelled", "old"]);
  const order = await server.request(path("customer-a", "old"), { token: admin }); ok(order);
  assert.equal(order.body.kind, "order"); assert.equal(order.body.order.totals.received, 100);
  ok(await server.request(path("customer-a", "cancelled"), { token: admin }));
  assert.equal((await server.request(path("customer-a", "same-name"), { token: admin })).response.status, 404);
  assert.equal((await server.request(path("absent"), { token: admin })).response.status, 404);
  assert.equal((await server.request(path("customer-a", ""), { token: admin })).response.status, 400);
  assert.equal((await server.request(`${path()}&customerId=customer-b`, { token: admin })).response.status, 400);
  assert.equal((await server.request(`${path()}&targetOrderId=old&targetOrderId=cancelled`, { token: admin })).response.status, 400);
  assert.equal((await server.request(path(), { token: admin, body: { accessRole: "admin" } })).response.status, 405);
  const empty = await server.request(path("customer-empty"), { token: admin }); ok(empty); assert.deepEqual(empty.body.orders, []);
  assert.doesNotMatch(JSON.stringify(customer.body) + JSON.stringify(order.body), /PRIVATE_/);
  assert.deepEqual(await server.readPersistedState(), before);
});

test("customer detail rejects an administrator after role revocation or account disabling", async t => {
  const server = await startMutableRouteServer(fixture()); t.after(() => server.stop());
  const admin = await server.login("pricing-admin", PRICING_TEST_PASSWORD);
  await server.patchTestPersonnel("pricing-admin", { accessRole: "staff", permissions: { customers: { create: true, update: true, delete: true } } });
  const revoked = await server.request(path(), { token: admin });
  assert.ok([401, 403].includes(revoked.response.status)); assert.equal(revoked.body.customer, undefined);
  await server.patchTestPersonnel("pricing-admin", { accessRole: "admin", accountEnabled: false });
  const disabled = await server.request(path(), { token: admin });
  assert.ok([401, 403].includes(disabled.response.status)); assert.equal(disabled.body.customer, undefined);
});
