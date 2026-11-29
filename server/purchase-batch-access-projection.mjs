import { hasBatchReceived } from './purchase-batch-edit-rules.mjs';

// Return only batch IDs, never load customer/order/stock details into a batch slice.
export const BATCH_RECEIVED_IDS_SQL = `(SELECT COALESCE(jsonb_agg(DISTINCT batch_id), '[]'::jsonb) FROM (
  SELECT s->>'batchId' AS batch_id FROM jsonb_array_elements(COALESCE(data->'stock','[]'::jsonb)) s
  UNION ALL
  SELECT item->>'batchId' FROM jsonb_array_elements(COALESCE(data->'orders','[]'::jsonb)) o,
    LATERAL jsonb_array_elements(COALESCE(o->'items','[]'::jsonb)) item
  UNION ALL
  SELECT source->>'batchId' FROM jsonb_array_elements(COALESCE(data->'approvalRequests','[]'::jsonb)) r,
    LATERAL jsonb_array_elements(COALESCE(r->'stockDetails'->'items','[]'::jsonb)) item,
    LATERAL jsonb_array_elements(jsonb_build_array(item->'before',item->'after')) source
    WHERE r->>'status'='approved'
) received_evidence WHERE COALESCE(batch_id,'')<>'') AS batch_received_ids`;

export function batchEditLocksForResponse(rawState, visibleBatches, projectedIds = []) {
  const known = new Set(Array.isArray(projectedIds) ? projectedIds : []);
  return (Array.isArray(visibleBatches) ? visibleBatches : [])
    .filter(batch => known.has(batch.id) || hasBatchReceived(batch, rawState))
    .map(batch => batch.id);
}
