// A single immutable network baseline per active account, separate from the
// editable store. No localStorage, service worker, or cross-account reuse.
export interface SliceBaseline {
  owner: string;
  query: string;
  token: string;
  data: Record<string, any>;
}

type BlockReply = {
  base: string;
  token: string;
  same: string[];
  arrays: Record<string, { length: number; parts: [number, unknown[]][] }>;
};

export function sliceBaselineForRequest(snapshot: SliceBaseline | null, owner: string, query: string) {
  return snapshot?.owner === owner && snapshot.query === query ? snapshot : null;
}

export function restoreSliceBlocks(reply: { data?: Record<string, any>; blocks?: BlockReply }, before: SliceBaseline | null) {
  if (!reply?.data || typeof reply.data !== "object" || Array.isArray(reply.data)) return null;
  if (reply.blocks === undefined) return reply.data;
  if (!reply.blocks || typeof reply.blocks !== "object") return null;
  const { base, same, arrays, token } = reply.blocks;
  if (typeof token !== "string" || !/^[a-zA-Z0-9_-]{32}$/.test(token) || typeof base !== "string" ||
      !Array.isArray(same) || !arrays || typeof arrays !== "object" || Array.isArray(arrays)) return null;
  const data = { ...reply.data };
  const previous = before && base && before.token === base ? before.data : null;
  if (base && !previous) return null;
  for (const key of same) {
    if (!previous || typeof key !== "string" || !Object.hasOwn(previous, key) || Object.hasOwn(data, key)) return null;
    data[key] = previous[key];
  }
  for (const [key, change] of Object.entries(arrays)) {
    if (!previous || !Object.hasOwn(previous, key) || !Array.isArray(previous[key]) || Object.hasOwn(data, key) || !change) return null;
    const { length, parts } = change;
    if (!Number.isSafeInteger(length) || length < 0 || !Array.isArray(parts)) return null;
    const next = previous[key].slice(0, length);
    let end = 0;
    for (const part of parts) {
      if (!Array.isArray(part) || part.length !== 2) return null;
      const [start, records] = part;
      if (!Number.isSafeInteger(start) || start < end || start > next.length || !Array.isArray(records) ||
          !records.length || start + records.length > length) return null;
      end = start + records.length;
      for (const [i, record] of records.entries()) next[start + i] = record;
    }
    if (next.length !== length) return null;
    data[key] = next;
  }
  return data;
}
