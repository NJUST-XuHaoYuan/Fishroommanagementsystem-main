import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { ORDER_WHOLESALE_TAG_FIELDS } from "./order-wholesale-tag.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";

const ok = (result) => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const tag = (order) => Object.fromEntries(ORDER_WHOLESALE_TAG_FIELDS.filter((key) => Object.hasOwn(order, key)).map((key) => [key, order[key]]));
const business = (order) => Object.fromEntries(Object.entries(order).filter(([key]) => !ORDER_WHOLESALE_TAG_FIELDS.includes(key)));
const expected = (order) => ({ expectedIsWholesaleOrder: order?.isWholesaleOrder === true,
  expectedWholesaleOrderUpdatedAt: String(order?.wholesaleOrderUpdatedAt ?? "") });
const sourceExpectation = (order) => ({ ...expected(order), expectedSource: order.source });
const createInput = (extra = {}) => ({
  siteId: "nanjing", source: "批发", customerId: "wholesale-customer", date: "2026-11-02",
  paymentChannel: "cash", plannedShipDate: "2026-11-05", contactPersonnelId: "pricing-editor", shippingAddress: "南京测试收货地址",
  items: [{ stockItemId: "follower", price: 150 }], shippingFeeMode: "collect", ...extra,
});

function fixture() {
  const data = structuredClone(stockPricingFixture);
  data.state.customers = [{ id: "wholesale-customer", customerType: "B", name: "批发客户" }];
  const order = data.state.orders.find((item) => item.id === "ORDER-PENDING");
  Object.assign(order, { source: "平台下单", platformOrderNo: "WHOLESALE-PENDING", douyinOrderNo: "WHOLESALE-PENDING",
    paymentChannel: "douyin", paymentAccount: "test-account", plannedShipDate: "2026-11-05", contactPersonnelId: "pricing-editor",
    contactPerson: "价格测试editor", createdAt: "2026-10-05T09:00:00+08:00", customerId: "wholesale-customer",
    newCustomerApproval: { status: "approved", version: 2 }, isAcquisitionOrder: true });
  data.state.orders.push({ ...structuredClone(order), id: "PRIVATE-JY-ORDER", orderNo: "PRIVATE-JY-NUMBER", siteId: "jiangyin", notes: "PRIVATE-JY-NOTE",
    platformOrderNo: "PRIVATE-JY-PLATFORM", douyinOrderNo: "PRIVATE-JY-PLATFORM" });
  return data;
}

async function setup(t, data = fixture()) {
  const server = await startMutableRouteServer(data); t.after(() => server.stop());
  const tokens = {};
  for (const role of ["admin", "editor", "viewer"]) tokens[role] = await server.login(`pricing-${role}`, PRICING_TEST_PASSWORD);
  const readOrder = async (id = "ORDER-PENDING") => (await server.readPersistedState()).orders.find((order) => order.id === id);
  const mark = async (value, { orderId = "ORDER-PENDING", token = tokens.editor, base, extra = {} } = {}) => {
    const current = base ?? await readOrder(orderId);
    return server.request("/api/orders/wholesale-tag", { token, body: { orderId, isWholesaleOrder: value, ...expected(current), ...extra } });
  };
  return { ...server, tokens, readOrder, mark };
}

test("the authorized order owner marks and unmarks every order status without changing any business field or unrelated state", async (t) => {
  const data = fixture();
  for (const status of ["pending", "confirmed", "shipped", "delivered", "completed", "cancelled", "damaged"]) {
    data.state.orders.push({ ...structuredClone(data.state.orders.find(order => order.id === "ORDER-PENDING")), id: `status-${status}`, status });
  }
  const s = await setup(t, data);
  const before = await s.readPersistedState();
  assert.equal((await s.readOrder()).isWholesaleOrder, undefined, "a B customer does not auto-tag its orders");
  for (const status of ["pending", "confirmed", "shipped", "delivered", "completed", "cancelled", "damaged"]) {
    const orderId = `status-${status}`;
    const original = await s.readOrder(orderId);
    const marked = await s.mark(true, { orderId, extra: { wholesaleOrderUpdatedBy: "forged", status: "cancelled", discount: 999 } }); ok(marked);
    assert.equal(marked.body.order.isWholesaleOrder, true);
    assert.equal(marked.body.order.wholesaleOrderUpdatedBy, "pricing-editor");
    assert.equal(marked.body.order.wholesaleOrderUpdatedByName, "价格测试editor");
    assert.deepEqual(business(marked.body.order), original);
    assert.equal(marked.body.operationLog.action, "标记批发订单");
    const unmarked = await s.mark(false, { orderId }); ok(unmarked);
    assert.equal(unmarked.body.order.isWholesaleOrder, false);
    assert.deepEqual(business(unmarked.body.order), original);
    assert.equal(unmarked.body.operationLog.action, "取消批发标记");
  }
  const after = await s.readPersistedState();
  for (const key of Object.keys(before).filter((key) => !["orders", "operationLogs"].includes(key))) assert.deepEqual(after[key], before[key], key);
  assert.deepEqual(after.orders.map(business), before.orders);
});

test("marking a retail order journals both reversals immediately and atomically without touching receipts", async t => {
  const data = fixture();
  const retail = data.state.orders.find(order => order.id === "ORDER-PENDING");
  const at = "2026-11-02T10:00:00+08:00";
  Object.assign(retail, {
    source: "私域线上", platformOrderNo: "", douyinOrderNo: "", shippingFeeMode: "collect",
    items: [{ stockItemId: "follower", price: 1000 }], packagingFee: 0, discount: 0,
    payments: [{ id: "cash", type: "balance", amount: 1000, time: at, verificationStatus: "verified", verifiedAt: at }],
  });
  const s = await setup(t, data);
  ok(await s.mark(true));
  const marked = await s.readPersistedState();
  const entries = state => state.commissionLedgerV1.entries.filter(e => e.orderId === retail.id)
    .map(e => [e.regularPersonalCents, e.teamPoolCents]);
  assert.deepEqual(entries(marked), [[200, 300], [-200, -300]]);
  assert.deepEqual((await s.readOrder()).payments, retail.payments);
  ok(await s.mark(true));
  assert.deepEqual(await s.readPersistedState(), marked);
  ok(await s.mark(false));
  assert.deepEqual(entries(await s.readPersistedState()), [[200, 300], [-200, -300], [200, 300]]);
});

test("a failed commission reconciliation rolls back the wholesale tag and audit", async t => {
  const data = fixture();
  data.state.commissionLedgerV1 = { version: 2 };
  const s = await setup(t, data);
  const before = await s.readPersistedState();
  assert.equal((await s.mark(true)).response.status, 400);
  assert.deepEqual(await s.readPersistedState(), before);
});

test("wholesale endpoint denies unauthenticated, view-only and unauthorized-site access without leaking orders", async (t) => {
  const s = await setup(t); const before = await s.readPersistedState();
  for (const [options, status] of [[{ token: "" }, 401], [{ token: s.tokens.viewer }, 403], [{ orderId: "PRIVATE-JY-ORDER" }, 403]]) {
    const result = await s.mark(true, options);
    assert.equal(result.response.status, status, JSON.stringify(result.body));
    assert.equal(result.response.headers.get("cache-control"), "no-store, private");
    assert.equal(result.body.order, undefined);
    assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE-JY-NOTE|PRIVATE-JY-NUMBER/);
  }
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.mark(true, { orderId: "PRIVATE-JY-ORDER", token: s.tokens.admin }));
});

test("strict boolean/CAS validation, duplicate retry and concurrent repeat clicks never create extra writes", async (t) => {
  const s = await setup(t); const before = await s.readPersistedState();
  for (const value of ["true", "false", 1, 0, null]) assert.equal((await s.mark(value)).response.status, 400);
  for (const value of ["false", 0, null]) {
    const result = await s.mark(true, { extra: { expectedIsWholesaleOrder: value } });
    assert.equal(result.response.status, 409); assert.deepEqual(result.body.order, await s.readOrder());
  }
  assert.deepEqual(await s.readPersistedState(), before);
  const base = await s.readOrder();
  const results = await Promise.all([s.mark(true, { base }), s.mark(true, { base }), s.mark(true, { base })]);
  results.forEach(ok);
  assert.equal(results.filter((result) => !result.body.unchanged).length, 1);
  const after = await s.readPersistedState();
  assert.equal(after.operationLogs.length, before.operationLogs.length + 1);
  const repeat = await s.mark(true, { base }); ok(repeat); assert.equal(repeat.body.unchanged, true);
  assert.deepEqual(await s.readPersistedState(), after);
  ok(await s.mark(false));
  const conflict = await s.mark(true, { base });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.body.code, "ORDER_WHOLESALE_TAG_CONFLICT");
  assert.deepEqual(conflict.body.order, await s.readOrder());
});

test("duplicate or missing order identity fails closed before any tag change or order disclosure", async (t) => {
  const data = fixture();
  data.state.orders.push({ ...structuredClone(data.state.orders.find((order) => order.id === "ORDER-PENDING")), siteId: "jiangyin", notes: "PRIVATE-DUPLICATE" });
  const s = await setup(t, data); const before = await s.readPersistedState();
  for (const [orderId, status] of [["ORDER-PENDING", 409], ["missing", 404], ["", 400]]) {
    const result = await s.mark(true, { orderId, base: {} });
    assert.equal(result.response.status, status);
    assert.equal(result.body.order, undefined);
    assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE-DUPLICATE/);
  }
  assert.deepEqual(await s.readPersistedState(), before);
});

test("locked account refresh prevents permission/site revocations and disabled, removed or revoked sessions", async (t) => {
  for (const patch of [{ permissions: {} }, { visibleSiteIds: ["jiangyin"] }, { accountEnabled: false }, { sessionVersion: 1 }, { accessRole: "admin" }, { username: "removed-account" }]) {
    const s = await setup(t);
    ok(await s.mark(false)); // warm the authenticated-account cache
    await s.patchTestPersonnel("pricing-editor", patch);
    const before = await s.readPersistedState();
    const result = await s.mark(true);
    assert.ok([401, 403].includes(result.response.status), JSON.stringify({ patch, body: result.body }));
    assert.equal(result.body.order, undefined);
    assert.deepEqual(await s.readPersistedState(), before);
  }
});

test("generic state patch cannot forge or erase wholesale metadata but stale unrelated note edits preserve it", async (t) => {
  const data = fixture();
  const s = await setup(t, data);
  let original = await s.readOrder();
  ok(await s.request("/api/orders/update", { token: s.tokens.editor, body: { ...original, orderId: original.id } }));
  original = await s.readOrder();
  ok(await s.mark(true));
  const marked = await s.readOrder();
  for (const token of [s.tokens.admin, s.tokens.editor]) {
    for (const key of ORDER_WHOLESALE_TAG_FIELDS) {
      const removed = { ...marked }; delete removed[key];
      for (const changed of [removed, { ...marked, [key]: "forged" }]) {
        for (const withBase of [false, true]) {
          const result = await s.request("/api/state/patch", { token, body: {
            patch: { orders: [changed] }, ...(withBase ? { basePatch: { orders: [marked] } } : {}),
          } });
          assert.equal(result.response.status, 409, JSON.stringify(result.body));
          assert.match(result.body.error, /批发订单标记|版本|刷新/, JSON.stringify(result.body));
          assert.deepEqual(tag(await s.readOrder()), tag(marked));
        }
      }
    }
  }
  const stale = await s.request("/api/state/patch", { token: s.tokens.editor, body: {
    patch: { orders: [{ ...original, notes: "stale client ordinary note" }] }, basePatch: { orders: [original] },
  } }); ok(stale);
  assert.equal((await s.readOrder()).notes, "stale client ordinary note");
  assert.deepEqual(tag(await s.readOrder()), tag(marked));
});

test("wholesale creation uses server audit metadata and ordinary edits preserve live classification", async (t) => {
  const data = fixture();
  const s = await setup(t, data);
  const original = await s.readOrder(); ok(await s.mark(true));
  const marked = await s.readOrder();
  const forged = Object.fromEntries(ORDER_WHOLESALE_TAG_FIELDS.map((key) => [key, "forged"]));
  const edit = await s.request("/api/orders/update", { token: s.tokens.editor, body: {
    ...original, ...forged, isWholesaleOrder: false, orderId: original.id, notes: "normal business edit",
  } }); ok(edit);
  assert.deepEqual(tag(edit.body.order), tag(marked));
  const created = await s.request("/api/orders/create", { token: s.tokens.editor,
    body: createInput({ ...forged, isWholesaleOrder: true }) }); ok(created);
  assert.equal(created.body.order.isWholesaleOrder, true);
  assert.equal(created.body.order.wholesaleOrderUpdatedBy, "pricing-editor");
  assert.equal(created.body.order.wholesaleOrderUpdatedByName, "价格测试editor");
  assert.ok(Number.isFinite(Date.parse(created.body.order.wholesaleOrderUpdatedAt)));
  assert.equal(created.body.order.source, "批发");
  assert.equal(created.body.order.shippingAddress, "南京测试收货地址");
  assert.equal(created.body.order.items[0].price, 150);
  assert.match(created.body.operationLog.detail, /批发订单/);
  const persisted = await s.readPersistedState();
  assert.deepEqual(persisted.orders.find((order) => order.id === created.body.order.id), created.body.order);
  assert.equal(persisted.stock.find((fish) => fish.id === "follower").sold, true);
  assert.ok(persisted.operationLogs.some((log) => log.id === created.body.operationLog.id));
  assert.deepEqual(tag(await s.readOrder()), tag(marked));
});

test("all five retail sources create ordinary orders and ignore forged audit fields", async (t) => {
  const data = fixture();
  const s = await setup(t, data);
  const fishIds = ["follower", "follower-stale", "legacy-equal", "legacy-different", "legacy-equal-new"];
  for (const [index, source] of ["平台下单", "闲鱼平台", "微拍堂平台", "私域线上", "线下"].entries()) {
    const created = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput({
      ...(index % 2 ? { isWholesaleOrder: false } : {}), source, platformOrderNo: `ORDINARY-CREATE-${index}`,
      items: [{ stockItemId: fishIds[index], price: 150 }],
      wholesaleOrderUpdatedAt: "forged", wholesaleOrderUpdatedBy: "admin", wholesaleOrderUpdatedByName: "forged",
    }) }); ok(created);
    assert.deepEqual(tag(created.body.order), {});
    assert.doesNotMatch(created.body.operationLog.detail, /批发订单/);
    assert.deepEqual(await s.readOrder(created.body.order.id), created.body.order);
  }
});

test("invalid creation booleans roll back the complete order, inventory and audit transaction", async (t) => {
  const data = fixture();
  const s = await setup(t, data); const before = await s.readPersistedState();
  for (const value of ["true", "false", 0, 1, null, {}, []]) {
    const result = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput({ isWholesaleOrder: value }) });
    assert.equal(result.response.status, 400, JSON.stringify(result.body));
    assert.equal(result.body.code, "ORDER_WHOLESALE_TAG_INVALID");
    assert.deepEqual(await s.readPersistedState(), before);
  }
  for (const source of ["批发", "平台下单", "闲鱼平台", "微拍堂平台", "私域线上", "线下"]) {
    const result = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput({
      source, platformOrderNo: "SOURCE-CONFLICT", isWholesaleOrder: source !== "批发",
    }) });
    assert.equal(result.response.status, 400, JSON.stringify(result.body));
    assert.equal(result.body.code, "ORDER_WHOLESALE_SOURCE_CONFLICT");
    assert.deepEqual(await s.readPersistedState(), before);
  }
});

test("wholesale source uses customer and shipping validation and edits synchronize classification atomically", async (t) => {
  const data = fixture();
  const s = await setup(t, data); const before = await s.readPersistedState();
  for (const invalid of [{ customerId: "" }, { plannedShipDate: "" }, { paymentChannel: "douyin" }]) {
    const result = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput(invalid) });
    assert.equal(result.response.status, 400, JSON.stringify(result.body));
    assert.deepEqual(await s.readPersistedState(), before);
  }
  const result = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput() }); ok(result);
  const wholesale = result.body.order;
  assert.equal(wholesale.isWholesaleOrder, true, "an omitted flag derives wholesale from its source");
  assert.equal(wholesale.customerId, "wholesale-customer");
  assert.equal(wholesale.paymentChannel, "cash");
  assert.equal(wholesale.plannedShipDate, "2026-11-05");
  const createdState = await s.readPersistedState();
  const unmarked = await s.mark(false, { orderId: wholesale.id });
  assert.equal(unmarked.response.status, 409);
  assert.equal(unmarked.body.code, "ORDER_WHOLESALE_SOURCE_PROTECTED");
  const patched = await s.request("/api/state/patch", { token: s.tokens.editor, body: {
    patch: { orders: [{ ...wholesale, source: "私域线上" }] }, basePatch: { orders: [wholesale] },
  } });
  assert.equal(patched.response.status, 409, JSON.stringify(patched.body));
  assert.deepEqual(await s.readPersistedState(), createdState);
  const retailResult = await s.request("/api/orders/update", { token: s.tokens.editor, body: {
    ...wholesale, ...sourceExpectation(wholesale), orderId: wholesale.id, source: "私域线上",
  } }); ok(retailResult);
  const retail = retailResult.body.order;
  assert.equal(retail.isWholesaleOrder, false);
  assert.equal(retail.wholesaleOrderUpdatedBy, "pricing-editor");
  assert.ok(retail.wholesaleOrderUpdatedAt > wholesale.wholesaleOrderUpdatedAt);
  assert.match(retailResult.body.operationLog.detail, /取消批发标记/);
  assert.deepEqual(retail.items, wholesale.items);
  assert.deepEqual(retail.salesAmountSnapshot, wholesale.salesAmountSnapshot);
  assert.deepEqual((await s.readPersistedState()).stock, createdState.stock);
  assert.deepEqual(await s.readOrder(wholesale.id), retail);
  const restored = await s.request("/api/orders/update", { token: s.tokens.editor, body: {
    ...retail, ...sourceExpectation(retail), orderId: retail.id, source: "批发",
  } }); ok(restored);
  assert.equal(restored.body.order.isWholesaleOrder, true);
  assert.match(restored.body.operationLog.detail, /标记为批发订单/);
  assert.deepEqual(await s.readOrder(wholesale.id), restored.body.order);

  ok(await s.mark(true));
  const legacy = await s.readOrder();
  const legacyEdit = await s.request("/api/orders/update", { token: s.tokens.editor, body: {
    ...legacy, orderId: legacy.id, source: "闲鱼平台", platformOrderNo: "LEGACY-XIANYU",
  } }); ok(legacyEdit);
  assert.deepEqual(tag(legacyEdit.body.order), tag(legacy), "legacy tags survive edits between the five retail sources");
  ok(await s.mark(false));
  assert.equal((await s.readOrder()).isWholesaleOrder, false, "legacy source orders retain their dedicated unmark entry");
});

test("initial classification requires current create permission and site access, later changes still require update", async (t) => {
  const data = fixture();
  const editor = data.state.personnel.find((person) => person.username === "pricing-editor");
  editor.permissions.orders = { create: true, update: false, delete: false };
  const s = await setup(t, data); const before = await s.readPersistedState();
  for (const [token, input, status] of [
    ["", {}, 401], [s.tokens.viewer, {}, 400],
    [s.tokens.editor, { siteId: "jiangyin", items: [{ stockItemId: "PRIVATE_JY_FOLLOWER", price: 150 }] }, 403],
  ]) {
    const denied = await s.request("/api/orders/create", { token, body: createInput({ ...input, isWholesaleOrder: true }) });
    assert.equal(denied.response.status, status, JSON.stringify(denied.body));
    assert.deepEqual(await s.readPersistedState(), before);
  }
  const created = await s.request("/api/orders/create", { token: s.tokens.editor, body: createInput({ isWholesaleOrder: true }) }); ok(created);
  assert.equal(created.body.order.isWholesaleOrder, true);
  const afterCreate = await s.readPersistedState();
  const deniedChange = await s.mark(false, { orderId: created.body.order.id });
  assert.equal(deniedChange.response.status, 403, JSON.stringify(deniedChange.body));
  assert.deepEqual(await s.readPersistedState(), afterCreate);
  await s.patchTestPersonnel(editor.id, { permissions: { ...editor.permissions, orders: { create: false, update: true } } });
  const afterRevocation = await s.readPersistedState();
  const deniedCreate = await s.request("/api/orders/create", { token: s.tokens.editor,
    body: createInput({ isWholesaleOrder: true, platformOrderNo: "REVOKED-CREATE", items: [{ stockItemId: "follower-stale", price: 150 }] }) });
  assert.equal(deniedCreate.response.status, 400, JSON.stringify(deniedCreate.body));
  assert.match(deniedCreate.body.error, /没有订单模块的操作权限/);
  assert.deepEqual(await s.readPersistedState(), afterRevocation);
});

test("stale edit forms cannot overwrite a concurrent wholesale source change or an ABA tag change", async (t) => {
  const data = fixture();
  const s = await setup(t, data);
  const created = await s.request("/api/orders/create", { token: s.tokens.editor,
    body: createInput({ source: "私域线上" }) }); ok(created);
  const original = created.body.order;
  const edit = (form, source, extra = {}) => s.request("/api/orders/update", { token: s.tokens.editor,
    body: { ...form, ...sourceExpectation(form), orderId: form.id, source, ...extra } });
  const wholesaleResult = await edit(original, "批发"); ok(wholesaleResult);
  const wholesale = wholesaleResult.body.order;
  let committed = await s.readPersistedState();
  const staleRetail = await edit(original, original.source, { notes: "only changing a stale note" });
  assert.equal(staleRetail.response.status, 409);
  assert.equal(staleRetail.body.code, "ORDER_WHOLESALE_SOURCE_CONFLICT");
  assert.deepEqual(await s.readPersistedState(), committed);
  const legacyClient = await s.request("/api/orders/update", { token: s.tokens.editor, body: {
    ...wholesale, orderId: wholesale.id, source: "私域线上",
  } });
  assert.equal(legacyClient.response.status, 409, "an old client cannot cross the source boundary without original values");
  assert.deepEqual(await s.readPersistedState(), committed);

  const retailResult = await edit(wholesale, "私域线上"); ok(retailResult);
  const retail = retailResult.body.order;
  committed = await s.readPersistedState();
  const staleWholesale = await edit(wholesale, wholesale.source, { notes: "another stale note" });
  assert.equal(staleWholesale.response.status, 409);
  assert.deepEqual(await s.readPersistedState(), committed);

  ok(await s.mark(true, { orderId: retail.id }));
  ok(await s.mark(false, { orderId: retail.id }));
  committed = await s.readPersistedState();
  const staleTagVersion = await edit(retail, "批发");
  assert.equal(staleTagVersion.response.status, 409, "a matching source and boolean cannot hide an intervening tag edit");
  assert.equal(staleTagVersion.body.code, "ORDER_WHOLESALE_SOURCE_CONFLICT");
  assert.deepEqual(await s.readPersistedState(), committed);
  const fresh = await s.readOrder(retail.id);
  const retry = await edit(fresh, "批发"); ok(retry);
  assert.equal(retry.body.order.isWholesaleOrder, true);
  assert.deepEqual(await s.readOrder(retail.id), retry.body.order);
});

test("a pending inventory approval preserves a tag added after the request, and retired full-state writes remain blocked", async (t) => {
  const data = fixture();
  data.state.orders = data.state.orders.filter((order) => order.id !== "PRIVATE-JY-ORDER");
  const s = await setup(t, data);
  const before = await s.readPersistedState();
  const fullWrite = await s.request("/api/state", { token: s.tokens.admin, body: { ...before, orders: before.orders.map((order) => ({ ...order, isWholesaleOrder: true })) } });
  assert.equal(fullWrite.response.status, 410);
  assert.deepEqual(await s.readPersistedState(), before);
  const change = { upsert: [], deleteIds: ["ordered-pending"] };
  const pending = await s.request("/api/stock/save", { token: s.tokens.editor, body: { ...change, ...buildStockMutationExpectation(before, change) } }); ok(pending);
  assert.equal(pending.body.pendingApproval, true);
  ok(await s.mark(true));
  const marked = await s.readOrder();
  const approved = await s.request("/api/approvals/stock", { token: s.tokens.admin, body: {
    requestId: pending.body.approvalRequestId, decision: "approve",
  } }); ok(approved);
  const after = await s.readOrder();
  assert.ok(after.items[0].inventoryRemovedAt);
  assert.deepEqual(tag(after), tag(marked));
});
