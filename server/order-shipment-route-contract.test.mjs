import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./local-server.mjs", import.meta.url), "utf8");

function routeBlock(path) {
  const marker = `if (url.pathname === "${path}"`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing route ${path}`);
  const nextRoute = source.indexOf("\n  if (url.pathname === ", start + marker.length);
  return source.slice(start, nextRoute === -1 ? source.length : nextRoute);
}

test("order and shipment mutation routes resolve unique authorized targets after locking state", () => {
  for (const path of [
    "/api/orders/payment-claim",
    "/api/orders/payment",
    "/api/orders/refund",
    "/api/orders/return-item",
    "/api/orders/complete",
    "/api/orders/delete",
    "/api/shipments/outbound",
  ]) {
    const block = routeBlock(path);
    const lockIndex = block.search(/SELECT data(?:, revision::text AS version)? FROM app_state WHERE id = \$1 FOR UPDATE|await lockOrderEdit\(client, stateId(?:, "fulfillment")?\)/);
    const resolverIndex = block.indexOf("resolveAuthorizedLockedOrderTarget");
    assert.ok(lockIndex >= 0 && resolverIndex > lockIndex, `${path} must authorize the unique order after acquiring the row lock`);
  }

  for (const path of [
    "/api/shipments/confirm",
    "/api/shipments/deliver",
    "/api/shipments/damage",
    "/api/shipments/cancel",
  ]) {
    const block = routeBlock(path);
    const lockIndex = block.search(/SELECT data(?:, revision::text AS version)? FROM app_state WHERE id = \$1 FOR UPDATE|await lockOrderEdit\(client, stateId(?:, "fulfillment")?\)/);
    const resolverIndex = block.indexOf("resolveAuthorizedLockedShipmentTarget");
    assert.ok(lockIndex >= 0 && resolverIndex > lockIndex, `${path} must authorize the unique shipment relation after acquiring the row lock`);
  }

  assert.match(
    source,
    /function resolveAuthorizedLockedOrderTarget[\s\S]*?requireVisibleSiteForAuth\(req, state, target\.siteId/,
  );
  assert.match(
    source,
    /function resolveAuthorizedLockedShipmentTarget[\s\S]*?requireVisibleSiteForAuth\(req, state, target\.siteId/,
  );
});

test("refund, return and delete refresh current account permissions while holding the state lock", () => {
  for (const path of ["/api/orders/refund", "/api/orders/return-item", "/api/orders/delete"]) {
    const block = routeBlock(path);
    const lock = block.search(/SELECT data(?:, revision::text AS version)? FROM app_state WHERE id = \$1 FOR UPDATE|await lockOrderEdit\(client, stateId(?:, "fulfillment")?\)/);
    const refresh = block.indexOf("refreshLockedOrderMutationAuth(req, state)");
    const permission = block.indexOf("requireOrderPermissionForAuth(req,");
    assert.ok(lock >= 0 && refresh > lock && permission > refresh, path);
  }
});

test("order and shipment success payloads always build site-filtered collections", () => {
  // The retired cash-only endpoint always fails and has no success collection.
  const retired = routeBlock("/api/orders/payment-claim");
  assert.match(retired, /throw httpError\(400, .*"PAYMENT_PROOF_EVIDENCE_REQUIRED"\)/);
  assert.doesNotMatch(retired, /sendJson\(req, res, 200,/);
  for (const path of [
    "/api/orders/create",
    "/api/orders/update",
    "/api/orders/payment",
    "/api/orders/refund",
    "/api/orders/return-item",
    "/api/orders/complete",
    "/api/orders/delete",
    "/api/shipments/outbound",
    "/api/shipments/confirm",
    "/api/shipments/deliver",
    "/api/shipments/damage",
    "/api/shipments/cancel",
  ]) {
    assert.match(routeBlock(path), /siteVisibilityFilteredState\(/, `${path} must filter success collections by account site scope`);
  }

  // Stay inside the response object. A fixed character window can cross the
  // closing `});` and mistake a later persistence object for response data.
  const rawCollectionInSuccessPayload = /(?:sendJson\(req, res, 200,|sendOrderMutation\(req, res, [^{]+,)\s*\{(?:(?!\n\s*\}\);)[\s\S])*?\b(?:orders: (?:orders|nextOrders|approved\.nextOrders|nextState\.orders)|shipments: (?:shipments|nextShipments)|stock: nextStock)\b/;
  for (const path of [
    "/api/orders/payment-claim",
    "/api/orders/payment",
    "/api/orders/refund",
    "/api/orders/return-item",
    "/api/orders/complete",
    "/api/orders/delete",
    "/api/shipments/outbound",
    "/api/shipments/confirm",
    "/api/shipments/deliver",
    "/api/shipments/damage",
    "/api/shipments/cancel",
  ]) {
    assert.doesNotMatch(routeBlock(path), rawCollectionInSuccessPayload, `${path} must not return raw cross-site collections`);
  }
});

test("staff visibility never bypasses filtering just because every configured site is selected", () => {
  const start = source.indexOf("function siteVisibilityFilteredState");
  const end = source.indexOf("\nfunction inventoryProjectionForResponse", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /account\.accessRole === "admin"/);
  assert.doesNotMatch(block, /visibleSiteIds\.length\s*>=/);
});

test("authorized mutation sites must be explicit and uniquely configured", () => {
  const start = source.indexOf("function requireVisibleSiteForAuth");
  const end = source.indexOf("\n// These helpers must only", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /String\(siteId \?\? ""\)\.trim\(\)/);
  assert.match(block, /siteMatches\.length === 1/);
  assert.doesNotMatch(block, /normalizeSiteId\(siteId\)/);
});
