// Only compare complete contact identifiers. A shared delivery address,
// similar nickname or the last digits of a phone are not proof of identity.
function text(input) {
  return (typeof input === "string" || typeof input === "number")
    ? String(input).normalize("NFKC").trim().toLowerCase() : "";
}

export function mobileKey(value, allowLegacyPrefix = true) {
  const number = text(value).replace(/[ ()-]/g, "");
  const local = number.replace(/^(?:\+86|0086)/, "");
  if (/^1[3-9]\d{9}$/.test(local)) return local;
  if (allowLegacyPrefix && /^861[3-9]\d{9}$/.test(number)) return number.slice(2);
  return /^\+(?!86)[1-9]\d{6,14}$/.test(number) ? number : "";
}

function wechatKey(value) {
  const id = text(value);
  return /^[a-z0-9_-]{1,64}$/.test(id) && /[a-z0-9]/.test(id) ? id : "";
}

// Build once per request against the same locked state as the pending list.
// Ambiguous or malformed customer IDs cannot be selected safely.
export function createApplicationMatcher(customers) {
  const unique = new Map();
  for (const customer of customers) {
    const id = customer?.id;
    if (typeof id !== "string" || !id.trim()) continue;
    unique.set(id.trim(), unique.has(id.trim()) || id !== id.trim() ? null : customer);
  }
  const byPhone = new Map();
  const byWechat = new Map();
  function add(index, key, customer) {
    if (!key) return;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(customer);
  }
  for (const customer of unique.values()) {
    if (!customer) continue;
    add(byPhone, mobileKey(customer.phone), customer);
    add(byWechat, wechatKey(customer.wechat), customer);
  }

  return (application) => {
    const phone = mobileKey(application.phone);
    const wechat = wechatKey(application.wechat);
    const candidates = new Set([
      ...(byPhone.get(phone) ?? []),
      ...(byWechat.get(wechat) ?? []),
    ]);
    const matches = [];
    for (const customer of candidates) {
      const fields = [];
      if (phone && phone === mobileKey(customer.phone)) fields.push("phone");
      if (wechat && wechat === wechatKey(customer.wechat)) fields.push("wechat");
      const contactCount = fields.length;
      if (text(application.name) && text(application.name) === text(customer.name)) fields.push("name");
      if (text(application.address) && text(application.address) === text(customer.address)) fields.push("address");
      matches.push({ customerId: customer.id, fields, contactCount });
    }
    return matches.sort((a, b) => b.contactCount - a.contactCount || b.fields.length - a.fields.length)
      .map(({ customerId, fields }) => ({ customerId, fields }));
  };
}
