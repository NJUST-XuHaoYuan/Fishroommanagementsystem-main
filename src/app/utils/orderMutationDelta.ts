import type { Store } from "../store";

type OrderCollections = Pick<Store, "orders" | "stock" | "shipments">;
type RowDelta<T> = { removed: string[]; updates: Array<{ position: number; record: T }> };
export type OrderMutationDelta = { base: string; version: string } & {
  [K in keyof OrderCollections]: RowDelta<Store[K][number]>;
};

// Do not persist a revision in the store or copy it onto an arbitrary edited
// state. A partial fetch, local write or sign-out invalidates this baseline.
const versions = new WeakMap<Store, string>();

export function rememberOrderVersion(state: Store, version: unknown) {
  if (typeof version === "string" && /^\d+$/.test(version)) versions.set(state, version);
}

export function scopedOrderSnapshot(state: Store, visible: Store) {
  rememberOrderVersion(visible, versions.get(state));
  return visible;
}

export function orderSnapshotVersion(state?: Store) {
  return state && versions.get(state);
}

function mergeRows<T extends { id: string }>(items: T[], change: RowDelta<T>): T[] {
  if (!change.updates.length && !change.removed.length) return items;
  const toReplace = new Set([...change.removed, ...change.updates.map(({ record }) => record.id)]);
  const next = items.filter(row => !toReplace.has(row.id));
  for (const { position, record } of change.updates) next.splice(position, 0, record);
  return next;
}

export function mergeOrderDelta(current: Store, delta: OrderMutationDelta): OrderCollections | null {
  // A newer slice or a concurrent save must not be overwritten by an older
  // response. If a separate local change invalidated our version in flight,
  // patch only the returned IDs, and do not reuse the baseline afterwards.
  const version = versions.get(current);
  if (version && version !== delta.base && BigInt(version) >= BigInt(delta.version)) return null;
  return {
    orders: mergeRows(current.orders, delta.orders),
    shipments: mergeRows(current.shipments, delta.shipments),
    stock: mergeRows(current.stock, delta.stock),
  };
}

// Two clicks with the same starting revision may return in reverse order.
// A fallback can include orders + stock but no shipments. Preserve its newer
// rows while still accepting the other response's missing shipment.
const replyVersions = new WeakMap<object, string>();

export function protectOrderReply(current: Store, next: Store,
  reply: Partial<OrderCollections> & { inventoryProjection?: Store["inventoryProjection"]; orderDelta?: OrderMutationDelta; orderReplyVersion?: string }) {
  const version = reply.orderDelta?.version ?? reply.orderReplyVersion;
  if (!version || !/^\d+$/.test(version)) return next;
  const merged = { ...next };
  for (const key of ["orders", "stock", "shipments", "inventoryProjection"] as const) {
    if (!reply.orderDelta && !reply[key]) continue;
    const previous = current[key];
    const latest = (previous && replyVersions.get(previous)) ?? versions.get(current);
    if (latest && BigInt(latest) > BigInt(version)) {
      Object.assign(merged, { [key]: previous });
    } else if (merged[key] && merged[key] !== previous) {
      replyVersions.set(merged[key], version);
    }
  }
  return merged;
}
