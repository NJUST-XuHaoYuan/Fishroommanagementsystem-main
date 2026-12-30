import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, service, assignment;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  service = await server.ssrLoadModule("/src/app/components/OrderCustomerService.tsx");
  assignment = await server.ssrLoadModule("/src/app/components/OrderOwnerAssignment.tsx");
});
after(async () => server?.close());

const owner = { ownerId: "sales", ownerName: "销售甲", isMine: true };
const binding = { customerId: "customer", ...owner };
const lookup = (overrides = {}) => ({ owner, loading: false, error: "", retry() {}, ...overrides });

test("voucher picker is optional, deduplicates face values and blocks invalid amounts and stale choices", async () => {
  const { OrderVoucherPicker, voucherBlock } = await server.ssrLoadModule("/src/app/components/OrderVoucherPicker.tsx");
  const rows = [200, 88, 50, 50, 10].map((amount, i) => ({
    id: "12345678-1234-4567-abcd-123456789ab" + i, amount, issuedAt: "2026-12-28T01:00:00Z",
  }));
  const read = vouchers => service.readOrderCustomerLookup({ ok: true, bindings: [binding], vouchers }, "customer");
  assert.deepEqual(read(rows).vouchers, rows);
  for (const bad of [[...rows, rows[0]], null, [{ ...rows[0], amount: 25 }], [{ ...rows[0], id: "" }]]) {
    assert.throws(() => read(bad), /抵扣券/);
  }
  assert.equal(voucherBlock(88, 100, 2, 10), "抵扣后须高于最低回厂价");
  assert.equal(voucherBlock(88, 100.01, 2, 10), "");
  const view = selected => renderToStaticMarkup(createElement(OrderVoucherPicker, {
    vouchers: rows, subtotal: 100, discount: 2, floor: 10, loading: false, selected,
  }));
  assert.match(view(null), /不使用抵扣券/);
  assert.match(view(null), /¥200 · 超过可抵商品金额/);
  assert.match(view(null), /¥50 · 2 张/);
  assert.equal(view(null).match(/¥50/g)?.length, 1);
  assert.match(view({ ...rows[2], id: "stale" }), /原选抵扣券已不可用/);
  assert.match(view(rows[1]), /role="alert"/);
});

test("a successful empty lookup is the only way to establish that no customer owner exists", () => {
  assert.equal(service.readCustomerService({ ok: true, bindings: [] }, "customer"), null);
  assert.deepEqual(service.readCustomerService({ ok: true, bindings: [binding] }, "customer"), owner);
  for (const result of [null, {}, { ok: false, bindings: [] }, { ok: true, bindings: {} }]) {
    assert.throws(() => service.readCustomerService(result, "customer"));
  }
  for (const bindings of [[null], [binding, binding], [binding, { ...binding, customerId: "different" }], [{ ...binding, customerId: "different" }],
    [{ ...binding, ownerId: " " }], [{ ...binding, ownerName: null }], [{ ...binding, isMine: "true" }]]) {
    assert.throws(() => service.readCustomerService({ ok: true, bindings }, "customer"));
  }
});

test("only a wholesale profile with a wholesale order may proceed without membership, without implying a link or bypassing the service owner", () => {
  const read = fields => lookup(service.readOrderCustomerLookup({
    ok: true, bindings: [binding], miniProgramBound: false, isWholesaleCustomer: true, ...fields,
  }, "customer"));
  const customer = read({});
  assert.equal(customer.miniProgramBound, false);
  assert.equal(service.orderMembershipBlock(customer, true), "");
  assert.match(service.orderMembershipBlock(customer, false), /尚未绑定小程序/);
  assert.match(service.orderMembershipBlock({ ...customer, error: "网络错误" }, true), /未能核实/);
  assert.match(service.orderMembershipBlock({ ...customer, loading: true }, true), /正在核对/);
  const render = (data, wholesaleSource = true) => renderToStaticMarkup(createElement(service.OrderCustomerMembership, {
    service: data, wholesaleSource, review: createElement("button", {}, "会员关联"),
  }));
  assert.match(render(customer), /B 端客户下批发单无需绑定小程序/);
  assert.match(render(customer, false), /暂不能建单/);
  assert.doesNotMatch(render(customer), /已绑定小程序|暂不能建单|会员关联|重新核对/);
  assert.match(render(read({ miniProgramBound: true })), /已绑定小程序/);
  assert.match(service.customerServiceBlock(customer, "create", "other"), /本人建单/);
  for (const isWholesaleCustomer of [false, "true", 1, undefined]) {
    assert.match(service.orderMembershipBlock(read({ isWholesaleCustomer }), true), /尚未绑定小程序/);
  }
});

test("returning to an order draft rechecks the customer once per resume and stops on close", () => {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = new EventTarget();
  const visibility = hidden => { doc.hidden = hidden; doc.dispatchEvent(new Event("visibilitychange")); };
  let checks = 0;
  const unsubscribe = service.observeOrderResume(() => checks++, doc, win);
  win.dispatchEvent(new Event("pageshow"));
  visibility(true);
  assert.equal(checks, 0);
  visibility(false);
  assert.equal(checks, 1);
  win.dispatchEvent(new Event("pagehide"));
  visibility(true);
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(checks, 1);
  visibility(false);
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(checks, 2);
  win.dispatchEvent(new Event("pagehide"));
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(checks, 3);
  unsubscribe();
  visibility(true);
  visibility(false);
  win.dispatchEvent(new Event("pagehide"));
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(checks, 3);
});

test("wholesale customer checks reject stale replies and never mislabel the exemption as a membership", () => {
  const response = { ok: true, orderCustomerId: "customer", bindings: [], isWholesaleCustomer: true, vouchers: [] };
  const read = fields => lookup(service.readOrderCustomerLookup({ ...response, ...fields }, "customer", false, true));
  for (const fields of [{ orderCustomerId: "previous" }, { orderCustomerId: undefined },
    { isWholesaleCustomer: "true" }, { isWholesaleCustomer: undefined, miniProgramBound: false }]) {
    assert.throws(() => read(fields), /重新核对/);
  }
  const render = data => renderToStaticMarkup(createElement(service.OrderCustomerMembership, {
    service: data, wholesaleSource: true, review: createElement("button", {}, "会员关联"),
  }));
  const wholesale = read({});
  assert.equal(service.orderMembershipBlock(wholesale, true), "");
  assert.match(service.orderMembershipBlock(wholesale, false), /未能核实/);
  assert.match(render(wholesale), /无需绑定小程序/);
  assert.doesNotMatch(render(wholesale), /已绑定小程序|会员关联|重新核对/);
  assert.doesNotMatch(render({ ...wholesale, loading: true }), /小程序/);
  assert.doesNotMatch(render({ ...wholesale, error: "请求失败" }), /小程序/);
  assert.match(render(read({ isWholesaleCustomer: false, miniProgramBound: false })), /未标为 B 端/);
  assert.match(render(read({ isWholesaleCustomer: false, miniProgramBound: true })), /已绑定小程序/);
});

test("non-wholesale profiles need an explicit mini-program binding even without an owner", () => {
  for (const bindings of [[], [{ ...binding, miniProgramBound: true }]]) {
    const read = fields => lookup(service.readOrderCustomerLookup({ ok: true, bindings, ...fields }, "customer"));
    assert.equal(service.orderMembershipBlock(read({ miniProgramBound: true })), "");
    assert.match(service.orderMembershipBlock(read({ miniProgramBound: false })), /尚未绑定小程序/);
    for (const miniProgramBound of [undefined, null, 1, "true", {}, []]) {
      const unverified = read({ miniProgramBound });
      assert.match(service.orderMembershipBlock(unverified), /未能核实/);
      assert.equal(service.customerServiceBlock(unverified, "link", "sales"), "");
    }
    assert.equal(service.customerServiceBlock(read({ miniProgramBound: false }), "link", "sales"), "");
  }
  const response = { ok: true, bindings: [binding], miniProgramBound: true };
  assert.throws(() => service.readOrderCustomerLookup(response, "different"));
  const confirmed = service.readOrderCustomerLookup(response, "customer");
  assert.match(service.customerServiceBlock(lookup(confirmed), "create", "different"), /本人建单/);
  assert.match(service.orderMembershipBlock(lookup({ ...confirmed, loading: true })), /正在核对/);
  assert.match(service.orderMembershipBlock(lookup({ ...confirmed, error: "网络中断" })), /未能核实/);
});

test("only unbound customers offer the authorized membership dialog, with an in-place retry", () => {
  const review = createElement("button", {}, "打开会员申请");
  const render = (data, action) => renderToStaticMarkup(createElement(service.OrderCustomerMembership, { service: lookup(data), review: action }));
  const ready = render({ miniProgramBound: true }, review);
  assert.match(ready, /已绑定小程序/);
  assert.doesNotMatch(ready, /<button/);
  const unbound = render({ miniProgramBound: false }, review);
  assert.match(unbound, /role="alert"/);
  assert.match(unbound, /客户管理 → 小程序会员关联/);
  assert.match(unbound, /打开会员申请/);
  assert.match(unbound, /重新核对/);
  const unauthorized = render({ miniProgramBound: false }, null);
  assert.match(unauthorized, /客服或管理员/);
  assert.doesNotMatch(unauthorized, /打开会员申请/);
  const unknown = render({}, review);
  assert.match(unknown, /未能核实/);
  assert.match(unknown, /重新核对/);
  assert.doesNotMatch(unknown, /尚未绑定|打开会员申请/);
});

test("desktop and mobile use the same guarded order form, with platform-only orders exempt", async () => {
  const source = await readFile(new URL("./OrdersView.tsx", import.meta.url), "utf8");
  const form = source.slice(source.indexOf("function NewOrderDialog("), source.indexOf("// ─── Main View"));
  // Both lists render the same dialog instance so rotation cannot lose an open draft.
  assert.equal(source.match(/<NewOrderDialog /g)?.length, 1);
  assert.doesNotMatch(source.slice(source.indexOf("export function OrdersView(")), /if\s*\(isMobile\)\s*\{?\s*return/);
  assert.match(form, /const customerId = platformOrder \? "" : selectedCustomerId/);
  assert.match(form, /customerId \? ownerBlock \|\| orderMembershipBlock\(service, isWholesaleOrder\) : ""/);
  assert.match(form, /if \(customerBlock\) return customerBlock/);
  assert.equal(form.match(/const error = basicError\(\)/g)?.length, 2);
  assert.match(form, /Boolean\(customerBlock\)\} onClick=\{continueToShipping\}/);
  assert.match(form, /Boolean\(customerBlock\)\} onClick=\{save\}/);
  assert.match(form, /!ownerBlock && canManageMiniMemberships\(state.user\?\.role, permission.canCreate\)/);
  assert.match(form, /setCustomerId\(createdCustomer.id\)/);
  assert.match(form, /\[403, 409\].*\{\s*service.retry\(\);\s*goToStep\(2\)/);
});

test("both creation and linking fail closed during loading and lookup failures", () => {
  for (const mode of ["create", "link"]) {
    assert.match(service.customerServiceBlock(lookup({ loading: true }), mode, "sales"), /核对/);
    assert.equal(service.customerServiceBlock(lookup({ owner: null, error: "查询失败" }), mode, "sales"), "查询失败");
    assert.equal(service.customerServiceBlock(lookup({ owner: null }), mode, "sales"), "");
  }
});

test("a new order requires the authenticated service owner even when an administrator could edit an existing order", () => {
  assert.equal(service.customerServiceBlock(lookup(), "create", "sales"), "");
  const another = lookup({ owner: { ...owner, isMine: false } });
  assert.match(service.customerServiceBlock(another, "create", "admin"), /销售甲.*本人建单/);
  assert.match(service.customerServiceBlock(another, "create", "sales"), /销售甲.*本人建单/);
  assert.match(service.customerServiceBlock(lookup(), "create", "different"), /本人建单/);
});

test("linking checks the original order owner rather than the viewer, so an admin can help but cannot reassign", () => {
  const otherViewer = lookup({ owner: { ...owner, isMine: false } });
  assert.equal(service.customerServiceBlock(otherViewer, "link", "sales"), "");
  assert.match(service.customerServiceBlock(lookup(), "link", "another"), /销售甲.*不能关联/);
});

test("order owner is read-only, and a lookup error has a retry button instead of a first-order hint", () => {
  const render = (data) => renderToStaticMarkup(createElement(service.FixedOrderOwner, {
    service: data, name: data.owner?.ownerName, block: service.customerServiceBlock(data, "create", "sales"), hint: "本人负责",
  }));
  const ready = render(lookup());
  assert.match(ready, /销售甲/);
  assert.match(ready, /本人负责/);
  assert.doesNotMatch(ready, /<select|<button|<input/);
  const failed = render(lookup({ owner: null, error: "查询失败" }));
  assert.match(failed, /role="alert"/);
  assert.match(failed, /重新核对/);
  assert.doesNotMatch(failed, /本人负责/);
});

test("linked orders keep their original owner even with a legacy pending transfer, unlinked orders retain acceptance", () => {
  const render = (customerLinked, blockedReason = "") => renderToStaticMarkup(createElement(assignment.OrderOwnerAssignmentPanel, {
    orderId: "order", requestId: "pending", viewer: { username: "candidate", role: "staff" }, customerLinked, onOrderUpdated() {},
    initialDetail: {
      orderId: "order", currentOwner: { personnelId: "sales", name: "销售甲" },
      assignment: { requestId: "pending", status: "pending", fromName: "销售甲", toName: "销售乙", requestedAt: "2026-12-01T00:00:00Z" },
      canAccept: true, canReject: true, canCancel: true, blockedReason,
    },
  }));
  assert.match(render(false), /确认接手/);
  for (const markup of [render(true), render(false, "已关联客户")]) {
    assert.doesNotMatch(markup, /确认接手|对应提成归属将变为你/);
    assert.match(markup, /拒绝接手/);
    assert.match(markup, /撤回转交申请/);
  }
});
