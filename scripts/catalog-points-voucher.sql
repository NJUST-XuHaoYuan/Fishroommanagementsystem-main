-- Give only the original system-published voucher its storefront copy. An
-- operator edit, delisting or a previous run leaves that item entirely alone.
-- Serialize with checkouts. No rewrite of stock, receipts, points or orders.
WITH store AS (
  SELECT id FROM app_state WHERE id='main' FOR UPDATE
), updated AS (
  UPDATE mini_points_shop_items i SET
    name='代金券', description='每 100 积分兑换 1 元面额，确认后立即存入「我的券包」。每单限用一张，由客服建单时抵扣商品金额，运费和包装费另计。',
    revision=i.revision+1, updated_at=clock_timestamp()
  FROM store
  WHERE i.state_id=store.id AND i.enabled AND i.name='抵扣券' AND i.category='优惠券'
    AND i.points=1000 AND i.voucher_amounts=ARRAY[10,50,88,100,200,500,1000]
    AND i.description IN ('确认后扣除积分，客服将与你确认发放。','确认兑换后立即到账，每单限用一张，由客服建单时抵扣商品金额。')
    AND i.image_id IS NULL AND i.variants IS NULL
    AND NOT EXISTS (SELECT 1 FROM mini_points_shop_gallery g WHERE g.item_id=i.id AND g.state_id=i.state_id)
    AND EXISTS (SELECT 1 FROM mini_points_shop_changes c WHERE c.item_id=i.id AND c.state_id=i.state_id
      AND c.actor_id='system:publish-points-voucher' AND c.mutation_id='initial-voucher-' || i.id::text)
    AND NOT EXISTS (SELECT 1 FROM mini_points_shop_changes c WHERE c.item_id=i.id AND c.state_id=i.state_id
      AND c.mutation_id<>'initial-voucher-' || i.id::text)
  RETURNING i.state_id,i.id,i.name,i.description,i.revision
)
INSERT INTO mini_points_shop_changes (state_id,mutation_id,item_id,actor_id,digest)
SELECT state_id,'catalog-voucher-' || id::text,id,'system:catalog-points-voucher',
       encode(sha256(convert_to(to_jsonb(updated)::text,'UTF8')),'hex')
FROM updated;
