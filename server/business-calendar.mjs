// Fishroom calendar dates are China local days even on UTC servers and travelling devices.
// Preserve UTC instants (createdAt, updatedAt, etc.) in storage.
export function businessDate(now = Date.now()) {
  return new Date(Number(now) + 8 * 3_600_000).toISOString().slice(0, 10);
}
