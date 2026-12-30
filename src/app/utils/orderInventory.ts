import type { Store, TankGroup } from "../store";
import { getInventoryOutStockIds, isPhysicallyInTank } from "./inventory.ts";
import { normalizeSiteId, siteName, visibleSitesForUser } from "./sites.ts";

/** The order belongs to its selected site. Each fish can come from any site the operator can access. */
export function orderInventoryForUser(state: Store) {
  const allowed = new Set(state.user ? visibleSitesForUser(state.user, state).map(site => site.id) : []);
  const visible = (item: { siteId?: string }) => allowed.has(normalizeSiteId(item.siteId));
  const tankSites = new Map<string, string | undefined>();
  const ambiguousTanks = new Set<string>();
  for (const group of state.tankGroups) {
    for (const tank of group.subTanks) {
      if (tankSites.has(tank.id)) ambiguousTanks.add(tank.id);
      tankSites.set(tank.id, group.siteId);
    }
  }
  const stock = state.stock.filter(item => !ambiguousTanks.has(item.subTankId) &&
    allowed.has(normalizeSiteId(tankSites.get(item.subTankId) || item.siteId)));
  const stockIds = new Set(stock.map(item => item.id.trim()));
  // Other sites' orders and shipments stay outside the current view. Keep their outbound exclusions.
  const outStockIds = Array.from(getInventoryOutStockIds(state)).filter(id => stockIds.has(id));
  return {
    stock,
    tankGroups: state.tankGroups.filter(visible),
    batches: state.batches.filter(visible),
    bioRecords: state.bioRecords.filter(record => stockIds.has(record.stockItemId)),
    inventoryProjection: {
      outStockIds,
      outDateByStockId: Object.fromEntries(
        Object.entries(state.inventoryProjection?.outDateByStockId ?? {}).filter(([id]) => stockIds.has(id.trim()))
      ),
    },
  };
}

export function orderGroupLabel(state: Pick<Store, "sites">, group: TankGroup) {
  return `${siteName(state, group.siteId)} · ${group.name}`;
}

/** Look up location once per tank, including the site for duplicate tank names. */
export function indexOrderTanks(state: Pick<Store, "tankGroups" | "sites">) {
  return new Map(state.tankGroups.flatMap(group => {
    if (!group.siteId) return [];
    const groupLabel = orderGroupLabel(state, group);
    return group.subTanks.map(tank => [tank.id, {
      group, tank, groupLabel, name: `${groupLabel} / ${tank.name}`,
    }] as const);
  }));
}

// Build the picker once per inventory/selection change, not once per damaged
// fish. Each row still sees its own selection, never a different row's fish.
export function replacementInventory(
  stock: Store["stock"], tanks: ReturnType<typeof indexOrderTanks>, outIds: Set<string>, selected: Set<string>,
) {
  type Count = { id: string; name: string; count: number };
  const groups = new Map<string, Count & { tanks: Map<string, Count> }>();
  const byTank = new Map<string, Store["stock"]>();
  const reserved = new Map<string, { groupId: string; tankId: string }>();
  for (const fish of stock) {
    if (fish.sold || !isPhysicallyInTank(fish, outIds)) continue;
    const ctx = tanks.get(fish.subTankId);
    if (!ctx) continue;
    const groupId = ctx.group.id, tankId = ctx.tank.id;
    const group = groups.get(groupId) ?? { id:groupId, name:ctx.groupLabel, count:0, tanks:new Map<string,Count>() };
    const tank = group.tanks.get(tankId) ?? { id:tankId, name:ctx.tank.name, count:0 };
    if (selected.has(fish.id)) reserved.set(fish.id, { groupId, tankId });
    else { group.count++; tank.count++; }
    groups.set(groupId,group);
    group.tanks.set(tankId,tank);
    const rows = byTank.get(tankId) ?? [];
    rows.push(fish);
    byTank.set(tankId,rows);
  }
  const counts = (items: Iterable<Count>, own?: string) => Array.from(items, ({ id,name,count }) =>
    ({ id,name,count:count + Number(id === own) })).filter(item => item.count > 0);
  return {
    groups: (own: string) => counts(groups.values(),reserved.get(own)?.groupId),
    tanks: (groupId: string, own: string) => counts(groups.get(groupId)?.tanks.values() ?? [],reserved.get(own)?.tankId),
    fish: (tankId: string, own: string) => (byTank.get(tankId) ?? []).filter(fish => !selected.has(fish.id) || fish.id === own),
  };
}

/** Older text-only care records can have no photo array. */
export function latestOrderStockPhotos(records: Store["bioRecords"]) {
  const photos = new Map<string, { date: string; url: string }>();
  for (const record of records) {
    const url = Array.isArray(record.photos) ? record.photos.at(-1) : undefined;
    if (url && record.date >= (photos.get(record.stockItemId)?.date ?? "")) {
      photos.set(record.stockItemId, { date: record.date, url });
    }
  }
  return photos;
}
