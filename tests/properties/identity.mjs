import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { component } from "./client.mjs";
import { inventoryOnlyView, isInventoryOnly } from "../../server/inventory-only.mjs";
import { permissionsForAccountRole } from "../../server/account-role-rules.mjs";
import { receivesFinanceReviewNotifications } from "../../server/finance-review-notification-rules.mjs";
import { applyApprovedPersonnelSelfProfile, redactPersonnelForViewer, isPersonnelAccountEnabled } from "../../server/personnel-rules.mjs";
import { canManageMiniMemberships } from "../../src/app/utils/miniMembershipPermissions.ts";
import { canServeSalesCustomers, orderExemptFromMembership } from "../../server/customer-service.mjs";
import { isPlatformOrderSource } from "../../server/order-source-rules.mjs";
import { selectCustomerServiceOwners } from "../../server/customer-service-selection.mjs";
import { isOrderBusinessMutationOwner } from "../../server/order-mutation-ownership.mjs";
import { newCustomerApprovalDetail, planNewCustomerRequest, planNewCustomerReview } from "../../server/new-customer-approval.mjs";
import { buildMembershipCustomerDetail } from "../../server/new-customer-linked-detail.mjs";
import { approvalNotifications, canReadApproval } from "../../server/approval-inbox.mjs";
import { POINT_NOTICE, SERVICE_NOTICE } from "../../server/customer-approval-notifications.mjs";

const { orderMembershipBlock, readOrderCustomerLookup, customerServiceBlock } = await component("OrderCustomerService");
const person = (id, accessRole = "staff") => ({ id, username: "login-" + id, name: "员工" + id, accessRole, accountEnabled: true });
const owner = person("a"), admin = person("b", "admin"), other = person("c", "finance");
const at = "2026-11-11T12:00:00+08:00";
const sites = ["a", "b", "c"].map(id => ({ id, name: "场地" + id }));
const mask = (bits, i) => Boolean(bits & (1 << i));

property("A01", "库存只读账户按真实缸位隔离，隐藏出库、在途、报损和无关业务字段", ({ int, array, pick }) => ({
  visible: int(0, 7), rows: array(int(1, 30), () => [int(0, 2), pick(["live", "sold", "out", "lost", "transfer", "dead", "ambiguous"])]),
}), ({ visible, rows }) => {
  const allowed = sites.filter((_, i) => mask(visible, i)).map(s => s.id);
  for (const scope of [allowed, null, false, undefined]) assert.equal(isInventoryOnly({ inventoryOnlySiteIds: scope }), true);
  const secret = "PRIVATE-MARKER";
  const state = {
    orders: [{ notes: secret }], customers: [{ name: secret }], payments: [{ account: secret }], personnel: [owner],
    tankGroups: sites.map(({ id }) => ({ id, siteId: id, notes: secret, subTanks: [{ id: "t" + id, notes: secret }, { id: "duplicate" }] })),
    stock: rows.map(([site, mode], i) => ({ id: "s" + i, productId: "p" + i, siteId: sites[(site + 1) % 3].id,
      subTankId: mode === "ambiguous" ? "duplicate" : "t" + sites[site].id, notes: secret, cost: secret, order: { name: secret },
      sold: mode === "sold", lost: mode === "lost", entryDisposition: mode === "dead" ? "arrival_dead" : "",
      tankTransfer: mode === "transfer" ? { status: "in_transit" } : null })),
    products: rows.map((_, i) => ({ id: "p" + i, speciesId: "sp" + i, supplier: secret, purchasePrice: secret })),
    species: rows.map((_, i) => ({ id: "sp" + i, notes: secret })),
  };
  const out = new Set(rows.flatMap(([, mode], i) => mode === "out" ? ["s" + i] : []));
  const result = inventoryOnlyView(state, sites, allowed, out);
  const expected = rows.flatMap(([site, mode], i) => mask(visible, site) && ["live", "sold"].includes(mode) ? [i] : []);
  assert.deepEqual(Object.keys(result).sort(), ["products", "sites", "species", "stock", "tankGroups"]);
  assert.deepEqual(result.stock.map(s => [s.id, s.siteId, s.sold]), expected.map(i => ["s" + i, sites[rows[i][0]].id, rows[i][1] === "sold"]));
  assert.deepEqual(result.products.map(p => p.id), expected.map(i => "p" + i));
  assert.deepEqual(result.species.map(s => s.id), expected.map(i => "sp" + i));
  assert.deepEqual(result.sites.map(s => s.id), allowed);
  assert.equal(JSON.stringify(result).includes(secret), false);
}, [{ visible: 7, rows: [[0, "live"], [1, "sold"], [2, "out"], [1, "ambiguous"]] }, { visible: 0, rows: [[0, "live"]] }]);

property("A02", "财务保留销售权限，付款待核验只送在职财务，管理员和其他员工不误收", ({ int, bool, pick }) => ({
  role: pick(["admin", "staff", "finance"]), enabled: bool(), resigned: bool(), sells: bool(), canDelete: bool(), index: int(0, 999),
}), ({ role, enabled, resigned, sells, canDelete, index }) => {
  const account = { ...person(String(index), role), accountEnabled: enabled, employmentStatus: resigned ? "resigned" : "active", position: "管理员" };
  const active = enabled && !resigned;
  assert.equal(isPersonnelAccountEnabled(account), active);
  assert.equal(receivesFinanceReviewNotifications(account), active && role === "finance");
  const permissions = permissionsForAccountRole(role, { orders: { create: sells }, finance: { delete: canDelete } });
  assert.equal(permissions.orders.create, sells);
  if (role !== "admin") {
    assert.equal(permissions.finance.update, role === "finance");
    assert.equal(permissions.finance.delete, role === "finance" && canDelete);
    assert.equal(permissions.accounts.update, false);
  }
  const allowed = canServeSalesCustomers(account, (_, key, action) => permissions[key]?.[action] === true);
  assert.equal(allowed, active && (role === "admin" || sells));
  if (active) assert.equal(canManageMiniMemberships(role, sells), allowed);
});

property("A03", "员工资料获批不要求人事字段齐全，不能覆盖岗位、角色、授权或泄露私密信息", ({ bool, int }) => ({
  revision: int(0, 9999), department: bool(), bank: bool(),
}), ({ revision, department, bank }) => {
  const current = { ...owner, profileRevision: revision, department: department ? "销售" : "", position: "", visibleSiteIds: ["a"] };
  const secret = "PRIVATE-" + revision;
  const profile = { name: "新称呼", idCardNo: secret, bankAccountNo: secret, phone: secret, email: secret,
    department: "其他部门", accessRole: "admin", position: "负责人", visibleSiteIds: ["b"], accountEnabled: false };
  const sealed = { idCardNo: "sealed-id", bankAccountNo: "sealed-account", bankName: "sealed-bank", bankAccountName: "sealed-name" };
  const missing = { ...sealed };
  delete missing[bank ? "bankAccountNo" : "idCardNo"];
  assert.throws(() => applyApprovedPersonnelSelfProfile(current, profile, missing));
  const edited = applyApprovedPersonnelSelfProfile(current, profile, sealed);
  for (const key of ["department", "position", "accessRole", "visibleSiteIds", "accountEnabled"]) {
    assert.deepEqual(edited[key], current[key]);
  }
  assert.equal(edited.profileRevision, revision + 1);
  assert.equal(edited.name, profile.name);
  assert.equal(edited.bankAccountNo, sealed.bankAccountNo);
  assert.equal(edited.idCardNo, sealed.idCardNo);
  assert.doesNotMatch(JSON.stringify(redactPersonnelForViewer(edited)), /sealed-|PRIVATE-/);
});

const sources = ["私域线上", "线下", "批发", "平台下单", "闲鱼平台", "微拍堂平台"];
const combinations = sources.flatMap(source => ["B", "C"].flatMap(type => [true, false].map(bound => ({ source, type, bound }))));
property("A04", "批发免绑需 B 端和批发来源同时成立，旧回包、别人的客户均不能代建", ({ pick, bool }) => ({
  ...pick(combinations), mine: bool(), stale: bool(),
}), ({ source, type, bound, mine = true, stale = false }) => {
  const wholesale = source === "批发";
  const exempt = type === "B" && wholesale;
  assert.equal(isPlatformOrderSource(source), ["平台下单", "闲鱼平台", "微拍堂平台"].includes(source));
  assert.equal(orderExemptFromMembership({ customerType: type, isWholesaleOrder: true }, source), exempt);
  const data = { ok: true, orderCustomerId: "c", isWholesaleCustomer: type === "B", miniProgramBound: bound,
    bindings: [{ customerId: "c", ownerId: "owner", ownerName: "客服", isMine: mine }] };
  const service = readOrderCustomerLookup(data, "c", false, wholesale);
  assert.equal(!orderMembershipBlock(service, wholesale), exempt || bound);
  assert.equal(!customerServiceBlock(service, "create", "owner"), mine);
  assert.ok(customerServiceBlock(service, "create", "not-owner"));
  assert.ok(orderMembershipBlock({ ...service, loading: true }, wholesale));
  assert.ok(orderMembershipBlock({ ...service, error: "failed" }, wholesale));
  assert.throws(() => readOrderCustomerLookup({ ...data, bindings: [], orderCustomerId: stale ? "other" : undefined }, "c", false, true));
}, combinations);

property("A05", "客户会员号、储值、积分严格关联当前档案，区分未绑定、余额为零和无权查看", ({ int, bool }) => ({
  n: int(0, 99999999), credit: int(0, 900000), enabled: bool(), bound: bool(),
}), ({ n, credit, enabled, bound }) => {
  const memberNo = "MF" + String(n).padStart(8, "0");
  const accountSummary = { customerId: "client", memberNo: bound ? memberNo : null, points: bound ? credit : null,
    storedValue: { enabled, balanceFen: enabled ? credit : null } };
  const read = summary => readOrderCustomerLookup({ ok: true, bindings: [], miniProgramBound: bound, accountSummary: summary }, "client", true);
  assert.deepEqual(read(accountSummary).accountSummary, accountSummary);
  assert.equal(Object.hasOwn(read({ customerId: "client" }).accountSummary, "points"), false);
  for (const bad of [{ customerId: "old" }, { memberNo: "other" }, { points: -1 }]) {
    assert.throws(() => read({ ...accountSummary, ...bad }));
  }
}, [{ n: 1, credit: 0, enabled: true, bound: true }]);

property("A06", "历史客服按有效订单数优先、同数取最近，顺序和作废单不影响归属", ({ array, int, pick }) =>
  array(int(1, 26), () => pick(["a", "b", "c"])), owners => {
  const personnel = [owner, admin, other];
  const sales = owners.map((id, i) => ({ id: "o" + i, customerId: "client", contactPersonnelId: id,
    siteId: i % 2 ? "a" : "b", status: "completed", createdAt: new Date(Date.parse(at) + i * 86400000).toISOString() }));
  const unrelated = { ...sales[0], id: "unused", customerId: "other" };
  const cancelled = { ...sales.at(-1), id: "cancelled", status: "cancelled", contactPersonnelId: "a" };
  const ranking = personnel.map(({ id }) => ({ id, count: owners.filter(x => x === id).length, last: owners.lastIndexOf(id) }))
    .sort((a, b) => b.count - a.count || b.last - a.last);
  const select = orders => selectCustomerServiceOwners({ personnel, customers: [{ id: "client" }], orders });
  const [winner] = select([...sales, unrelated, cancelled].reverse());
  assert.equal(winner.ownerId, ranking[0].id);
  assert.equal(winner.orderCount, ranking[0].count);
  assert.equal(winner.orderId, sales[ranking[0].last].id);
  assert.deepEqual(select(sales), [winner]);
  assert.deepEqual(select([...sales, { ...sales[0], id: "unknown", contactPersonnelId: "missing" }]), []);
}, [["a", "b", "b", "a"], ["b", "b", "a"]]);

property("A07", "转交待批或客服变化不替换原单权限，历史重名不猜负责人", ({ pick, bool }) => ({
  oldOwner: pick(["a", "c"]), disabled: bool(),
}), ({ oldOwner, disabled }) => {
  const personnel = [owner, other].map(p => ({ ...p, name: "同名", accountEnabled: !(disabled && p.id === oldOwner) }));
  const state = { personnel: [...personnel, admin], customers: [{ id: "client", serviceOwnerId: "new" }] };
  const order = { customerId: "client", contactPersonnelId: oldOwner, contactPerson: "同名",
    ownerAssignment: { status: "pending", toPersonnelId: oldOwner === "a" ? "c" : "a" } };
  for (const p of personnel) {
    assert.equal(isOrderBusinessMutationOwner(state, order, p), p.id === oldOwner && !disabled);
    assert.equal(isOrderBusinessMutationOwner(state, { ...order, contactPersonnelId: "" }, p), false);
    assert.equal(isOrderBusinessMutationOwner(state, order, { ...p, username: "different" }), false);
  }
  assert.equal(isOrderBusinessMutationOwner(state, order, admin), true);
});

const histories = ["none", "cancelled", "older", "former", "unknown", "existing"];
property("A08", "新客申请和审批都核对首单、原会员、负责人、图片与批发状态", ({ pick, bool }) => ({
  history: pick(histories), source: pick(["批发", "私域线上", "平台下单"]), bound: bool(),
}), ({ history, source, bound }) => {
  const order = { id: "new", contactPersonnelId: owner.id, createdAt: at, status: "pending", source, customerId: "client" };
  const earlier = { ...order, id: "old", status: history === "cancelled" ? "cancelled" : "completed",
    createdAt: history === "unknown" ? "" : "2026-09-21T00:00:00+08:00", customerId: history === "former" ? "former" : "client" };
  const state = { personnel: [owner, admin, other], orders: ["none", "existing"].includes(history) ? [order] : [order, earlier],
    customers: [{ id: "client", name: "客户", wechat: "sample" }] };
  const membership = bound ? { key: "current", previousProfiles: { former: at }, declaredExisting: history === "existing" } : undefined;
  const eligible = source !== "批发" && bound && ["none", "cancelled"].includes(history);
  assert.equal(newCustomerApprovalDetail(state, order, owner, { membership }).canRequest, eligible);
  const photo = { id: "nce_" + "a".repeat(32), originalName: "proof.jpg", mime: "image/jpeg", size: 100, createdAt: at };
  const evidence = { membership, evidenceAttachments: [photo] };
  const submit = (person, files) => planNewCustomerRequest(state, order, person, {
    reason: "已核对首次购买", expectedApprovalVersion: 0, evidenceIds: files.map(f => f.id),
  }, { membership, now: at, requestId: "request", evidenceAttachments: files });
  if (!eligible) {
    assert.throws(() => submit(owner, [photo]), { code: "NEW_CUSTOMER_REQUEST_BLOCKED" });
    return;
  }
  assert.throws(() => submit(owner, []));
  assert.throws(() => submit(other, [photo]), { code: "NEW_CUSTOMER_OWNER_REQUIRED" });
  const pending = submit(owner, [photo]).order;
  const approve = (who, key, o = pending) => planNewCustomerReview({ ...state, orders: [o] }, o, who, {
    requestId: "request", decision: "approve", expectedApprovalVersion: 1,
  }, at, { ...evidence, membership: { key } });
  assert.throws(() => approve(other, "current"), { code: "NEW_CUSTOMER_ADMIN_REQUIRED" });
  assert.throws(() => approve(admin, "changed"), { code: "NEW_CUSTOMER_REQUEST_BLOCKED" });
  assert.throws(() => approve(admin, "current", { ...pending, isWholesaleOrder: true }), { code: "NEW_CUSTOMER_ORDER_INELIGIBLE" });
  const done = approve(admin, "current").order;
  assert.equal(done.newCustomerApproval.status, "approved");
  assert.equal(approve(admin, "current", done).unchanged, true);
}, [...histories.map(history => ({ source: "私域线上", history, bound: true })),
    { source: "批发", history: "none", bound: true }, { source: "平台下单", history: "none", bound: false }]);

property("A09", "积分和客服转移审批只发给管理员，重试不重复，申请人仅收一次结果", ({ int, bool, pick }) => ({
  count: int(1, 8), self: bool(), type: pick([POINT_NOTICE, SERVICE_NOTICE]), result: pick(["approved", "rejected"]),
}), ({ count, self, type, result }) => {
  const admins = Array.from({ length: count }, (_, i) => person("admin" + i, "admin"));
  const people = [owner, other, ...admins];
  const applicant = self ? admins[0] : owner;
  const request = { id: "request", type, applicantId: applicant.id, detail: {
    status: "pending", requestedAt: at, applicantName: applicant.name, privateValue: "NOT-FOR-INBOX",
  } };
  const deliver = (notifications, data) => approvalNotifications(notifications, people, data, "审批", "摘要");
  const pending = deliver([], request);
  assert.deepEqual(pending.map(n => n.recipientPersonnelId).sort(), admins.map(a => a.id).sort());
  assert.deepEqual(deliver(pending, request), pending);
  for (const n of pending) {
    assert.equal(n.status, "pending");
    for (const p of people) assert.equal(canReadApproval(n, p), p.id === n.recipientPersonnelId);
    assert.equal(canReadApproval(n, { ...admins[0], accountEnabled: false }), false);
  }
  const reviewed = { ...request, reviewerId: admins[0].id, detail: { ...request.detail, status: result, reviewedAt: at } };
  const done = deliver(pending, reviewed);
  assert.deepEqual(deliver(done, reviewed), done);
  assert.ok(done.every(n => n.status === "completed" && n.resolution === result));
  assert.equal(done.filter(n => n.notificationRole === "requester" && canReadApproval(n, applicant)).length, 1);
  assert.doesNotMatch(JSON.stringify(done), /NOT-FOR-INBOX/);
});

property("A10", "同名客户核对只显示当前档案和已授权场地的历史单，错档、重号和过期链接拒绝打开",
  ({ array, int, bool }) => ({ visible: int(0, 7), rows: array(int(0, 25), () => [bool(), int(0, 2)]) }),
  ({ visible, rows }) => {
    const clients = ["mine", "other"].map(id => ({ id, name: "同名", notes: id, private: "HIDDEN" }));
    const orders = rows.map(([mine, site], i) => ({
      id: "o" + i, orderNo: "SO-" + i, customerId: mine ? "mine" : "other", siteId: sites[site].id,
      createdAt: new Date(Date.parse(at) + i * 60000).toISOString(), status: "completed",
      items: [{ notes: "HIDDEN" }], payments: [{ account: "HIDDEN" }],
    }));
    const data = { sites, customers: clients, orders };
    const visibleSiteIds = sites.filter((_, i) => mask(visible, i)).map(s => s.id);
    const open = (args, state = data) => buildMembershipCustomerDetail(state, { customerId: "mine", visibleSiteIds, ...args });
    const detail = open({});
    const expected = rows.flatMap(([mine, site], i) => mine && mask(visible, site) ? ["o" + i] : []).reverse();
    assert.equal(detail.customer.notes, "mine");
    assert.deepEqual(detail.orders.map(o => o.id), expected);
    assert(!JSON.stringify(detail).includes("HIDDEN"));
    assert.throws(() => open({ customerId: "deleted" }), { code: "MEMBERSHIP_CUSTOMER_NOT_FOUND" });
    assert.throws(() => open({}, { ...data, customers: [...clients, clients[0]] }), { code: "MEMBERSHIP_CUSTOMER_NOT_UNIQUE" });
    const wrong = orders.find(o => o.customerId === "other");
    if (wrong) assert.throws(() => open({ targetOrderId: wrong.id }), { code: "MEMBERSHIP_CUSTOMER_ORDER_NOT_FOUND" });
    const denied = orders.find(o => o.customerId === "mine" && !visibleSiteIds.includes(o.siteId));
    if (denied) assert.throws(() => open({ targetOrderId: denied.id }), { code: "SITE_FORBIDDEN" });
    if (expected.length) {
      const duplicate = { ...orders.find(o => o.id === expected[0]), customerId: "other" };
      assert.throws(() => open({}, { ...data, orders: [...orders, duplicate] }), { code: "ORDER_ID_NOT_UNIQUE" });
    }
  }, [{ visible: 0, rows: [] }, { visible: 1, rows: [[true, 0], [false, 0], [true, 2], [true, 0]] }]);
