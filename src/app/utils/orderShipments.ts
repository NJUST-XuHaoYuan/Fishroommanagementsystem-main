/** Build once per authorized shipment list. Preserve order, including split
 * shipments and preparation records; each existing rule filters its own set. */
export function groupOrderShipments<T extends { orderId: string }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.orderId);
    if (group) group.push(row);
    else groups.set(row.orderId, [row]);
  }
  return groups;
}
