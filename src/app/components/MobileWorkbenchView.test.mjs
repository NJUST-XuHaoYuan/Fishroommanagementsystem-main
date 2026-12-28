import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, MobileWorkbenchView, StoreContext, initialState;
before(async () => {
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
    esbuild: { jsx: "automatic" },
  });
  ({ MobileWorkbenchView } = await server.ssrLoadModule("/src/app/components/MobileWorkbenchView.tsx"));
  ({ StoreContext, initialState } = await server.ssrLoadModule("/src/app/store.ts"));
});
after(async () => { await server?.close(); });

function render(permissions, activeSiteId = "nanjing") {
  const user = {
    role: "staff", username: "operator",
    account: { accessRole: "staff", username: "operator", accountEnabled: true, permissions },
  };
  const value = { state: { ...initialState, user }, activeSiteId };
  return renderToStaticMarkup(createElement(StoreContext.Provider, { value },
    createElement(MobileWorkbenchView, { onOpenOrders() {} })));
}

test("sales can start an order from the mobile workbench without maintenance permissions", () => {
  const sales = render({ orders: { create: true } });
  assert.match(sales, /订单管理/);
  assert.doesNotMatch(sales, /搜索缸号/);
  const allSites = render({ orders: { create: true }, daily: { create: true } }, "all");
  assert.match(allSites, /订单管理/);
  assert.doesNotMatch(allSites, /搜索缸号/);
});

test("staff who process existing orders can open order management without creation rights", () => {
  for (const rights of [{ update: true }, { delete: true }]) {
    assert.match(render({ orders: rights }), /订单管理/);
  }
});

test("maintenance shortcuts do not grant sales access", () => {
  const care = render({ daily: { create: true } });
  assert.match(care, /搜索缸号/);
  assert.match(care, /待办计划/);
  assert.doesNotMatch(care, /订单管理/);
  assert.doesNotMatch(render({}), /订单管理|搜索缸号/);
});
