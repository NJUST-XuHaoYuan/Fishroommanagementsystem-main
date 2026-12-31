// Run after pnpm build. No cloud credentials or live business data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chromium, webkit, devices } from "playwright-core";
import { preview } from "vite";
import { startRosterFixture } from "../server/test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "../server/test-support/stock-pricing-fixture.mjs";

assert.match(process.env.DOCKER_HOST || execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8" }), /^unix:\/\//);
let cleanup, frontend;
try {
  const app = await startRosterFixture({ after(fn) { cleanup = fn; } }, state => {
    Object.assign(state.personnel[1], { inventoryOnlySiteIds: ["nanjing", "jiangyin"], visibleSiteIds: [] });
    const [first, second, third] = state.stock;
    state.stock = [{ ...first, sold: true }, second, third];
    state.tankGroups[1].name = "江阴测试缸";
  }, undefined, { records: true });
  assert.match(app.base, /^http:\/\/127\.0\.0\.1:\d+$/);
  frontend = await preview({ logLevel: "error", preview: { host: "127.0.0.1", port: 0, proxy: { "/api": app.base } } });
  const url = frontend.resolvedUrls.local[0];
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  for (const phone of [false, true]) {
    const browser = phone ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage(phone ? { ...devices["iPhone 15"] } : { viewport: { width: 1366, height: 850 } });
      const paths = new Set(), failures = [];
      page.setDefaultTimeout(7000);
      page.on("pageerror", error => failures.push(error.message));
      page.on("request", req => {
        const path = new URL(req.url()).pathname;
        if (path.startsWith("/api/")) paths.add(path);
      });
      page.on("response", res => { if (res.status() >= 400) failures.push([res.status(), new URL(res.url()).pathname]); });
      const button = name => page.getByRole("button", { name, exact: true });
      const headed = name => page.getByRole("heading", { name, exact: true }).waitFor();
      await page.goto(url);
      await page.getByRole("textbox", { name: "用户名" }).fill("member1");
      await page.locator("input[type=password]").fill(PRICING_TEST_PASSWORD);
      await button("登录后台").click();
      await headed("库存明细");
      const site = page.getByLabel("场地", { exact: true });
      await site.selectOption("nanjing");
      await headed("南京测试缸");
      assert.doesNotMatch(await page.locator("body").innerText(), /订单|客户|查已售|入库|移缸|调整库存|审批|批量删除|财务|站内信|江阴测试缸/);
      await page.getByLabel("搜索当前库存").fill("follower");
      await page.locator('[title="联动价格测试"]').first().click();
      const fish = button("查看联动价格测试的库存明细");
      assert.equal(await fish.count(), 2);
      for (let i = 0; i < 2; i++) {
        await fish.nth(i).click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        assert.match(await dialog.innerText(), /库存 ID/);
        assert.doesNotMatch(await dialog.innerText(), /订单|保存|删除|修改|编辑/);
        await button("关闭弹窗").click();
        await dialog.waitFor({ state: "hidden" });
      }
      await page.getByLabel("搜索当前库存").fill("");
      await page.getByLabel("品种视图").click();
      await page.locator("summary").first().click();
      await page.getByRole("button", { name: /编号 follower.*库存明细/ }).click();
      await page.getByRole("dialog").waitFor();
      await button("关闭弹窗").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await site.selectOption("jiangyin");
      await headed("江阴测试缸");
      await page.reload();
      await headed("江阴测试缸");
      await button("退出").click();
      await page.getByRole("textbox", { name: "用户名" }).waitFor();
      assert.deepEqual([...paths].sort(), ["/api/auth/login", "/api/auth/logout", "/api/auth/me", "/api/inventory/readonly"]);
      assert.deepEqual(failures, []);
      console.log(phone ? "Mobile WebKit OK" : "Desktop Chrome OK");
    } finally { await browser.close(); }
  }
} finally {
  await frontend?.close();
  await cleanup?.();
}
