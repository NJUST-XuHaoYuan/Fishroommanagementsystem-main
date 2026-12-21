import type { Store, TankGroup } from "../store";
import { getInventoryOutStockIds } from "./inventory.ts";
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
