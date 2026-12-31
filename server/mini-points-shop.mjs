import { createHash, randomUUID } from "node:crypto";
import { createPointActivity, pointBindingKey } from "./mini-points-activity.mjs";

import { VOUCHER_USAGE_SCHEMA } from "./customer-vouchers.mjs";

const walletPath = "/api/customers/vouchers";
const staffPath = "/api/customers/points-shop";
const miniPath = "/api/mini/points-shop";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ticket = /^[a-zA-Z0-9-]{24,64}$/;
const MAX_UNITS = 1_000_000;
const MAX_IMAGE_BYTES = 100 * 1024;
const MAX_GALLERY = 8;
// One cover and up to eight bounded, base64 JPEGs, plus the item's text and options.
const MAX_ITEM_BODY = (1 + MAX_GALLERY) * (Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 32) + 16 * 1024;
const VOUCHER_AMOUNTS = [10, 50, 88, 100, 200, 500, 1000];
const POINTS_PER_YUAN = 100;

// Customer IDs survive Mini Program account deletion. No cascades into the points ledger.
export const POINTS_SHOP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_points_shop_items (
    state_id TEXT NOT NULL, id UUID NOT NULL,
    name TEXT NOT NULL, description TEXT NOT NULL,
    points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 1000000),
    stock INTEGER NOT NULL CHECK (stock >= 0),
    sort_order INTEGER NOT NULL CHECK (sort_order BETWEEN 0 AND 9999),
    enabled BOOLEAN NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
    image_id UUID, image_data BYTEA,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, id), UNIQUE (state_id, image_id),
    CHECK ((image_id IS NULL) = (image_data IS NULL)),
    CHECK (octet_length(image_data) <= 102400)
  );
  CREATE TABLE IF NOT EXISTS mini_points_shop_gallery (
    state_id TEXT NOT NULL, item_id UUID NOT NULL, image_id UUID NOT NULL,
    position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND ${MAX_GALLERY}),
    image_data BYTEA NOT NULL CHECK (octet_length(image_data) BETWEEN 20 AND ${MAX_IMAGE_BYTES}),
    PRIMARY KEY (state_id, image_id),
    UNIQUE (state_id, item_id, position),
    FOREIGN KEY (state_id, item_id) REFERENCES mini_points_shop_items(state_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS mini_points_shop_changes (
    state_id TEXT NOT NULL, mutation_id TEXT NOT NULL, item_id UUID NOT NULL,
    actor_id TEXT NOT NULL, digest TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, mutation_id),
    FOREIGN KEY (state_id, item_id) REFERENCES mini_points_shop_items(state_id, id)
  );
  CREATE TABLE IF NOT EXISTS mini_points_redemptions (
    state_id TEXT NOT NULL, id UUID NOT NULL, mutation_id TEXT NOT NULL,
    customer_id TEXT NOT NULL, member_no TEXT NOT NULL, binding_revision TEXT NOT NULL,
    item_id UUID NOT NULL, item_name TEXT NOT NULL, item_revision INTEGER NOT NULL,
    points INTEGER NOT NULL CHECK (points BETWEEN 1 AND 1000000),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ, handled_by TEXT, handled_by_id TEXT, note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (state_id, id), UNIQUE (state_id, mutation_id),
    FOREIGN KEY (state_id, item_id) REFERENCES mini_points_shop_items(state_id, id),
    CHECK ((status = 'pending') = (completed_at IS NULL))
  );
  CREATE INDEX IF NOT EXISTS mini_points_redemptions_customer_idx
    ON mini_points_redemptions (state_id, customer_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS mini_points_redemptions_queue_idx
    ON mini_points_redemptions (state_id, status, created_at DESC);
  ALTER TABLE mini_points_shop_items
    ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS variants JSONB CHECK (jsonb_array_length(variants) BETWEEN 1 AND 20);
  ALTER TABLE mini_points_redemptions
    ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
    ADD COLUMN IF NOT EXISTS variant_name TEXT;
  ALTER TABLE mini_points_shop_items ADD COLUMN IF NOT EXISTS voucher_amounts INTEGER[]
    CHECK (voucher_amounts IS NULL OR (
      variants IS NULL AND array_ndims(voucher_amounts) = 1 AND cardinality(voucher_amounts) BETWEEN 1 AND ${VOUCHER_AMOUNTS.length}
      AND voucher_amounts <@ ARRAY[${VOUCHER_AMOUNTS.join(",")}]
      AND points = voucher_amounts[1] * ${POINTS_PER_YUAN}
    ));
  CREATE UNIQUE INDEX IF NOT EXISTS mini_points_shop_single_voucher
    ON mini_points_shop_items (state_id) WHERE voucher_amounts IS NOT NULL;
  ALTER TABLE mini_points_redemptions ADD COLUMN IF NOT EXISTS voucher_amount INTEGER
    CHECK (voucher_amount IS NULL OR (quantity=1 AND variant_name IS NULL AND voucher_amount IN (${VOUCHER_AMOUNTS.join(",")})
      AND points = voucher_amount * ${POINTS_PER_YUAN}));
  ${VOUCHER_USAGE_SCHEMA}
`;

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

function fields(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) {
    fail(400, "请求字段不正确");
  }
}

function string(value, limit, label, required = false) {
  if (typeof value !== "string" || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)
    || Array.from(value.trim()).length > limit || (required && !value.trim())) {
    fail(400, "请填写" + limit + "字以内的" + label);
  }
  return value.trim();
}
const valid = (pattern, value) => typeof value === "string" && pattern.test(value);
const inRange = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;

// The editor encodes a small JPEG. Verify the actual frame header and size before
// storing it. Serve only as image/jpeg, never infer the type from a file name.
function photo(data) {
  if (data === undefined) return undefined;
  if (data === "") return null;
  const prefix = "data:image/jpeg;base64,";
  const reject = () => fail(400, "请使用不超过 100 KB、边长不超过 1200 像素的 JPEG 图片");
  if (typeof data !== "string" || !data.startsWith(prefix)) reject();
  const bytes = Buffer.from(data.slice(prefix.length), "base64");
  if (bytes.length < 20 || bytes.length > MAX_IMAGE_BYTES || prefix + bytes.toString("base64") !== data ||
      bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) reject();
  let frame = false;
  for (let i = 2; i + 4 < bytes.length;) {
    if (bytes[i] !== 0xff) reject();
    const marker = bytes[i + 1], len = bytes.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > bytes.length - 2) reject();
    if (marker === 0xda) {
      if (!frame || len < 6 || i + 2 + len >= bytes.length - 2) reject();
      return bytes;
    }
    if (marker === 0xc0 || marker === 0xc2) {
      if (frame || len < 11 || !inRange(bytes.readUInt16BE(i + 5), 1, 1200)
        || !inRange(bytes.readUInt16BE(i + 7), 1, 1200)) reject();
      frame = true;
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xdb, 0xc4, 0xdd, 0xfe].includes(marker)) reject();
    i += len + 2;
  }
  reject();
}

// Retain existing images by immutable ID, never by URL or a client-supplied item ID.
// Omitting gallery leaves it alone. Sending [] explicitly removes all custom detail images.
function normalizeGallery(values) {
  if (values === undefined) return;
  if (!Array.isArray(values) || values.length > MAX_GALLERY || new Set(values).size !== values.length) {
    fail(400, "最多上传 " + MAX_GALLERY + " 张配图，请勿重复添加");
  }
  return values.map(value => {
    if (valid(uuid, value)) return value;
    if (typeof value !== "string" || !value) fail(400, "请核对商品配图");
    return photo(value);
  });
}

function normalizeVariants({ variants, points, stock, voucherAmounts }) {
  if (variants === undefined) return undefined;
  if (voucherAmounts !== undefined || !Array.isArray(variants) || !inRange(variants.length, 1, 20)) {
    fail(400, "普通商品可设置 1 至 20 种规格");
  }
  const names = new Set();
  const rows = variants.map(v => {
    fields(v, ["name", "points", "stock"]);
    const name = string(v.name, 30, "规格名称", true);
    if (names.has(name)) fail(400, "商品规格名称不能重复");
    names.add(name);
    if (!inRange(v.points, 1, MAX_UNITS) || !inRange(v.stock, 0, MAX_UNITS)) fail(400, "请核对各规格的积分与库存");
    return { name, points: v.points, stock: v.stock };
  });
  if (Math.min(...rows.map(v => v.points)) !== points || rows.reduce((sum, v) => sum + v.stock, 0) !== stock) {
    fail(400, "起兑积分或总库存与商品规格不符");
  }
  return rows;
}

export function normalizeShopItem(body) {
  fields(body, ["id", "revision", "name", "category", "description", "points", "stock", "sortOrder", "enabled", "imageData", "gallery", "mutationId", "voucherAmounts", "variants"]);
  if (!valid(ticket, body.mutationId) || typeof body.enabled !== "boolean" ||
      (body.id === undefined ? body.revision !== undefined : !valid(uuid, body.id) || !inRange(body.revision, 1, 2147483647))) {
    fail(400, "商品标识或版本不正确");
  }
  if (!inRange(body.points, 1, MAX_UNITS)) fail(400, "兑换积分应为 1 至 1000000 的整数");
  if (!inRange(body.stock, 0, MAX_UNITS)) fail(400, "库存应为 0 至 1000000 的整数");
  if (!inRange(body.sortOrder, 0, 9999)) fail(400, "排序应为 0 至 9999 的整数");
  const amounts = body.voucherAmounts;
  let voucherAmounts;
  if (amounts !== undefined) {
    if (!body.id || !Array.isArray(amounts) || !amounts.length || amounts.length > VOUCHER_AMOUNTS.length) fail(400, "请选择固定券面额");
    voucherAmounts = VOUCHER_AMOUNTS.filter(value => amounts.includes(value));
    if (amounts.length !== voucherAmounts.length || body.points !== voucherAmounts[0] * POINTS_PER_YUAN) {
      fail(400, "抵扣券仅支持固定面额，每元需 100 积分");
    }
  }
  return { id: body.id, revision: body.revision, name: string(body.name, 60, "商品名称", true),
    category: body.category === undefined ? "" : string(body.category, 20, "商品分类"), variants: normalizeVariants(body),
    description: string(body.description, 500, "商品说明"), points: body.points, stock: body.stock,
    ...(voucherAmounts ? { voucherAmounts } : {}),
    enabled: body.enabled, sortOrder: body.sortOrder, image: photo(body.imageData),
    gallery: normalizeGallery(body.gallery), mutationId: body.mutationId };
}

function normalizeRedemption(body, voucherLine = false) {
  fields(body, ["itemId", "revision", "mutationId", "memberNo", "bindingKey", "voucherAmount", "variantName", "quantity"]);
  const quantity = body.quantity === undefined ? 1 : body.quantity;
  if (!inRange(quantity, 1, 99)) fail(400, "每次可兑换 1 至 99 件");
  if (body.variantName !== undefined) string(body.variantName, 30, "规格名称", true);
  if (body.voucherAmount !== undefined && (!VOUCHER_AMOUNTS.includes(body.voucherAmount) || (!voucherLine && quantity !== 1) || body.variantName !== undefined)) {
    fail(400, voucherLine ? "请选择有效的代金券面额" : "请选择一种面额，每次兑换一张抵扣券");
  }
  if (!valid(uuid, body.itemId) || !inRange(body.revision, 1, 2147483647) || !valid(ticket, body.mutationId) ||
    !valid(/^MF\d{8}$/, body.memberNo) || !valid(/^[a-f0-9]{64}$/, body.bindingKey)) fail(400, "兑换信息不完整，请刷新后重试");
  return { ...body, quantity };
}

// The legacy single-item and wallet endpoints keep their wire format. The v3
// shop uses lines for both buy-now vouchers and mixed carts. Never trust prices.
const CART_LIMIT = 20;
function normalizeCheckout(body, wallet, voucherCheckout) {
  if (body?.lines === undefined) {
    const line = normalizeRedemption(body);
    if ((line.voucherAmount !== undefined) !== wallet) {
      fail(409, wallet ? "请选择一种抵扣券面额" : "抵扣券已移至「我的券包」，请更新小程序后兑换");
    }
    return { ...line, cart: false, lines: [line] };
  }
  fields(body, ["lines", "mutationId", "memberNo", "bindingKey"]);
  const { mutationId, memberNo, bindingKey } = body;
  if (wallet || !Array.isArray(body.lines) || !inRange(body.lines.length, 1, CART_LIMIT)) {
    fail(400, "购物车一次可结算 1 至 " + CART_LIMIT + " 种商品规格");
  }
  const seen = new Set();
  const allowed = ["itemId", "revision", "variantName", "quantity"];
  if (voucherCheckout) allowed.push("voucherAmount");
  const lines = body.lines.flatMap(value => {
    fields(value, allowed);
    const line = normalizeRedemption({ ...value, mutationId, memberNo, bindingKey }, voucherCheckout);
    const key = JSON.stringify([line.itemId, line.variantName, line.voucherAmount]);
    if (seen.has(key)) fail(400, "相同商品规格请合并数量");
    seen.add(key);
    // The wallet and order picker identify a single usable coupon by receipt ID.
    // Split only after the per-SKU quantity and duplicate checks. Preserve order.
    return line.voucherAmount === undefined ? [line]
      : Array.from({ length: line.quantity }, () => ({ ...line, quantity: 1 }));
  });
  return { mutationId, memberNo, bindingKey, cart: true, lines };
}

function samePurchase(row, line, customerId, memberNo) {
  return row && row.customer_id === customerId && row.member_no === memberNo &&
    row.item_id === line.itemId && row.item_revision === line.revision &&
    row.quantity === line.quantity && row.variant_name === (line.variantName ?? null) &&
    row.voucher_amount === (line.voucherAmount ?? null);
}

// Default instructions are part of the wallet UI. Preserve staff-authored notes only.
const storefrontCopy = "每 100 积分兑换 1 元面额，确认后立即存入「我的券包」。每单限用一张，由客服建单时抵扣商品金额，运费和包装费另计。";
const voucherBoilerplate = new Set([
  "确认后扣除积分，客服将与你确认发放。",
  "确认兑换后立即到账，每单限用一张，由客服建单时抵扣商品金额。",
]);

function redemption(row) {
  return { id: row.id, itemId: row.item_id, itemName: row.item_name, points: row.points,
    quantity: row.quantity, ...(row.variant_name ? { variantName: row.variant_name } : {}),
    ...(row.voucher_amount != null ? { voucherAmount: row.voucher_amount,
      ...(row.used_at ? { usedAt: row.used_at, orderNo: row.order_no } : {}) } : {}),
    status: row.status, createdAt: row.created_at, completedAt: row.completed_at, note: row.note };
}

export function createPointsShop({ pool, stateId, appId, ensure, readPoints, readJson, sendJson, refreshAuth, hasPermission, visibleSiteIdsForAccount }) {
  async function transaction({ write, staff }, action) {
    await ensure();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Share the same serialization boundary as order updates, refunds, gifts and relinks.
      const { rows: [state] } = await client.query(`SELECT data->'customers' AS customers
        ${staff ? ", data->'personnel' AS personnel, data->'sites' AS sites" : ""}
        FROM app_state WHERE id=$1 ${write ? "FOR UPDATE" : "FOR SHARE"}`, [stateId]);
      if (!state) fail(409, "系统尚未初始化");
      const value = await action(client, state);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async function items(client, staff, wallet, catalog = false) {
    // Older clients cannot display vouchers in the general list. Only opt-in
    // clients see the unified catalog. v3 additionally supports voucher checkout.
    const { rows } = await client.query(`SELECT i.id, name, category, description, points, stock, enabled,
        sort_order, revision, image_id, voucher_amounts, variants,
        ARRAY(SELECT g.image_id FROM mini_points_shop_gallery g
          WHERE g.state_id=i.state_id AND g.item_id=i.id ORDER BY g.position) AS gallery
      FROM mini_points_shop_items i WHERE state_id=$1 AND ($2 OR enabled)
        AND ($4 OR (voucher_amounts IS NOT NULL)=$3)
      ORDER BY sort_order, updated_at DESC, id`, [stateId, staff, wallet, catalog && !wallet]);
    const prefix = (staff ? staffPath : miniPath) + "/images/";
    return rows.map(({ image_id, enabled, sort_order, voucher_amounts, variants, gallery, ...item }) => {
      const notes = voucher_amounts && catalog
        ? [...voucher_amounts].sort((a, b) => b - a).map(n => "/assets/vouchers-v1/" + n + ".jpg") : [];
      const imageUrl = image_id ? prefix + image_id : notes[0] || "";
      const galleryUrls = gallery.length ? gallery.map(id => prefix + id) : notes.filter(url => url !== imageUrl);
      return {
        ...item, imageUrl, ...(galleryUrls.length ? { galleryUrls } : {}),
        ...(variants ? { variants } : {}),
        ...(voucher_amounts ? { voucherAmounts: voucher_amounts,
          description: voucherBoilerplate.has(item.description.trim()) || (wallet && !staff && item.description === storefrontCopy) ? "" : item.description } : {}),
        ...(staff ? { enabled, sortOrder: sort_order } : {}),
      };
    });
  }

  async function saveGallery(client, id, gallery) {
    if (gallery === undefined) return;
    // The updated parent is already locked and revision-checked. Resolve every
    // retained ID against that same item before replacing its ordered gallery.
    const kept = gallery.filter(value => typeof value === "string");
    const { rows } = kept.length ? await client.query(`SELECT image_id,image_data FROM mini_points_shop_gallery
      WHERE state_id=$1 AND item_id=$2 AND image_id=ANY($3::uuid[]) FOR UPDATE`, [stateId, id, kept]) : { rows: [] };
    if (rows.length !== kept.length) fail(409, "配图已变更，请刷新该商品后重试");
    const saved = new Map(rows.map(r => [r.image_id, r.image_data]));
    await client.query("DELETE FROM mini_points_shop_gallery WHERE state_id=$1 AND item_id=$2", [stateId, id]);
    if (!gallery.length) return;
    const args = [stateId, id];
    const values = gallery.map((value, i) => {
      const reuse = typeof value === "string";
      const j = args.push(reuse ? value : randomUUID(), reuse ? saved.get(value) : value);
      return "($1,$2," + (i + 1) + ",$" + (j - 1) + ",$" + j + ")";
    });
    await client.query(`INSERT INTO mini_points_shop_gallery (state_id,item_id,position,image_id,image_data)
      VALUES ${values.join(",")}`, args);
  }

  async function save(client, item, actor) {
    // Keep the old idempotency digest for unchanged requests. Avoid expanding
    // every gallery JPEG into a large JSON number array just to hash it.
    const digest = createHash("sha256").update(JSON.stringify({ ...item,
      gallery: item.gallery?.map(value => typeof value === "string" ? value : createHash("sha256").update(value).digest("hex"))
    })).digest("hex");
    const { rows: [previous] } = await client.query(`SELECT actor_id,digest FROM mini_points_shop_changes
      WHERE state_id=$1 AND mutation_id=$2`, [stateId, item.mutationId]);
    if (previous) {
      if (previous.actor_id !== String(actor.id) || previous.digest !== digest) fail(409, "请求已处理，请刷新商品列表");
      return;
    }
    const id = item.id ?? randomUUID();
    const args = [stateId, id, item.name, item.description, item.points, item.stock, item.sortOrder, item.enabled,
      item.image ? randomUUID() : null, item.image ?? null, item.category, item.variants ? JSON.stringify(item.variants) : null];
    if (item.id) {
      // A pending return must have the exact same stock bucket to go back into,
      // even after a price change, reorder or delisting.
      const { rows: pending } = await client.query(`SELECT variant_name, sum(quantity)::integer AS units
        FROM mini_points_redemptions WHERE state_id=$1 AND item_id=$2 AND status='pending' GROUP BY variant_name`, [stateId, id]);
      if (pending.some(r => item.variants ? !item.variants.some(v => v.name === r.variant_name) : r.variant_name !== null)) {
        fail(409, "有待发放的兑换，暂不能删除或改名对应规格，也不能切换规格模式");
      }
      if (pending.reduce((n, r) => n + r.units, item.stock) > MAX_UNITS) fail(409, "请为待发放的兑换预留可退库存");
      const updated = await client.query(`UPDATE mini_points_shop_items
        SET name=$3, description=$4, points=$5, stock=$6, sort_order=$7, enabled=$8, category=$11, variants=$12,
            image_id=CASE WHEN $13 THEN image_id ELSE $9 END, image_data=CASE WHEN $13 THEN image_data ELSE $10 END,
            voucher_amounts=$15, revision=revision+1, updated_at=clock_timestamp()
        WHERE state_id=$1 AND id=$2 AND revision=$14 AND (voucher_amounts IS NULL) = ($15::integer[] IS NULL)`,
      [...args, item.image === undefined, item.revision, item.voucherAmounts ?? null]);
      if (!updated.rowCount) fail(409, "商品或库存已变化，请刷新后再编辑");
    } else {
      await client.query(`INSERT INTO mini_points_shop_items
        (state_id,id,name,description,points,stock,sort_order,enabled,image_id,image_data,category,variants)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, args);
    }
    await saveGallery(client, id, item.gallery);
    await client.query(`INSERT INTO mini_points_shop_changes (state_id,mutation_id,item_id,actor_id,digest)
      VALUES ($1,$2,$3,$4,$5)`, [stateId, item.mutationId, id, String(actor.id), digest]);
  }

  async function member(client, state, current) {
    const { rows: [record] } = await client.query(`SELECT m.customer_id, m.reference, m.member_serial,
        COALESCE(extract(epoch FROM m.reviewed_at)::text, '') AS binding_revision
      FROM mini_customer_sessions s JOIN mini_customers c ON c.id=s.customer_id
      LEFT JOIN mini_memberships m ON m.state_id=$1 AND m.mini_customer_id=c.id AND m.status='active'
      WHERE c.app_id=$2 AND c.id=$3 AND s.token_hash=$4 AND s.expires_at>clock_timestamp()
      FOR SHARE OF s, c`, [stateId, appId, current.id, current.tokenHash]);
    if (!record) fail(401, "登录已过期，请重新登录");
    if (!record.customer_id) fail(403, "请先完成会员绑定");
    const matches = state.customers?.filter(c => String(c?.id ?? "").trim() === record.customer_id) ?? [];
    if (matches.length !== 1 || matches[0].id !== record.customer_id) fail(409, "客户档案已变化，请联系客服核实");
    const memberNo = "MF" + record.member_serial;
    const bindingKey = pointBindingKey(current.tokenHash, stateId, record);
    return { customerId: record.customer_id, memberNo, bindingKey, bindingRevision: record.binding_revision };
  }

  // Update the locked snapshot in memory. A checkout can include several
  // variants of the same product; persist its combined change only once.
  function adjustStock(item, variantName, delta) {
    const variant = item.variants?.find(v => v.name === variantName);
    if (item.variants ? !variant : variantName != null) fail(409, "商品规格有变化，请刷新后重新选择");
    if (item.stock + delta < 0 || (variant && variant.stock + delta < 0)) fail(409, "所选商品或规格库存不足");
    if (variant) variant.stock += delta;
    item.stock += delta;
    return variant?.points ?? item.points;
  }

  async function persistStock(client, item) {
    await client.query(`UPDATE mini_points_shop_items SET stock=$3, variants=$4, revision=revision+1
      WHERE state_id=$1 AND id=$2`, [stateId, item.id, item.stock, item.variants ? JSON.stringify(item.variants) : null]);
  }

  async function checkout(client, request, memberInfo, points, wallet) {
    const { customerId, memberNo, bindingRevision } = memberInfo;
    // A committed basket always has contiguous slots starting at zero. Include
    // one extra to catch truncated replays, plus the legacy single-request key.
    const slots = Array.from({ length: request.lines.length + 1 }, (_, i) => request.mutationId + ":" + i);
    const candidates = [request.mutationId, ...slots];
    const keys = request.cart ? slots.slice(0, -1) : [request.mutationId];
    const { rows: prior } = await client.query(`SELECT * FROM mini_points_redemptions
      WHERE state_id=$1 AND mutation_id=ANY($2::text[])`, [stateId, candidates]);
    const result = (rows, points) => request.cart
      ? { redemptions: rows.map(redemption), points } : { redemption: redemption(rows[0]), points };
    if (prior.length) {
      const receipts = new Map(prior.map(row => [row.mutation_id, row]));
      const ordered = keys.map(key => receipts.get(key));
      if (prior.length !== keys.length ||
          !ordered.every((row, i) => samePurchase(row, request.lines[i], customerId, memberNo))) {
        fail(409, "兑换请求已变更，请刷新记录");
      }
      return result(ordered, points);
    }

    const ids = [...new Set(request.lines.map(line => line.itemId))];
    const { rows: locked } = await client.query(`SELECT id,name,points,revision,stock,voucher_amounts,variants
      FROM mini_points_shop_items WHERE state_id=$1 AND enabled AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
    [stateId, ids]);
    const byId = new Map(locked.map(item => [item.id, item]));
    let total = 0;
    const entries = request.lines.map((line, index) => {
      const item = byId.get(line.itemId);
      if (!item) fail(409, wallet ? "抵扣券暂未开放兑换" : "商品已下架，请刷新商城");
      if (!item.stock) fail(409, "商品已兑完");
      if (item.revision !== line.revision) fail(409, "商品信息或库存已更新，请重新确认");
      const { voucherAmount: amount, variantName, quantity } = line;
      if (item.voucher_amounts ? !item.voucher_amounts.includes(amount) : amount !== undefined) {
        fail(409, "请刷新后重新选择商品或抵扣券面额");
      }
      const unitPrice = adjustStock(item, variantName, -quantity);
      const cost = quantity * (amount ? amount * POINTS_PER_YUAN : unitPrice);
      total += cost;
      const option = amount ? amount + " 元" : variantName;
      const name = item.name + (option ? " · " + option : "") + (quantity > 1 ? " × " + quantity : "");
      return { id: randomUUID(), key: keys[index], itemId: item.id, name, revision: item.revision,
        cost, amount: amount ?? null, variant: variantName ?? null, quantity };
    });
    if (total > MAX_UNITS) fail(400, "单次兑换不能超过 100 万积分，请减少数量");
    if (points < total) fail(409, "可用积分不足，请刷新后查看");

    // Physical SKUs remain individually fulfillable. Each voucher is issued now.
    // A failed line, write or COMMIT rolls back the entire reservation and ledger.
    for (const item of locked) await persistStock(client, item);
    const { rows: receipts } = await client.query(`INSERT INTO mini_points_redemptions
      (state_id,id,mutation_id,customer_id,member_no,item_id,item_name,item_revision,points,binding_revision,
       voucher_amount,variant_name,quantity,status,completed_at,handled_by)
      SELECT $1,x.id,x.key,$2,$3,x."itemId",x.name,x.revision,x.cost,$4,x.amount,x.variant,x.quantity,
        CASE WHEN x.amount IS NOT NULL THEN 'fulfilled' ELSE 'pending' END,
        CASE WHEN x.amount IS NOT NULL THEN clock_timestamp() END,
        CASE WHEN x.amount IS NOT NULL THEN '系统自动发放' END
      FROM jsonb_to_recordset($5::jsonb) AS x(id uuid,key text,"itemId" uuid,name text,revision int,
        cost int,amount int,variant text,quantity int) RETURNING *`,
    [stateId, customerId, memberNo, bindingRevision, JSON.stringify(entries)]);
    const byKey = new Map(receipts.map(row => [row.mutation_id, row]));
    return result(keys.map(key => byKey.get(key)), points - total);
  }

  async function customer(current, body, wallet = false, catalog = false, voucherCheckout = false) {
    const request = body === null ? null : normalizeCheckout(body, wallet, voucherCheckout);
    return transaction({ write: Boolean(request), staff: false }, async (client, state) => {
      const memberInfo = await member(client, state, current);
      const { customerId, memberNo, bindingKey } = memberInfo;
      if (request && (request.memberNo !== memberNo || request.bindingKey !== bindingKey)) {
        fail(409, "会员账号或绑定已变化，请刷新后重新确认");
      }
      const { points } = (await readPoints(client, [customerId])).get(customerId);
      if (!request) {
        // Never truncate a customer's unspent vouchers. A relink moves access
        // to the new archive, never the points or vouchers of the old one.
        const { rows } = wallet ? await client.query(`SELECT r.*,u.used_at,u.order_no
          FROM mini_points_redemptions r LEFT JOIN mini_voucher_usages u
            ON u.state_id=r.state_id AND u.redemption_id=r.id AND u.released_at IS NULL
          WHERE r.state_id=$1 AND r.customer_id=$2 AND r.voucher_amount IS NOT NULL
            AND (r.member_no=$3 OR (r.status='fulfilled' AND u.used_at IS NULL))
          ORDER BY r.created_at DESC, r.id`, [stateId, customerId, memberNo])
          : await client.query(`SELECT * FROM mini_points_redemptions
          WHERE state_id=$1 AND customer_id=$2 AND member_no=$3
            AND (voucher_amount IS NULL OR ($4 AND mutation_id LIKE '%:%' AND status='fulfilled'))
          ORDER BY created_at DESC, id LIMIT 100`, [stateId, customerId, memberNo, voucherCheckout]);
        return { points, memberNo, bindingKey, ...(wallet ? {} : { cartLimit: CART_LIMIT }), items: await items(client, false, wallet, catalog),
          redemptions: rows.map(r => r.member_no === memberNo ? { ...redemption(r), mutationId: r.mutation_id }
            : { ...redemption(r), note: "" }) };
      }
      return checkout(client, request, memberInfo, points, wallet);
    });
  }

  // Re-evaluate pending redemptions both before staff arrange delivery and
  // under the write lock at fulfillment. A cancellation remains possible.
  async function fulfillmentBlocks(client, state, records) {
    const pending = records.filter(r => r.status === "pending");
    const reasons = new Map();
    if (!pending.length) return reasons;
    const ids = [...new Set(pending.map(r => r.customer_id))];
    const { rows } = await client.query(`SELECT m.customer_id, 'MF' || m.member_serial::text AS member_no,
        COALESCE(extract(epoch FROM m.reviewed_at)::text, '') AS binding_revision
      FROM mini_memberships m JOIN mini_customers c ON c.id=m.mini_customer_id
      WHERE m.state_id=$1 AND c.app_id=$2 AND m.status='active' AND m.customer_id=ANY($3::text[])
      FOR SHARE OF m,c`, [stateId, appId, ids]);
    const links = new Map(rows.map(m => [m.customer_id, m]));
    const archives = new Map();
    for (const customer of state.customers ?? []) {
      const id = String(customer?.id ?? "").trim();
      archives.set(id, !archives.has(id) && customer?.id === id);
    }
    const balances = await readPoints(client, ids, { includeShortfall: true });
    for (const r of pending) {
      const link = links.get(r.customer_id);
      if (!archives.get(r.customer_id)) reasons.set(r.id, "客户档案异常，请核实后发放");
      else if (!appId || link?.member_no !== r.member_no || link.binding_revision !== r.binding_revision) {
        reasons.set(r.id, "会员绑定已变化，不能发放。请核实后取消兑换，积分退回原客户档案。");
      } else if (balances.get(r.customer_id).shortfall) {
        reasons.set(r.id, "积分已不足，请先核对退款或报损情况，必要时取消兑换。");
      }
    }
    return reasons;
  }

  async function review(client, state, id, body, actor, wallet) {
    fields(body, ["action", "note"]);
    if (!["fulfilled", "cancelled"].includes(body.action)) fail(400, "请选择发放或取消");
    const note = string(body.note, 200, "备注", body.action === "cancelled");
    const { rows: [row] } = await client.query(`SELECT * FROM mini_points_redemptions
      WHERE state_id=$1 AND id=$2 FOR UPDATE`, [stateId, id]);
    if (!row || (row.voucher_amount != null) !== wallet) fail(404, "找不到兑换记录");
    if (row.status !== "pending") {
      if (row.status === body.action && row.handled_by_id === String(actor.id) && row.note === note) return;
      fail(409, "兑换已处理，请刷新记录");
    }
    if (body.action === "fulfilled") {
      const reason = (await fulfillmentBlocks(client, state, [row])).get(id);
      if (reason) fail(409, reason);
    } else {
      const { rows: [item] } = await client.query(`SELECT id,stock,variants FROM mini_points_shop_items
        WHERE state_id=$1 AND id=$2 FOR UPDATE`, [stateId, row.item_id]);
      adjustStock(item, row.variant_name, row.quantity);
      await persistStock(client, item);
    }
    await client.query(`UPDATE mini_points_redemptions
      SET status=$3,completed_at=clock_timestamp(),handled_by=$4,handled_by_id=$5,note=$6
      WHERE state_id=$1 AND id=$2`,
    [stateId, id, body.action, actor.name || actor.username, String(actor.id), note]);
  }

  async function list(client, state, canManage, wallet, actor, version) {
    const catalog = version === "catalog-v2" || version === "catalog-v3";
    const shopReceipts = !wallet && version === "catalog-v3";
    const sites = wallet && (canManage || ["create", "update", "delete"].some(action => hasPermission(actor, "orders", action)))
      ? visibleSiteIdsForAccount(actor, state) : [];
    const { rows } = await client.query(`SELECT r.*,u.used_at,
        CASE WHEN u.site_id=ANY($3::text[]) THEN u.order_no ELSE '' END AS order_no FROM (
        (SELECT * FROM mini_points_redemptions WHERE state_id=$1 AND (voucher_amount IS NOT NULL)=$2 AND status='pending')
        UNION ALL (SELECT * FROM mini_points_redemptions WHERE state_id=$1 AND status<>'pending'
          AND ((voucher_amount IS NOT NULL)=$2 OR ($4 AND status='fulfilled' AND mutation_id LIKE '%:%'))
          ORDER BY completed_at DESC LIMIT 200)
      ) r LEFT JOIN mini_voucher_usages u ON $2 AND u.state_id=r.state_id AND u.redemption_id=r.id AND u.released_at IS NULL
      ORDER BY (r.status='pending') DESC,COALESCE(r.completed_at,r.created_at) DESC,r.id`, [stateId, wallet, sites, shopReceipts]);
    const names = new Map();
    const blocks = await fulfillmentBlocks(client, state, rows);
    for (const c of state.customers ?? []) if (c?.id) names.set(c.id, names.has(c.id) ? "" : c.name);
    return { items: await items(client, true, wallet, catalog), canManage,
      redemptions: rows.map(r => ({
        ...redemption(r), memberNo: r.member_no, customerId: r.customer_id,
        customerName: names.get(r.customer_id) || "", handledBy: r.handled_by ?? "", blockReason: blocks.get(r.id) || "",
      })) };
  }

  async function image(client, key, staff) {
    if (!valid(uuid, key)) fail(404, "图片不存在");
    const { rows: [row] } = await client.query(`SELECT image_data FROM mini_points_shop_items
      WHERE state_id=$1 AND image_id=$2 AND ($3 OR enabled)
      UNION ALL SELECT g.image_data FROM mini_points_shop_gallery g
        JOIN mini_points_shop_items i ON i.state_id=g.state_id AND i.id=g.item_id
        WHERE g.state_id=$1 AND g.image_id=$2 AND ($3 OR i.enabled) LIMIT 1`, [stateId, key, staff]);
    if (!row) fail(404, "图片不存在");
    return row.image_data;
  }

  // Public images are limited to currently listed items. Staff previews use a
  // separate authenticated route. No arbitrary paths or third-party URLs.
  async function handle(req, res, url, staff) {
    const path = url.pathname;
    const wallet = staff && (path === walletPath || path.startsWith(walletPath + "/"));
    const prefix = wallet ? walletPath : staff ? staffPath : miniPath;
    const picture = !wallet && path.startsWith(prefix + "/images/");
    if (staff ? path !== prefix && !path.startsWith(prefix + "/") : !picture) return false;
    const reply = (status, data) => sendJson(req, res, status, data, { "Cache-Control": "no-store, private" });
    try {
      const saveItem = path === prefix + "/items" && req.method === "POST";
      const decision = req.method === "POST" && /^\/redemptions\/([^/]+)\/review$/.exec(path.slice(prefix.length));
      if (url.search || !(req.method === "GET" && (picture || path === prefix) ||
        saveItem || (decision && valid(uuid, decision[1])))) fail(404, "接口不存在");
      const authorize = actor => {
        const admin = actor?.accessRole === "admin";
        if (!admin && (!actor || saveItem || !hasPermission(actor, "customers", "update"))) fail(403, "无权进行此操作");
        return admin;
      };
      let result;
      if (!staff) {
        if (!appId) fail(404, "图片不存在");
        await ensure();
        result = await image(pool, path.slice(prefix.length + "/images/".length), false);
      } else {
        authorize(req.auth?.account);
        const input = saveItem ? normalizeShopItem(await readJson(req, MAX_ITEM_BODY)) : decision ? await readJson(req, 2048) : null;
        if (saveItem && !!input.voucherAmounts !== wallet) fail(409, "请在对应的商城或券包中管理");
        result = await transaction({ write: Boolean(input), staff: true }, async (client, state) => {
          refreshAuth(req, state);
          const actor = req.auth.account;
          const admin = authorize(actor);
          if (picture) return image(client, path.slice(prefix.length + "/images/".length), true);
          if (!input) return list(client, state, admin, wallet, actor, req.headers["x-fishroom-shop"]);
          if (saveItem) await save(client, input, actor);
          else await review(client, state, decision[1], input, actor, wallet);
          return {};
        });
      }
      if (picture) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": result.length,
          "X-Content-Type-Options": "nosniff", "Cache-Control": staff ? "private, no-store" : "public, max-age=300" });
        res.end(result);
      } else reply(200, { ok: true, ...result });
    } catch (error) {
      const expected = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500;
      if (!expected) console.error("[points-shop]", error.code || error.name);
      reply(expected ? error.statusCode : 503, { ok: false, error: expected ? error.message : wallet ? "券包暂不可用，请稍后重试" : "积分商城暂不可用，请稍后重试" });
    }
    return true;
  }

  // All paid member services must lock the same account boundary as checkout.
  const accounts = { stateId, transaction, member, readPoints };
  return { customer, handle, accounts, activity: createPointActivity(accounts) };
}
