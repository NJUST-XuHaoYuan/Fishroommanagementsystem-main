import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let vite, customerApprovalLabel, customerReviewTarget;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ customerApprovalLabel, customerReviewTarget } = await vite.ssrLoadModule("/src/app/components/CustomerApprovalNotice.tsx"));
});
after(async () => { await vite?.close(); });

const viewer = { username: "one", role: "admin" };
const notice = { id: "msg-a", type: "mini_point_approval", approvalRequestId: "request-a",
  recipientUsername: viewer.username, status: "pending", notificationRole: "approver", canApprove: true };
const points = { kind: "points", customerId: "customer-1", customerName: "甲", applicantName: "员工乙",
  points: 120, reason: "补赠", status: "pending" };
const fresh = { ...notice, customerApproval: points };
test("point and transfer notifications use their existing review routes, including takeovers", () => {
  assert.equal(customerApprovalLabel("unrelated"), "");
  assert.equal(customerApprovalLabel(notice.type), "积分调整审批");
  assert.equal(customerReviewTarget(notice, fresh, viewer).reviewUrl, "/api/customers/mini-point-requests/request-a/review");
  const service = { ...notice, type: "customer_service_approval" };
  assert.equal(customerApprovalLabel(service.type), "客服转移审批");
  for (const kind of ["transfer", "takeover"]) {
    const request = { ...points, kind, toName: "客服丙", fromName: kind === "transfer" ? "客服乙" : "" };
    const target = customerReviewTarget(service, { ...service, customerApproval: request }, viewer);
    assert.equal(target.reviewUrl, "/api/customers/service-owners/requests/request-a/review");
    assert.equal(target.item.kind, kind);
  }
});
test("do not approve from cached, mismatched, incomplete or unauthorized notification details", () => {
  for (const patch of [{ id: "other" }, { approvalRequestId: "other" }, { recipientUsername: "other" },
    { type: "customer_service_approval" }, { status: "completed" }, { notificationRole: "requester" },
    { customerApproval: null }, { customerApproval: { ...points, kind: "takeover" } },
    { customerApproval: { ...points, points: 0 } }, { customerApproval: { ...points, reason: "" } }]) {
    assert.equal(customerReviewTarget(notice, { ...fresh, ...patch }, viewer), null);
  }
  assert.equal(customerReviewTarget(notice, fresh, null), null);
  assert.equal(customerReviewTarget(notice, fresh, { ...viewer, username: "different" }), null);
  assert.equal(customerReviewTarget(notice, fresh, { ...viewer, role: "staff" }).reviewUrl, null);
  assert.equal(customerReviewTarget(notice, { ...fresh, canApprove: false }, viewer).reviewUrl, null);
});
test("approved and rejected applications are read-only, including self-applicant role transitions", () => {
  for (const status of ["approved", "rejected"]) {
    const receipt = { ...fresh, status: "completed", notificationRole: "requester", customerApproval: { ...points, status } };
    const changed = customerReviewTarget(notice, receipt, viewer);
    assert.equal(changed.item.status, status);
    assert.equal(changed.reviewUrl, null);
    assert.equal(customerReviewTarget(receipt, receipt, { ...viewer, role: "staff" }).reviewUrl, null);
  }
});
