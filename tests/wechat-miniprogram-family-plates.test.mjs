import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../wechat-miniprogram/", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const source = await read("pages/products/index.js");
const catalog = { exports: {} };
vm.runInNewContext(await read("utils/catalog.js"), {
  module: catalog, require: () => ({ getApiBaseUrl: () => "https://fish.example" })
});

// Check the file's embedded atlas ID and scientific name, not only the template URL.
const subjects = [
  ["刺尾鱼科", "024", "Naso elegans"], ["雀鲷科", "049", "Dascyllus aruanus"],
  ["蝴蝶鱼科", "016", "Chelmon rostratus"], ["隆头鱼科", "043", "Pseudocheilinus hexataenia"],
  ["鰕虎鱼科", "174", "Amblygobius phalaena"], ["拟雀鲷科", "164", "Pictichromis porphyrea"],
  ["刺盖鱼科", "008", "Pomacanthus imperator"], ["蓝子鱼科", "076", "Siganus magnificus"],
  ["鳚科", "219", "Salarias ramosus"], ["鼠目鱼科", "031", "Synchiropus splendidus"],
  ["鲀科", "097", "Arothron nigropunctatus"], ["花鮨科", "175", "Odontanthias borbonius"],
  ["鮨科", "182", "Serranus tigrinus"], ["鳞鲀科", "094", "Rhinecanthus aculeatus"],
  ["后颌䲢科", "048", "Opistognathus aurifrons"], ["蓝纹鲈科", "055", "Gramma loreto"],
  ["䱵科", "056", "Oxycirrhites typus"], ["天竺鲷科", "032", "Pterapogon kauderni"],
  ["镰鱼科", "040", "Zanclus cornutus"], ["箱鲀科", "034", "Lactoria cornuta"],
  ["鱼冬科", "106", "Calloplesiops altivelis"], ["蓑鲉属", "036", "Pterois volitans"],
  ["拟花鮨属", "220", "Pseudanthias hypselosoma"], ["刺尾鱼属", "073", "Acanthurus olivaceus"]
];

function productPage() {
  let page;
  vm.runInNewContext(source, {
    Page: value => { page = value; },
    require: name => name.endsWith("/catalog") ? catalog.exports : { getNavigationMetrics: () => ({}) }
  });
  page.setData = patch => Object.assign(page.data, patch);
  return page;
}

function select(page, category, majorKey = "marineFish") {
  const fixture = {
    speciesCategories: [category], speciesCategoryMajorMap: { [category]: majorKey },
    species: [{ id: "fish", name: "Representative", category }],
    products: [{ id: "p", speciesId: "fish", name: "Example", defaultPrice: 100 }],
    stock: [{ id: "s", productId: "p", siteId: "nanjing", status: "healthy", basePrice: 100 }]
  };
  page.fullViewModel = catalog.exports.buildViewModel(fixture);
  page.catalog = page.fullViewModel.catalog;
  Object.assign(page.data, { categoryKey: category, selectedSiteId: "all", keyword: "" });
  page.applySiteFilter();
  assert.equal(page.data.categoryInfo.key, category);
  return page.data.categoryInfo.plate;
}

test("each illustrated fish group loads a distinct, identified local engraving from the atlas", async () => {
  const page = productPage();
  const files = [];
  for (const [category, code, latin] of subjects) {
    const plate = select(page, category);
    assert.equal(plate.code, code, category);
    assert.ok(plate.name);
    const file = code + ".jpg";
    const bytes = await readFile(new URL("assets/families/" + file, root));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.ok(bytes.includes("Marine Forest atlas " + code + " "), file);
    assert.ok(bytes.includes(" | " + latin + " | head"), category + " / " + file);
    assert.equal(plate.mirror, undefined, "The head portrait already faces the caption");
    files.push(file);
  }
  assert.equal(new Set(files).size, subjects.length);
  const assets = await readdir(new URL("assets/families/", root));
  assert.deepEqual(assets.filter(name => !name.startsWith(".")).sort(), files.sort());
  const template = await read("pages/products/index.wxml");
  assert.match(template, /<image\s+wx:if="{{categoryInfo\.plate}}"\s+class="category-engraving"/);
  assert.match(template, /src="\/assets\/families\/{{categoryInfo\.plate\.code}}\.jpg"\s+mode="aspectFill"/);
  assert.doesNotMatch(template, /marine-engraving\.jpg/);
});

test("family portraits meet the right edge without an inset box or a blue compositing layer", async () => {
  const css = await read("pages/products/index.wxss");
  const template = await read("pages/products/index.wxml");
  assert.doesNotMatch(template, /category-plate|face-left|plate\.mirror/);
  assert.doesNotMatch(css, /\.category-plate\b|mix-blend-mode/);
  const styles = css.match(/\.category-engraving\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(styles, /top:\s*0;/);
  assert.match(styles, /right:\s*0;/);
  assert.match(styles, /height:\s*100%;/);
  assert.doesNotMatch(styles, /background|border|box-shadow|transform/);
  assert.match(template, /aria-label="{{categoryInfo\.label}}代表图，{{categoryInfo\.plate\.name}}"/);
});

function jpegRatio(bytes) {
  // Read the frame size from either a baseline (SOF0) or a progressive (SOF2) export.
  for (let offset = 2; offset + 9 < bytes.length; ) {
    const marker = bytes.readUInt16BE(offset);
    if (marker === 0xffc0 || marker === 0xffc2) {
      return bytes.readUInt16BE(offset + 7) / bytes.readUInt16BE(offset + 5);
    }
    if (marker === 0xffda) break;
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  assert.fail("Missing JPEG dimensions");
}

test("every family frame follows its exported aspect ratio across phone widths", async () => {
  const page = productPage();
  const styles = await read("pages/products/index.wxss");
  const template = await read("pages/products/index.wxml");
  assert.match(template, /categoryInfo\.plate\.frame/);
  const widths = { normal: 1.38, wide: 1.54, long: 1.70 };
  for (const [frame, ratio] of Object.entries(widths)) {
    const selector = frame === "normal" ? ".category-engraving" : ".category-band." + frame + " .category-engraving";
    const block = styles.split(selector + " {")[1]?.split("}")[0] || "";
    assert.equal(Number(block.match(/width:\s*calc\(var\(--portrait-height\)\s*\*\s*([\d.]+)\)/)?.[1]), ratio, frame);
  }
  for (const [family, code] of subjects) {
    const { frame = "normal" } = select(page, family);
    const ratio = widths[frame];
    const bytes = await readFile(new URL("assets/families/" + code + ".jpg", root));
    const natural = jpegRatio(bytes);
    assert.ok(Math.abs(natural / ratio - 1) < .008, family + " would be cropped");
    assert.ok(90 * ratio <= 320 * .49 && 100 * ratio <= 360 * .49, family + " exceeds the illustration area");
  }
});

test("the wrasse and mirrored emperor close-up keep the right edition and framing across category changes", async () => {
  const page = productPage();
  const wrasse = select(page, "隆头鱼科");
  assert.equal(wrasse.name, "六线龙");
  assert.equal(wrasse.frame, "wide");
  const portrait = await readFile(new URL("assets/families/008.jpg", root));
  assert.ok(portrait.includes("Marine Forest atlas 008 V09 | Pomacanthus imperator | head"));
  for (const label of ["刺盖鱼科", "神仙鱼科"]) {
    const plate = select(page, label);
    assert.equal(plate.code, "008");
    assert.equal(plate.name, "皇后神仙");
    assert.equal(plate.frame, "long");
  }
  assert.equal(select(page, "刺尾鱼科").frame, "wide");
  assert.equal(select(page, "炮弹鱼科").frame, "long");
});

test("similar names, aliases, category changes and non-fish entries never inherit a previous plate", () => {
  const page = productPage();
  for (const [label, code] of [
    ["雀鲷科", "049"], ["拟雀鲷科", "164"], ["雀鲷", "049"], ["虾虎鱼科", "174"],
    ["神仙鱼科", "008"], ["鲀科", "097"], ["箱鲀科", "034"], ["炮弹鱼科", "094"],
    ["刺尾鱼科", "024"], ["刺尾鱼属", "073"]
  ]) assert.equal(select(page, label).code, code);
  for (const label of ["弱棘鱼科", "金钱鱼科", "其他", "未知雀鲷科", "constructor", "toString"]) {
    assert.equal(select(page, label), null, label);
  }
  assert.equal(select(page, "藻虾科", "invertebrate"), null);
  assert.equal(select(page, "刺尾鱼科", "coral"), null);
  assert.equal(select(page, "鲀科", "consumable"), null);
});

test("city and search change results without changing the plate or polluting the cached category", () => {
  const page = productPage();
  const plate = select(page, "拟雀鲷科");
  assert.equal(page.data.products.length, 1);
  page.applyFilter("absent");
  assert.equal(page.data.products.length, 0);
  assert.equal(page.data.categoryInfo.plate, plate);
  page.data.selectedSiteId = "jiangyin";
  page.applySiteFilter();
  assert.equal(page.data.categoryInfo.specimenCount, 0);
  assert.equal(page.data.categoryInfo.plate, plate);
  assert.equal(Object.hasOwn(page.fullViewModel.categories[0], "plate"), false);
});
