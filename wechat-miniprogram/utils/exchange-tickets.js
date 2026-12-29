const validId = value => typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
// Keep independent retry keys when exchanges for several products lose their responses.
// A relink must never adopt the previous archive's requests.
function readTickets(key) {
  try {
    const tickets = wx.getStorageSync(key);
    if (Array.isArray(tickets)) return tickets.filter(ticket => ticket && validId(ticket.itemId)
      && integer(ticket.revision) && ticket.revision > 0 && /^[a-z0-9-]{24,64}$/i.test(ticket.mutationId));
  } catch (_) {}
  return [];
}

function clearTicket(key, ticket) {
  const remaining = readTickets(key).filter(t => t.mutationId !== ticket.mutationId);
  try {
    if (remaining.length) wx.setStorageSync(key, remaining);
    else wx.removeStorageSync(key);
  } catch (_) {}
}

function newMutationId() {
  const random = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return Date.now().toString(36) + "-" + random() + random() + random();
}

function newTicket(item) {
  return {
    itemId: item.id, revision: item.revision, mutationId: newMutationId(),
    ...(item.voucherAmount ? { voucherAmount: item.voucherAmount } : {}),
    ...(item.variantName ? { variantName: item.variantName } : {}),
    ...(item.quantity > 1 ? { quantity: item.quantity } : {})
  };
}

// Keep the original storage key so an upgrade cannot lose an in-flight request.
// Wallet and shop only reconcile their own tickets.
function saveTicket(key, ticket) {
  wx.setStorageSync(key, [...readTickets(key).filter(t => t.itemId !== ticket.itemId), ticket]);
}
module.exports = { readTickets, newTicket, newMutationId, clearTicket, saveTicket, validId, integer };
