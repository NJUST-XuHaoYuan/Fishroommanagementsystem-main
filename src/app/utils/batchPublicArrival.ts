import type { PurchaseBatch } from "../store";
import { normalizePublicArrivalDate } from "../../../server/batch-public-arrival.mjs";

export function batchPublicArrivalSavePayload(batch: PurchaseBatch, siteId: string, publicArrivalDate: string, clientMutationId: string) {
  return {
    siteId, batchId: batch.id,
    expectedRevision: batch.costingRevision ?? 0,
    expectedReceivingRevision: Number(batch.receiving?.revision || 0),
    clientMutationId, mode: "publicArrivalDate" as const,
    batch: { publicArrivalDate: normalizePublicArrivalDate(publicArrivalDate) },
  };
}
