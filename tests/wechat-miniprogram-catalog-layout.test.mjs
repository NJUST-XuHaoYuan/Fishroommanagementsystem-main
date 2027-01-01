import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const base = new URL("../wechat-miniprogram/pages/catalog/", import.meta.url);
const template = await readFile(new URL("index.wxml", base), "utf8");
const styles = await readFile(new URL("index.wxss", base), "utf8");
const source = await readFile(new URL("index.js", base), "utf8");

test("catalog keeps real category counts, brand assets and accessible navigation", () => {
  for (const binding of ["major.categoryCount", "major.specimenCount", "minor.productCount", "minor.specimenCount"]) {
    assert.ok(template.includes(`{{${binding}}}`));
  }
  assert.match(template, /src="\/assets\/brand-logo.jpg"/);
  assert.match(template, /class="nav-brand-purpose">生物选购<\/text>/);
  assert.match(template, /class="nav-brand-name">海洋森林<\/text>/);
  assert.match(template, /aria-label="查看\{\{minor.label\}\}/);
  assert.match(template, /class="minor-link"\s+size="mini"/);
  assert.match(template, /bindtap="onMinorCategoryTap"/);
});

test("catalog groups two-column rows with inset rules and 44px city controls", () => {
  assert.match(styles, /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(styles, /\.minor-grid\.single \.minor-link\s*\{\s*grid-column: 1 \/ -1;/);
  assert.doesNotMatch(styles, /\[size=/, "catalog buttons use class selectors compatible with WXSS");
  const buttonRule = styles.match(/\.minor-grid \.minor-link\s*\{([^}]+)\}/)[1];
  assert.match(buttonRule, /width: 100%/);
  assert.match(buttonRule, /min-height: 69px/);
  assert.match(buttonRule, /margin: 0/);
  assert.doesNotMatch(buttonRule, /border-(?:right|left|top|bottom):|box-shadow:/);
  assert.match(styles, /\.minor-grid \.minor-link::before\s*\{[^}]*left: 18px;[^}]*right: 14px;[^}]*height: var\(--rule\)/);
  assert.match(styles, /\.major-section\s*\{[^}]*border-radius: 20px;[^}]*overflow: hidden/);
  assert.match(styles, /\.catalog-site-options \.catalog-site-button\s*\{[^}]*min-height: 44px/);
  assert.match(styles, /\.catalog-site-button\.is-selected \.site-name\s*\{[^}]*background: var\(--surface\)/);
  assert.match(template, /aria-pressed="{{selectedSiteId === item\.id}}"/);
  assert.doesNotMatch(styles, /font-size:\s*[^;]*(?:rpx|vw)/);
  for (const tone of ["coral", "invertebrate", "consumable"]) {
    assert.ok(styles.includes(`.major-section.${tone}`));
  }
});

test("the French angelfish keeps its snout and chin in the marine header", () => {
  // On the 820 × 1160 cover, the V09 lips start at x=563 and the chin ends near y=192.
  const frames = [...styles.matchAll(/\.major-plate\s*\{[^}]*?\bwidth:\s*([\d.]+)px/g)];
  const plate = styles.match(/\.engraving\s*\{([^}]+)\}/)[1];
  const width = Number(plate.match(/\bwidth:\s*([\d.]+)px/)[1]);
  const height = Number(plate.match(/\bheight:\s*([\d.]+)px/)[1]);
  const top = Number(plate.match(/\btop:\s*(-?[\d.]+)px/)[1]);
  const header = Number(styles.match(/\.major-header\s*\{[^}]*?min-height:\s*([\d.]+)px/)[1]);
  assert.ok(frames.length > 0 && width > 0 && height > 0);
  for (const [, frameWidth] of frames) {
    assert.ok(Number(frameWidth) - (820 - 563) * width / 820 >= 5, "reserve white space in front of the mouth");
  }
  assert.ok(top + 104 * height / 1160 >= 30, "keep the eye below the upper edge");
  assert.ok(header - (top + 192 * height / 1160) >= 5, "leave room under the chin");
});

test("the invertebrate heading exposes the coral outline without either neighbouring fish", () => {
  const px = (name, prop) => {
    const rule = styles.match(new RegExp(`\\.major-section\\.invertebrate \\.${name}\\s*\\{([^}]+)`))?.[1];
    const value = rule?.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*(-?[\\d.]+)px`));
    assert.ok(value, `missing invertebrate ${name} ${prop}`);
    return Number(value[1]);
  };
  const frame = px("major-plate", "width");
  const width = px("engraving", "width");
  const height = px("engraving", "height");
  // The 656 × 928 cover has a fish ending at x=308, coral starting at x=339,
  // a thin fin above y=746 and another along the upper right of this crop.
  const right = 656 * (1 + px("engraving", "right") / width);
  const left = right - frame * 656 / width;
  const top = 928 * (1 - px("major-plate", "max-height") / height);
  assert.ok(left >= 312 && left <= 333, "leave white paper ahead of the bottom branch");
  assert.ok(right >= 585 && right <= 600 && top >= 748, "show the crown without the fins above it");
  assert.ok(Math.abs(width / height - 656 / 928) < 0.002, "preserve the engraving proportions");
  assert.ok(px("major-header", "padding-right") >= frame + 2, "keep labels clear of the plate");
});

test("home retains the full brand and slogan while the inner bar identifies the selected family", async () => {
  const products = await readFile(new URL("../products/index.wxml", base), "utf8");
  const globalStyles = await readFile(new URL("../../app.wxss", base), "utf8");
  assert.match(template, /class="nav-brand-logo"[^>]*mode="aspectFit"[^>]*aria-label="海洋森林 Marine Forest"/);
  assert.match(template, /class="nav-brand-name">海洋森林<\/text>/);
  assert.match(template, /class="nav-brand-purpose">生物选购<\/text>/);
  assert.match(template, /class="nav-brand-slogan-en">Grow an Ocean<\/text>/);
  assert.match(template, /class="nav-brand-slogan-image"[^>]*src="\/assets\/brand-slogan-zh\.svg"[^>]*mode="aspectFit"[^>]*aria-label="种一片海"/);
  assert.ok(template.indexOf('class="nav-brand-name"') < template.indexOf('class="nav-brand-purpose"'));
  assert.doesNotMatch(template, /brand-slogan\.png/);
  assert.match(products, /class="nav-label"[^>]*>{{categoryInfo\.label \|\| categoryKey \|\| '商品列表'}}/);
  assert.match(products, /class="category-count">{{categoryInfo\.specimenCount}}/);
  assert.doesNotMatch(products, /nav-brand-lockup|brand-slogan\./);
  assert.match(globalStyles, /\.nav-brand-logo\s*\{[^}]*width: 52px;[^}]*height: 52px;/);
  assert.match(globalStyles, /\.nav-brand-copy\s*\{[^}]*min-width: 0;[^}]*flex-direction: column;/);
  assert.match(globalStyles, /\.nav-brand-name,\s*\.nav-brand-purpose\s*\{[^}]*white-space: nowrap;/);
  const slogan = await readFile(new URL("../../assets/brand-slogan-zh.svg", base), "utf8");
  assert.match(slogan, /<svg\b[^>]*fill="none"/);
  assert.match(slogan, /<path\b/);
  assert.doesNotMatch(slogan, /<(?:rect|image|filter)\b|background:/);
  assert.doesNotMatch(globalStyles, /\.nav-brand-slogan-image\s*\{[^}]*(?:filter|background)\s*:/);
  const logo = await readFile(new URL("../../assets/brand-logo.jpg", base));
  assert.equal(logo.readUInt16BE(0), 0xffd8);
  assert.ok(logo.length + Buffer.byteLength(slogan) < 100 * 1024, "brand artwork should remain lightweight");
});

test("the masthead uses a small offline typeface with a system fallback and one shared text size", async () => {
  const globalStyles = await readFile(new URL("../../app.wxss", base), "utf8");
  const face = styles.match(/@font-face\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(face, /font-family: "MF Title"/);
  const font = Buffer.from(face.match(/data:font\/woff2;base64,([\w+/=]+)/)?.[1] || "", "base64");
  assert.equal(font.toString("ascii", 0, 4), "wOF2");
  assert.equal(font.readUInt32BE(8), font.length);
  assert.ok(font.length < 8 * 1024, "only ship the eight title characters");
  assert.match(globalStyles, /\.nav-brand-title-row\s*\{[^}]*font-family: "MF Title", var\(--display\);[^}]*font-size:/);
  assert.doesNotMatch(globalStyles, /\.nav-brand-(?:name|purpose)\s*\{[^}]*font-size:/);
});

test("all local pictures and media together fit the WeChat package budget", async () => {
  const root = new URL("../../", base);
  const media = /\.(?:jpe?g|png|svg|webp|gif|flac|m4a|ogg|ape|amr|wma|wav|mp3|mp4|aac|aiff|caf)$/i;
  const paths = (await readdir(root, { recursive: true })).filter(path => media.test(path));
  const files = await Promise.all(paths.map(async path => [path, (await readFile(new URL(path, root))).length]));
  const bytes = files.reduce((sum, [, size]) => sum + size, 0);
  assert.ok(bytes < 200 * 1024, "Total " + bytes + " bytes exceeds the package media limit. " + JSON.stringify(files));
});

test("the catalog and member login reuse the manual cover with a separate brand mark", async () => {
  const account = await readFile(new URL("../account/index.wxml", base), "utf8");
  for (const page of [template, account]) {
    assert.match(page, /<image\b[^>]*src="\/assets\/brand-logo\.jpg"[^>]*mode="aspectFit"[^>]*aria-label="海洋森林 Marine Forest"/);
  }
  assert.match(template, /<image\b[^>]*src="\/assets\/marine-engraving\.jpg"[^>]*aria-hidden="true"/);
  assert.match(account, /class="cover-art" src="\/assets\/marine-engraving\.jpg" mode="aspectFit" aria-hidden="true"/);
  assert.match(account, /class="cover-logo" src="\/assets\/brand-logo\.jpg" mode="aspectFit"/);
  const print = await readFile(new URL("../../assets/marine-engraving.jpg", base));
  assert.equal(print.readUInt16BE(0), 0xffd8);
  assert.ok(print.includes("Marine Forest atlas 005 V09 | Pomacanthus paru | cover"));
  assert.ok(print.length < 170 * 1024, "reserve room for the logo and icons");
  assert.match(template, /src="\/assets\/site-pin\.svg"/);
  const pin = await readFile(new URL("../../assets/site-pin.svg", base), "utf8");
  assert.match(pin, /<svg\b/);
  assert.doesNotMatch(pin, /<image\b|href=/);
});

test("guest login stays inside the cover and reading the privacy notice is separate from consent", async () => {
  const account = await readFile(new URL("../account/index.wxml", base), "utf8");
  const cover = account.match(/<view class="account-cover">([\s\S]*?)\n    <\/view>/)?.[1];
  assert.ok(cover);
  assert.match(cover, /class="account-subtitle"/);
  assert.match(cover, /<checkbox-group bindchange="onConsentChange">[\s\S]*?value="privacy" checked="\{\{accepted\}\}"/);
  // WeChat's default full-size button would push the checkbox into the illustration.
  assert.match(cover, /<\/checkbox-group>\s*<button [^>]*size="mini"[^>]*bindtap="onPrivacyTap"/);
  assert.match(cover, /bindtap="onLoginTap" disabled="\{\{busy \|\| !accepted\}\}" loading="\{\{busy\}\}"/);
  assert.match(account, /<view wx:if="{{!checking && \(customer \|\| showCustomerTools\)}}" class="account-actions">/);
  assert.match(account, /<button wx:if="{{customer}}" class="account-row" bindtap="onPrivacyTap"/);
});

test("only guests see the illustrated brand cover and session checks use a plain status line", async () => {
  const account = await readFile(new URL("../account/index.wxml", base), "utf8");
  assert.match(account, /wx:if="{{checking}}"[^>]*role="status">正在确认账号状态<\/view>/);
  assert.doesNotMatch(account, /account-plate|account-logo|account-status|微信已登录|stored-engraving|account-print|account-reef|account-edge/);
  const [header, guest] = account.split('wx:elif="{{!customer}}" class="cover-frame');
  assert.doesNotMatch(header, /<image\b|account-brand-name|https?:\/\//);
  assert.match(guest, /class="cover-logo" src="\/assets\/brand-logo\.jpg"[\s\S]*class="account-brand-name">海洋森林/);
  assert.equal((account.match(/class="account-brand-name"/g) || []).length, 1);
  assert.equal((account.match(/src="\/assets\/brand-logo\.jpg"/g) || []).length, 1);
  assert.ok(!(await readdir(new URL("../../assets/", base))).includes("stored-engraving.jpg"));
  assert.match(account, /class="account-cover">\s*<image class="cover-art" src="\/assets\/marine-engraving\.jpg"/);
  const accountStyles = await readFile(new URL("../account/index.wxss", base), "utf8");
  assert.doesNotMatch(accountStyles, /\.account-(?:print|plate|logo|status)\b/);
});

test("category tap preserves the existing product route and encodes category keys", async () => {
  let definition;
  const routes = [];
  const siteFilter = { module: { exports: {} } };
  const config = { module: { exports: {} } };
  vm.runInNewContext(await readFile(new URL("../../utils/site-filter.js", base), "utf8"), siteFilter);
  vm.runInNewContext(await readFile(new URL("../../utils/config.js", base), "utf8"), config);
  vm.runInNewContext(source, {
    Page(value) { definition = value; },
    require(path) {
      if (path === "../../utils/site-filter") return siteFilter.module.exports;
      if (path === "../../utils/config") return config.module.exports;
      return path === "../../utils/navigation" ? { getNavigationMetrics: () => ({}) } : {};
    },
    wx: { navigateTo: (value) => routes.push(value.url) }
  });
  definition.onMinorCategoryTap({ currentTarget: { dataset: { category: "coral & reef", majorKey: "coral" } } });
  assert.deepEqual(routes, ["/pages/products/index?category=coral%20%26%20reef&majorKey=coral&siteId=all"]);
  definition.onMinorCategoryTap({ currentTarget: { dataset: {} } });
  assert.equal(routes.length, 1);
});

const templateTags = [...template.matchAll(/<[a-z][\w-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)].map((match) => ({
  index: match.index,
  attributes: Object.fromEntries([...match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map((attribute) => [attribute[1], attribute[2] ?? attribute[3]]))
}));
const expression = (value) => value?.match(/^\{\{([\s\S]+)\}\}$/)?.[1].trim();

test("home search binds typed and confirmed queries, with an accessible clear action", () => {
  const inputs = templateTags.filter(({ attributes }) => attributes.bindinput === "onSearchInput");
  assert.equal(inputs.length, 1);
  const input = inputs[0].attributes;
  assert.equal(expression(input.value), "keyword");
  assert.equal(input.bindconfirm, "onSearchInput");
  assert.equal(input["confirm-type"], "search");
  assert.ok(input["aria-label"]?.trim());
  const clear = templateTags.find(({ attributes }) => attributes.bindtap === "onClearSearch"
    && expression(attributes["wx:if"]) === "keyword");
  assert.ok(clear, "a nonempty query must expose the clear action");
  assert.ok(clear.attributes["aria-label"]?.trim());
});

test("home search results follow loading and errors, precede categories, and expose empty-result recovery", () => {
  const loading = templateTags.find(({ attributes }) => expression(attributes["wx:if"]) === "loading");
  const error = templateTags.find(({ attributes }) => expression(attributes["wx:elif"]) === "error");
  const search = templateTags.find(({ attributes }) => expression(attributes["wx:elif"]) === "searching");
  const categories = templateTags.find(({ attributes }) => expression(attributes["wx:elif"]) === "majorGroups.length");
  assert.ok(loading && error && search && categories, "search must share the existing loading/error/category state chain");
  assert.ok(loading.index < error.index && error.index < search.index && search.index < categories.index);
  const searchTags = templateTags.filter(({ index }) => index > search.index && index < categories.index);
  assert.ok(searchTags.some(({ attributes }) => expression(attributes["wx:if"]) === "searchResults.length"));
  assert.ok(searchTags.some(({ attributes }) => attributes.bindtap === "onClearSearch"),
    "zero results must offer a route back to categories");
  const searchTemplate = template.slice(search.index, categories.index);
  assert.match(searchTemplate, /\{\{\s*searchProductCount\s*\}\}/);
});

test("home search result identity, stock units and image-error bindings reach the real handlers", () => {
  const result = templateTags.find(({ attributes }) => expression(attributes["wx:for"]) === "searchResults");
  assert.ok(result, "results must render the current searchResults array");
  assert.equal(result.attributes["wx:key"], "id");
  assert.equal(expression(result.attributes["data-id"]), "item.id");
  assert.equal(result.attributes.bindtap, "onSearchProductTap");
  assert.equal(result.attributes.role, "button");
  assert.equal(expression(result.attributes["aria-disabled"]), "refreshing");
  assert.match(result.attributes["aria-label"], /\{\{\s*item\.name\s*\}\}/);
  const image = templateTags.find(({ attributes }) => attributes.binderror === "onSearchImageError");
  assert.ok(image, "a failed search image must reach the existing fallback handler");
  assert.equal(expression(image.attributes["data-id"]), "item.id");
  assert.equal(expression(image.attributes.src), "item.image");
  assert.equal(image.attributes["data-src"], image.attributes.src);
  const searchEnd = templateTags.find(({ attributes }) => expression(attributes["wx:elif"]) === "majorGroups.length");
  const resultTemplate = template.slice(result.index, searchEnd.index);
  for (const binding of ["item.name", "item.priceText", "item.specimenCount", "item.unit"]) {
    assert.ok([...resultTemplate.matchAll(/\{\{([\s\S]+?)\}\}/g)].some((match) => match[1].trim() === binding),
      "search results must display " + binding);
  }
});
