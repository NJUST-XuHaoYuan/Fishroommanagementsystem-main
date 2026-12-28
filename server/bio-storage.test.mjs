import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { detachedHistory, appendHistory, updateHistory, deleteHistory, splitHistory, loadHistory } from "./bio-storage.mjs";
import { stateProjection } from "./state-projection.mjs";

const connectionString = process.env.FISHROOM_BIO_TEST_DATABASE_URL;
test("history preserves duplicates, order, edits and concurrent appends through migration and rollback", {
  skip: !connectionString || !detachedHistory,
}, async () => {
  const url = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.includes("test") && !url.search);
  const schema = "history_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  const run = async file => readFile(new URL("../deploy/bio-storage/" + file + ".sql", import.meta.url), "utf8");
  const original = [{ id:"same", note:"A" }, { id:"deleted" }, { id:"same", note:"B" }, { note:"legacy" }];
  const read = async client => (await loadHistory(client, "main", {})).bioRecords;
  const lock = async client => {
    await client.query("BEGIN");
    await client.query("SELECT id FROM app_state WHERE id='main' FOR UPDATE");
  };
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("CREATE SCHEMA " + schema);
    await a.query("CREATE TABLE app_state(id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz, revision bigint)");
    await a.query("INSERT INTO app_state(id,data) VALUES ('main',$1),('other',$2)",
      [{ bioRecords: original, stock: [1] }, { bioRecords: [] }]);
    const migrate = await run("migrate");
    await a.query(migrate);
    await a.query(migrate);
    assert.deepEqual(await read(a), original);
    await assert.rejects(a.query(`UPDATE app_state SET data='{"bioRecords":[]}'`), { code: "23514" });
    await lock(a);
    await deleteHistory(a, "main", 2);
    await updateHistory(a, "main", 3, { id:"same", note:"updated" });
    const justEdited = await read(a);
    assert.deepEqual(justEdited, [original[0], { id:"same", note:"updated" }, original[3]]);
    assert.deepEqual(await splitHistory(a, "main", {}, { bioRecords: undefined, stock: [1] }), { stock: [1] });
    await splitHistory(a, "main", {bioRecords: justEdited}, {bioRecords: justEdited.slice(1)});
    await a.query("COMMIT");
    await lock(a);
    await appendHistory(a, "main", [{id:"one"}]);
    const second = lock(b);
    await a.query("COMMIT");
    await second;
    await appendHistory(b, "main", [{id:"two"}]);
    await b.query("COMMIT");
    const expected = [...justEdited.slice(1), {id:"one"}, {id:"two"}];
    await lock(a);
    await appendHistory(a, "main", [{id:"discard"}]);
    await a.query("ROLLBACK");
    assert.deepEqual((await a.query(`SELECT fields.* ${stateProjection(["stock","bioRecords"])}`, ["main"])).rows[0],
      { stock: [1], bioRecords: expected });
    const rollback = await run("rollback");
    await a.query(rollback);
    await a.query(rollback);
    assert.deepEqual((await a.query("SELECT data FROM app_state ORDER BY id")).rows,
      [{data:{ stock:[1], bioRecords:expected }}, {data:{ bioRecords:[] }}]);
  } finally {
    a.release(true);
    b.release(true);
    try { await pool.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    finally { await pool.end(); }
  }
});
