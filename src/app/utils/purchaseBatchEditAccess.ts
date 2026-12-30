import type { PurchaseBatch, Store } from "../store";
import { hasBatchReceived as receivedFromEvidence } from "../../../server/purchase-batch-edit-rules.mjs";

/** The server marker also covers removed historical fish absent from the loaded stock slice. */
export function hasBatchReceived(
  batch: PurchaseBatch & { receivedEditAdminOnly?: boolean },
  state: Partial<Pick<Store, "stock" | "orders">> & { batchEditLocks?: string[]; approvalRequests?: unknown[] } = {},
): boolean {
  return Boolean(state.batchEditLocks?.includes(batch.id)) || receivedFromEvidence(batch, state);
}
