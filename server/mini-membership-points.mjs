import { isPaymentVerified } from "./payment-utils.mjs";

export const MAX_GIFT_POINTS = 1_000_000;

export const MINI_GIFT_POINTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_customer_point_gifts (
    state_id TEXT NOT NULL,
    mutation_id UUID NOT NULL,
    customer_id TEXT NOT NULL,
    points INTEGER NOT NULL CHECK (points BETWEEN 1 AND ${MAX_GIFT_POINTS}),
    reason TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    granted_by_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, mutation_id)
  );
  CREATE INDEX IF NOT EXISTS mini_customer_point_gifts_customer_idx
    ON mini_customer_point_gifts (state_id, customer_id, created_at DESC);
`;

/** Completed orders earn whole points from verified net receipts less customer freight. */
export function calculateMembershipOrderPoints(order, shipments, { paid, customerShippingFee }) {
  if (!order || order.status !== "completed" || !order.customerId) return { points: 0, reason: "订单完成并结清后自动计分" };
  if ((order.payments ?? []).some((payment) => payment?.type === "refund" && Number(payment.amount) > 0 && isPaymentVerified(payment))) {
    return { points: 0, reason: "该订单已有核验退款，整单不计积分" };
  }
  if (shipments.some((shipment) => shipment.status === "damaged" || shipment.damagedAt || shipment.damageResolution || shipment.damageEvents?.length)) {
    return { points: 0, reason: "该订单有报损记录，整单不计积分" };
  }
  const paidCents = Math.round(paid * 100);
  if (!Number.isSafeInteger(paidCents) || paidCents <= 0) return { points: 0, reason: "该订单暂无已核验净收款" };
  const netCents = paidCents - Math.round(customerShippingFee * 100);
  if (!Number.isSafeInteger(netCents) || netCents < 100) {
    return { points: 0, reason: "扣除运费后实付金额不足 1 元", keepLegacy: true };
  }
  return { points: Math.floor(netCents / 100), reason: "", keepLegacy: true };
}

export function membershipOrderCredit(order, shipments, legacy, calculate) {
  const result = calculate(order, shipments);
  if (legacy && order?.customerId === legacy.customer_id) {
    return {
      reason: result.keepLegacy ? "" : result.reason,
      award: { points: legacy.points, createdAt: legacy.created_at, kind: "legacy", applied: Boolean(result.keepLegacy) },
    };
  }
  if (!order?.loyaltyCompletedAt && !result.reason) return { reason: "历史订单未参与自动计分", award: null };
  if (!result.points) return { reason: result.reason, award: null };
  return { reason: "", award: { points: result.points, createdAt: order.loyaltyCompletedAt, kind: "order", applied: true } };
}

export function createMembershipPointReader(stateId, calculate) {
  return async (client, customerIds, { includeShortfall = false } = {}) => {
    const summaries = new Map(customerIds.map((id) => [id, { points: 0, entries: [], giftEntries: [] }]));
    if (!customerIds.length) return summaries;
    // Orders, shipments, gifts and redemptions must use the same database snapshot.
    const { rows: [source] } = await client.query(`
      WITH legacy AS (
        SELECT order_id, customer_id, points, created_at FROM mini_order_point_awards
        WHERE state_id = $1 AND customer_id = ANY($2::text[])
      )
      SELECT sales.orders, sales.shipments,
        (SELECT jsonb_agg(legacy) FROM legacy) AS legacy,
        ARRAY(SELECT to_jsonb(g) FROM mini_customer_point_gifts g
          WHERE g.state_id = $1 AND g.customer_id = ANY($2::text[]) ORDER BY g.created_at DESC, g.mutation_id) AS gifts,
        ARRAY(SELECT to_jsonb(r) FROM (
          SELECT customer_id, points, item_name, created_at, status, completed_at
          FROM mini_points_redemptions WHERE state_id = $1 AND customer_id = ANY($2::text[])
        ) r) AS redemptions
      FROM (VALUES ($1::text)) AS scope(id)
      LEFT JOIN app_state s ON s.id = scope.id
      LEFT JOIN LATERAL jsonb_to_record(s.data) AS fields(orders jsonb, shipments jsonb) ON true
      CROSS JOIN LATERAL (
        -- Decode the parent only once. Keep duplicate IDs across customers
        -- visible to the ambiguity check, even for a single-member query.
        WITH sale_orders AS MATERIALIZED (
          SELECT o.value AS record, o.value->>'id' AS id
          FROM jsonb_array_elements(COALESCE(fields.orders, '[]'::jsonb)) o
        ), relevant AS (
          SELECT id FROM sale_orders WHERE record->>'customerId' = ANY($2::text[]) AND record ? 'loyaltyCompletedAt'
          UNION SELECT order_id FROM legacy
        )
        SELECT
          (SELECT jsonb_agg(o.record) FROM sale_orders o JOIN relevant r ON r.id = o.id) AS orders,
          (SELECT jsonb_agg(sh.value) FROM jsonb_array_elements(COALESCE(fields.shipments, '[]'::jsonb)) sh
            JOIN relevant r ON r.id = sh.value->>'orderId') AS shipments
      ) sales`,
    [stateId, customerIds]);
    const orders = source.orders ?? [];
    const orderCounts = new Map();
    const shipmentsByOrder = new Map();
    for (const order of orders) orderCounts.set(order.id, (orderCounts.get(order.id) ?? 0) + 1);
    for (const shipment of source.shipments ?? []) {
      const entries = shipmentsByOrder.get(shipment.orderId) ?? [];
      entries.push(shipment);
      shipmentsByOrder.set(shipment.orderId, entries);
    }
    const legacyByOrder = new Map((source.legacy ?? []).map((record) => [record.order_id, record]));
    for (const order of orders) {
      const summary = summaries.get(order.customerId);
      if (!summary || orderCounts.get(order.id) !== 1) continue;
      const { award } = membershipOrderCredit(order, shipmentsByOrder.get(order.id) ?? [], legacyByOrder.get(order.id), calculate);
      if (!award?.applied) continue;
      summary.points += award.points;
      summary.entries.push({ orderNo: String(order.orderNo || ""), points: award.points, kind: award.kind, createdAt: award.createdAt });
    }
    for (const gift of source.gifts ?? []) {
      const summary = summaries.get(gift.customer_id);
      summary.points += gift.points;
      summary.entries.push({ orderNo: "", points: gift.points, kind: "gift", reason: gift.reason, createdAt: gift.created_at });
      if (summary.giftEntries.length < 50) summary.giftEntries.push({
        id: gift.mutation_id, points: gift.points, reason: gift.reason, createdAt: gift.created_at, grantedBy: gift.granted_by,
      });
    }
    for (const record of source.redemptions ?? []) {
      const summary = summaries.get(record.customer_id);
      const entry = { orderNo: "", reason: record.item_name };
      summary.entries.push({ ...entry, points: -record.points, kind: "redeem", createdAt: record.created_at });
      if (record.status === "cancelled") {
        summary.entries.push({ ...entry, points: record.points, kind: "return", createdAt: record.completed_at });
      } else summary.points -= record.points;
    }
    for (const summary of summaries.values()) {
      // A later refund can invalidate spent credit. Carry it forward against future
      // earnings without publishing a negative spendable balance or issuing a gift.
      if (includeShortfall) summary.shortfall = Math.max(0, -summary.points);
      summary.points = Math.max(0, summary.points);
      summary.entries.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
      summary.entries = summary.entries.slice(0, 50);
    }
    return summaries;
  };
}
