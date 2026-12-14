import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, service, assignment;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  service = await server.ssrLoadModule("/src/app/components/OrderCustomerService.tsx");
  assignment = await server.ssrLoadModule("/src/app/components/OrderOwnerAssignment.tsx");
});
after(async () => server?.close());

const owner = { ownerId: "sales", ownerName: "销售甲", isMine: true };
const binding = { customerId: "customer", ...owner };
const lookup = (overrides = {}) => ({ owner, loading: false, error: "", retry() {}, ...overrides });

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
