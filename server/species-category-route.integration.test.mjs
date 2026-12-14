import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

test("first rename on a legacy category updates linked species without overwriting details omitted in the list", async t => {
  const fixture = structuredClone(stockPricingFixture);
  const { state } = fixture;
  state.speciesCategories = ["箱鲀科", "鳞鲀科"];
  delete state.speciesCategoryMajorMap;
  state.species = [
    { id: "price-species", name: "金木瓜", category: "箱鲀科", description: "保留描述", imageUrl: "/uploads/species.jpg" },
    { id: "s2", name: "珍珠尖鼻鲀", category: "箱鲀科" },
    { id: "s3", name: "红牙鳞鲀", category: "鳞鲀科" },
  ];
  const server = await startMutableRouteServer(fixture);
  t.after(() => server.stop());
  const admin = await server.login("pricing-admin", PRICING_TEST_PASSWORD);
  const staff = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  const before = await server.readPersistedState();
  const slice = await server.request("/api/state/slice?keys=species,speciesCategories,speciesCategoryMajorMap&lite=species", { token: admin });
  assert.equal(slice.response.status, 200);
  const { species, speciesCategories } = slice.body.data;
  assert.equal(species[0].imageUrl, "");
  const basePatch = { species, speciesCategories, speciesCategoryMajorMap: { 箱鲀科: "marineFish", 鳞鲀科: "marineFish" } };
  const rename = item => item.category === "箱鲀科" ? { ...item, category: "魨科" } : item;
  const patch = {
    species: species.map(rename), speciesCategories: ["魨科", "鳞鲀科"],
    speciesCategoryMajorMap: { 魨科: "marineFish", 鳞鲀科: "marineFish" },
  };
  const save = (token, values) => server.request("/api/state/patch", { token, body: { basePatch, patch: values } });
  assert.match((await save(staff, patch)).body.error, /仅管理员/);
  assert.match((await save(admin, { ...patch, speciesCategoryMajorMap: null })).body.error, /必须是普通对象/);
  assert.deepEqual(await server.readPersistedState(), before);
  const saved = await save(admin, patch);
  assert.equal(saved.response.status, 200, saved.body.error);
  const after = await server.readPersistedState();
  assert.deepEqual(after.speciesCategories, patch.speciesCategories);
  assert.deepEqual(after.speciesCategoryMajorMap, patch.speciesCategoryMajorMap);
  assert.deepEqual(after.species, before.species.map(rename));
  assert.deepEqual(after.products, before.products);
  assert.deepEqual(after.stock, before.stock);
});
