// The route reads the unique target's zero-based array position under FOR
// UPDATE. Replace or remove at that position instead of aggregating every
// record (including photos and videos) to change a single entry.
export function appendBioRecordsMutationSql({ action, recordIndex, record, bindValue } = {}) {
  if (typeof bindValue !== "function") throw new TypeError("bindValue must be a function");
  if (action === "create" || action === "saveDetails") {
    const recordParam = bindValue(JSON.stringify(record));
    return `COALESCE(parts."bioRecords", '[]'::jsonb) || jsonb_build_array(${recordParam}::jsonb)`;
  }
  if (action !== "delete" && action !== "updateTime") {
    throw new Error(`Unsupported bio-record SQL action: ${action || "missing"}`);
  }
  if (!Number.isSafeInteger(recordIndex) || recordIndex < 0) throw new Error("Missing locked bio-record position");
  const position = bindValue(recordIndex);
  if (action === "delete") return `parts."bioRecords" - ${position}::int`;
  const recordParam = bindValue(JSON.stringify(record));
  return `jsonb_set(parts."bioRecords", ARRAY[${position}::int::text], ${recordParam}::jsonb, false)`;
}
