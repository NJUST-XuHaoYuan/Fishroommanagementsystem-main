// Care is a free-standing reminder. Invalid optional fields must never stop a
// sale, and no value here is a payment, a fee due or a fulfillment condition.
export function normalizeOrderCareMemo(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const care = {};
  const amount = value => typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value;
  if (input.fee === null || amount(input.fee)) care.fee = input.fee;
  const { expiresOn, replacementFees, used, note } = input;
  if (typeof expiresOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiresOn) &&
      Number.isFinite(Date.parse(expiresOn)) && new Date(expiresOn).toISOString().slice(0, 10) === expiresOn) {
    care.expiresOn = expiresOn;
  }
  if (Array.isArray(replacementFees)) care.replacementFees = replacementFees.slice(0, 3).map(value => amount(value) ? value : null);
  if (used === null || (Number.isSafeInteger(used) && used >= 0)) care.used = used;
  if (typeof note === "string" && note.trim()) care.note = [...note.trim()].slice(0, 1000).join("");
  return care;
}
