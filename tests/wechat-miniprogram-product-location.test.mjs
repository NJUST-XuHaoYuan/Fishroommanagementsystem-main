import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const catalog = { exports: {} };
vm.runInNewContext(await read("utils/catalog.js"), {
  module: catalog, require: () => ({ getApiBaseUrl: () => "https://fish.example" })
});
const { buildViewModel, filterProducts } = catalog.exports;

function fixture(locations) {
  return {
    species: [{ id: "tang", name: "白胸刺尾鱼", category: "刺尾鱼科" }],
    products: [{ id: "p", speciesId: "tang", name: "粉蓝吊", defaultPrice: 300 }],
    stock: locations.map((siteId, index) => ({
      id: "s" + index, productId: "p", siteId, basePrice: 300 + index, status: "healthy"
    }))
  };
}

test("a card only names a store if all its visible stock is from that store", () => {
  const input = fixture(["nanjing", "nanjing", "jiangyin"]);
  for (const [site, label, count, price] of [
    ["all", "", 3, 300], ["nanjing", "南京", 2, 300], ["jiangyin", "江阴", 1, 302]
  ]) {
    const view = buildViewModel(input, site);
    for (const category of ["", "刺尾鱼科"]) {
      const cards = filterProducts(view, category, "粉蓝吊");
      assert.equal(cards.length, 1);
      assert.equal(cards[0].siteLabel, label);
      assert.equal(cards[0].specimenCount, count);
      assert.equal(cards[0].price, price);
    }
  }
  assert.equal(buildViewModel(fixture(["jiangyin"])).productCards[0].siteLabel, "江阴");
});

test("unknown or missing stock locations cannot be silently attributed to a store", () => {
  for (const locations of [["nanjing", ""], [undefined], ["unknown"], ["constructor"], ["__proto__"]]) {
    const card = buildViewModel(fixture(locations)).productCards[0];
    assert.equal(card.siteLabel, "");
    assert.equal(card.specimenCount, locations.length);
  }
});

test("both product grids keep the count when the location label is absent", async () => {
  for (const page of ["catalog", "products"]) {
    const template = await read("pages/" + page + "/index.wxml");
    assert.match(template, /class="product-count"><text wx:if="{{item.siteLabel}}">{{item.siteLabel}} · <\/text>{{item.specimenCount}}/);
  }
});
