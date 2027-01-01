import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = (path) => readFile(new URL(`../wechat-miniprogram/${path}`, import.meta.url), "utf8");
const navigationSource = await read("utils/navigation.js");
function navigation(pages, wx) {
  const context = { module: { exports: {} }, getCurrentPages: () => pages, wx };
  vm.runInNewContext(navigationSource, context);
  return context.module.exports;
}

test("brand header reserves room for the larger logo and keeps the native capsule clear", () => {
  for (const windowWidth of [320, 350, 360, 370, 375, 376, 390, 430, 768]) {
    const metrics = navigation([], {
      getWindowInfo: () => ({ windowWidth, statusBarHeight: 20 }),
      getMenuButtonBoundingClientRect: () => ({ top: 26, height: 32, left: windowWidth - 88 }),
    }).getNavigationMetrics();
    assert.equal(metrics.navBarHeight, 64);
    assert.equal(metrics.navigationHeight, 84);
    // Both text rows share one fixed-width column next to the logo.
    const brandWidth = windowWidth <= 375
      ? 42 + 8 + 150
      : 52 + 10 + 188;
    const leftGutter = windowWidth < 360 ? 12 : windowWidth >= 600 ? 28 : windowWidth >= 410 ? 18 : 16;
    assert.ok(brandWidth + leftGutter + metrics.menuRightPadding <= windowWidth);
    const noCapsule = navigation([], {
      getWindowInfo: () => ({ windowWidth, statusBarHeight: 20 }),
    }).getNavigationMetrics();
    assert.ok(brandWidth + leftGutter + noCapsule.menuRightPadding <= windowWidth);
  }
  const fallback = navigation([], {}).getNavigationMetrics();
  assert.equal(fallback.navBarHeight, 64);
  assert.ok(Number.isFinite(fallback.menuRightPadding));
});

test("back uses the matching parent instance so scroll position and filters survive", () => {
  let delta;
  const parent = { route: "pages/products/index", options: { category: "%E9%9A%86%E5%A4%B4%E9%B1%BC%E7%A7%91" }, scrollTop: 560, keyword: "龙" };
  const pages = [{ route: "pages/catalog/index" }, parent, { route: "pages/specimens/index" }];
  navigation(pages, { navigateBack(options) { delta = options.delta; } }).returnToParent("pages/products/index", { category: "隆头鱼科" });
  assert.equal(delta, 1);
  assert.equal(parent.scrollTop, 560);
  assert.equal(parent.keyword, "龙");
});

test("direct entry and an unrelated previous product still lead to the correct parent", () => {
  for (const pages of [
    [{ route: "pages/detail/index" }],
    [{ route: "pages/specimens/index", options: { productId: "wrong" } }, { route: "pages/detail/index" }],
  ]) {
    let url;
    navigation(pages, { redirectTo(options) { url = options.url; } }).returnToParent("pages/specimens/index", { productId: "product & 1" });
    assert.equal(url, "/pages/specimens/index?productId=product%20%26%201");
  }
});

test("failed back falls through to redirect and catalog without leaving a dead control", () => {
  const urls = [];
  const wx = {
    navigateBack(options) { options.fail(); },
    redirectTo(options) { urls.push(options.url); options.fail(); },
    reLaunch(options) { urls.push(options.url); },
  };
  navigation([{ route: "pages/catalog/index" }, { route: "pages/products/index" }], wx).returnToParent("pages/catalog/index");
  assert.deepEqual(urls, ["/pages/catalog/index", "/pages/catalog/index"]);
});

test("all non-root pages provide a visible back control even while loading or failed", async () => {
  for (const name of ["products", "specimens", "detail"]) {
    const template = await read(`pages/${name}/index.wxml`);
    const button = template.indexOf('bindtap="onBackTap"');
    assert.ok(button >= 0 && button < template.indexOf('wx:if="{{loading}}"'));
    assert.match(await read(`pages/${name}/index.js`), /onBackTap\(\)\s*\{[\s\S]*?returnToParent\(/);
  }
  const styles = await read("app.wxss");
  assert.match(styles, /\.page-back-row\s*\{[^}]*position: sticky/);
  assert.match(styles, /\.page-back-button\[size="mini"\]\s*\{[^}]*min-height: 44px/);
  const products = await read("pages/products/index.wxml");
  assert.equal(JSON.parse(await read("pages/products/index.json")).navigationStyle, "custom");
  assert.match(products, /class="page-back-row points-nav" style="height: {{navigationHeight}}px; padding-top: {{statusBarHeight}}px;"/);
  assert.equal((products.match(/bindtap="onBackTap"/g) || []).length, 1);
  assert.match(products, /class="nav-label"[^>]*menuRightPadding \* 2/);
  assert.match(await read("pages/products/index.js"), /getNavigationMetrics\(48\)/);
});

test("points store, detail and review have a single compact bar centered on the capsule", async () => {
  assert.equal(JSON.parse(await read("pages/points-shop/index.json")).navigationStyle, "custom");
  const source = await read("pages/points-shop/index.js");
  const template = await read("pages/points-shop/index.wxml");
  assert.equal((template.match(/padding-top: {{shopHeader.statusBarHeight/g) || []).length, 3);
  for (const [width, status, gap] of [[320, 20, 6], [375, 44, 6], [390, 47, 8], [430, 59, 6]]) {
    const wx = {
      getWindowInfo: () => ({ statusBarHeight: status, windowWidth: width }),
      getMenuButtonBoundingClientRect: () => ({ top: status + gap, height: 32, left: width - 88 })
    };
    const nav = navigation([], wx);
    let page;
    vm.runInNewContext(source, { Page: p => { page = p; },
      require: p => p.endsWith("/navigation") ? nav : {}, wx });
    page.setData = patch => Object.assign(page.data, patch);
    page.onLoad();
    const header = page.data.shopHeader;
    assert.equal(header.navigationHeight, status + gap * 2 + 32);
    assert.equal(header.navBarHeight / 2 + status, wx.getMenuButtonBoundingClientRect().top + 16);
    assert.equal(nav.getNavigationMetrics().navBarHeight, 64);
    wx.getWindowInfo = () => ({ statusBarHeight: 24, windowWidth: 375 });
    wx.getMenuButtonBoundingClientRect = () => ({ top: 31, height: 32, left: 284 });
    page.onResize();
    assert.equal(page.data.shopHeader.navigationHeight, 70);
  }
});

test("profile uses a compact capsule bar and returns to the member center on push and direct entry", async () => {
  assert.ok(JSON.parse(await read("app.json")).pages.includes("pages/profile/index"));
  assert.equal(JSON.parse(await read("pages/profile/index.json")).navigationStyle, "custom");
  assert.match(await read("pages/profile/index.wxml"), /bindtap="onBackTap"/);
  const source = await read("pages/profile/index.js");
  const profile = { route: "pages/profile/index" };
  const account = { route: "pages/account/index" };
  for (const stack of [[account, profile], [profile]]) {
    const visits = [];
    const wx = {
      getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 320 }),
      getMenuButtonBoundingClientRect: () => ({ top: 26, height: 32, left: 232 }),
      navigateBack: ({ delta }) => visits.push(delta),
      redirectTo: ({ url }) => visits.push(url),
    };
    const nav = navigation(stack, wx);
    let page;
    vm.runInNewContext(source, { Page: p => { page = p; },
      require: p => p.endsWith("/navigation") ? nav : {}, wx });
    page.setData = patch => Object.assign(page.data, patch);
    page.onLoad({});
    assert.equal(page.data.header.navigationHeight, 64);
    wx.getWindowInfo = () => ({ statusBarHeight: 47, windowWidth: 390 });
    wx.getMenuButtonBoundingClientRect = () => ({ top: 55, height: 32, left: 302 });
    page.onResize();
    assert.equal(page.data.header.navigationHeight, 95);
    page.onBackTap();
    assert.deepEqual(visits, [stack.length > 1 ? 1 : "/pages/account/index"]);
  }
});

test("native back replaces the duplicate row only for an immediate, matching parent", async () => {
  const parent = { route: "pages/products/index", data: { categoryKey: "刺尾鱼科" } };
  const route = parent.route;
  const page = { route: "pages/specimens/index" };
  for (const stack of [[], [page], [parent, { route: "pages/catalog/index" }, page]]) {
    assert.equal(navigation(stack, {}).hasNativeBack(route), false);
  }
  const nav = navigation([parent, page], {});
  assert.equal(nav.hasNativeBack(route), true);
  assert.equal(nav.hasNativeBack(route, data => data.categoryKey === "刺尾鱼科"), true);
  assert.equal(nav.hasNativeBack(route, data => data.categoryKey === "雀鲷科"), false);
  for (const screen of ["account", "points-history", "specimens", "detail"]) {
    const template = await read("pages/" + screen + "/index.wxml");
    assert.match(template, /wx:if="{{!nativeBack[^}]*}}" class="page-back-row"/);
    assert.notEqual(JSON.parse(await read("pages/" + screen + "/index.json")).navigationStyle, "custom");
  }
  assert.match(await read("pages/account/index.wxml"), /wx:if="{{!nativeBack}}" class="page-back-row"/);
});

test("membership and the points ledger distinguish a normal push from a direct or unrelated entry", async () => {
  for (const [screen, parent] of [["account", "catalog"], ["points-history", "account"]]) {
    const source = await read("pages/" + screen + "/index.js");
    const current = { route: "pages/" + screen + "/index" };
    const predecessor = { route: "pages/" + parent + "/index" };
    for (const [stack, native] of [
      [[predecessor, current], true],
      [[current], false],
      [[predecessor, { route: "pages/privacy/index" }, current], false]
    ]) {
      let page;
      const nav = navigation(stack, {});
      vm.runInNewContext(source, {
        Page: definition => { page = definition; },
        require: path => path.endsWith("/navigation") ? nav : {}
      });
      page.setData = patch => Object.assign(page.data, patch);
      page.onLoad({});
      assert.equal(page.data.nativeBack, native, screen + " should return to " + parent);
    }
  }
});
