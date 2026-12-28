import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { dashboardSalespersonChart } from "../utils/dashboardSalespeople.ts";

test("the dashboard legend renders every selected name and color, marking only those without orders", async (t) => {
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" },
  });
  t.after(() => vite.close());
  const { DashboardSalespersonFilter } = await vite.ssrLoadModule("/src/app/components/DashboardFilters.tsx");
  const options = Array.from({ length: 14 }, (_, i) => ({
    name: `销售${i + 1}`, amount: Math.max(0, 11 - i), orderCount: i < 12 ? 1 : 0,
  }));
  const { salespersonSeries } = dashboardSalespersonChart(options, new Set(options.map(row => row.name)), []);
  const markup = renderToStaticMarkup(createElement(DashboardSalespersonFilter, {
    options, series: salespersonSeries, automatic: false, onChange() {},
  }));
  assert.match(markup, /自选 14 人/);
  const legend = markup.slice(markup.indexOf('aria-label="已选人员图例"'));
  for (const { name, color } of salespersonSeries) {
    assert.ok(legend.includes(`>${name}</span>`), name);
    assert.ok(legend.includes(`background-color:${color}`), color);
  }
  assert.equal(legend.match(/无成交/g)?.length, 2);
});
