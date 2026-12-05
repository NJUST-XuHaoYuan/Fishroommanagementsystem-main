// The legacy status enum combines health and appetite. New clients may change
// these independently; keep the enum for every existing inventory/catalog reader.
export function stockFeeding(item = {}) {
  if (typeof item.feeding === "boolean" || item.feeding === null) return item.feeding;
  if (item.status === "feeding") return true;
  if (item.status === "healthy") return false;
  return null;
}

export function applyStockCondition(item = {}, { healthStatus, feeding } = {}) {
  const nextFeeding = feeding === undefined ? stockFeeding(item) : feeding;
  const sick = healthStatus === undefined ? item.status === "sick" : healthStatus === "sick";
  return { ...item, feeding: nextFeeding, status: sick ? "sick" : nextFeeding === true ? "feeding" : "healthy" };
}

export function preserveLegacyStockCondition(incoming = {}, existing = null) {
  if (!existing) {
    // A legacy creation has no distinct appetite history; do not invent one for sick fish.
    return applyStockCondition(incoming, { feeding: stockFeeding({ status: incoming.status }) });
  }
  if (incoming.status === existing.status || incoming.status === undefined) {
    // A full old-client stock form must not erase the independent appetite value.
    const { feeding: _untrustedFeeding, ...legacyFields } = incoming;
    return { ...legacyFields, status: existing.status, ...(Object.prototype.hasOwnProperty.call(existing, "feeding") ? { feeding: existing.feeding } : {}) };
  }
  if (["healthy", "feeding"].includes(incoming.status)) {
    return { ...incoming, feeding: incoming.status === "feeding" };
  }
  if (incoming.status === "sick") return { ...incoming, feeding: stockFeeding(existing) };
  return incoming;
}
