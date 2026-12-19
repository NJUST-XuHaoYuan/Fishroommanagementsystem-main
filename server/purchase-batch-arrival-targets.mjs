import { resolvePublicArrivalDate } from "./batch-public-arrival.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const join = parts => parts.filter(Boolean).join(" · ");
const names = { species: "品种", product: "商品", fish: "单鱼" };
const byId = rows => new Map(list(rows).map(row => [row.id, row]));
const invalid = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode, code: "BATCH_ARRIVAL_TARGET_INVALID" });
};

export function validateArrivalTarget(target) {
  if (!target || typeof target !== "object" || Array.isArray(target) ||
      Object.keys(target).some(key => !["scope", "id"].includes(key)) ||
      typeof target.scope !== "string" || !Object.hasOwn(names, target.scope) ||
      typeof target.id !== "string" || !target.id.trim() || target.id.trim() !== target.id ||
      target.id.length > 200 || Object.hasOwn(Object.prototype, target.id)) {
    invalid("请选择当前批次的品种、商品或单鱼");
  }
}

// The same batch membership check powers both the picker and the locked write.
// A product may be on the manifest before receiving. Legacy and stocktake fish
// need no receipt link. A transfer does not change the procurement batch.
export function arrivalTargets(batch, state) {
  const products = byId(state.products), species = byId(state.species);
  const overrides = batch.publicArrivalOverrides ?? {};
  const speciesRows = new Map(), productRows = new Map(), fishRows = new Map();
  const batchDate = resolvePublicArrivalDate(batch, {}, {});
  const batchRow = { id: batch.id, name: batch.batchNo, count: 0, preservedCount: 0,
    value: batch.publicArrivalDate || "", fallbackDate: batch.arrivalDate, fallbackScope: "actual" };
  const make = (scope, id, name, detail, parent) => ({
    id, name, detail, count: 0, preservedCount: 0,
    value: Object.hasOwn(overrides[scope] ?? {}, id) ? overrides[scope][id] : "",
    fallbackDate: parent.date, fallbackScope: parent.scope,
  });
  const tanks = new Map();
  for (const group of list(state.tankGroups)) {
    for (const tank of list(group.subTanks)) {
      tanks.set(tank.id, group.name === tank.name ? tank.name : [group.name, tank.name].filter(Boolean).join(" / "));
    }
  }
  function includeProduct(productId) {
    const product = products.get(productId);
    if (!product || productRows.has(productId)) return product;
    const kind = species.get(product.speciesId);
    if (product.speciesId && !speciesRows.has(product.speciesId)) {
      speciesRows.set(product.speciesId, make("species", product.speciesId, kind?.name || product.speciesId, "", batchDate));
    }
    const parent = resolvePublicArrivalDate(batch, {}, { speciesId: product.speciesId });
    productRows.set(productId, make("product", productId, product.name || productId,
      join([kind?.name !== product.name && kind?.name, product.size, product.origin]), parent));
    return product;
  }
  for (const line of list(batch.procurement?.lines)) includeProduct(line.productId);
  for (const item of list(state.stock)) {
    if (item.batchId !== batch.id || !item.id) continue;
    if (fishRows.has(item.id)) invalid("批次中有重复的库存编号，请先核对", 409);
    const product = includeProduct(item.productId);
    const parent = resolvePublicArrivalDate(batch, { productId: item.productId }, product || {});
    const productRow = productRows.get(item.productId);
    const speciesRow = speciesRows.get(product?.speciesId);
    const fish = make("fish", item.id, join([productRow?.name || item.productId || "未登记商品", text(item.code)]),
      join([productRow?.detail, tanks.get(item.subTankId), item.lost ? "已损耗" : item.sold ? "已售" : "", item.id]), parent);
    fishRows.set(item.id, fish);
    fish.count = 1;
    batchRow.count++;
    if (productRow) {
      productRow.count++;
      if (fish.value) productRow.preservedCount++;
    }
    if (speciesRow) {
      speciesRow.count++;
      if (fish.value || productRow?.value) speciesRow.preservedCount++;
    }
    if (fish.value || productRow?.value || speciesRow?.value) batchRow.preservedCount++;
  }
  return { batch: batchRow, species: [...speciesRows.values()], product: [...productRows.values()], fish: [...fishRows.values()] };
}

export function setScopedPublicArrival(batch, state, target, value) {
  const { scope, id } = target;
  const option = arrivalTargets(batch, state)[scope].find(row => row.id === id);
  if (!option) invalid("所选" + names[scope] + "不属于当前批次或已变更，请刷新后重试", 409);
  const overrides = { ...batch.publicArrivalOverrides };
  const group = { ...overrides[scope] };
  if (value) group[id] = value;
  else delete group[id];
  if (Object.keys(group).length) overrides[scope] = group;
  else delete overrides[scope];
  const describe = date => ({ value: date, effectiveDate: date || option.fallbackDate,
    source: date ? scope : option.fallbackScope });
  const change = { scope, id, name: option.name, before: describe(option.value), after: describe(value) };
  const label = names[scope] + "「" + option.name + " · " + id + "」";
  const detail = label + "小程序展示到货日期 " + change.before.effectiveDate + " → " + change.after.effectiveDate
    + (value ? "（单独设置）" : "（恢复跟随）");
  return { overrides, change, detail };
}
