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
    const section = nav.split('class="fishroom-nav-title">AI 中心</div>')[1]?.split('class="fishroom-nav-title">')[0];
    assert.ok(section);
    assert.match(section, /<span>AI 助手<\/span>/);
    assert.doesNotMatch(section, /客户管理|订单管理/);
    assert.equal(section.includes("AI 客服试聊"), namedAdmin);
    assert.equal(section.includes("AI 鱼病分析"), user.role === "admin");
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

test("legacy AI links move to a fixed HTTPS site without forwarding session or location parameters", async () => {
  const { secureAiEntry, aiViewFromHash, aiHash } = await server.ssrLoadModule("/src/app/utils/aiNavigation.ts");
  const legacy = "http://129.211.211.201:8787";
  for (const [view, hash] of [["serviceTrial", "#ai/service-trial"], ["fishAnalysis", "#ai/fish-analysis"]]) {
    assert.equal(secureAiEntry(legacy, view), "https://marineforest.com.cn/" + hash);
    assert.equal(aiHash(view), hash);
    assert.equal(aiViewFromHash(hash), view);
    for (const origin of ["https://test.marineforest.com.cn", "https://marineforest.com.cn", "https://www.marineforest.com.cn", "http://127.0.0.1:8787"])
      assert.equal(secureAiEntry(origin, view), null);
  }
  assert.equal(secureAiEntry(legacy, "orders"), null);
  assert.equal(aiViewFromHash("#ai/service-trial?test=true"), null);
  assert.equal(aiViewFromHash("#ai/other"), null);
});

test("trial checks the iframe cookie after same-origin restoration and distinguishes expiry and access", async t => {
  const { checkTrialSession } = await server.ssrLoadModule("/src/app/components/ServiceTrial.tsx");
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { localStorage: { getItem: () => JSON.stringify({ username: "admin", role: "admin",
    expiresAt: Date.now() + 60000, token: "synthetic-qa" }) } };
  let replies = [], requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    requests.push([path, options.method || "GET", Boolean(options.headers.Authorization)]);
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers["X-Haisen"], "studio");
    const status = replies.shift();
    assert.ok(status);
    return Response.json({ integrated: true }, { status });
  });
  for (const [codes, expected] of [
    [[200], "ready"], [[401,200,200], "ready"], [[403,200,200], "ready"],
    [[401,200,401], "cookie"], [[401,401], "login"], [[403,403], "denied"], [[503], "unavailable"],
  ]) {
    replies = [...codes]; requests = [];
    assert.equal(await checkTrialSession(new AbortController().signal), expected);
    assert.equal(replies.length, 0);
    const status = ["/api/dsh-trial/api/management/status", "GET", false];
    assert.deepEqual(requests, [status, ["/api/dsh-trial/session", "POST", true], status].slice(0, codes.length));
  }
});
