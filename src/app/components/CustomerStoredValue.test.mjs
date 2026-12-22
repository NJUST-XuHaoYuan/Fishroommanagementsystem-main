import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, value;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  value = await vite.ssrLoadModule("/src/app/components/CustomerStoredValue.tsx");
});
after(async () => vite?.close());

const active = { customerId: "archive", enabled: true, balanceFen: 101, version: 3 };
const cancelled = { ...active, enabled: false, balanceFen: 0, version: 4 };

test("customer balances use exact integer fen without silently rounding, clamping or accepting exponential notation", () => {
  for (const [text, fen] of [["0", 0], [" 0.01 ", 1], ["0.29", 29], ["10.1", 1010], ["99999999.99", 9999999999]]) {
    assert.equal(value.parseBalanceFen(text), fen);
  }
  for (const invalid of ["", " ", "-1", "-0", "+1", "1e3", "NaN", ".5", "1.", "0.001", "1,000", "100000000", "9 99"]) {
    assert.equal(value.parseBalanceFen(invalid), null);
  }
});

test("only complete unambiguous account snapshots are eligible for editing", () => {
  const response = { accounts: [cancelled], canManage: true };
  assert.deepEqual(value.readStoredValue(response).accounts.get("archive"), cancelled);
  for (const invalid of [
    { canManage: "true" }, { accounts: null }, { accounts: [null] }, { accounts: [active, cancelled] },
    ...[{ customerId: 11 }, { customerId: "" }, { version: 0 }, { version: "2" }, { enabled: false }, { enabled: 1 },
      { balanceFen: "101" }, { balanceFen: -1 }, { balanceFen: 1.5 }, { balanceFen: 10000000000 }]
      .map(row => ({ accounts: [{ ...active, ...row }] })),
  ]) assert.throws(() => value.readStoredValue({ ...response, ...invalid }), /不完整/);
});

test("opening and re-opening preserve the exact expected version and never forward extra customer data", () => {
  for (const version of [0, 4]) {
    assert.deepEqual(value.storedValueChange({ ...cancelled, version, phone: "not for submission" }, "0.00", ""), {
      customerId: "archive", enabled: true, balanceFen: 0, expectedVersion: version, reason: "开通储值会员",
    });
  }
  assert.deepEqual(value.storedValueChange(active, "110.09", "  线下核对  "), {
    customerId: "archive", enabled: true, balanceFen: 11009, expectedVersion: 3, reason: "线下核对",
  });
  for (const [amount, reason] of [["1.01", "无变化"], ["", "金额缺失"], ["20", "  "], ["20", "长".repeat(121)], ["20", "核\u200b对"]]) {
    assert.equal(value.storedValueChange(active, amount, reason), null);
  }
});

test("deactivation is a separate action only on a previously saved zero balance", () => {
  assert.equal(value.storedValueChange(active, "0.00", "", true), null);
  assert.equal(value.storedValueChange(cancelled, "0.00", "", true), null);
  assert.deepEqual(value.storedValueChange({ ...active, balanceFen: 0 }, "", "", true), {
    customerId: "archive", enabled: false, balanceFen: 0, expectedVersion: 3, reason: "取消储值会员",
  });
});

test("customer rows distinguish stored-value members at zero from inactive accounts and offer edits only to managers", () => {
  const render = (account, open) => renderToStaticMarkup(createElement(value.StoredValueLabel, { account, open }));
  assert.equal(render(cancelled), "");
  assert.equal(render(undefined), "");
  assert.match(render(cancelled, () => {}), /设为储值会员/);
  assert.match(render({ ...active, balanceFen: 0 }), /储值会员.*¥0\.00/);
  assert.doesNotMatch(render(active), /button|调整储值/);
  assert.match(render({ ...active, balanceFen: 9999999999 }, () => {}), /button.*调整储值余额.*¥99,999,999\.99/);
});
