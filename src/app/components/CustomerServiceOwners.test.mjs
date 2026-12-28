import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, service;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  service = await vite.ssrLoadModule("/src/app/components/CustomerServiceOwners.tsx");
});
after(async () => vite?.close());

const binding = { customerId: "customer", ownerId: "a", ownerName: "甲", isMine: false, canTakeOver: true, pending: false };
const view = { id: "customer", name: "客户", kind: "takeover", expectedOwnerId: "a" };
const data = { actorId: "b", bindings: [binding], candidates: [{ id: "a", name: "甲" }, { id: "b", name: "乙" }, { id: "c", name: "丙" }] };

test("takeovers require server eligibility and use the caller without accepting a target ID", () => {
  assert.equal(service.serviceApplicationKind(binding), "takeover");
  assert.deepEqual(service.serviceApplicationPayload(view, data, "c", "  客户指定  "), {
    customerId: "customer", kind: "takeover", expectedOwnerId: "a", reason: "客户指定",
  });
  for (const row of [undefined, { ...binding, canTakeOver: false }, { ...binding, canTakeOver: "true" },
    { ...binding, pending: true }, { ...binding, isMine: true }]) {
    assert.equal(service.serviceApplicationKind(row), null);
  }
  assert.equal(service.serviceApplicationPayload(view, data, "", "   "), null);
  assert.equal(service.serviceApplicationPayload(view, { ...data, actorId: "inactive" }, "", "原因"), null);
});

test("a refresh cannot silently switch the original owner or reverse an application", () => {
  const mine = { ...binding, isMine: true, ownerId: "b", canApply: true, canTakeOver: false };
  assert.equal(service.serviceApplicationKind(mine), "transfer");
  for (const bindings of [[], [mine], [{ ...binding, ownerId: "c" }], [{ ...binding, pending: true }]]) {
    assert.equal(service.serviceApplicationPayload(view, { ...data, bindings }, "c", "原因"), null);
  }
  const outgoing = { ...view, kind: "transfer", expectedOwnerId: "b" };
  assert.deepEqual(service.serviceApplicationPayload(outgoing, { ...data, bindings: [mine] }, "c", "交接"), {
    customerId: "customer", toId: "c", reason: "交接",
  });
  assert.equal(service.serviceApplicationPayload(outgoing, { ...data, bindings: [mine] }, "b", "交接"), null);
});

test("an unassigned archive is eligible only when explicitly enabled and still without an owner", () => {
  const unassigned = { ...binding, ownerId: "", ownerName: "", source: "unassigned" };
  const application = { ...view, expectedOwnerId: "" };
  assert.deepEqual(service.serviceApplicationPayload(application, { ...data, bindings: [unassigned] }, "", "原因"), {
    kind: "takeover", customerId: "customer", expectedOwnerId: "", reason: "原因",
  });
  assert.equal(service.serviceApplicationPayload(application, data, "", "原因"), null);
  assert.equal(service.serviceApplicationPayload(application, { ...data, bindings: [] }, "", "原因"), null);
});

test("transfer approvals distinguish the actual applicant from the original owner", () => {
  const render = item => renderToStaticMarkup(createElement(service.TransferParties, { data, item: {
    fromId: "a", fromName: "甲", toId: "b", toName: "乙", createdAt: "2026-12-16T08:00:00+08:00", ...item,
  } }));
  const takeover = render({ kind: "takeover", applicantId: "b", applicantName: "乙" });
  assert.match(takeover, /甲 → 乙/);
  assert.match(takeover, /申请人 乙 · 申请接手/);
  assert.doesNotMatch(takeover, /申请人 甲/);
  assert.match(render({ kind: "transfer", applicantId: "a", applicantName: "甲" }), /申请人 甲 · 申请转交/);
});
