-- Run once for the target store after upgrading the shop. Re-running this
-- statement must never restock, re-enable, or replace an edited product.
WITH published AS (
  INSERT INTO mini_points_shop_items
    (state_id, id, name, category, description, points, stock, sort_order, enabled, voucher_amounts)
  SELECT id, gen_random_uuid(), '抵扣券', '优惠券',
    '确认兑换后立即到账，每单限用一张，由客服建单时抵扣商品金额。', 1000, 100, 0, TRUE,
    ARRAY[10, 50, 88, 100, 200, 500, 1000]
  FROM app_state WHERE id = 'main'
  ON CONFLICT (state_id) WHERE voucher_amounts IS NOT NULL DO NOTHING
  RETURNING *
)
INSERT INTO mini_points_shop_changes (state_id, mutation_id, item_id, actor_id, digest)
SELECT state_id, 'initial-voucher-' || id::text, id, 'system:publish-points-voucher',
       encode(sha256(convert_to(to_jsonb(published)::text, 'UTF8')), 'hex')
FROM published;
