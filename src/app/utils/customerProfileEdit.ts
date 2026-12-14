import type { Customer } from "../store";

export class CustomerProfileConflict extends Error {
  constructor() {
    super("客户资料已变化，请核对最新资料后重新编辑");
  }
}

export function customerDraft(customer: Customer): Customer {
  return {
    id: customer.id,
    name: String(customer.name ?? "").trim(),
    customerType: customer.customerType ?? "",
    addedDate: customer.addedDate ?? "",
    phone: String(customer.phone ?? "").trim(),
    wechat: String(customer.wechat ?? "").trim(),
    douyin: String(customer.douyin ?? "").trim(),
    source: String(customer.source ?? "").trim(),
    address: String(customer.address ?? "").trim(),
    notes: String(customer.notes ?? "").trim(),
  };
}

// The store can refresh while a dialog is open. Compare to the original draft,
// but apply only the operator's edits to the newest copy of the customer.
export function mergeCustomerEdit(customers: Customer[], snapshot: Customer | null, input: Customer): Customer {
  const matches = customers.filter(customer => customer.id === input.id);
  if (!input.id || snapshot?.id !== input.id || matches.length !== 1) throw new CustomerProfileConflict();
  const current = matches[0];
  const original = customerDraft(snapshot);
  const latest = customerDraft(current);
  const changes = Object.entries(customerDraft(input)).filter(([field, value]) => {
    const key = field as keyof Customer;
    if (key === "id" || original[key] === value || latest[key] === value) return false;
    if (latest[key] !== original[key]) throw new CustomerProfileConflict();
    return true;
  });
  return { ...current, ...Object.fromEntries(changes) };
}
