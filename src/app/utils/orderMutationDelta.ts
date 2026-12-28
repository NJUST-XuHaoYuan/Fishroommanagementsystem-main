import type { Store } from "../store";

type OrderCollections = Pick<Store, "orders" | "stock" | "shipments">;
type RowDelta<T> = { removed: string[]; updates: Array<{ position: number; record: T }> };
export type OrderMutationDelta = { base: string; version: string; partial?: boolean } & {
  [K in keyof OrderCollections]: RowDelta<Store[K][number]>;
};

// Do not persist a revision in the store or copy it onto an arbitrary edited
// state. A partial fetch, local write or sign-out invalidates this baseline.
const versions = new WeakMap<Store, string>();
// Each array has an optional complete baseline, plus only the IDs touched
// since that baseline. Keep removal markers until an authoritative refresh.
type ReplyClock = { full?: string; rows: Map<string, string>; latest: string };
const clocks = new WeakMap<object, ReplyClock>();
const isLater = (left: string | undefined, right: string) => Boolean(left && BigInt(left) > BigInt(right));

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

function mergeRows<T extends { id: string }>(items: T[], change: RowDelta<T>, version: string): T[] {
  const clock = clocks.get(items);
  if (isLater(clock?.full, version) || (!change.updates.length && !change.removed.length)) return items;
  const accept = (id: string) => !isLater(clock?.rows.get(id), version);
  const updates = change.updates.filter(({ record }) => accept(record.id));
  const toReplace = new Set([...change.removed.filter(accept), ...updates.map(({ record }) => record.id)]);
  if (!toReplace.size) return items;
  const next = items.filter(row => !toReplace.has(row.id));
  for (const { position, record } of updates) next.splice(position, 0, record);
  return next;
}

export function mergeOrderDelta(current: Store, delta: OrderMutationDelta): OrderCollections | null {
  // A newer slice or a concurrent save must not be overwritten by an older
  // response. If a separate local change invalidated our version in flight,
  // patch only the returned IDs, and do not reuse the baseline afterwards.
  const version = versions.get(current);
  if (!/^\d+$/.test(delta.version) || (version && version !== delta.base && BigInt(version) >= BigInt(delta.version))) return null;
  return {
    orders: mergeRows(current.orders, delta.orders, delta.version),
    shipments: mergeRows(current.shipments, delta.shipments, delta.version),
    stock: mergeRows(current.stock, delta.stock, delta.version),
  };
}

// Two clicks with the same starting revision may return in reverse order.
// A fallback can include orders + stock but no shipments. Preserve its newer
// rows while still accepting the other response's missing shipment.
export function protectOrderReply(current: Store, next: Store,
  reply: Partial<OrderCollections> & { inventoryProjection?: Store["inventoryProjection"]; orderDelta?: OrderMutationDelta; orderReplyVersion?: string }) {
  const version = reply.orderDelta?.version ?? reply.orderReplyVersion;
  if (!version || !/^\d+$/.test(version)) return next;
  const merged = { ...next };
  for (const key of ["orders", "stock", "shipments", "inventoryProjection"] as const) {
    if (!reply[key] && (!reply.orderDelta || key === "inventoryProjection")) continue;
    const previous = current[key];
    const clock = previous && clocks.get(previous);
    const full = versions.get(current) ?? clock?.full;
    const change = key === "inventoryProjection" ? undefined : reply.orderDelta?.[key];
    if (isLater(full, version) || (!change && isLater(clock?.latest, version))) {
      Object.assign(merged, { [key]: previous });
    } else if (change && merged[key] && merged[key] !== previous) {
      const rows = new Map(clock?.rows);
      for (const id of [...change.removed, ...change.updates.map(({ record }) => record.id)]) {
        if (!isLater(rows.get(id), version)) rows.set(id, version);
      }
      clocks.set(merged[key], { full, rows, latest: isLater(clock?.latest, version) ? clock!.latest : version });
    } else if (merged[key] && merged[key] !== previous) {
      clocks.set(merged[key], { full: version, rows: new Map(), latest: version });
    }
  }
  return merged;
}
