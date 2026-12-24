import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOrderCareMemo } from "./order-care-memo.mjs";
import { calculateOrderCommission, calculateOrderFeeBreakdown } from "./finance-utils.mjs";
import { allocateShippingProof, shippingSettlementSummary } from "./shipping-settlement.mjs";
import { captureOrderSalesAmount } from "./order-sales-snapshots.mjs";
import { ordersForSalesSite } from "./order-site-sales.mjs";
import { buildBatchRevenueMetrics } from "./batch-revenue-metrics.mjs";
import { reconcileCommissionLedger } from "./commission-ledger.mjs";
import { calculateMembershipOrderPoints } from "./mini-membership-points.mjs";

test("Care can be marked without any terms. Malformed optional fields are discarded independently", () => {
  for (const invalid of [false, null, 12, [], "memo"]) assert.equal(normalizeOrderCareMemo(invalid), undefined);
  assert.deepEqual(normalizeOrderCareMemo({}), {});
  assert.deepEqual(normalizeOrderCareMemo({ fee: null, used: 4, expiresOn: "2024-02-29" }),
    { fee: null, used: 4, expiresOn: "2024-02-29" });
  assert.deepEqual(normalizeOrderCareMemo({ fee: 0.001, used: 1.5, expiresOn: "2025-02-29", note: "  已记录  ",
    replacementFees: [1.25, -1, 0], unknown: true }), { note: "已记录", replacementFees: [1.25, null, 0] });
});

test("with and without a Care memo yield identical receivables, commissions, points, freight, sites and batch revenue", () => {
  const at = "2026-11-02T10:00:00+08:00";
  const fish = { stockItemId: "fish", price: 250, saleSiteId: "jiangyin" };
  const order = { id: "o", siteId: "nanjing", createdAt: "2026-11-01T10:00:00+08:00", date: "2026-11-01",
    source: "私域线上", status: "completed", contactPersonnelId: "owner", customerId: "customer",
    shippingSettlementTiming: "before_shipping", shippingFeeMode: "prepaid", shippingFee: 35, packagingFee: 5, discount: 20,
    items: [fish, { stockItemId: "plain", price: 150, saleSiteId: "nanjing" }],
    payments: [{ id: "p", amount: 210, type: "balance", verifiedAt: at, verificationStatus: "verified" }],
  };
  const facts = sale => {
    const state = {
      personnel: [{ id: "owner", username: "owner", name: "业务员" }], customers: [{ id: "customer" }],
      shipments: [], batches: [{ id: "b" }], stock: [{ id: "fish", batchId: "b" }], orders: [sale],
    };
    return {
      fees: calculateOrderFeeBreakdown(sale), shipping: shippingSettlementSummary(sale), proof: allocateShippingProof(sale, [], 420),
      sales: captureOrderSalesAmount(sale, at, "created").salesAmountCurrent,
      sites: ["nanjing", "jiangyin"].map(site => ordersForSalesSite([sale], site)[0].salesAmountCurrent),
      batch: buildBatchRevenueMetrics(state), commission: calculateOrderCommission(sale),
      ledger: reconcileCommissionLedger(state, [], "2026-11-03T10:00:00+08:00").byOrder.get("o"),
      points: calculateMembershipOrderPoints(sale, [], { paid: 210, customerShippingFee: 35 }),
    };
  };
  const baseline = facts(order);
  assert.equal(baseline.fees.calculatedReceivable, 420);
  const care = { fee: 1800, expiresOn: "2025-12-31", used: 3, replacementFees: [100, 200, 300], note: "已换新" };
  assert.deepEqual(facts({ ...order, items: [{ ...fish, care }, order.items[1]] }), baseline);
});
