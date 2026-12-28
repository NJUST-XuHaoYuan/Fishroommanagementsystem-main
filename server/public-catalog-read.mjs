import { stateProjection } from "./state-projection.mjs";
import { publicBatchArrivalsSql } from "./public-catalog-arrivals.mjs";
import { specimenHistorySql } from "./public-specimen-groups.mjs";

const columns = ["sites", "species", "speciesCategories", "speciesCategoryMajorMap", "publicCatalogPolicy",
  "products", "tankGroups", "stock", "orders", "shipments", "batches"];

// Keep every inventory ID including non-sellable duplicates; only strip details
// from definitely excluded rows. The normal global policy still determines
// eligibility, ranking, caps and the final site scope in JavaScript.
export const catalogCoreSql = `SELECT revision::text AS version, sites, species,
  "speciesCategories" AS species_categories, "speciesCategoryMajorMap" AS species_category_major_map,
  "publicCatalogPolicy" AS public_catalog_policy, products, "tankGroups" AS tank_groups,
  ${publicBatchArrivalsSql(true)} AS public_batch_arrivals,
  (SELECT json_agg(CASE WHEN item->'sold'='true'::jsonb OR item->'lost'='true'::jsonb OR item->>'status'='sick'
     THEN json_build_object('id',item->'id','sold',item->'sold','lost',item->'lost','status',item->'status')
     ELSE item::json END ORDER BY pos)
   FROM jsonb_array_elements(fields.stock) WITH ORDINALITY AS a(item,pos)) AS stock,
  (SELECT json_agg(json_build_object('id',o->'id','status',o->'status','items',o->'items'))
   FROM jsonb_array_elements(fields.orders) AS a(o)) AS orders,
  (SELECT json_agg(json_build_object('status',s->'status','orderId',s->'orderId','shipMethod',s->'shipMethod',
     'packingWorkflowVersion',s->'packingWorkflowVersion','itemStockIds',s->'itemStockIds'))
   FROM jsonb_array_elements(fields.shipments) AS a(s)) AS shipments
  ${stateProjection(columns)}`;

const trimChars = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

export function catalogMediaSql() {
  return `SELECT ${specimenHistorySql(true)} AS specimen_history_digests,
    COALESCE((SELECT json_agg(record ORDER BY position) FROM app_bio_records
       WHERE state_id=$1 AND record->'publicHidden' IS DISTINCT FROM 'true'::jsonb
         AND (CASE WHEN jsonb_typeof(record->'photos')='array' THEN jsonb_array_length(record->'photos') ELSE 0 END > 0
           OR CASE WHEN jsonb_typeof(record->'videos')='array' THEN jsonb_array_length(record->'videos') ELSE 0 END > 0)
         AND btrim(record->>'stockItemId',$3) = ANY($2::text[])
    ), '[]'::json) AS bio_records`;
}

// One MVCC snapshot spans inventory, visibility and media. No row locks and
// no mixing history from a newer revision into older eligibility decisions.
export async function readDetachedCatalog(pool, stateId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [core] } = await client.query(catalogCoreSql, [stateId]);
    if (!core?.version) throw new Error("Missing catalog state");
    const ids = (core.stock || []).filter(item => !item?.sold && !item?.lost && item?.status !== "sick")
      .map(item => String(item?.id ?? "")).filter(Boolean);
    if (ids.length) {
      const { rows: [history] } = await client.query(catalogMediaSql(), [stateId, ids, trimChars]);
      Object.assign(core, history);
    } else {
      core.specimen_history_digests = {};
      core.bio_records = [];
    }
    await client.query("COMMIT");
    return core;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Coalesce only in-flight work. Failed or completed reads are never reused.
// The limiter is acquired by the leader, not by every waiting Mini Program.
export function joinInFlight() {
  const pending = new Map();
  return (key, read) => {
    if (pending.has(key)) return pending.get(key);
    const flight = Promise.resolve().then(read).finally(() => pending.delete(key));
    pending.set(key, flight);
    return flight;
  };
}
