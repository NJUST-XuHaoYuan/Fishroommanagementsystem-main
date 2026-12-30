import { randomBytes } from "node:crypto";

// One immutable issue snapshot per physical handover, outside the hot app_state
// document. The original per-fish transfer remains the authority for movement.
// Only events for that exact transfer cycle advance its entry on the slip.
export const TRANSFER_SLIP_SCHEMA = `
CREATE TABLE IF NOT EXISTS app_stock_transfer_slips (
  state_id text NOT NULL,
  slip_no text NOT NULL,
  issued_at timestamptz NOT NULL,
  issued_by text NOT NULL,
  issuer_name text NOT NULL,
  source_ids text[] NOT NULL,
  planned_site_id text NOT NULL,
  planned_site_name text NOT NULL,
  notes text NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
  outcomes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(outcomes) = 'object'),
  PRIMARY KEY (state_id, slip_no)
);
CREATE INDEX IF NOT EXISTS app_stock_transfer_slips_time ON app_stock_transfer_slips(state_id,issued_at DESC,slip_no DESC);
CREATE TABLE IF NOT EXISTS app_stock_transfer_photos (
  state_id text NOT NULL,
  id text NOT NULL,
  uploader_id text NOT NULL,
  uploaded_by text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  bytes integer NOT NULL CHECK (bytes > 0),
  fingerprint text NOT NULL,
  slip_no text,
  position integer,
  PRIMARY KEY (state_id,id),
  FOREIGN KEY (state_id,slip_no) REFERENCES app_stock_transfer_slips(state_id,slip_no),
  CHECK ((slip_no IS NULL AND position IS NULL) OR (slip_no IS NOT NULL AND position IS NOT NULL AND position BETWEEN 1 AND 12)),
  UNIQUE(state_id,slip_no,position),
  CONSTRAINT app_stock_transfer_photo_content UNIQUE(state_id,slip_no,fingerprint)
);
CREATE INDEX IF NOT EXISTS app_stock_transfer_photos_pending ON app_stock_transfer_photos(state_id,uploaded_at) WHERE slip_no IS NULL;
`;

const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];
const bad = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, code: "TRANSFER_SLIP_INVALID" }); };
export const MAX_TRANSFER_PHOTOS = 12;
export const photoIdValid = id => typeof id === "string" && /^tphoto_[a-f0-9]{32}$/.test(id);
export const newPhotoId = () => "tphoto_" + randomBytes(16).toString("hex");
export function newTransferSlipNo(day) {
  return "YC-" + day.slice(0,10).replaceAll("-","") + "-" + randomBytes(5).toString("hex").toUpperCase();
}
export function assertSlipNo(value) {
  if (typeof value !== "string" || !/^YC-\d{8}-[A-F0-9]{10}$/.test(value)) bad("移缸单号不正确");
  return value;
}
export function transferPhotoIds(value) {
  if (!Array.isArray(value) || value.length > MAX_TRANSFER_PHOTOS || !value.every(photoIdValid) || new Set(value).size !== value.length) {
    bad("请核对出库照片，最多 12 张且不能重复");
  }
  return value;
}

export function transferDestination(sites, id = "") {
  if (!id) bad("请选择目的场地，若未显示选项请刷新页面后重试");
  const found = sites.filter(site => site.id === id);
  if (found.length !== 1 || !text(found[0].name)) bad("目的场地已变化，请重新选择",409);
  return { plannedSiteId: id, plannedSiteName: text(found[0].name) };
}

// Recompute the scope from the locked source tanks instead of trusting a
// client flag. A same-site move must never be used for a cross-site receipt.
export function transferIssueScope(sites, change, sources) {
  const destination = transferDestination(sites, change.plannedSiteId);
  const ids = transferPhotoIds(change.transferPhotoIds ?? []);
  const crossing = new Set([...sources].filter(id => id !== destination.plannedSiteId));
  if (crossing.size > 1) bad("不同发出场地请分开签发，分别核对出库照片");
  if (crossing.size && ids.length < 2) bad("跨场地移缸请至少上传 2 张不同的出库照片，最多 12 张");
  if (!crossing.size && ids.length) bad("同场地移缸不生成出库单，请核对目的场地");
  return { destination, crossSite: crossing.size > 0 };
}

export function issueSnapshot(moving, transfers, sites, products) {
  const names = new Map(sites.map(site => [text(site.id), text(site.name)]));
  const catalog = new Map(list(products).map(p => [text(p.id), p]));
  if (!moving.length || new Set(moving.map(item => text(item.id))).size !== moving.length) bad("移缸鱼只重复或缺失",409);
  return moving.map(stock => {
    const id = text(stock.id), transfer = transfers.get(id);
    const product = catalog.get(text(stock.productId));
    if (!id || !transfer?.id || !transfer.fromSiteId || !transfer.fromTankName) bad("移缸来源信息不完整",409);
    return { stockItemId: id, transferId: transfer.id, code: text(stock.code),
      productId: text(stock.productId), productName: text(product?.name) || "未命名商品",
      size: text(product?.size), origin: text(product?.origin),
      fromSiteId: transfer.fromSiteId, fromSiteName: names.get(transfer.fromSiteId) || transfer.fromSiteId,
      fromSubTankId: transfer.fromSubTankId, fromTankName: transfer.fromTankName };
  });
}

export async function insertTransferSlip(client, stateId, { slipNo, issuedAt, operator, issuerName, destination, notes, items, photoIds, uploaderId }) {
  if (!items.length || items.some(item => item.fromSiteId === destination.plannedSiteId) || transferPhotoIds(photoIds).length < 2) {
    bad("跨场地移缸的鱼只或出库照片不完整");
  }
  await client.query(`INSERT INTO app_stock_transfer_slips
    (state_id,slip_no,issued_at,issued_by,issuer_name,source_ids,planned_site_id,planned_site_name,notes,items)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
    [stateId,slipNo,issuedAt,operator,issuerName,[...new Set(items.map(item => item.fromSiteId))],
      destination.plannedSiteId,destination.plannedSiteName,notes,JSON.stringify(items)]);
  await bindTransferPhotos(client, stateId, slipNo, photoIds, uploaderId, []);
}

// Caller holds the parent row lock. The slip row is also locked during an
// append. Identical retries with previously committed IDs never consume slots.
export async function bindTransferPhotos(client, stateId, slipNo, photoIds, uploaderId, existing) {
  const ids = transferPhotoIds(photoIds);
  if (!ids.length || !uploaderId) bad("请先选择出库照片");
  const already = new Set(existing);
  const fresh = ids.filter(id => !already.has(id));
  if (!fresh.length) return;
  if (fresh.length + existing.length > MAX_TRANSFER_PHOTOS) bad("已有其他人补拍，本单最多 12 张，请刷新核对",409);
  const added = await client.query(`UPDATE app_stock_transfer_photos p SET slip_no=$2, position=$5::integer+t.n::integer
    FROM unnest($3::text[]) WITH ORDINALITY t(id,n)
    WHERE p.state_id=$1 AND p.id=t.id AND p.slip_no IS NULL AND p.uploader_id=$4
      AND p.uploaded_at > now() - interval '24 hours'`, [stateId,slipNo,fresh,uploaderId,existing.length]).catch(error => {
    if (error.constraint === "app_stock_transfer_photo_content") bad("出库照片重复，请移除重复照片后补拍");
    throw error;
  });
  if (added.rowCount !== fresh.length) bad("有照片已失效或已用于其他单据，请移除后重新上传",409);
}

export async function recordTransferOutcomes(client, stateId, rows) {
  const grouped = new Map();
  for (const { id, tankTransfer: t } of rows) {
    if (!t?.slipNo) continue; // Transfers issued before the feature retain their old flow.
    const outcome = t.status === "received"
      ? { status: "received", returned: t.fromSiteId === t.toSiteId, completedAt: t.receivedAt, completedBy: t.receivedBy,
          siteId: t.toSiteId, siteName: t.toSiteName, tankName: t.toTankName }
      : t.status === "dispatched"
      ? { status: "dispatched", completedAt: t.dispatchedAt, completedBy: t.dispatchedBy,
          siteId: t.dispatchSiteId, siteName: t.dispatchSiteName }
      : null;
    if (!outcome && t.status !== "in_transit") bad("移缸单状态异常",409);
    if (!grouped.has(t.slipNo)) grouped.set(t.slipNo, []);
    grouped.get(t.slipNo).push({ id: t.id, stock: id, outcome });
  }
  if (!grouped.size) return;
  const updates = [...grouped].map(([no,lines]) => ({ no, lines }));
  const changed = await client.query(`UPDATE app_stock_transfer_slips s SET outcomes =
      jsonb_strip_nulls(s.outcomes || (SELECT jsonb_object_agg(v->>'id', v->'outcome') FROM jsonb_array_elements(u.lines) v))
    FROM jsonb_to_recordset($2::jsonb) AS u(no text,lines jsonb)
    WHERE s.state_id=$1 AND s.slip_no=u.no AND NOT EXISTS (
      SELECT x->>'id', x->>'stock' FROM jsonb_array_elements(u.lines) x
      EXCEPT
      SELECT i->>'transferId', i->>'stockItemId' FROM jsonb_array_elements(s.items) i
    )`,[stateId,JSON.stringify(updates)]);
  if (changed.rowCount !== updates.length) bad("移缸出库单与当前鱼只不一致，请刷新核对",409);
}

const scope = `(s.source_ids && $2::text[] OR s.planned_site_id = ANY($2::text[]) OR EXISTS
  (SELECT 1 FROM jsonb_each(s.outcomes) e WHERE e.value->>'siteId' = ANY($2::text[])))`;
const columns = `s.slip_no AS "slipNo", s.issued_at AS "issuedAt", s.issuer_name AS "issuedBy",
  s.planned_site_name AS "plannedSiteName", s.notes, s.source_ids <@ $2::text[] AS "canAppend",
  ARRAY(SELECT DISTINCT i->>'fromSiteName' FROM jsonb_array_elements(s.items) i ORDER BY 1) AS "fromSiteNames",
  jsonb_array_length(s.items) AS total,
  totals.received, totals.returned, totals.dispatched,
  (SELECT count(*)::integer FROM app_stock_transfer_photos p WHERE p.state_id=s.state_id AND p.slip_no=s.slip_no) AS "photoCount"`;

const counts = `CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE e.value->>'status'='received' AND e.value->>'returned' IS DISTINCT FROM 'true')::integer AS received,
    count(*) FILTER (WHERE e.value->>'returned'='true')::integer AS returned,
    count(*) FILTER (WHERE e.value->>'status'='dispatched')::integer AS dispatched
  FROM jsonb_each(s.outcomes) e
) totals`;

export async function listTransferSlips(client, stateId, siteIds, search, offset) {
  const term = text(search);
  if (term.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) bad("请检查查询条件");
  const { rows } = await client.query(`SELECT ${columns} FROM app_stock_transfer_slips s ${counts}
    WHERE s.state_id=$1 AND ${scope} AND ($3::text='' OR strpos(lower(concat_ws(' ',s.slip_no,s.issuer_name,s.planned_site_name,s.notes)),lower($3))>0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(s.items) i WHERE
        strpos(lower(concat_ws(' ',i->>'productName',i->>'code',i->>'stockItemId',i->>'fromTankName',i->>'fromSiteName')),lower($3))>0))
    ORDER BY s.issued_at DESC, s.slip_no DESC LIMIT 31 OFFSET $4`,[stateId,siteIds,term,offset]);
  return { items: rows.slice(0,30), more: rows.length > 30 };
}

// Read only the identifier and access scope when a full slip is not needed.
export async function assertTransferPhotoAccess(client, stateId, siteIds, no, id) {
  if (!photoIdValid(id)) bad("出库照片不存在",404);
  const result = await client.query(`SELECT 1 FROM app_stock_transfer_slips s
    JOIN app_stock_transfer_photos p USING (state_id, slip_no)
    WHERE s.state_id=$1 AND ${scope} AND s.slip_no=$3 AND p.id=$4`,[stateId,siteIds,assertSlipNo(no),id]);
  if (!result.rowCount) bad("出库照片不存在",404);
}

export async function lockSlipForAppend(client, stateId, siteIds, no) {
  const { rows: [slip] } = await client.query(`SELECT s.source_ids <@ $2::text[] AS allowed
    FROM app_stock_transfer_slips s WHERE s.state_id=$1 AND ${scope} AND s.slip_no=$3 FOR UPDATE`,
    [stateId,siteIds,assertSlipNo(no)]);
  if (!slip) bad("移缸出库单不存在或不在当前场地权限内",404);
  if (!slip.allowed) bad("仅发出场地的工作人员可补拍",403);
  const { rows } = await client.query(`SELECT id FROM app_stock_transfer_photos
    WHERE state_id=$1 AND slip_no=$2 ORDER BY position`,[stateId,no]);
  return rows.map(row => row.id);
}

export async function readTransferSlip(client, stateId, siteIds, no) {
  const { rows: [slip] } = await client.query(`SELECT ${columns}, s.items, s.outcomes,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'by',p.uploaded_by,'at',p.uploaded_at) ORDER BY p.position)
      FROM app_stock_transfer_photos p WHERE p.state_id=s.state_id AND p.slip_no=s.slip_no),'[]') AS photos
    FROM app_stock_transfer_slips s ${counts} WHERE s.state_id=$1 AND ${scope} AND s.slip_no=$3`,[stateId,siteIds,assertSlipNo(no)]);
  if (!slip) bad("移缸出库单不存在或不在当前场地权限内",404);
  const { outcomes, items, ...meta } = slip;
  return { ...meta, items: items.map(item => ({ ...item, ...(outcomes[item.transferId] || {status:"in_transit"}) })) };
}

export function transferPdfEntry(slip) {
  const rows = new Map();
  for (const item of slip.items) {
    const result = item.status === "received" ? (item.returned ? "退回原缸 · " : "已签收 · ") + [item.siteName,item.tankName].filter(Boolean).join(" / ")
      : item.status === "dispatched" ? "在途直发 · " + item.siteName : "待签收";
    const location = item.fromSiteName + " / " + item.fromTankName;
    const key = JSON.stringify([item.fromSiteId,item.fromSubTankId,item.productId,item.size,item.origin,item.code ? item.transferId : "",result]);
    if (!rows.has(key)) rows.set(key, { productName:item.productName, size:item.size, origin:item.origin, fishCode:item.code,
      location:location + "\n" + result, quantity:0, notes:[] });
    rows.get(key).quantity += 1;
  }
  return { pickingSlip: { orderNo:slip.slipNo, id:slip.slipNo }, shipment: { status:"outbound" },
    transferInfo: { issuedBy:slip.issuedBy, issuedAt:slip.issuedAt instanceof Date ? slip.issuedAt.toISOString() : slip.issuedAt, from:slip.fromSiteNames.join("、"),
      total:slip.total, planned:slip.plannedSiteName, notes:slip.notes, photoCount:slip.photoCount, received:slip.received, returned:slip.returned, dispatched:slip.dispatched },
    rows:[...rows.values()], supplementNote:"按签发时原缸核对。实际去向以签收或直发记录为准。" };
}
