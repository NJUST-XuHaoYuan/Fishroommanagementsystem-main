import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let vite, scheduleReviewTarget;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ scheduleReviewTarget } = await vite.ssrLoadModule("/src/app/components/ScheduleApprovalNotice.tsx"));
});
after(async () => { await vite?.close(); });

const viewer = { username: "lead", role: "admin" };
const notice = { id: "message", type: "schedule_rest_approval", approvalRequestId: "application",
  recipientUsername: "lead", notificationRole: "approver", status: "pending" };
const scheduleApproval = { id: notice.approvalRequestId, week: "2026-12-28", siteId: "jiangyin", status: "pending",
  name: "小林", addDates: ["2026-12-31", "2027-01-01"], removeDates: ["2027-01-02"], reason: "调休" };
const fresh = { ...notice, canApprove: true, scheduleApproval };

test("a cross-month rest change requires the actual approver and a matching, current inbox detail", () => {
  assert.equal(scheduleReviewTarget(notice, fresh, viewer).canReview, true);
  assert.equal(scheduleReviewTarget(notice, { ...fresh, canApprove: false }, viewer).canReview, false);
  assert.equal(scheduleReviewTarget(notice, fresh, { ...viewer, role: "staff" }), null);
  assert.equal(scheduleReviewTarget(notice, fresh, { ...viewer, username: "other" }), null);
  for (const patch of [{ id: "other" }, { type: "other" }, { approvalRequestId: "other" }, { status: "completed" },
    { notificationRole: "requester" }, { scheduleApproval: null }]) {
    assert.equal(scheduleReviewTarget(notice, { ...fresh, ...patch }, viewer), null);
  }
  for (const patch of [{ id: "other" }, { addDates: ["2027-01-04"] }, { removeDates: ["2027-01-01"] },
    { status: "rejected" }, { addDates: [], removeDates: [] }, { addDates: ["2027-01-00"] }]) {
    assert.equal(scheduleReviewTarget(notice, { ...fresh, scheduleApproval: { ...scheduleApproval, ...patch } }, viewer), null);
  }
});

test("completed rest decisions are read-only, including a stale task that another administrator handled", () => {
  for (const status of ["approved", "rejected"]) {
    const result = { ...fresh, status: "completed", scheduleApproval: { ...scheduleApproval, status } };
    assert.equal(scheduleReviewTarget(notice, result, viewer).canReview, false);
    const own = { ...result, notificationRole: "requester" };
    assert.equal(scheduleReviewTarget(own, own, { ...viewer, role: "staff" }).canReview, false);
  }
});
