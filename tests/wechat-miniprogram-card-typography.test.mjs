import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pages = new URL("../wechat-miniprogram/pages/", import.meta.url);
const shared = await readFile(new URL("../app.wxss", pages), "utf8");

test("search, product and stock cards keep legible wrapping size and origin lines", async () => {
  const stock = await readFile(new URL("specimens/index.wxss", pages), "utf8");
  for (const page of ["catalog", "products", "specimens"]) {
    const specimen = page === "specimens";
    const selector = specimen ? "specimen-spec" : "product-spec";
    const styles = specimen ? stock : shared;
    const rule = styles.match(new RegExp(`\\.${selector}\\s*\\{([^}]+)\\}`))[1];
    assert.match(rule, specimen ? /color:\s*var\(--ink-soft\)/ : /color:\s*var\(--muted\)/);
    assert.match(rule, /font-size:\s*13px/);
    assert.match(rule, /line-height:\s*(?:19|20)px/);
    assert.match(rule, /overflow-wrap:\s*anywhere/);
    if (specimen) assert.match(rule, /font-weight:\s*650/);
    const template = await readFile(new URL(`${page}/index.wxml`, pages), "utf8");
    assert.match(template, new RegExp(`class="${selector}">\\{\\{item.size\\}\\}.*\\{\\{item.origin\\}\\}`));
  }
});

test("product titles wrap and both grids use a smaller secondary species label without duplicating the common name", async () => {
  const title = shared.match(/\.product-card \.product-name\s*\{([^}]+)\}/)[1];
  assert.match(title, /overflow-wrap:\s*anywhere/);
  assert.match(title, /flex-wrap:\s*wrap/);
  const rule = shared.match(/\.product-card \.product-species\s*\{([^}]+)\}/)[1];
  assert.match(rule, /color:\s*var\(--muted\)/);
  assert.match(rule, /font-size:\s*12px/);
  assert.doesNotMatch(rule, /white-space:\s*nowrap/);
  assert.match(rule, /font-weight:\s*400/);
  for (const page of ["catalog", "products"]) {
    const template = await readFile(new URL(`${page}/index.wxml`, pages), "utf8");
    assert.match(template, /class="product-name">{{item\.name}}<text wx:if="{{item\.speciesName && item\.speciesName !== item\.name}}" class="product-species">{{item\.speciesName}}/);
  }
});
