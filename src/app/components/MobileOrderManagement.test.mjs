import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, OrdersView, MobileOrderCard, initialState, StoreContext;
before(async () => {
  vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
    esbuild: { jsx: "automatic" },
  });
  ({ OrdersView } = await vite.ssrLoadModule("/src/app/components/OrdersView.tsx"));
  ({ MobileOrderCard } = await vite.ssrLoadModule("/src/app/components/MobileOrderCard.tsx"));
  ({ initialState, StoreContext } = await vite.ssrLoadModule("/src/app/store.ts"));
});
after(async () => { await vite?.close(); });

function orders(permissions, phone = true) {
  const originalWindow = globalThis.window;
  const person = { id: "owner", username: "sales", name: "陈店员", accountEnabled: true, accessRole: "staff", permissions: { orders: permissions } };
  const state = {
    ...initialState,
    user: { username: "sales", role: "staff", account: person },
    personnel: [person], customers: [{ id: "client", name: "赵女士" }],
    products: [{ id: "blue", name: "蓝吊" }],
    stock: [{ id: "a", code: "A01", productId: "blue" }, { id: "b", code: "B02", productId: "blue" }],
    shipments: [],
    orders: [{
      id: "id-25", orderNo: "SO-2026-0025", status: "pending", date: "2026-01-01", customerId: "client", siteId: "nanjing",
      source: "私域线上", contactPersonnelId: person.id, contactPerson: person.name, shippingFeeMode: "collect",
      shippingFee: 0, discount: 0, packagingFee: 0, payments: [],
      items: [{ stockItemId: "a", productId: "blue", price: 200 }, { stockItemId: "b", productId: "blue", price: 150 }],
    }],
  };
  try {
    const storage = { getItem: () => null, removeItem() {} };
    globalThis.window = { localStorage: storage, sessionStorage: storage, matchMedia: () => ({ matches: phone }) };
    return renderToStaticMarkup(h(StoreContext.Provider, { value: { state, activeSiteId: "nanjing" } }, h(OrdersView)));
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
}

test("phone order management shows the owner, details, cashier, logistics, filters and export without a hidden desktop list", () => {
  const html = orders({ create: true, update: true, delete: true });
  assert.match(html, /data-order-layout="phone"/);
  assert.doesNotMatch(html, /<table\b/);
  for (const name of ["订单管理", "全部订单", "我的订单", "搜索订单", "更多筛选", "今天发货", "多选导出", "新建订单", "认领收款",
    "SO-2026-0025", "查看客户 赵女士", "陈店员", "¥350.00", "蓝吊 · 2 条", "A01、B02", "详情", "收银台", "物流", "更多操作"]) {
    assert.ok(html.includes(name), name);
  }
});

test("creation and claim controls check independent order permissions on phones", () => {
  const create = orders({ create: true, update: false, delete: false });
  assert.match(create, /新建订单/);
  assert.doesNotMatch(create, /认领收款/);
  const update = orders({ create: false, update: true, delete: false });
  assert.match(update, /认领收款/);
  assert.doesNotMatch(update, /新建订单/);
  const read = orders({ create: false, update: false, delete: false });
  assert.doesNotMatch(read, /认领收款|新建订单/);
  assert.ok(read.includes("查看订单 SO-2026-0025"));
});

test("desktop still shows its data table and does not render mobile order controls", () => {
  const html = orders({ create: true, update: true, delete: true }, false);
  assert.match(html, /data-order-layout="desktop"/);
  assert.match(html, /<table\b/);
  assert.match(html, /SO-2026-0025/);
  assert.doesNotMatch(html, /class="mo-card"|多选导出/);
});

test("selection prevents accidental navigation and keeps status, amount and fish counts visible", () => {
  const html = renderToStaticMarkup(h(MobileOrderCard, {
    orderNo: "SO-88", date: "2026-02-16", amount: 0, customer: "甲", owner: "乙", source: "线下自提",
    products: ["火焰仙", "火焰仙", "蓝吊"], codes: [], status: "待核验", active: true, planned: "到店自提",
    selecting: true, selected: true, onCustomer() {}, onDelete() {}, onOpen() {}, onSelect() {},
  }));
  for (const text of ["选择订单 SO-88", "取消选择 SO-88", "火焰仙 × 2、蓝吊 · 共 3 条", "到店自提", "待核验", "¥0.00"]) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /查看客户|收银台|物流|更多操作|删除订单/);
});
