// Discovered by scripts/verify-system.sh. Run alone with node --test tests/history.properties.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { closeClient } from "./properties/client.mjs";
import { checkCase, properties, registerProperties, runs, seed } from "./properties/check.mjs";
import "./properties/money.mjs";
import "./properties/mini.mjs";
import "./properties/reliability.mjs";
import "./properties/schedule.mjs";
import "./properties/inventory.mjs";
import "./properties/care.mjs";
import "./properties/sales.mjs";
import "./properties/orders.mjs";
import "./properties/identity.mjs";
import "./properties/shipping.mjs";
import "./properties/marine-identification.mjs";

await closeClient();
const completed = registerProperties();

test("属性运行器可重放失败并缩小有效输入", async () => {
  const simulate = () => checkCase("TEST0", 0, ({ int }) => [int(1, 1000), int(1, 1000)], ([x, y]) => {
    assert.equal(x + y + y, x + y, "模拟同一笔收款被计入两次");
  });
  const first = await simulate();
  assert(first.error instanceof assert.AssertionError);
  assert.deepEqual(first.input, [1, 1]);
  assert.deepEqual((await simulate()).input, first.input);
});

test("随机生成不受其他属性和测试顺序影响，缩减保持业务约束与失败位置", async () => {
  const draws = [];
  const generate = ({ int }) => {
    const total = int(1, 50000);
    return { total, part: int(0, total - 1) };
  };
  const inspect = ({ total, part }) => {
    draws.push([total, part]);
    assert(part < total);
    assert(total >= 20, "另一个错误");
    assert(total < 58, "模拟金额到达边界后失败");
  };
  const first = await checkCase("TEST2", 27, generate, inspect);
  const recorded = draws.splice(0);
  const original = recorded[0][0];
  const expected = original < 20 ? 1 : original >= 58 ? 58 : null;
  assert.deepEqual(first?.input, expected === null ? undefined : { total: expected, part: 0 });
  await checkCase("TEST3", 27, generate, () => {});
  await checkCase("TEST2", 5, generate, () => {});
  const replay = await checkCase("TEST2", 27, generate, inspect);
  assert.deepEqual(draws, recorded);
  assert.deepEqual(replay?.input, first?.input);
});

test("历史清单的检查入口可用，每条属性都能反查到规则", () => {
  const file = new URL("../docs/历史问题与属性测试.md", import.meta.url);
  const index = readFileSync(file, "utf8");
  const seen = new Set(), references = new Set();
  let next = 252;
  for (const row of index.split("\n").filter(line => /^\|\s*\d/.test(line))) {
    const [source, , rule, checks] = row.split("|").slice(1, -1).map(part => part.trim());
    assert(rule && checks, "缺少验收标准或检查入口 " + source);
    if (Number.parseInt(source, 10) >= 252) {
      assert.equal(source, String(next++), "新增记录应连续编号且不得重复");
      assert(checks.split(/\s*·\s*/).some(entry => properties.has(entry)) ||
        checks.split(/\s*·\s*/).includes("人工"), source + " 缺少属性编号或人工验收标记");
    }
    for (const block of source.split("、")) {
      assert.match(block, /^\d+(–\d+)?$/);
      const [from, to = from] = block.split("–").map(Number);
      assert(from > 0 && to >= from && to - from < 1000);
      if (to >= 252) assert.equal(source, String(to), "每项新反馈需单独登记");
      for (let i = from; i <= to; i++) seen.add(i);
    }
    for (const entry of checks.split(/\s*·\s*/)) {
      if (entry === "人工" || /^\[.+?\]\(.+?\)$/.test(entry)) continue;
      assert(properties.has(entry), source + " 指向未注册的属性 " + entry);
      references.add(entry);
    }
  }
  // These are positions in the historical discussion, not a count of separate bugs.
  for (let i = 1; i <= 271; i++) assert(seen.has(i), "历史线索缺失 " + i);
  for (const id of properties.keys()) assert(references.has(id), "属性未登记 " + id);
  for (const [, link] of index.matchAll(/\]\(([^)]+)\)/g)) {
    if (!link.startsWith("#") && !link.includes("://")) {
      assert(existsSync(new URL(link, file)), "检查入口不存在 " + link);
    }
  }
});

test("运行器不会把抛出的假值或返回 false 当成成功", async () => {
  for (const check of [() => { throw 0; }, async () => false]) {
    assert((await checkCase("TEST1", 0, () => ({}), check)).error instanceof Error);
  }
});

test("历史规则验证规模", t => {
  const examples = [...properties.values()].reduce((sum, p) => sum + p.examples.length, 0);
  assert.deepEqual(completed, { properties: properties.size, generated: properties.size * runs, fixed: examples });
  t.diagnostic("seed=" + seed + " properties=" + completed.properties + " generated=" +
    completed.generated + " fixed=" + completed.fixed);
});
