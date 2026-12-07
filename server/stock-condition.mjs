// The legacy status enum combines health and appetite. New clients may change
// these independently; keep the enum for every existing inventory/catalog reader.
export function stockFeeding(item = {}) {
  if (typeof item.feeding === "boolean" || item.feeding === null) return item.feeding;
  if (item.status === "feeding") return true;
  if (item.status === "healthy") return false;
  return null;
}

export function stockFeedingType(item = {}) {
  return stockFeeding(item) === true && typeof item.feedingType === "string" ? item.feedingType.trim() : "";
}

export function normalizeStockFeedingType(value) {
  if (typeof value !== "string") throw new Error("开口类型请填写文字");
  const text = value.trim();
  if (text.length > 100) throw new Error("开口类型不能超过 100 个字符");
  return text;
}

export function applyStockCondition(item = {}, { healthStatus, feeding, feedingType } = {}) {
  const nextFeeding = feeding === undefined ? stockFeeding(item) : feeding;
  const sick = healthStatus === undefined ? item.status === "sick" : healthStatus === "sick";
  const nextType = nextFeeding === true
    ? feedingType === undefined ? stockFeedingType(item) : normalizeStockFeedingType(feedingType)
    : "";
  return {
    ...item,
    feeding: nextFeeding,
    feedingType: nextType,
    status: sick ? "sick" : nextFeeding === true ? "feeding" : "healthy",
  };
}

export function preserveLegacyStockCondition(incoming = {}, existing = null) {
  // Only the dedicated maintenance write accepts new feeding-type intent.
  // Legacy inventory forms often carry an omitted or stale full fish object.
  const { feedingType: _untrustedType, ...legacyIncoming } = incoming;
  if (!existing) {
    // A legacy creation has no distinct appetite history; do not invent one for sick fish.
    return applyStockCondition(legacyIncoming, { feeding: stockFeeding({ status: incoming.status }) });
  }
  if (incoming.status === existing.status || incoming.status === undefined) {
    // A full old-client stock form must not erase the independent appetite value.
    const { feeding: _untrustedFeeding, ...legacyFields } = legacyIncoming;
    return {
      ...legacyFields,
      status: existing.status,
      ...(Object.prototype.hasOwnProperty.call(existing, "feeding") ? { feeding: existing.feeding } : {}),
      ...(Object.prototype.hasOwnProperty.call(existing, "feedingType") ? { feedingType: stockFeedingType(existing) } : {}),
    };
  }
  if (["healthy", "feeding"].includes(incoming.status)) {
    return { ...legacyIncoming, feeding: incoming.status === "feeding", feedingType: incoming.status === "feeding" ? stockFeedingType(existing) : "" };
  }
  if (incoming.status === "sick") return { ...legacyIncoming, feeding: stockFeeding(existing), feedingType: stockFeedingType(existing) };
  return { ...legacyIncoming, ...(Object.prototype.hasOwnProperty.call(existing, "feedingType") ? { feedingType: stockFeedingType(existing) } : {}) };
}
