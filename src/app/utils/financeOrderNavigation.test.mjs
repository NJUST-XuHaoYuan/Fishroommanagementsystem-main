import assert from "node:assert/strict";
import test from "node:test";
import { buildFinanceOrderNavigation, financeNavigationViewerKey, resolveFinanceOrderNavigation } from "./financeOrderNavigation.ts";

const viewer = {
  username: "reviewer", role: "finance", visibleSiteIds: ["nanjing", "jiangyin"],
  account: { username: "reviewer", accessRole: "finance", accountEnabled: true },
};
const viewerKey = financeNavigationViewerKey(viewer);
const base = {
  orderId: "order-1", activeSiteId: "nanjing", viewerKey, requestId: 1, canReview: true,
  canAccessSite: siteId => ["nanjing", "jiangyin"].includes(siteId),
};
const context = { viewerKey, siteId: "jiangyin", canReview: true, orders: [{ id: "order-1", siteId: "jiangyin" }] };

test("finance notification opens its exact site before using a stale cached order site", () => {
  const request = buildFinanceOrderNavigation({ ...base, requestedSiteId: "jiangyin", cachedOrderSiteId: "nanjing" });
  assert.deepEqual(request, { orderId: "order-1", siteId: "jiangyin", viewerKey, requestId: 1 });
  assert.equal(resolveFinanceOrderNavigation(request, context), "open");
});

test("ordinary staff, disabled finance access and missing identity cannot create a finance request", () => {
  assert.equal(buildFinanceOrderNavigation({ ...base, canReview: false }), null);
  assert.equal(buildFinanceOrderNavigation({ ...base, viewerKey: "" }), null);
  assert.equal(buildFinanceOrderNavigation({ ...base, orderId: " " }), null);
});

test("an explicit inaccessible notification site cannot fall back to an allowed cached site", () => {
  for (const siteId of ["jiangyin", "unknown", "all", " ", ""]) {
    assert.equal(buildFinanceOrderNavigation({
      ...base, requestedSiteId: siteId, cachedOrderSiteId: "nanjing", canAccessSite: id => id === "nanjing",
    }), null);
  }
});

test("targeted opening waits for the authenticated finance overview and rejects absent or mis-scoped orders", () => {
  const request = buildFinanceOrderNavigation({ ...base, requestedSiteId: "jiangyin" });
  assert.equal(resolveFinanceOrderNavigation(request, { ...context, orders: null }), "wait");
  assert.equal(resolveFinanceOrderNavigation(request, { ...context, orders: [] }), "missing");
  assert.equal(resolveFinanceOrderNavigation(request, { ...context, orders: [{ id: "order-1", siteId: "nanjing" }] }), "missing");
});

test("account, role, visibility and permission changes invalidate an outstanding finance request", () => {
  const request = buildFinanceOrderNavigation({ ...base, requestedSiteId: "jiangyin" });
  for (const changedViewer of [
    null,
    { ...viewer, username: "another-finance" },
    { ...viewer, role: "staff" },
    { ...viewer, visibleSiteIds: ["nanjing"] },
    { ...viewer, account: { ...viewer.account, accountEnabled: false } },
  ]) {
    assert.equal(resolveFinanceOrderNavigation(request, { ...context, viewerKey: financeNavigationViewerKey(changedViewer) }), "denied");
  }
  assert.equal(resolveFinanceOrderNavigation(request, { ...context, canReview: false }), "denied");
  assert.equal(resolveFinanceOrderNavigation(request, { ...context, siteId: "nanjing" }), "denied");
});

test("opening the same order again carries a fresh request ID while preserving target and identity", () => {
  const first = buildFinanceOrderNavigation({ ...base, requestedSiteId: "jiangyin" });
  const repeated = buildFinanceOrderNavigation({ ...base, requestedSiteId: "jiangyin", requestId: first.requestId + 1 });
  assert.equal(repeated.requestId, 2);
  assert.equal(repeated.orderId, first.orderId);
  assert.equal(resolveFinanceOrderNavigation(repeated, context), "open");
});

test("equivalent site lists have stable identity; a changed authenticated account does not", () => {
  assert.equal(financeNavigationViewerKey({ ...viewer, visibleSiteIds: ["jiangyin", "nanjing", "jiangyin"] }), viewerKey);
  assert.notEqual(financeNavigationViewerKey({ ...viewer, account: { ...viewer.account, accessRole: "staff" } }), viewerKey);
});
