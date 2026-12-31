// Keep the normal management site list empty. A server which predates this
// scope must reject the login, even on rollback. An invalid scope stays locked.
export function isInventoryOnly(account) {
  return account != null && Object.hasOwn(account, "inventoryOnlySiteIds");
}

const text = value => typeof value === "string" ? value : "";
const rows = value => Array.isArray(value) ? value : [];
const price = value => Number.isFinite(value) ? value : 0;

// Construct a separate response by allow-list. Never serialize the state or a
// nested source record (including product costs, procurement or sold orders).
export function inventoryOnlyView(state, sites, visibleIds, shipped) {
  const allowed = new Set(visibleIds);
  const groups = rows(state.tankGroups);
  const owner = new Map();
  for (const group of groups) {
    for (const tank of rows(group?.subTanks)) {
      const key = text(tank?.id);
      if (key) owner.set(key, owner.has(key) ? null : group);
    }
  }
  const tankGroups = groups.filter(g => allowed.has(g?.siteId)).map(g => ({
    id: text(g.id), siteId: text(g.siteId), name: text(g.name), location: text(g.location),
    subTanks: rows(g.subTanks).filter(t => owner.get(t?.id) === g)
      .map(t => ({ id: t.id, name: text(t.name) })),
  }));
  const stock = [];
  for (const item of rows(state.stock)) {
    const group = owner.get(item?.subTankId);
    if (!group || !allowed.has(group.siteId) || !text(item.id) || item.lost ||
        item.tankTransfer?.status === "in_transit" || item.neverEnteredTank ||
        item.entryDisposition === "arrival_dead" || shipped.has(item.id.trim())) continue;
    stock.push({
      id: item.id, subTankId: item.subTankId, siteId: group.siteId, productId: text(item.productId),
      code: text(item.code), sold: Boolean(item.sold), inDate: text(item.inDate), basePrice: price(item.basePrice),
      status: ["healthy", "sick", "feeding"].includes(item.status) ? item.status : "unknown",
    });
  }
  const productIds = new Set(stock.map(item => item.productId).filter(Boolean));
  const products = rows(state.products).filter(p => productIds.has(p?.id)).map(p => ({
    id: p.id, name: text(p.name), speciesId: text(p.speciesId), size: text(p.size),
    origin: text(p.origin), imageUrl: text(p.imageUrl), defaultPrice: price(p.defaultPrice),
  }));
  const speciesIds = new Set(products.map(p => p.speciesId).filter(Boolean));
  const species = rows(state.species).filter(s => speciesIds.has(s?.id)).map(s => ({
    id: s.id, name: text(s.name), scientificName: text(s.scientificName),
    commonNames: rows(s.commonNames).map(text).filter(Boolean), imageUrl: text(s.imageUrl),
  }));
  return {
    sites: sites.filter(s => allowed.has(s.id)).map(s => ({ id: s.id, name: s.name })),
    tankGroups, stock, products, species,
  };
}
