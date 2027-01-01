import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { buildSpeciesStockGroups } from "../../src/app/utils/speciesStockGroups.ts";
import { getInventoryOutStockIds, isPhysicallyInTank } from "../../src/app/utils/inventory.ts";
import { indexOrderTanks, orderInventoryForUser, replacementInventory } from "../../src/app/utils/orderInventory.ts";
import { lossPricingSnapshot, planLossPriceUpdate } from "../../server/stock-loss-price.mjs";
import { healthyFishInventoryMetrics } from "../../server/dashboard-healthy-fish-value.mjs";
import { buildStockChangeSnapshot } from "../../server/stock-approval-rules.mjs";
import { syncProductStockPrices } from "../../server/stock-pricing.mjs";
import { calculatePurchaseBatchCosting } from "../../server/purchase-batch-costing.mjs";
import { normalizeDirectIntakeInput, planBatchDirectIntake } from "../../server/purchase-batch-direct-intake.mjs";
import { sortBatchesNewestFirst } from "../../src/app/utils/batchSorting.ts";
import { setScopedPublicArrival } from "../../server/purchase-batch-arrival-targets.mjs";
import { publicCatalogStockWithArrivalDates } from "../../server/public-catalog-arrivals.mjs";
import { selectPublicCatalogStock } from "../../server/public-catalog-policy.mjs";
import { publicCareText, publicStockNotes } from "../../server/public-care-text.mjs";

const species = [{ id: "sp", category: "刺尾鱼科", name: "蓝吊" }];
const products = [{ id: "p", speciesId: "sp", name: "蓝吊", defaultPrice: 100 }];
const time = "2026-10-03T09:00:00+08:00";
const byIndex = (n, make) => Array.from({ length: n }, (_, i) => make(i));

property("I01", "健康未售在库鱼估值去重，改默认价不追改已售、已损、手动价和订单占用", ({ int, array, pick }) => ({
  price: int(1, 900000), modes: array(int(1, 30), () => pick(["normal", "feeding", "manual", "sold", "lost", "sick", "held", "out", "moving"])),
}), ({ price, modes }) => {
  const stock = modes.map((mode, i) => ({ id: "f" + i, productId: "p", basePrice: (i + 1) / 100,
    status: ["sick", "feeding"].includes(mode) ? mode : "healthy", priceMode: mode === "manual" ? "manual" : "product",
    sold: mode === "sold" || mode === "held", lost: mode === "lost",
    tankTransfer: mode === "moving" ? { status: "in_transit" } : null }));
  const ids = kind => stock.filter((_, i) => modes[i] === kind).map(f => f.id);
  const eligible = modes.flatMap((mode, i) => ["normal", "feeding", "manual"].includes(mode) ? [i + 1] : []);
  const metrics = healthyFishInventoryMetrics({ stock: [...stock, ...stock], species, products, outStockIds: ids("out") });
  assert.equal(metrics.count, eligible.length);
  assert.equal(metrics.value, eligible.reduce((a, b) => a + b, 0) / 100);
  const state = { stock: stock.map((fish, i) => modes[i] === "held" ? { ...fish, sold: false } : fish),
    orders: [{ status: "pending", items: ids("held").map(stockItemId => ({ stockItemId })) }],
    shipments: [{ status: "outbound", itemStockIds: ids("out") }] };
  const updated = { ...products[0], defaultPrice: price / 100 };
  const result = syncProductStockPrices(state, products[0], updated);
  assert.deepEqual(result.stock.map(f => f.basePrice), modes.map((mode, i) =>
    ["sold", "held", "lost", "out", "manual"].includes(mode) ? (i + 1) / 100 : updated.defaultPrice));
  assert.equal(syncProductStockPrices({ ...state, stock: result.stock }, updated, updated).counts.priceUpdated, 0);
});

property("I02", "无箱号先入库，到损须有照片且不进缸，待核算不虚构单鱼成本", ({ bool, int }) => ({
  dead: bool(), quantity: int(1, 15), days: int(0, 130),
}), ({ dead, quantity, days }) => {
  const batch = { id: "batch", batchNo: "QA", siteId: "nanjing", supplier: "示例", arrivalDate: "2026-08-01", intakeMode: "direct",
    costingRevision: 1, receiving: { schemaVersion: 1, revision: 0, receipts: [] },
    procurement: { schemaVersion: 1, currency: "CNY", status: "draft", freightAllocationMode: "box_weight",
      lines: [], boxes: [], fees: { internationalFreight: 0, documentFee: 0, domesticFreight: 0, miscFee: 0, importTax: 0 } } };
  const state = { products, stock: [], batches: [batch], tankGroups: [{ id: "group", siteId: "nanjing", subTanks: [{ id: "tank" }] }] };
  const snapshot = structuredClone(state);
  const date = new Date(Date.parse(batch.arrivalDate) + days * 86400000).toISOString().slice(0, 10);
  const row = { productId: "p", quantity, ...(!dead ? { subTankId: "tank" } : {}) };
  const normalize = changes => normalizeDirectIntakeInput({
    mode: "direct", disposition: dead ? "arrival_dead" : "live", siteId: "nanjing", batchId: batch.id, date, entries: [row],
    expectedRevision: 0, expectedCostingRevision: 1, clientMutationId: "qa-direct-intake", proofPhotos: dead ? ["/uploads/qa.png"] : [],
    ...changes,
  }, "2026-12-31");
  if (dead) assert.throws(() => normalize({ proofPhotos: [] }));
  assert.throws(() => normalize({ entries: [{ ...row, subTankId: dead ? "tank" : "" }] }));
  const plan = input => planBatchDirectIntake({ state, batch, input, operator: "staff", operatorId: "id", now: date + "T13:00:00+08:00" });
  const result = plan(normalize({}));
  assert.equal(result.stockItems.length, quantity);
  assert.equal(result.lossRecords.length, dead ? quantity : 0);
  assert.equal(new Set(result.stockItems.map(f => f.id)).size, quantity);
  for (const fish of result.stockItems) {
    assert.equal(fish.lost, dead);
    assert.equal(fish.subTankId, dead ? "" : "tank");
    assert.equal(fish.procurementCostSnapshot, undefined);
    if (dead) assert.equal(fish.neverEnteredTank, true);
  }
  assert.equal(result.batch.procurement.lines[0].quantity, quantity);
  assert.equal(result.batch.procurement.boxes.length, 0);
  assert.equal(result.batch.receivedEditAdminOnly, true);
  assert.throws(() => plan(normalize({ expectedRevision: 5 })), { code: "BATCH_RECEIVING_VERSION_CONFLICT" });
  assert.deepEqual(state, snapshot);
}, [{ dead: false, quantity: 1, days: 95 }, { dead: true, quantity: 2, days: 0 }]);

const feeKeys = ["internationalFreight", "documentFee", "domesticFreight", "miscFee", "importTax"];
property("I03", "按箱重、箱内占比、数量和采购计税权重分摊，各项费用逐分守恒且换序不变", ({ int, array }) => ({
  prices: [int(1, 9999), int(1, 9999)], weight: int(0, 100),
  boxes: array(int(1, 7), () => [int(1, 3000), int(1, 99), int(1, 10), int(1, 10)]),
  fees: feeKeys.map(() => int(0, 99999)),
}), ({ prices, boxes, fees, weight }) => {
  const lines = prices.map((price, i) => ({ id: "l" + i, productId: "p" + i, productName: "鱼" + i, unitPrice: price / 100,
    quantity: boxes.reduce((n, b) => n + b[i + 2], 0), taxWeightPercent: i ? 100 : weight }));
  const input = { schemaVersion: 1, currency: "CNY", status: "draft", freightAllocationMode: "box_weight", lines,
    boxes: boxes.map(([kg, share, first, second], i) => ({ id: "b" + i, boxNo: "box" + i, weightKg: kg / 100,
      items: [first, second].map((quantity, j) => ({ id: "item-" + i + "-" + j, quantity, lineId: "l" + j, weightPercent: j ? 100 - share : share })) })),
    fees: Object.fromEntries(feeKeys.map((key, i) => [key, fees[i] / 100])),
  };
  const result = calculatePurchaseBatchCosting(input);
  const price = lines.reduce((n, l, i) => n + l.quantity * prices[i], 0);
  assert.equal(result.totals.totalCents, price + fees.reduce((a, b) => a + b, 0));
  const kg = boxes.reduce((n, b) => n + b[0], 0);
  const taxes = lines.map((l, i) => prices[i] * l.quantity * l.taxWeightPercent);
  const quantity = lines[0].quantity + lines[1].quantity;
  for (const [i, box] of result.boxes.entries()) {
    assert.ok(Math.abs(box.freightCents - fees[0] * boxes[i][0] / kg) < 1);
    assert.ok(Math.abs(box.items[0].internationalFreightCents - box.freightCents * boxes[i][1] / 100) < 1);
  }
  for (const [i, key] of feeKeys.entries()) {
    const field = key + "Cents";
    assert.equal(result.lines.reduce((sum, l) => sum + l[field], 0), fees[i]);
    assert.equal(result.boxes.flatMap(box => box.items).reduce((sum, item) => sum + item[field], 0), fees[i]);
    if (i === 0) continue;
    const share = key === "importTax" ? taxes[0] / (taxes[0] + taxes[1]) : lines[0].quantity / quantity;
    assert.ok(Math.abs(result.lines[0][field] - fees[i] * share) < 1, key);
  }
  const reversed = calculatePurchaseBatchCosting({ ...input, boxes: [...input.boxes].reverse() });
  assert.deepEqual(reversed.lines, result.lines);
});

property("I04", "单鱼、商品、品种、批次展示日期逐级继承，跨场地不串批，库存与排序仍用实际日",
  ({ int }) => int(0, 15), mask => {
    const allProducts = [...products, { ...products[0], id: "other" }];
    const stock = ["p", "p", "other", "p"].map((productId, i) => ({
      id: "f" + i, productId, batchId: i === 3 ? "b" : "a", siteId: i ? "nanjing" : "jiangyin", inDate: "2026-10-06",
    }));
    const state = { stock, species, products: allProducts };
    const snapshot = structuredClone(state);
    const actual = "2026-10-01", other = "2026-10-02";
    const batch = { id: "a", arrivalDate: actual, publicArrivalDate: mask & 1 ? "2026-11-01" : "" };
    const batches = [batch, { id: "b", arrivalDate: other }];
    const set = (scope, id, date) => {
      batch.publicArrivalOverrides = setScopedPublicArrival(batch, state, { scope, id }, date).overrides;
    };
    // Write from most to least specific, then clear one layer.
    if (mask & 8) set("fish", "f0", "2026-11-04");
    if (mask & 4) set("product", "p", "2026-11-03");
    if (mask & 2) set("species", "sp", "2026-11-02");
    const kindDate = mask & 2 ? "2026-11-02" : batch.publicArrivalDate || actual;
    const productDate = mask & 4 ? "2026-11-03" : kindDate;
    const visible = () => publicCatalogStockWithArrivalDates(stock, batches, allProducts).map(f => f.inDate);
    assert.deepEqual(visible(), [mask & 8 ? "2026-11-04" : productDate, productDate, kindDate, other]);
    assert.throws(() => set("fish", "f3", actual), /不属于当前批次/);
    set("fish", "f0", "");
    assert.deepEqual(visible(), [productDate, productDate, kindDate, other]);
    assert.deepEqual(sortBatchesNewestFirst(batches).map(b => b.id), ["b", "a"]);
    assert.deepEqual(batches.map(b => b.arrivalDate), [actual, other]);
    assert.deepEqual(state, snapshot);
  }, byIndex(16, i => i));

property("I05", "小程序先隐藏再按商品限量，重复编号不展示，优先最近实拍，旧公开标记不再二次拦截",
  ({ int, array, bool, pick }) => ({
    items: array(int(1, 20), () => ({ hidden: bool(), media: bool(), duplicate: bool() })),
    cap: int(1, 8), visibility: pick(["major", "species", "product", "normal", "normal"]),
  }), ({ items, cap, visibility }) => {
    const rows = items.map((_, i) => ({ id: "s" + i, productId: "p" }));
    const stock = [...rows, ...rows.filter((_, i) => items[i].duplicate), { id: "sibling", productId: "q" }];
    const policy = {
      productDisplayCaps: { p: cap },
      hiddenStockIds: rows.filter((_, i) => items[i].hidden).map(r => r.id),
      hiddenMajorCategoryKeys: visibility === "major" ? ["marineFish"] : [],
      hiddenSpeciesIds: visibility === "species" ? ["sp"] : [], hiddenProductIds: visibility === "product" ? ["p"] : [],
    };
    const visible = selectPublicCatalogStock({
      stock, products: [{ ...products[0], public: false }, { ...products[0], id: "q" }], species,
      speciesCategoryMajorMap: { 刺尾鱼科: "marineFish" }, publicCatalogPolicy: policy,
      latestMediaAtByStockId: new Map(items.flatMap(({ media }, i) =>
        media ? [[rows[i].id, new Date(Date.parse(time) + i * 1000).toISOString()]] : [])),
    });
    const candidates = rows.map((_, i) => i).filter(i => !items[i].duplicate && !items[i].hidden);
    const ranked = [...candidates.filter(i => items[i].media).reverse(), ...candidates.filter(i => !items[i].media)];
    const expected = visibility === "normal" ? ranked.slice(0, cap).sort((a, b) => a - b).map(i => rows[i].id) : [];
    if (visibility === "normal" || visibility === "product") expected.push("sibling");
    assert.deepEqual(visible.map(r => r.id), expected);
  }, ["major", "species", "product", "normal"].map(visibility => ({
    items: [{ hidden: false }, { duplicate: true, media: true }, { media: true }, { hidden: true, media: true }],
    cap: 1, visibility,
  })));

property("I06", "公开养护和备注隐去缸组、位置、操作人、内部路线，保留不含隐私的正文", ({ pick, int }) => ({
  label: pick(["养护缸位", "记录缸位", "操作人", "记录人", "桶号", "子缸", "缸组", "缸位"]),
  separator: pick(["：", ":", " = "]), sourceType: pick(["stockMove", "stockTransferIssued", "stockTransferReceived",
    "stockTransferDispatched", "stockTransferDispatchCancelled", "shipmentCancellation", "offTankTreatment"]),
  n: int(1, 999),
}), ({ label, separator, sourceType, n }) => {
  const name = "内部信息" + n;
  const content = "换水" + (n % 100) + "%";
  const text = content + " · " + label + separator + name;
  assert.equal(publicCareText({ text: "缸组养护：" + text + "；备注：" + name }), content);
  assert.equal(publicStockNotes({ notes: text }), content);
  assert(!publicCareText({ sourceType, text: name }).includes(name));
  for (const field of ["tankGroupName", "subTankName", "operator", "operatorName", "fromTankName", "toTankName"]) {
    assert(!publicCareText({ [field]: name, text: "除" + name + "外" + content }).includes(name));
  }
  assert.equal(publicStockNotes({ notes: name }, { group: { name } }), "");
});

property("I07", "审核记录区分修改与增删，保留前后值，无意义空白不触发审批，附件只显变更",
  ({ int, array, pick }) => array(int(1, 15), () => pick(["code", "notes", "basePrice", "lossProof", "same"])), fields => {
    const stock = fields.map((_, i) => ({ id: "f" + i, productId: "p", batchId: "b", subTankId: "t",
      siteId: "nanjing", basePrice: 25, status: "healthy", notes: "", code: "", lossProof: [] }));
    const changes = { code: "F1", notes: "补记", basePrice: 25.01, lossProof: ["/private/proof.png"] };
    const upsertItems = stock.map((fish, i) => fields[i] === "same" ? { ...fish, notes: " " } :
      { ...fish, [fields[i]]: changes[fields[i]] });
    const snapshot = buildStockChangeSnapshot({ stock, upsertItems, products });
    assert.deepEqual(snapshot.totals, { addCount: 0, removeCount: 0, updateCount: fields.filter(f => f !== "same").length });
    assert(!JSON.stringify(snapshot).includes("/private/"));
    for (const [i, field] of fields.entries()) {
      const row = snapshot.items.find(item => item.stockItemId === stock[i].id);
      if (field === "same") { assert.equal(row, undefined); continue; }
      assert.deepEqual(row.changedFields, [field]);
      if (field === "lossProof") assert.equal(row.lossProofChanged, true);
      else assert.deepEqual([row.before[field], row.after[field]], [stock[i][field], changes[field]]);
    }
  }, [["code"], ["notes", "lossProof", "basePrice", "same"]]);

const locations = ["nanjing", "jiangyin", "beijing"];
const tankGroups = locations.map(id => ({ id, siteId: id, name: "同名组", subTanks: [{ id, name: "同名缸" }] }));
property("I08", "订单选鱼按可见缸位跨场地，移缸后重算，已发、在途、死亡、已售及其他行已选鱼不作补发候选",
  ({ int, array, bool, pick }) => ({
    access: locations.filter(bool), selected: pick(["", "f0", "f1"]),
    fish: array(int(1, 30), () => [pick(locations), pick(["available", "moving", "lost", "sent", "sold", "reserved"])]),
  }), ({ access, selected, fish }) => {
    const stock = fish.map(([subTankId, mode], i) => ({ id: "f" + i, siteId: "nanjing", subTankId,
      lost: mode === "lost", sold: mode === "sold", tankTransfer: mode === "moving" ? { status: "in_transit" } : null }));
    const ids = mode => stock.filter((_, i) => fish[i][1] === mode).map(f => f.id);
    const state = { user: { role: "staff", visibleSiteIds: access }, stock, tankGroups, batches: [],
      bioRecords: stock.map(row => ({ stockItemId: row.id })), orders: [],
      shipments: [{ status: "shipped", siteId: "nanjing", itemStockIds: ids("sent") }] };
    const view = orderInventoryForUser(state);
    const visible = stock.filter(f => access.includes(f.subTankId)).map(f => f.id);
    assert.deepEqual(view.stock.map(f => f.id), visible);
    assert.deepEqual(view.bioRecords.map(r => r.stockItemId), visible);
    const picker = replacementInventory(view.stock, indexOrderTanks(view), getInventoryOutStockIds(view), new Set(ids("reserved")));
    for (const site of locations) {
      const eligible = stock.filter((f, i) => f.subTankId === site && access.includes(site) &&
        (fish[i][1] === "available" || (fish[i][1] === "reserved" && f.id === selected)));
      assert.deepEqual(picker.fish(site, selected), eligible);
      assert.equal(picker.groups(selected).find(row => row.id === site)?.count ?? 0, eligible.length);
    }
  }, [{ access: ["nanjing", "jiangyin"], selected: "f0", fish: [["nanjing", "reserved"], ["jiangyin", "reserved"],
    ["jiangyin", "sent"], ["jiangyin", "available"], ["beijing", "available"]] }]);

property("I09", "品种、商品、缸位的在缸数等于未售加已售待出库，同名缸和同种不同规格独立",
  ({ int, array, pick, bool }) => array(int(1, 25), () => [pick(["p", "q"]), pick(locations), bool(),
    pick(["in", "in", "out", "lost", "transit"]), pick(["sick", "healthy", "feeding"])]), cases => {
    const all = cases.map(([productId, subTankId, sold, mode, status], i) => ({ productId, subTankId, sold, status,
      id: "f" + i, lost: mode === "lost", tankTransfer: mode === "transit" ? { status: "in_transit" } : null }));
    const expected = all.filter((_, i) => cases[i][3] === "in");
    const out = new Set(all.filter((_, i) => cases[i][3] === "out").map(f => f.id));
    const groups = buildSpeciesStockGroups({ stock: all.filter(f => isPhysicallyInTank(f, out)),
      products: [...products, { ...products[0], id: "q", size: "L" }], species, tankGroups });
    assert.equal(groups.length, Number(expected.length > 0));
    if (!groups.length) return;
    const [kind] = groups;
    assert.equal(kind.total, expected.length);
    assert.equal(kind.soldCount, expected.filter(f => f.sold).length);
    assert.equal(kind.total, kind.soldCount + kind.unsoldCount);
    assert.equal(kind.productRows.length, new Set(expected.map(f => f.productId)).size);
    for (const row of kind.productRows) {
      const matches = expected.filter(f => f.productId === row.productId);
      assert.equal(row.count, matches.length);
      assert.deepEqual(new Set(row.soldItems.map(f => f.id)), new Set(matches.filter(f => f.sold).map(f => f.id)));
      assert.equal(row.tankRows.length, new Set(matches.map(f => f.subTankId)).size);
      for (const tank of row.tankRows) {
        const residents = matches.filter(f => f.subTankId === tank.tankId);
        assert.equal(tank.count, residents.length);
        assert.equal(tank.soldCount, residents.filter(f => f.sold).length);
        assert.equal(tank.count, tank.soldCount + tank.unsoldCount);
      }
    }
  }, [byIndex(11, i => [i < 3 ? "p" : "q", locations[i % 3], Boolean(i % 2), "in", "healthy"])]);

property("I10", "损耗估值只改该鱼的定价，不能将鱼复活、转场或覆盖并发更正",
  ({ int, bool }) => ({ cents: int(1, 900000), sold: bool() }), ({ cents, sold }) => {
    const lost = { id: "f", siteId: "nanjing", basePrice: 0, sold, lost: true, lossReason: "已登记" };
    const changes = { stockItemId: lost.id, basePrice: (cents / 100).toFixed(2), expectedPricing: lossPricingSnapshot(lost),
      sold: !sold, lost: false, siteId: "jiangyin" };
    const { updated } = planLossPriceUpdate([lost], changes);
    assert.deepEqual(updated, { ...lost, basePrice: cents / 100, priceMode: "manual", priceOverridden: true });
    assert.throws(() => planLossPriceUpdate([updated], changes), { code: "LOSS_PRICE_STALE" });
    assert.throws(() => planLossPriceUpdate([{ ...lost, lost: false }], changes), { code: "LOSS_STOCK_NOT_LOST" });
  });
