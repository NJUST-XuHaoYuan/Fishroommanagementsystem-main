import { randomUUID } from "node:crypto";
import { stateProjection } from "./state-projection.mjs";

// The edit token belongs to the saved draft, not the whole database revision.
// A sale in another tab must not invalidate an unrelated unfinished stocktake.
export function checkInventoryDraftVersion(existing, id, expected, { legacy = false } = {}) {
  if (legacy && !existing?.version && (!id || existing?.id === id)) return;
  const current = existing ? existing.version || existing.updatedAt || existing.id : null;
  if (expected !== current || (id || "") !== (existing?.id || "")) {
    throw Object.assign(new Error("盘库草稿已被更新、清除或提交。请保留本页输入，重新打开核对最新进度。"), {
      statusCode: 409, code: "INVENTORY_ADJUSTMENT_DRAFT_CONFLICT",
    });
  }
}

export function versionInventoryDraft(draft) {
  return { ...draft, version: randomUUID() };
}

export async function readInventoryDraftState(client, stateId, { lock = false, input } = {}) {
  const keys = ["personnel", "sites", "inventoryAdjustmentDrafts"];
  if (input) keys.push("products", "batches", "tankGroups");
  const values = [stateId];
  let selection = "fields.*";
  if (Array.isArray(input?.removeStockIds) && input.removeStockIds.length) {
    if (input.removeStockIds.length > 5000) throw new Error("单张盘库草稿最多减少 5000 条库存");
    keys.push("stock");
    values.push(input.removeStockIds.map(id => String(id ?? "").trim()));
    // Only these fields are used to validate removals. Loading all stock and
    // its embedded media for one selected fish also prolongs the write lock.
    selection = `personnel, sites, "inventoryAdjustmentDrafts", products, batches, "tankGroups",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s->'id','siteId',s->'siteId','lost',s->'lost'))
        FROM jsonb_array_elements(fields.stock) s WHERE s->>'id' IN (SELECT unnest($2::text[]))), '[]'::jsonb) AS stock`;
  }
  const { rows } = await client.query(
    `SELECT ${selection} ${stateProjection(keys)}${lock ? " FOR UPDATE OF app_state" : ""}`, values);
  if (rows.length !== 1) throw new Error("无法读取盘库草稿，请刷新后重试");
  return rows[0];
}

// Call only after locking the main row and validating against that same snapshot.
export async function writeInventoryDrafts(client, stateId, inventoryAdjustmentDrafts) {
  const result = await client.query(
    "UPDATE app_state SET data = data || $2::jsonb, updated_at = now() WHERE id = $1 RETURNING revision::text AS version",
    [stateId, JSON.stringify({ inventoryAdjustmentDrafts })]);
  if (result.rowCount !== 1) throw new Error("盘库进度未保存，请刷新后重试");
}
