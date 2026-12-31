import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" },
});
after(() => server.close());
const { canAccessAdminDashboard, canAccessDashboard, resolveDashboardView } =
  await server.ssrLoadModule("/src/app/utils/dashboardAccess.ts");

const admin = { username: "admin", role: "admin" };
const staff = { username: "keeper", role: "staff" };

test("the standalone points shop uses customer update permission for both navigation and direct entry", async () => {
  const { Layout } = await server.ssrLoadModule("/src/app/components/Layout.tsx");
  const { StoreContext, initialState } = await server.ssrLoadModule("/src/app/store.ts");
  function check(user, allowed) {
    const namedAdmin = user.role === "admin" && user.username === "admin";
    assert.equal(resolveDashboardView("serviceTrial", user), namedAdmin ? "serviceTrial" : "dashboard");
    assert.equal(resolveDashboardView("fishAnalysis", user), user.role === "admin" ? "fishAnalysis" : "dashboard");
    assert.equal(resolveDashboardView("voucherWallet", user), allowed ? "voucherWallet" : "dashboard");
    const view = resolveDashboardView("pointsShop", user);
    assert.equal(view, allowed ? "pointsShop" : "dashboard");
    const html = renderToStaticMarkup(createElement(StoreContext.Provider,
      { value: { state: { ...initialState, user }, activeSiteId: "nanjing" } },
      createElement(Layout, { view, setView() {}, saveStatus: "idle" })));
    const nav = html.match(/<nav\b[\s\S]*?<\/nav>/)[0];
    assert.equal((nav.match(/AI 客服试聊/g) ?? []).length, namedAdmin ? 1 : 0);
    assert.equal((nav.match(/AI 鱼病分析/g) ?? []).length, user.role === "admin" ? 1 : 0);
    assert.equal((nav.match(/抵扣券管理/g) ?? []).length, allowed ? 1 : 0);
    assert.equal((nav.match(/积分商城/g) ?? []).length, allowed ? 1 : 0);
    if (allowed) {
      const activeItem = nav.match(/<button[^>]*aria-current="page"[^>]*>[\s\S]*?<\/button>/)?.[0];
      assert.match(activeItem, /<span>积分商城<\/span>/);
    }
  }
  check(admin, true);
  check({ ...admin, username: "secondAdmin" }, true);
  check({ ...staff, username: "admin" }, false);
  check(staff, false);
  assert.equal(resolveDashboardView("pointsShop", null), "daily");
  for (const role of ["staff", "finance"]) {
    const account = { username: staff.username, accessRole: role, accountEnabled: true, permissions: { customers: { update: true } } };
    check({ ...staff, role, account }, true);
    check({ ...staff, role, account: { ...account, accountEnabled: false } }, false);
    check({ ...staff, role, account: { ...account, username: "other" } }, false);
    check({ ...staff, role, account: { ...account, permissions: { customers: { create: true, delete: true } } } }, false);
  }
});

test("home is available to authenticated users but business dashboard stays admin-only", () => {
  assert.equal(canAccessDashboard(admin), true);
  assert.equal(canAccessDashboard(staff), true);
  assert.equal(canAccessDashboard(null), false);
  assert.equal(canAccessAdminDashboard(admin), true);
  assert.equal(canAccessAdminDashboard(staff), false);
  assert.equal(canAccessAdminDashboard(null), false);
  assert.equal(canAccessAdminDashboard({ ...staff, permissions: { dashboard: true } }), false);
});

test("restored dashboard routes and direct navigation use the current account role", () => {
  assert.equal(resolveDashboardView("dashboard", null), "daily");
  assert.equal(resolveDashboardView("dashboard", admin), "dashboard");
  // Role changes retain home navigation, but never grant business dashboard access.
  assert.equal(resolveDashboardView("dashboard", staff), "dashboard");
  assert.equal(resolveDashboardView("dashboard", { ...admin, role: "staff" }), "dashboard");
  assert.equal(canAccessAdminDashboard({ ...admin, role: "staff" }), false);
});

test("the dashboard restriction preserves all existing non-dashboard navigation", () => {
  const otherViews = [
    "notifications", "species", "products", "tankGroups", "batches", "stockIn",
    "daily", "lossRecords", "customers", "orders", "catalogManagement", "finance",
    "categorySettings", "paymentMethods", "shippingCarriers", "waterQualitySettings",
    "permissions", "profile", "operationLogs",
  ];
  for (const view of otherViews) {
    assert.equal(resolveDashboardView(view, staff), view);
    assert.equal(resolveDashboardView(view, admin), view);
  }
});


test("finance retains its personal home without gaining the administrator dashboard", () => {
  const finance = { username: "finance-a", role: "finance" };
  assert.equal(canAccessDashboard(finance), true);
  assert.equal(canAccessAdminDashboard(finance), false);
  assert.equal(resolveDashboardView("dashboard", finance), "dashboard");
});
