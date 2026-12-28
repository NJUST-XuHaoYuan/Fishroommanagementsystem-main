import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { planLockedPatch, writeLockedPatch } from "./locked-state-patch.mjs";
import { lockOrderEdit, saveOrderEdit } from "./state-projection.mjs";
import { detachedHistory } from "./bio-storage.mjs";

const stock = Array.from({ length: 205 }, (_, i) => ({ id: "stock-" + i, label: "原始中文字段" }));
const editable = new Set(["stock"]);
test("a one-record change has bounded parameters, no SQL values, and rejects undeclared writes", async () => {
  const next = stock.slice();
  next[77] = { id: "a'quoted value", label: "marker" };
  const plan = planLockedPatch({ stock }, { stock: next }, editable);
  assert(!plan.sql.includes("quoted value"));
  assert(plan.params.join("").length < 200);
  assert.throws(() => planLockedPatch({ stock }, { bioRecords: [] }, new Set(["bioRecords"])));
  assert.throws(() => planLockedPatch({ stock }, { personnel: [] }, editable));
  assert.throws(() => planLockedPatch({}, { ["bad'key"]: 1 }, new Set(["bad'key"])));
  await assert.rejects(writeLockedPatch({ query: async () => ({ rowCount: 0 }) }, "main", { stock }, { stock: next }, editable, "42"), /数据版本/);
});

const connectionString = process.env.FISHROOM_BIO_TEST_DATABASE_URL;
test("PostgreSQL immutable patches match exact arrays including caps, reordering, mixed stock, and a competing writer", {
  skip: !connectionString || !detachedHistory,
}, async () => {
  const url = new URL(connectionString);
  assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.includes("test") && !url.search);
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("CREATE TEMP TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL, updated_at timestamptz)");
    const untouched = { privateData: [{ id: "no-change" }], note: "中文" };
    const initial = { stock, ...untouched };
    await db.query("INSERT INTO app_state VALUES ('main',$1,1,now())", [JSON.stringify(initial)]);
    const item = { id: "new", value: "包含 ' 引号" };
    for (const next of [[], stock.slice(), stock.slice(0, -1), [item, ...stock], [item, ...stock.slice(0, -1)],
      [...stock, item], stock.map((row, i) => i % 4 ? row : item), stock.map((row, i) => i < 2 ? null : row),
      stock.toReversed(), stock.slice(9, 44), [...stock.slice(10), ...stock.slice(0, 10)]]) {
      await db.query("UPDATE app_state SET data=$1", [JSON.stringify(initial)]);
      await writeLockedPatch(db, "main", { stock }, { stock: next }, editable, "1");
      assert.deepEqual((await db.query("SELECT data FROM app_state")).rows[0].data, { ...untouched, stock: next });
    }
    await db.query("UPDATE app_state SET data=$1", [JSON.stringify(initial)]);
    const { rows: [{ data }] } = await lockOrderEdit(db, "main");
    assert(!Object.hasOwn(data, "privateData"));
    await db.query("UPDATE app_state SET revision=2");
    await assert.rejects(saveOrderEdit(db, "main", { ...data, stock: [] }, data), /数据版本/);
    assert.deepEqual((await db.query("SELECT data FROM app_state")).rows[0].data, initial);
    const target = (await lockOrderEdit(db, "main", "evidence", "order")).rows[0].data;
    assert.throws(() => saveOrderEdit(db, "main", { ...target, employee: [] }));
    await assert.rejects(saveOrderEdit(db, "main", { ...target, orders: [item] }, target), /未声明/);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
