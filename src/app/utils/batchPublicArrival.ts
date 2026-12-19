import type { PurchaseBatch } from "../store";
import { normalizePublicArrivalDate } from "../../../server/batch-public-arrival.mjs";

export type ArrivalTarget = { scope: "species" | "product" | "fish"; id: string };

export function batchPublicArrivalSavePayload(batch: PurchaseBatch, siteId: string, publicArrivalDate: string, clientMutationId: string, target?: ArrivalTarget) {
  return {
    siteId, batchId: batch.id,
    expectedRevision: batch.costingRevision ?? 0,
    expectedReceivingRevision: Number(batch.receiving?.revision || 0),
    clientMutationId, mode: "publicArrivalDate" as const,
    ...(target && { target: { scope: target.scope, id: target.id } }),
    batch: { publicArrivalDate: normalizePublicArrivalDate(publicArrivalDate) },
  };
}
