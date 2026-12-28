import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, Panel, Context, stored;
const original = Object.getOwnPropertyDescriptor(globalThis, "window");
before(async () => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: () => stored, removeItem: () => { stored = null; } } } });
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ OrderCarePanel: Panel } = await vite.ssrLoadModule("/src/app/components/OrderCarePanel.tsx"));
  ({ StoreContext: Context } = await vite.ssrLoadModule("/src/app/store.ts"));
});
after(async () => {
  await vite?.close();
  if (original) Object.defineProperty(globalThis, "window", original); else delete globalThis.window;
});
const user = { username: "synthetic-worker", role: "staff", visibleSiteIds: ["nanjing"] };
const order = {
  id: "synthetic-order", siteId: "nanjing", status: "completed", items: [
    { stockItemId: "original", productId: "p1", care: { fee: 12.25, replacementFees: [10, null, null] } },
    { stockItemId: "uncovered", productId: "p1" },
  ],
};
function render(activeSiteId = "nanjing", viewer = user) {
  return renderToStaticMarkup(createElement(Context.Provider, { value: { state: { user: viewer, products: [] }, activeSiteId } },
    createElement(Panel, { order, shipments: [], canManage: true })));
}
function login() { stored = JSON.stringify({ ...user, token: "synthetic", expiresAt: Date.now() + 100000 }); }

test("Care prices, records and editor never render for a different identity or site", () => {
  stored = null;
  assert.match(render(), /登录状态已变化/);
  login();
  assert.match(render("nanjing", { ...user, username: "other-worker" }), /登录状态已变化/);
  assert.match(render("jiangyin"), /请选择订单所在的场地/);
  assert.doesNotMatch(render("jiangyin"), /12.25|添加 Care 备忘|正在加载|synthetic-order/);
});

test("Care stays read-only before authoritative memo state loads, even when an initial entry exists", () => {
  login();
  for (const site of ["all", "nanjing"]) {
    const html = render(site);
    assert.match(html, /仅供备忘，不影响收款、库存或发货/);
    assert.match(html, /正在加载 Care 备忘/);
    assert.doesNotMatch(html, /编辑备忘|添加 Care 备忘|已记录|¥12.25/);
  }
});
