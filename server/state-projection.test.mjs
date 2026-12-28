import assert from "node:assert/strict";
import test from "node:test";
import { configureStateConnection, lockOrderEdit, readOrderPanel, saveOrderEdit, stateProjection } from "./state-projection.mjs";
import { shipmentLookup } from "./shipment-rules.mjs";

test("extract state fields in one pass, preserving case and rejecting malformed identifiers", () => {
  const sql = stateProjection(["orders", "waterQualityRecords", "personnel"]);
  assert.equal(sql.match(/jsonb_to_record\(data\)/g)?.length, 1);
  assert.match(sql, /"waterQualityRecords" jsonb/);
  assert.throws(() => stateProjection(['orders" jsonb) --']));
  assert.throws(() => stateProjection([]));
});

test("read-only order panels load permission and evidence fields without loading the maintenance history", async () => {
  for (const forShare of [true, false]) {
    const fields = { personnel: [], orders: [], paymentEvidenceAttachments: [] };
    const client = {
      async query(sql, args) {
        assert.deepEqual(args, ["main"]);
        assert.equal(sql.endsWith(" FOR SHARE OF app_state"), forShare);
        for (const key of Object.keys(fields)) assert.ok(sql.includes(`"${key}" jsonb`));
        assert.doesNotMatch(sql, /bioRecords|SELECT data\b|UPDATE/);
        return { rows: [fields] };
      },
    };
    assert.equal(await readOrderPanel(client, "main", { forShare }), fields);
  }
});

test("compression is session-only and conditional on server support", async () => {
  await configureStateConnection({ query: async sql => {
    assert.match(sql, /set_config\(name, 'lz4', false\)/);
    assert.match(sql, /'lz4' = ANY\(enumvals\)/);
    assert.doesNotMatch(sql, /ALTER|UPDATE/);
  } });
});

test("order edits lock the same row, merge only edited state and never replace fish history", async () => {
  const calls = [];
  const client = { query: (sql, args) => calls.push([sql, args]) };
  await lockOrderEdit(client, "main");
  await saveOrderEdit(client, "main", { orders: [] });
  assert.match(calls[0][0], /SELECT data - 'bioRecords' AS data, revision::text AS version FROM app_state WHERE id = \$1 FOR UPDATE/);
  assert.match(calls[1][0], /SET data = data \|\| \$2::jsonb.*RETURNING revision::text AS version/);
  assert.deepEqual(calls[1][1], ["main", '{"orders":[]}']);
  assert.throws(() => saveOrderEdit(client, "main", { orders: [], bioRecords: [] }));
});

test("order shipment lookup keeps every split shipment in source order and does not cross orders", () => {
  const shipments = [{ orderId: " A ", id: 1 }, { orderId: "B", id: 2 }, { orderId: "A", id: 3 }];
  const byOrder = shipmentLookup(shipments);
  assert.deepEqual(byOrder("A"), [shipments[0], shipments[2]]);
  assert.deepEqual(byOrder(" B "), [shipments[1]]);
  assert.deepEqual(byOrder("missing"), []);
  assert.deepEqual(shipmentLookup(undefined)("A"), []);
});
