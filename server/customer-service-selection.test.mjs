import assert from "node:assert/strict";
import test from "node:test";
import { canServeSalesCustomers, createCustomerServiceHandler, ensureCustomerOrderOwner } from "./customer-service.mjs";
import { selectCustomerServiceOwners as select } from "./customer-service-selection.mjs";

const personnel = [
  { id: "a", name: "甲", username: "alice" },
  { id: "b", name: "乙", username: "bob" },
  { id: "c", name: "丙", username: "carol" },
];
const order = (id, owner, extra = {}) => ({
  id: "order-" + id, orderNo: "SO-2026-" + id, customerId: "customer", siteId: "nanjing",
  status: "completed", date: "2026-12-01", contactPersonnelId: owner, ...extra,
});
const state = (orders, extra = {}) => ({ customers: [{ id: "customer" }], personnel, orders, ...extra });

test("a B-profile wholesale lookup never queries membership and still returns the real owner", async () => {
  const customer = { id: "customer", customerType: "B" };
  const client = {
    async query(sql) {
      if (sql.includes("FROM app_state")) return { rows: [state([], { customers: [customer] })] };
      if (sql.includes("FROM customer_service_owners")) return { rows: [{ owner_id: "a" }] };
      return { rows: [] };
    },
    release() {},
  };
  let checks = 0;
  const handle = createCustomerServiceHandler({
    pool: { connect: async () => client }, stateId: "main", refreshAuth: () => personnel[0],
    isBoundForOrder: async () => { checks++; return false; },
    sendJson: (_req, res, status, body) => Object.assign(res, { status, body }),
  });
  const lookup = async params => {
    const response = {};
    const url = new URL("/api/customers/service-owners?customerId=customer" + params, "http://localhost");
    await handle({ method: "GET" }, response, url);
    assert.equal(response.status, 200);
    return response.body;
  };
  const wholesale = await lookup("&orderSource=批发");
  assert.equal(checks, 0);
  assert.equal("miniProgramBound" in wholesale, false);
  assert.equal(wholesale.bindings[0].ownerId, "a");
  assert.equal((await lookup("")).miniProgramBound, false);
  customer.customerType = "C";
  assert.equal((await lookup("&orderSource=批发")).miniProgramBound, false);
  assert.equal(checks, 2);
});

test("membership linking and service transfers require the same sales permission for staff and finance", () => {
  const allowed = person => canServeSalesCustomers(person, (account, module, action) =>
    account.permissions?.[module]?.[action] === true);
  for (const accessRole of ["finance", "staff"]) {
    const person = { ...personnel[0], accessRole, permissions: { orders: { create: true } } };
    assert.equal(allowed(person), true);
    assert.equal(allowed({ ...person, permissions: { orders: { update: true }, finance: { create: true } } }), false);
    assert.equal(allowed({ ...person, accountEnabled: false }), false);
    assert.equal(allowed({ ...person, employmentStatus: "resigned" }), false);
    assert.equal(allowed({ ...person, accessRole: "unknown" }), false);
  }
  assert.equal(allowed({ ...personnel[0], accessRole: "admin" }), true);
  assert.equal(allowed({ ...personnel[0], accessRole: "admin", accountEnabled: false }), false);
  assert.equal(allowed(null), false);
});

test("counts non-cancelled orders across sites, regardless of value, items or completion", () => {
  const input = state([
    order(1, "a", { siteId: "jiangyin", status: "pending" }),
    order(2, "a", { status: "damaged" }),
    order(3, "b", { date: "2026-12-02", items: Array(8).fill({ price: 5000 }) }),
    order(4, "b", { status: "cancelled" }),
  ]);
  const before = structuredClone(input);
  assert.deepEqual(select(input), [
    { customerId: "customer", ownerId: "a", ownerName: "甲", orderId: "order-2", orderCount: 2, tied: false },
  ]);
  assert.deepEqual(input, before);
});

test("only tied leaders compete by business date, regardless of entry date and array order", () => {
  const orders = [
    order(1, "a"), order(2, "b"),
    order(3, "b", { date: "2026-12-03", createdAt: "2026-12-03T09:30:00" }),
    order(4, "a", { date: "2026-12-02", createdAt: "2026-12-04T10:00:00" }),
    order(5, "c", { date: "2026-12-05" }),
  ];
  const expected = [{ customerId: "customer", ownerId: "b", ownerName: "乙", orderId: "order-3", orderCount: 2, tied: true }];
  assert.deepEqual(select(state(orders)), expected);
  assert.deepEqual(select(state([...orders].reverse())), expected);
});

test("same-day ties use China-local and zoned timestamps, then the numeric order sequence", () => {
  const a = order(999, "a", { createdAt: "2026-12-01 09:30:00" });
  const b = order(1000, "b", { createdAt: "2026-12-01T01:29:59Z" });
  assert.equal(select(state([a, b]))[0].ownerId, "a");
  for (const createdAt of ["2026-12-01T01:30:00Z", undefined, "invalid"]) {
    assert.equal(select(state([a, { ...b, createdAt }]))[0].ownerId, "b");
  }
  const c = order(998, "c", { date: "", createdAt: "2026-12-01T16:00:00Z" });
  assert.equal(select(state([a, b, c]))[0].ownerId, "c");
});

test("matches customer archive IDs only, leaving unlinked, orphaned and cancelled-only records unassigned", () => {
  const customers = ["customer", "other", "none", "closed"].map(id => ({ id, name: "同名" }));
  const orders = [
    order(1, "a"), order(2, "b", { customerId: "other" }), order(3, "b", { customerId: "closed", status: "cancelled" }),
    order(4, "a", { customerId: "" }), order(5, "a", { customerId: "gone" }),
  ];
  assert.deepEqual(select(state(orders, { customers })).map(row => [row.customerId, row.ownerId]), [["customer", "a"], ["other", "b"]]);
});

test("uses effective owner, resolves unique legacy names and usernames, and excludes inactive owners", () => {
  const orders = [
    order(1, "", { contactPerson: "alice" }), order(2, "", { contactPerson: "甲" }),
    order(3, "a", { contactPerson: "乙", createdBy: "bob", ownerAssignment: { status: "pending", toPersonnelId: "b" } }),
    order(4, "b"), order(5, "b"),
  ];
  const retired = [{ ...personnel[0], accountEnabled: false, employmentStatus: "resigned" }, personnel[1]];
  assert.deepEqual(select(state(orders)), [
    { customerId: "customer", ownerId: "a", ownerName: "甲", orderId: "order-3", orderCount: 3, tied: false },
  ]);
  assert.equal(select(state(orders, { personnel: retired }))[0].ownerId, "b");
  assert.deepEqual(select(state([order(6, "a")], { personnel: retired })), []);
  assert.deepEqual(select(state([order(6, "a")], { personnel: [{ ...personnel[0], accountEnabled: false }] })), []);
  assert.deepEqual(select(state([order(6, "a")], { personnel: [{ id: "a" }] })), []);
});

test("conflicting identities or duplicate orders cannot silently promote another owner", () => {
  const a = order(1, "a"), b = order(2, "b");
  for (const input of [
    state([a, b], { customers: [{ id: "customer" }, { id: " customer " }] }),
    state([a, b], { personnel: [...personnel, { id: "b", name: "另一个人" }] }),
    state([a, { ...b, contactPersonnelId: "missing", contactPerson: "乙" }]),
    state([a, { ...b, contactPersonnelId: "", contactPerson: "乙" }], { personnel: [...personnel, { id: "d", name: "乙" }] }),
    state([a, b, { ...b, customerId: "other" }]), state([a, { ...b, id: "" }]),
    state([a, { ...b, orderNo: a.orderNo }]),
  ]) assert.deepEqual(select(input), []);
  assert.throws(() => select(state([a]), "unsupported"), TypeError);
});

test("first_order uses the earliest non-cancelled owner, not the most frequent or pending transferee", () => {
  const orders = [
    order(1, "c", { status: "cancelled" }),
    order(2, "a", { status: "pending", ownerAssignment: { status: "pending", toPersonnelId: "b" } }),
    order(3, "b"), order(4, "b"),
  ];
  assert.deepEqual(select(state([...orders].reverse()), "first_order"), [
    { customerId: "customer", ownerId: "a", ownerName: "甲", orderId: "order-2", orderCount: 1, tied: false },
  ]);
  assert.deepEqual(select(state([{ ...order(1, "unknown") }, ...orders.slice(1)]), "first_order"), []);
});

test("backdating cannot turn a subsequent sale into a first order for an unresolved archive", async () => {
  const client = { query: async sql => { assert.match(sql, /^SELECT/); return { rows: [] }; } };
  for (const previous of [order(1, "unknown"), order(1, "a")]) {
    await assert.rejects(ensureCustomerOrderOwner(client, "main", state([previous]),
      order(2, "b", { date: "2026-11-01" }), {}, personnel[1]), { code: "CUSTOMER_SERVICE_UNRESOLVED" });
  }
});

test("a concurrent first-order binding cannot be overwritten or silently ignored", async () => {
  const client = { query: async sql => /^SELECT/.test(sql) ? { rows: [] } : { rowCount: 0 } };
  await assert.rejects(ensureCustomerOrderOwner(client, "main", state([]), order(1, "b"), {}, personnel[1]),
    { code: "CUSTOMER_SERVICE_CHANGED" });
});
