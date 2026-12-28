// A fulfilled voucher redemption *is* the issued voucher. It belongs to the
// customer archive, like the points deducted for it. Never create a second
// issuance or debit on activation, account relink, checkout or cancellation.
export const VOUCHER_USAGE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_voucher_usages (
    state_id TEXT NOT NULL, redemption_id UUID NOT NULL, order_id TEXT NOT NULL,
    order_no TEXT NOT NULL, site_id TEXT NOT NULL, used_by TEXT NOT NULL,
    used_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    released_at TIMESTAMPTZ, released_by TEXT, release_reason TEXT,
    PRIMARY KEY (state_id,redemption_id,used_at),
    FOREIGN KEY (state_id,redemption_id) REFERENCES mini_points_redemptions(state_id,id),
    CHECK ((released_at IS NULL AND released_by IS NULL AND release_reason IS NULL)
      OR (released_at IS NOT NULL AND released_by IS NOT NULL AND release_reason IN ('delete','return_all')))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS mini_voucher_active_redemption ON mini_voucher_usages
    (state_id,redemption_id) WHERE released_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS mini_voucher_active_order ON mini_voucher_usages
    (state_id,order_id) WHERE released_at IS NULL;
  CREATE INDEX IF NOT EXISTS mini_voucher_by_customer ON mini_points_redemptions
    (state_id,customer_id,voucher_amount) WHERE voucher_amount IS NOT NULL AND status='fulfilled';
`;

// Reuse this predicate for the account count, customer list and order picker.
export const availableVoucherSql = `r.voucher_amount IS NOT NULL AND r.status='fulfilled'
  AND NOT EXISTS (SELECT 1 FROM mini_voucher_usages u
    WHERE u.state_id=r.state_id AND u.redemption_id=r.id AND u.released_at IS NULL)`;

export async function voucherBalances(client, stateId, customerId = null) {
  const { rows } = await client.query(`SELECT r.customer_id AS "customerId",
      count(*)::int AS count, sum(r.voucher_amount)::bigint AS total
    FROM mini_points_redemptions r WHERE r.state_id=$1 AND ($2::text IS NULL OR r.customer_id=$2)
      AND ${availableVoucherSql} GROUP BY r.customer_id`, [stateId, customerId]);
  return rows.map(r => ({ customerId: r.customerId, count: r.count, total: Number(r.total) }));
}

export async function orderVouchers(client, stateId, customerId) {
  const { rows } = await client.query(`SELECT r.id, r.voucher_amount AS amount, r.completed_at AS "issuedAt"
    FROM mini_points_redemptions r WHERE r.state_id=$1 AND r.customer_id=$2 AND ${availableVoucherSql}
    ORDER BY r.voucher_amount DESC, r.completed_at, r.id`, [stateId, customerId]);
  return rows;
}

function conflict(message) {
  throw Object.assign(new Error(message), { statusCode: 409, code: "ORDER_VOUCHER_CONFLICT" });
}

// Called only under the same app_state lock and transaction as order creation.
// Price and ownership always come from this locked record, never the request.
export async function useOrderVoucher(client, stateId, order, id, actorId, minimumReturn) {
  if (id === undefined) return;
  if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || !order.customerId) {
    conflict("请选择该客户的一张可用抵扣券");
  }
  const { rows: [row] } = await client.query(`SELECT r.voucher_amount AS amount FROM mini_points_redemptions r
    WHERE r.state_id=$1 AND r.id=$2 AND r.customer_id=$3 AND ${availableVoucherSql} FOR UPDATE OF r`,
  [stateId, id, order.customerId]);
  if (!row) conflict("这张抵扣券已使用或不属于当前客户，请刷新后重新选择");
  const discount = Number((order.discount + row.amount).toFixed(2));
  const subtotal = order.items.reduce((n, item) => n + Math.round(item.price * 100), 0);
  if (subtotal - Math.round(discount * 100) <= Math.round(minimumReturn * 100)) {
    conflict("用券后商品金额须高于最低回厂价合计，运费和包装费不参与抵扣");
  }
  const inserted = await client.query(`INSERT INTO mini_voucher_usages
    (state_id,redemption_id,order_id,order_no,site_id,used_by) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT DO NOTHING`, [stateId, id, order.id, order.orderNo, order.siteId, actorId]);
  if (!inserted.rowCount) conflict("抵扣券已使用，请刷新后重新选择");
  // Existing receivables, settlement, sales and commission paths consume
  // discount once. The snapshot explains its voucher component, not a receipt.
  order.discount = discount;
  order.voucher = { id, amount: row.amount };
}

export async function releaseOrderVoucher(client, stateId, order, actorId, reason) {
  if (!order.voucher) return;
  const result = await client.query(`UPDATE mini_voucher_usages
    SET released_at=clock_timestamp(),released_by=$4,release_reason=$5
    WHERE state_id=$1 AND redemption_id=$2 AND order_id=$3 AND released_at IS NULL`,
  [stateId, order.voucher.id, order.id, actorId, reason]);
  if (result.rowCount !== 1) conflict("订单与用券记录不一致，请先核对");
}
