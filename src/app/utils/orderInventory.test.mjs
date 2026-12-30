import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { getInventoryOutStockIds, isPhysicallyInTank } from "./inventory.ts";
import { indexOrderTanks, latestOrderStockPhotos, orderInventoryForUser, replacementInventory } from "./orderInventory.ts";

function fixture(visibleSiteIds = ["nanjing", "jiangyin"]) {
  const sites = ["nanjing", "jiangyin", "beijing"];
  const stock = (id, siteId, details = {}) => ({ id, siteId, subTankId: siteId, ...details });
  return {
    user: { role: "staff", visibleSiteIds },
    tankGroups: sites.map(siteId => ({ siteId, id: siteId, name: "A", subTanks: [{ id: siteId, name: "1" }] })),
    stock: [
      stock("nj", "nanjing"),
      stock("jy", "nanjing", { subTankId: "jiangyin" }),
      stock("bj", "nanjing", { subTankId: "beijing" }),
      stock("sold", "jiangyin", { sold: true }),
      stock("lost", "jiangyin", { lost: true }),
      stock("moving", "jiangyin", { tankTransfer: { status: "in_transit" } }),
      ...["done", "sent", "projected"].map(id => stock(id, "jiangyin")),
    ],
    batches: sites.map(siteId => ({ siteId })),
    bioRecords: ["nj", "jy", "bj"].map(stockItemId => ({ stockItemId })),
    orders: [{ siteId: "jiangyin", status: "completed", items: [{ stockItemId: "done" }] }],
    shipments: [{ siteId: "jiangyin", status: "shipped", itemStockIds: ["sent"] }],
    inventoryProjection: { outStockIds: ["projected", "hidden"], outDateByStockId: { sent: "2026-11-01", hidden: "2026-11-01" } },
  };
}

test("replacement counts include the current row's fish and exclude unavailable stock and other rows", () => {
  const inventory = orderInventoryForUser(fixture());
  inventory.stock.push({ id:"third", subTankId:"jiangyin" });
  const index = replacementInventory(inventory.stock, indexOrderTanks(inventory),
    getInventoryOutStockIds(inventory), new Set(["nj","jy"]));
  assert.deepEqual(index.groups(""), [{id:"jiangyin",name:"江阴 · A",count:1}]);
  assert.deepEqual(index.groups("nj").map(g=>[g.id,g.count]), [["nanjing",1],["jiangyin",1]]);
  assert.deepEqual(index.tanks("jiangyin","jy"), [{id:"jiangyin",name:"1",count:2}]);
  assert.deepEqual(index.fish("jiangyin","jy").map(f=>f.id), ["jy","third"]);
  assert.deepEqual(index.fish("jiangyin","nj").map(f=>f.id), ["third"]);
  assert.deepEqual(index.fish("beijing",""), []);
});

test("order inventory distinguishes same-name tanks across sites without merging unrelated orders or shipments", () => {
  const inventory = orderInventoryForUser(fixture());
  const tanks = indexOrderTanks(inventory);
  assert.equal(tanks.get("jiangyin").name, "江阴 · A / 1");
  assert.equal(tanks.get("nanjing").name, "南京 · A / 1");
  assert.equal(tanks.has("beijing"), false);
  assert.equal("orders" in inventory, false);
  assert.equal("shipments" in inventory, false);
  assert.deepEqual(inventory.bioRecords.map(record => record.stockItemId), ["nj", "jy"]);
  assert.deepEqual(inventory.batches.map(batch => batch.siteId), ["nanjing", "jiangyin"]);
  const out = getInventoryOutStockIds(inventory);
  assert.deepEqual(out, new Set(["done", "sent", "projected"]));
  assert.deepEqual(inventory.inventoryProjection.outDateByStockId, { sent: "2026-11-01" });
  assert.deepEqual(inventory.stock.filter(item => !item.sold && isPhysicallyInTank(item, out)).map(item => item.id), ["nj", "jy"]);
});

test("current tank site wins over an obsolete stock site and missing permission never broadens access", () => {
  assert.deepEqual(orderInventoryForUser(fixture(["nanjing"])).stock.map(item => item.id), ["nj"]);
  assert.equal(orderInventoryForUser(fixture(["jiangyin"])).stock.some(item => item.id === "jy"), true);
  assert.deepEqual(orderInventoryForUser(fixture([])).stock, []);
  assert.deepEqual(orderInventoryForUser({ ...fixture(), user: null }).stock, []);
  const conflict = fixture();
  conflict.tankGroups[2].subTanks.push({ id: "nanjing", name: "2" });
  assert.equal(orderInventoryForUser(conflict).stock.some(item => item.id === "nj"), false);
});

test("desktop and mobile orders use the same cross-site inventory and changing tanks retains earlier picks", async () => {
  const app = await readFile(new URL("../App.tsx", import.meta.url), "utf8");
  const view = await readFile(new URL("../components/OrdersView.tsx", import.meta.url), "utf8");
  const picker = view.split("function StockPickerDialog(")[1].split("function NewOrderDialog(")[0];
  assert.match(app, /showOrderInventory = view === "orders" \|\| view === "workbenchSales"/);
  assert.match(app, /showOrderInventory \? scopedOrderSnapshot\(state, \{ \.\.\.scoped, \.\.\.orderInventoryForUser\(state\) \}\) : scoped/);
  assert.match(picker, /orderGroupLabel\(state, g\)/);
  assert.doesNotMatch(picker, /set(?:Group|SubTank)Id\([^\n]*setPicked\(new Set\(\)\)/);
  assert.match(picker, /new Set\(\[\.\.\.current, \.\.\.availableItems\.map/);
  assert.match(view, /const candidates = useMemo\(\(\) => replacementInventory\(/);
  assert.match(view, /const groupOptions = candidates\.groups\(selected\)/);
  assert.match(view, /expectedStockLocations: Object\.fromEntries\(replacements\.map/);
});

test("missing or empty legacy photos never interrupt selection or hide a previous usable photo", () => {
  const photos = latestOrderStockPhotos([
    { stockItemId: "nj", date: "2026-10-03" },
    { stockItemId: "nj", date: "2026-10-02", photos: ["first", "last"] },
    { stockItemId: "nj", date: "2026-10-01", photos: ["old"] },
    { stockItemId: "jy", date: "2026-10-01", photos: [] },
    { stockItemId: "jy", date: "2026-10-02", photos: null },
  ]);
  assert.equal(photos.get("nj").url, "last");
  assert.equal(photos.has("jy"), false);
});
